// Version history for a post (ASH-80, decision 0025). Saving a post keeps a snapshot of the text it
// replaces in .writer/history/<slug>/, at most one every SNAPSHOT_EVERY, so a long editing session
// leaves a version every few minutes rather than one per keystroke pause. Each snapshot is the whole
// post file as it was, named by the time it was last saved: <ms>.md, or <ms>.restore.md for the text
// set aside by a Restore. The newest KEEP_RECENT are kept, plus the newest of every older day.
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseDocument } from 'yaml';
import { HttpError, type Posts, assertSlug, split } from './posts';

export const KEEP_RECENT = 50;
export const SNAPSHOT_EVERY = 5 * 60_000;
const FILE = /^(\d+)(\.restore)?\.md$/;
const ID = /^\d+(\.restore)?$/;

export type VersionKind = 'save' | 'restore';

export interface Version {
	/** The file name without .md: `<ms>` or `<ms>.restore`. */
	id: string;
	/** When this text was saved (ISO). */
	at: string;
	/** `restore`: the text that was there when an older version was restored over it. */
	kind: VersionKind;
	title: string;
	words: number;
}

export interface VersionText {
	title: string;
	description: string;
	body: string;
}

/** The parts of a post file that history keeps track of: its title, description and body. */
export function textOf(source: string): VersionText {
	const { yaml, body } = split(source);
	let fm: Record<string, unknown> = {};
	try {
		fm = (parseDocument(yaml).toJS() ?? {}) as Record<string, unknown>;
	} catch {}
	return { title: String(fm.title ?? ''), description: String(fm.description ?? ''), body };
}

export function sameText(a: VersionText, b: VersionText) {
	return a.title.trim() === b.title.trim() && a.description.trim() === b.description.trim() && a.body.trim() === b.body.trim();
}

export const countWords = (body: string) => body.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

/** The local calendar day of a time, for keeping one version per day. */
const dayOf = (ms: number) => new Date(ms).toLocaleDateString('en-CA');

interface Entry {
	name: string;
	ms: number;
	kind: VersionKind;
}

/**
 * Which snapshots to keep: the newest `keep`, plus the newest of each day. Takes entries newest
 * first and returns the ones to delete.
 */
export function toPrune<T extends { ms: number }>(newestFirst: T[], keep = KEEP_RECENT): T[] {
	const days = new Set<string>();
	return newestFirst.filter((e, i) => {
		const day = dayOf(e.ms);
		const firstOfDay = !days.has(day);
		days.add(day);
		return i >= keep && !firstOfDay;
	});
}

export class History {
	constructor(
		private root: string,
		private posts: Posts,
		private every = SNAPSHOT_EVERY,
		private keep = KEEP_RECENT,
	) {}

	dir(slug: string) {
		return path.join(this.root, '.writer', 'history', assertSlug(slug));
	}

	/** The snapshot files, newest first. */
	private async entries(slug: string): Promise<Entry[]> {
		const names = await fs.readdir(this.dir(slug)).catch(() => [] as string[]);
		return names
			.map((name) => {
				const m = FILE.exec(name);
				return m ? { name, ms: Number(m[1]), kind: (m[2] ? 'restore' : 'save') as VersionKind } : null;
			})
			.filter((e): e is Entry => !!e)
			.sort((a, b) => b.ms - a.ms);
	}

	private async version(slug: string, e: Entry): Promise<Version & VersionText> {
		const text = textOf(await fs.readFile(path.join(this.dir(slug), e.name), 'utf8'));
		return { id: e.name.slice(0, -3), at: new Date(e.ms).toISOString(), kind: e.kind, words: countWords(text.body), ...text };
	}

	/** Every kept version, newest first. */
	async list(slug: string): Promise<Version[]> {
		const out: Version[] = [];
		for (const e of await this.entries(slug)) {
			const { description: _d, body: _b, ...v } = await this.version(slug, e);
			out.push(v);
		}
		return out;
	}

