// The /write page's trash (ASH-78, decision 0019). Deleting a post moves it and everything that
// belongs to it into .writer/trash/<slug>--<time>/ for 30 days; Restore moves it all back. Old
// items are cleared when the dev server starts and whenever the trash is listed. Delete forever
// and Empty trash clear items sooner (ASH-86).
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { HttpError, type PostData, Posts, assertSlug } from './posts';

export const TRASH_DAYS = 30;
const DAY = 86_400_000;
/** A trash item's folder name: <slug>--<ms when deleted>. */
const ITEM_ID = /^[a-z0-9][a-z0-9-]*--\d+$/;

export interface TrashItem {
	id: string;
	slug: string;
	title: string;
	/** Its status when deleted: Idea, Draft or Ready (and whether it was archived). */
	status: PostData['status'];
	archived: boolean;
	ext: string;
	deletedAt: string;
	/** When it is cleared for good. */
	expiresAt: string;
	/** The post file was in git, so deleting it shows as a change to commit until it is restored. */
	tracked: boolean;
}

/**
 * Everything that belongs to a post, as [where it lives in the project, its name in the trash
 * folder]. Keep this in step with what Assistant.clear(), NotesStore, Sources, the Ctrl+J
 * pending file and History (ASH-80) write.
 */
export function postParts(root: string, slug: string, postFile: string, assetsDir: string): [string, string][] {
	const w = path.join(root, '.writer');
	return [
		[postFile, `post${path.extname(postFile)}`],
		[assetsDir, 'assets'],
		[path.join(w, 'ai', slug), 'ai'],
		[path.join(w, 'ai', `${slug}.json`), 'ai-legacy.json'],
		[path.join(w, 'briefs', `${slug}.md`), 'brief.md'],
		[path.join(w, 'sources', slug), 'sources'],
		[path.join(w, 'sources', `${slug}.json`), 'sources.json'],
		[path.join(w, 'inline', `${slug}.json`), 'inline.json'],
		[path.join(w, 'history', slug), 'history'],
	];
}

/** rename, or copy and remove when the trash is on another filesystem. */
async function move(from: string, to: string) {
	await fs.mkdir(path.dirname(to), { recursive: true });
	try {
		await fs.rename(from, to);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
		await fs.cp(from, to, { recursive: true });
		await fs.rm(from, { recursive: true, force: true });
	}
}

export class Trash {
	readonly dir: string;

	constructor(
		private root: string,
		private posts: Posts,
	) {
		this.dir = path.join(root, '.writer', 'trash');
	}

	private folder(id: string) {
		if (!ITEM_ID.test(id)) throw new HttpError(400, `Invalid trash item: ${id}`);
		return path.join(this.dir, id);
	}

	/**
	 * Moves an unpublished post, its images, chats, brief, sources, kept Ctrl+J suggestion and version history to the
	 * trash. `tracked` says whether git has the post file (the caller knows; this class runs no git).
	 */
	async delete(slug: string, tracked = false): Promise<TrashItem> {
		assertSlug(slug);
		const file = this.posts.file(slug);
		if (!file) throw new HttpError(404, `No post named ${slug}`);
		const { data } = await this.posts.read(slug);
		if (data.status === 'published') throw new HttpError(409, `"${data.title || slug}" is published, so it can't be deleted here.`);
		const deletedAt = new Date();
		const id = `${slug}--${deletedAt.valueOf()}`;
		const folder = this.folder(id);
		await fs.mkdir(folder, { recursive: true });
		const item: TrashItem = {
			id,
			slug,
			title: data.title,
			status: data.status,
			archived: data.archived,
			ext: path.extname(file),
			deletedAt: deletedAt.toISOString(),
			expiresAt: new Date(deletedAt.valueOf() + TRASH_DAYS * DAY).toISOString(),
			tracked,
		};
		await fs.writeFile(path.join(folder, 'meta.json'), JSON.stringify(item, null, '\t'));
		for (const [from, name] of postParts(this.root, slug, file, this.posts.assetsDir(slug))) {
			if (existsSync(from)) await move(from, path.join(folder, name));
		}
		return item;
	}

	/** Items still in the trash, newest first. Clears expired ones first. */
	async list(): Promise<TrashItem[]> {
		await this.purge();
		const ids = await fs.readdir(this.dir).catch(() => [] as string[]);
		const items: TrashItem[] = [];
		for (const id of ids) {
			const meta = await fs.readFile(path.join(this.dir, id, 'meta.json'), 'utf8').catch(() => null);
			if (meta) items.push(JSON.parse(meta));
		}
		return items.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
	}

	/** Puts a deleted post and everything that went with it back. Refuses if its name is taken. */
	async restore(id: string): Promise<TrashItem> {
		const folder = this.folder(id);
		const meta = await fs.readFile(path.join(folder, 'meta.json'), 'utf8').catch(() => null);
		if (!meta) throw new HttpError(404, 'That post is no longer in the trash.');
		const item: TrashItem = JSON.parse(meta);
		if (this.posts.file(item.slug)) {
			throw new HttpError(409, `A post named "${item.slug}" exists again, so this one can't be restored over it. Rename or delete that one first.`);
		}
		const target = path.join(this.root, 'src/content/blog', `${item.slug}${item.ext}`);
		const parts = postParts(this.root, item.slug, target, this.posts.assetsDir(item.slug));
		for (const [to, name] of parts) {
			if (existsSync(path.join(folder, name)) && existsSync(to)) {
				throw new HttpError(409, `Something already exists at ${path.relative(this.root, to)}, and restoring would overwrite it.`);
			}
		}
		for (const [to, name] of parts) {
			const from = path.join(folder, name);
			if (existsSync(from)) await move(from, to);
		}
		await fs.rm(folder, { recursive: true, force: true });
		return item;
	}

	/** Delete forever: removes one item from the trash for good. */
	async forget(id: string): Promise<TrashItem> {
		const folder = this.folder(id);
		const meta = await fs.readFile(path.join(folder, 'meta.json'), 'utf8').catch(() => null);
		if (!meta) throw new HttpError(404, 'That post is no longer in the trash.');
		await fs.rm(folder, { recursive: true, force: true });
		return JSON.parse(meta);
	}

	/** Empty trash: removes every item for good, and keeps the trash folder. Returns how many went. */
	async empty(): Promise<number> {
		const ids = await fs.readdir(this.dir).catch(() => [] as string[]);
		let gone = 0;
		for (const id of ids) {
			if (!ITEM_ID.test(id)) continue; // only items this class made
			await fs.rm(path.join(this.dir, id), { recursive: true, force: true });
			gone++;
		}
		return gone;
	}

	/** Clears items deleted more than TRASH_DAYS ago. Returns how many went. */
	async purge(now = Date.now()): Promise<number> {
		const ids = await fs.readdir(this.dir).catch(() => [] as string[]);
		let gone = 0;
		for (const id of ids) {
			const at = Number(id.split('--').at(-1));
			if (Number.isFinite(at) && now - at > TRASH_DAYS * DAY) {
				await fs.rm(path.join(this.dir, id), { recursive: true, force: true });
				gone++;
			}
		}
		return gone;
	}
}
