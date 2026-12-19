// The brief: short notes about one post that every assistant reads instead of the whole
// conversation (.writer/briefs/<slug>.md), and the profile: facts about the author and his
// setup shared by all posts (.writer/profile.md). Both are plain Markdown he can edit: a
// "## Section" heading per section and a "- " bullet per item. To do items may also be written
// as "- [ ] item"; one ticked as "- [x] item" moves to Done, and one unticked in Done moves back
// (decision 0015).
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const TODO = 'To do';
export const DONE = 'Done';
export const BRIEF_SECTIONS = ['Facts', 'Angle', 'Decisions', 'Open questions', TODO, DONE, 'Sources', 'Rejected'] as const;
/** Sections Claude maintains. The app keeps Done (what he ticked off) and Rejected (what he dismissed). */
export const CLAUDE_BRIEF_SECTIONS = BRIEF_SECTIONS.filter((s) => s !== 'Rejected' && s !== DONE);
export const PROFILE_SECTIONS = ['About him', 'Setup', 'Preferences'] as const;

export type Notes = Map<string, string[]>;

const HINTS: Record<string, string> = {
	Facts: 'What he told you, in his words where possible.',
	Angle: 'Who the post is for, its point, its tone.',
	Decisions: 'Structure and choices agreed.',
	'Open questions': "What's still unknown.",
	[TODO]: 'Work agreed for later: changes to make, visuals to add, things to check. Write [x] when one is done, or remove it.',
	[DONE]: 'To do items ticked off. Write [ ] to move one back to To do; remove it to forget it.',
	Sources: 'Files and pages read, and what each gave.',
	Rejected: 'Suggestions he dismissed, so they are not made again.',
	'About him': 'Who he is and what he works on.',
	Setup: 'His machines, OS and tools.',
	Preferences: 'How he likes to write and work.',
};