	/** One version with its text. */
	async read(slug: string, id: string): Promise<Version & VersionText> {
		if (!ID.test(id)) throw new HttpError(400, `Invalid version: ${id}`);
		const e = (await this.entries(slug)).find((x) => x.name === `${id}.md`);
		if (!e) throw new HttpError(404, 'That version is no longer kept.');
		return this.version(slug, e);
	}

	/** The post file as it is now, with when it was last saved, before a save changes it. */
	async before(slug: string): Promise<{ source: string; ms: number } | null> {
		const file = this.posts.file(slug);
		if (!file || path.extname(file) !== '.md') return null;
		const [source, stat] = await Promise.all([fs.readFile(file, 'utf8'), fs.stat(file)]);
		return { source, ms: Math.floor(stat.mtimeMs) };
	}

	/**
	 * Called after a save. Keeps the text the save replaced when it differs from the newest
	 * snapshot, and no snapshot was taken in the last `every` ms. Returns the new version, if any.
	 */
	async saved(slug: string, before: { source: string; ms: number } | null, now = Date.now()): Promise<Version | null> {
		if (!before) return null;
		const file = this.posts.file(slug);
		if (!file) return null;
		const old = textOf(before.source);
		if (sameText(old, textOf(await fs.readFile(file, 'utf8')))) return null; // only the front matter changed
		if (!old.body.trim()) return null; // a new, empty post: nothing worth going back to
		if (now - (await this.lastTaken(slug)) < this.every) return null;
		return this.snapshot(slug, before.source, before.ms, 'save');
	}

	/** When a snapshot was last written (its file's own time), or 0. */
	private async lastTaken(slug: string): Promise<number> {
		let last = 0;
		for (const e of await this.entries(slug)) {
			const stat = await fs.stat(path.join(this.dir(slug), e.name)).catch(() => null);
			if (stat) last = Math.max(last, stat.mtimeMs);
		}
		return last;
	}

	/** Writes a snapshot unless the newest one has the same text, then prunes. */
	async snapshot(slug: string, source: string, ms: number, kind: VersionKind): Promise<Version | null> {
		const entries = await this.entries(slug);
		if (entries[0]) {
			const newest = await this.version(slug, entries[0]);
			if (sameText(newest, textOf(source))) return null;
		}
		const taken = new Set(entries.map((e) => e.ms));
		let at = ms;
		while (taken.has(at)) at++;
		const name = `${at}${kind === 'restore' ? '.restore' : ''}.md`;
		await fs.mkdir(this.dir(slug), { recursive: true });
		await fs.writeFile(path.join(this.dir(slug), name), source);
		await this.prune(slug);
		const { description: _d, body: _b, ...v } = await this.version(slug, { name, ms: at, kind });
		return v;
	}

	/** Deletes what's past the cap: all but the newest `keep` and the newest of each day. */
	async prune(slug: string): Promise<number> {
		const gone = toPrune(await this.entries(slug), this.keep);
		for (const e of gone) await fs.rm(path.join(this.dir(slug), e.name), { force: true });
		return gone.length;
	}

	/**
	 * Brings a version's title, description and body back. The text there now is kept first, as a
	 * `restore` snapshot, so the restore can be undone the same way. Status and dates stay as they are.
	 */
	async restore(slug: string, id: string): Promise<{ restored: Version; kept: Version | null }> {
		const file = this.posts.file(slug);
		if (!file) throw new HttpError(404, `No post named ${slug}`);
		if (path.extname(file) !== '.md') throw new HttpError(409, 'MDX posts are edited outside /write, so they have no history here.');
		const version = await this.read(slug, id);
		const now = await this.before(slug);
		if (!now) throw new HttpError(404, `No post named ${slug}`);
		if (sameText(version, textOf(now.source))) throw new HttpError(409, 'That version is the same as the text now.');
		const kept = await this.snapshot(slug, now.source, now.ms, 'restore');
		await this.posts.write(slug, { title: version.title, description: version.description }, version.body);
		const { description: _d, body: _b, ...restored } = version;
		return { restored, kept };
	}
}
