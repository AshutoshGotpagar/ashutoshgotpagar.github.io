// Everything that changes the live site from /write: Publish, and Unpublish's three choices
// (ASH-79, decision 0022). Each one refuses unless the repo is on main, commits only what it
// changed, and pushes. Runs in the dev server only.
//
//   Take down  The post file and its images leave git (they stay on disk, as a draft), and a
//              stub, its slug and title, goes into src/data/taken-down.json. The site builds a
//              short "taken down" page from the stub, so the body is never committed.
//   Unlist     `unlisted: true` in the front matter: still built at its URL, left out of the
//              lists, RSS and the sitemap.
//   Delete     The post file and its images leave git, and the local copy goes to the trash
//              as a draft.
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { HttpError, type Posts, TAKEN_DOWN_FILE, today } from './posts';
import type { Trash, TrashItem } from './trash';

const exec = promisify(execFile);

export { TAKEN_DOWN_FILE };

export interface TakenDown {
	title: string;
	/** YYYY-MM-DD */
	takenDownAt: string;
}

export type Unpublish = 'takedown' | 'unlist' | 'delete';
export const UNPUBLISH: readonly Unpublish[] = ['takedown', 'unlist', 'delete'];

export interface LiveResult {
	ok: true;
	log: string[];
	url: string;
	/** Delete only: the trash item the local copy became. */
	item?: TrashItem;
}

type Git = (...args: string[]) => Promise<{ stdout: string; stderr: string }>;

export async function readTakenDown(root: string): Promise<Record<string, TakenDown>> {
	const text = await fs.readFile(path.join(root, TAKEN_DOWN_FILE), 'utf8').catch(() => '{}');
	return JSON.parse(text || '{}');
}

async function writeTakenDown(root: string, map: Record<string, TakenDown>) {
	const sorted = Object.fromEntries(Object.entries(map).sort(([a], [b]) => a.localeCompare(b)));
	const file = path.join(root, TAKEN_DOWN_FILE);
	await fs.mkdir(path.dirname(file), { recursive: true });
	await fs.writeFile(file, `${JSON.stringify(sorted, null, '\t')}\n`);
}

export class LiveSite {
	private git: Git;

	constructor(
		private root: string,
		private posts: Posts,
		private trash: Trash,
	) {
		this.git = (...args) => exec('git', args, { cwd: root });
	}

	private rel(file: string) {
		return path.relative(this.root, file);
	}

	private async onMain(what: string) {
		const branch = (await this.git('branch', '--show-current')).stdout.trim();
		if (branch !== 'main') throw new HttpError(409, `${what} pushes to main, but the repo is on "${branch}". Switch to main first.`);
	}

	/** The commits here stage exactly what they change, so anything else already staged would ride along. */
	private async nothingElseStaged() {
		const staged = (await this.git('diff', '--cached', '--name-only')).stdout.trim();
		if (staged) {
			throw new HttpError(409, `Other changes are staged in git (${staged.split('\n').join(', ')}). Commit or unstage them first.`);
		}
	}

	/** Of the given project paths, those git has. */
	private async tracked(...paths: string[]) {
		const out: string[] = [];
		for (const p of paths) if ((await this.git('ls-files', '--', p)).stdout.trim()) out.push(p);
		return out;
	}

	private async live(slug: string) {
		const file = this.posts.file(slug);
		if (!file) throw new HttpError(404, `No post named ${slug}`);
		const { data } = await this.posts.read(slug);
		if (data.draft) throw new HttpError(409, `"${data.title || slug}" isn't live.`);
		return { file, data };
	}

	/**
	 * Commits the staged changes (and only those), or undoes the staging and puts the taken-down
	 * list back if the commit fails.
	 */
	private async commit(message: string, staged: string[], takenDownBefore?: Record<string, TakenDown>) {
		try {
			await this.git('commit', '-q', '-m', message);
		} catch (err) {
			await this.git('reset', '-q', '--', ...staged).catch(() => {});
			if (takenDownBefore) await writeTakenDown(this.root, takenDownBefore);
			throw new HttpError(500, `Nothing was changed: the commit failed. ${(err as Error).message}`);
		}
	}

	/**
	 * Pushes if there is anything to push. A failed push leaves the commit for the next Publish to
	 * push. Publish reports it as an error; the others have already changed things locally, so they
	 * succeed and say the push is still to come (`strict` false).
	 */
	private async push(log: string[], strict = true) {
		const ahead = (await this.git('rev-list', '--count', '@{u}..HEAD').catch(() => ({ stdout: '1' }))).stdout.trim();
		if (ahead === '0') {
			log.push('Already pushed.');
			return;
		}
		try {
			const out = await this.git('push');
			log.push((out.stderr || out.stdout).trim() || 'Pushed.');
		} catch (err) {
			const msg = `Committed, but the push failed, so the site hasn't changed yet. The next Publish or Push changes pushes it. ${(err as Error).message}`;
			if (strict) throw new HttpError(502, msg);
			log.push(msg);
		}
	}