export function parseNotes(md: string, sections: readonly string[]): Notes {
	const notes: Notes = new Map(sections.map((s) => [s, []]));
	let current: string | null = null;
	for (const raw of md.split('\n')) {
		const line = raw.trimEnd();
		const heading = line.match(/^#{2,3}\s+(.+?)\s*$/);
		if (heading) {
			const name = heading[1];
			current = sections.find((s) => s.toLowerCase() === name.toLowerCase()) ?? name;
			if (!notes.has(current)) notes.set(current, []);
			continue;
		}
		if (!current || !line.trim() || /^#\s/.test(line) || /^_.*_$/.test(line.trim())) continue;
		let item = line.replace(/^\s*[-*+]\s+/, '').trim();
		let into = current;
		const box = /^\[([ xX])\]\s*/.exec(item);
		if (box) {
			item = item.slice(box[0].length);
			if (box[1] !== ' ' && current === TODO) into = DONE; // ticked off
			if (box[1] === ' ' && current === DONE) into = TODO; // unticked
		}
		if (!item) continue;
		if (!notes.has(into)) notes.set(into, []);
		if (!notes.get(into)!.includes(item)) notes.get(into)!.push(item);
	}
	return notes;
}

/** As Markdown. `forPrompt` leaves out empty sections and the hints. */
export function formatNotes(title: string, notes: Notes, forPrompt = false): string {
	const out: string[] = [`# ${title}`];
	for (const [section, items] of notes) {
		if (forPrompt && !items.length) continue;
		out.push('', `## ${section}`);
		if (!forPrompt && HINTS[section]) out.push(`_${HINTS[section]}_`);
		// In the editable text, To do items get a box he can tick with [x], and Done items a ticked one.
		const box = forPrompt ? '' : section === TODO ? '[ ] ' : section === DONE ? '[x] ' : '';
		for (const item of items) out.push(`- ${box}${item}`);
	}
	return `${out.join('\n')}\n`;
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').replace(/[.。]$/, '').trim();

/** Adds and removes items. Removal matches the item's text, or its start. Returns what changed. */
export function changeNotes(notes: Notes, section: string, add: string[], remove: string[]) {
	const items = notes.get(section) ?? [];
	const removed: string[] = [];
	for (const r of remove) {
		const key = norm(r);
		if (!key) continue;
		const at = items.findIndex((i) => norm(i) === key) >= 0 ? items.findIndex((i) => norm(i) === key) : items.findIndex((i) => norm(i).startsWith(key));
		if (at >= 0) removed.push(...items.splice(at, 1));
	}
	const added: string[] = [];
	for (const a of add) {
		const text = a.replace(/\s+/g, ' ').trim();
		if (text && !items.some((i) => norm(i) === norm(text))) {
			items.push(text);
			added.push(text);
		}
	}
	notes.set(section, items);
	return { added, removed };
}

/**
 * He settled the post's title or description: picked one of Claude's options, or kept his own
 * over them (ASH-85, decision 0021). Records it under Decisions, in place of any earlier choice
 * for the same field, so every tab knows not to offer options again.
 */
export function settleField(notes: Notes, field: 'title' | 'description', value: string, how: 'picked' | 'kept') {
	const label = field === 'title' ? 'Title' : 'Description';
	const items = notes.get('Decisions') ?? [];
	const old = items.filter((i) => i.toLowerCase().startsWith(`${label.toLowerCase()}:`));
	const item = `${label}: "${value.replace(/\s+/g, ' ').trim()}" (${how === 'picked' ? 'he picked it' : 'he kept his own over the options offered'}; settled)`;
	return changeNotes(notes, 'Decisions', [item], old);
}

export class NotesStore {
	constructor(private root: string) {}

	/** One change at a time per file, so a tick in the panel and Claude's update_brief can't overwrite each other. */
	private queues = new Map<string, Promise<unknown>>();
	private serial<T>(file: string, fn: () => Promise<T>): Promise<T> {
		const run = (this.queues.get(file) ?? Promise.resolve()).then(fn);
		const tail = run.catch(() => {});
		this.queues.set(file, tail);
		tail.then(() => this.queues.get(file) === tail && this.queues.delete(file));
		return run;
	}

	/** Written whole and then moved into place, so a reader never sees half a file. */
	private async write(file: string, text: string) {
		await mkdir(path.dirname(file), { recursive: true });
		const tmp = `${file}.${process.pid}.tmp`;
		await writeFile(tmp, text);
		await rename(tmp, file);
	}

	private briefFile(slug: string) {
		return path.join(this.root, '.writer', 'briefs', `${slug}.md`);
	}
	private profileFile() {
		return path.join(this.root, '.writer', 'profile.md');
	}

	async brief(slug: string): Promise<Notes> {
		return parseNotes(await readFile(this.briefFile(slug), 'utf8').catch(() => ''), BRIEF_SECTIONS);
	}
	async profile(): Promise<Notes> {
		return parseNotes(await readFile(this.profileFile(), 'utf8').catch(() => ''), PROFILE_SECTIONS);
	}

	private saveBrief(slug: string, notes: Notes) {
		return this.write(this.briefFile(slug), formatNotes('Brief', notes));
	}
	private saveProfile(notes: Notes) {
		return this.write(this.profileFile(), formatNotes('About the author', notes));
	}

	/** The Markdown as he edits it, with every section shown. */
	async text(which: 'brief' | 'profile', slug?: string) {
		return which === 'brief' ? formatNotes('Brief', await this.brief(slug!)) : formatNotes('About the author', await this.profile());
	}
	setText(which: 'brief' | 'profile', md: string, slug?: string) {
		if (which === 'brief') return this.serial(this.briefFile(slug!), () => this.saveBrief(slug!, parseNotes(md, BRIEF_SECTIONS)));
		return this.serial(this.profileFile(), () => this.saveProfile(parseNotes(md, PROFILE_SECTIONS)));
	}

	async removeBrief(slug: string) {
		await rm(this.briefFile(slug), { force: true });
	}

	/** Changes one section; returns what changed. */
	change(which: 'brief' | 'profile', slug: string, section: string, add: string[], remove: string[]) {
		return this.edit(which, slug, (notes) => changeNotes(notes, section, add, remove));
	}

	/**
	 * Reads, changes and saves in one step, after any change already under way. `fn` changes the
	 * notes in place and returns what changed; nothing is written when nothing was added or removed.
	 */
	edit<T extends { added: string[]; removed: string[] }>(which: 'brief' | 'profile', slug: string, fn: (notes: Notes) => T): Promise<T> {
		const file = which === 'brief' ? this.briefFile(slug) : this.profileFile();
		return this.serial(file, async () => {
			const notes = which === 'brief' ? await this.brief(slug) : await this.profile();
			const changed = fn(notes);
			if (changed.added.length || changed.removed.length) {
				if (which === 'brief') await this.saveBrief(slug, notes);
				else await this.saveProfile(notes);
			}
			return changed;
		});
	}
}