	/** Marks the post as published, then commits and pushes only that post and its images. */
	async publish(slug: string): Promise<LiveResult> {
		await this.onMain('Publishing');
		const { data } = await this.posts.read(slug);
		if (data.draft) await this.posts.markPublished(slug); // draft: false, pubDate: today, no plannedDate

		const paths = [this.rel(this.posts.file(slug)!)];
		const assets = this.rel(this.posts.assetsDir(slug));
		if ((await this.git('ls-files', '--others', '--cached', '--', assets)).stdout.trim()) paths.push(assets);
		// Publishing a post that was taken down removes its taken-down page.
		const takenDown = await readTakenDown(this.root);
		if (takenDown[slug]) {
			delete takenDown[slug];
			await writeTakenDown(this.root, takenDown);
			paths.push(TAKEN_DOWN_FILE);
		}

		await this.git('add', '--', ...paths);
		const staged = (await this.git('diff', '--cached', '--name-only', '--', ...paths)).stdout.trim();
		const log: string[] = [];
		if (staged) {
			await this.git('commit', '-m', `${data.draft ? 'Publish' : 'Update'} post: ${data.title}`, '--', ...paths);
			log.push(`Committed ${staged.split('\n').length} file(s).`);
		} else {
			log.push('Nothing new to commit.');
		}
		await this.push(log);
		return { ok: true, log, url: `/blog/${slug}/` };
	}

	/** Take down, Unlist or Delete a live post. */
	async unpublish(slug: string, how: Unpublish): Promise<LiveResult> {
		if (how === 'unlist') return this.setUnlisted(slug, true);
		await this.onMain('Unpublishing');
		const { file, data } = await this.live(slug);
		await this.nothingElseStaged();
		const title = data.title || slug;
		const leaving = await this.tracked(this.rel(file), this.rel(this.posts.assetsDir(slug)));
		const before = await readTakenDown(this.root);
		const after = { ...before };
		if (how === 'takedown') after[slug] = { title, takenDownAt: today() };
		else delete after[slug];
		const stub = JSON.stringify(after) !== JSON.stringify(before);

		if (leaving.length) await this.git('rm', '--cached', '-r', '-q', '--', ...leaving);
		if (stub) {
			await writeTakenDown(this.root, after);
			await this.git('add', '--', TAKEN_DOWN_FILE);
		}
		const log: string[] = [];
		const staged = [...leaving, ...(stub ? [TAKEN_DOWN_FILE] : [])];
		if (staged.length) {
			await this.commit(`${how === 'takedown' ? 'Take down' : 'Delete'} post: ${title}`, staged, stub ? before : undefined);
			log.push(`Committed ${staged.length} change(s).`);
		}
		// The local copy becomes an untracked draft: git no longer has it, so it stays private.
		await this.posts.write(slug, { draft: true });
		let item: TrashItem | undefined;
		if (how === 'delete') item = await this.trash.delete(slug, false);
		await this.push(log, false);
		return { ok: true, log, url: `/blog/${slug}/`, item };
	}

	/** Unlist keeps a live post at its URL but out of the lists, RSS and the sitemap; List again undoes it. */
	async setUnlisted(slug: string, unlisted: boolean): Promise<LiveResult> {
		await this.onMain(unlisted ? 'Unlisting' : 'Listing again');
		const { file, data } = await this.live(slug);
		await this.posts.write(slug, { unlisted });
		const rel = this.rel(file);
		await this.git('add', '--', rel);
		const log: string[] = [];
		if ((await this.git('diff', '--cached', '--name-only', '--', rel)).stdout.trim()) {
			await this.git('commit', '-q', '-m', `${unlisted ? 'Unlist' : 'List again'} post: ${data.title || slug}`, '--', rel);
			log.push('Committed 1 file.');
		} else {
			log.push('Nothing new to commit.');
		}
		await this.push(log, false);
		return { ok: true, log, url: `/blog/${slug}/` };
	}

	/** Whether deleting this draft also has to take its taken-down page off the site. */
	async isTakenDown(slug: string) {
		return !!(await readTakenDown(this.root))[slug];
	}

	/**
	 * Deletes an unpublished post to the trash. A taken-down one first has its taken-down page
	 * removed from the site (committed and pushed), so its URL goes away too.
	 */
	async deleteDraft(slug: string, tracked: boolean): Promise<TrashItem & { log?: string[] }> {
		const before = await readTakenDown(this.root);
		if (!before[slug]) return this.trash.delete(slug, tracked);
		await this.onMain('Deleting a taken-down post');
		await this.nothingElseStaged();
		const after = { ...before };
		delete after[slug];
		await writeTakenDown(this.root, after);
		await this.git('add', '--', TAKEN_DOWN_FILE);
		await this.commit(`Remove taken-down page: ${before[slug].title}`, [TAKEN_DOWN_FILE], before);
		const item = await this.trash.delete(slug, tracked);
		const log = ['Removed its taken-down page.'];
		await this.push(log, false);
		return { ...item, log };
	}
}
