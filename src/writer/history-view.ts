// The History view (ASH-80, decision 0025): the versions autosave kept of this post, listed by
// time, one shown next to the text now with what changed marked, and Restore, which brings it back.
// The server keeps the text there now as a version first, so a restore can be undone the same way.
import { type Row, compare } from './line-diff';

interface Version {
	id: string;
	at: string;
	kind: 'save' | 'cut' | 'restore' | 'publish';
	title: string;
	words: number;
}

interface Text {
	title: string;
	description: string;
	body: string;
}

interface Host {
	slug(): string | null;
	/** The post as the editor has it now. */
	text(): Text;
	/** Saves anything not saved yet. */
	flush(): Promise<void>;
	/** Loads the post's saved text into the editor again (after a restore). */
	reload(): Promise<void>;
	toast(message: string, error?: boolean): void;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

/** What a kind of version is called in the list and the column head. */
const KIND_TAG: Record<Version['kind'], string> = {
	save: '',
	cut: 'Before a cut',
	restore: 'Before a restore',
	publish: 'Published',
};
const KIND_TITLE: Record<Version['kind'], string> = {
	save: '',
	cut: 'The text just before a save that removed a lot of it',
	restore: 'The text that was there when you restored an older version',
	publish: 'The text that went live. Published versions are always kept.',
};

/** Minutes that more than one listed version falls in: those show seconds, so they can be told apart. */
let sharedMinutes = new Set<string>();
const minuteOf = (d: Date) => d.toISOString().slice(0, 16);
const time = (d: Date) =>
	d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', ...(sharedMinutes.has(minuteOf(d)) ? { second: '2-digit' } : {}) });

function dayLabel(d: Date) {
	const day = (x: Date) => x.toLocaleDateString('en-CA');
	const today = new Date();
	const yesterday = new Date(today.valueOf() - 86_400_000);
	if (day(d) === day(today)) return 'Today';
	if (day(d) === day(yesterday)) return 'Yesterday';
	return d.toLocaleDateString(undefined, {
		weekday: 'short',
		month: 'short',
		day: 'numeric',
		...(d.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }),
	});
}

/** "Today, 14:05", for the toast and the column head. */
export const versionLabel = (v: Version) => `${dayLabel(new Date(v.at))}, ${time(new Date(v.at))}`;

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

export function createHistoryView(host: Host) {
	const dialog = $<HTMLDialogElement>('history-dialog');
	const list = $<HTMLUListElement>('history-list');
	const oldHead = $('history-old-label');
	const oldText = $('history-old-text');
	const newText = $('history-new-text');
	const summary = $('history-summary');
	const restoreBtn = $<HTMLButtonElement>('history-restore');
	let versions: Version[] = [];
	let selected: Version | null = null;
	let slug: string | null = null;
	/** Ignores a version that arrives after another one was picked. */
	let shown = 0;

	function renderRows(el: HTMLElement, rows: Row[]) {
		el.replaceChildren(
			...rows.map((r) => {
				const div = document.createElement('div');
				const hashes = /^#{1,6}\s+/.exec(r.text)?.[0] ?? '';
				div.className = `row ${r.kind}${r.text.trim() ? '' : ' blank'}${hashes ? ' heading' : ''}`;
				if (r.parts) {
					// A heading shows as a heading, without its Markdown #s.
					const parts = r.parts.map((p) => ({ ...p }));
					let strip = hashes.length;
					for (const p of parts) {
						const n = Math.min(strip, p.text.length);
						p.text = p.text.slice(n);
						strip -= n;
						if (!strip) break;
					}
					for (const p of parts.filter((x) => x.text)) {
						if (p.changed) {
							const mark = document.createElement('mark');
							mark.textContent = p.text;
							div.append(mark);
						} else div.append(p.text);
					}
				} else div.textContent = r.text.slice(hashes.length) || ' ';
				return div;
			}),
		);
	}

	/** A column's title and description, marked when they differ from the other side's. */
	function head(el: HTMLElement, t: Text, other: Text | null) {
		const h = document.createElement('div');
		h.className = 'doc-title';
		h.textContent = t.title || 'Untitled';
		const p = document.createElement('div');
		p.className = 'doc-desc';
		p.textContent = t.description || 'No description';
		if (!t.description) p.classList.add('none');
		if (other && other.title.trim() !== t.title.trim()) h.classList.add('differs');
		if (other && other.description.trim() !== t.description.trim()) p.classList.add('differs');
		el.prepend(h, p);
	}

	/** Scrolls a column so its first change is in view, without moving the dialog. */
	function toFirstChange(el: HTMLElement) {
		const first = el.querySelector<HTMLElement>('.row.del, .row.ins, .row.chg, .differs');
		const scroller = el.closest<HTMLElement>('.history-text')!;
		scroller.scrollTop = first ? Math.max(0, first.offsetTop - scroller.clientHeight / 3) : 0;
	}

	function renderList() {
		if (!versions.length) {
			const li = document.createElement('li');
			li.className = 'none';
			li.textContent = 'No earlier versions yet. While you edit, one is kept every few minutes.';
			list.replaceChildren(li);
			return;
		}
		const items: HTMLElement[] = [];
		let lastDay = '';
		for (const v of versions) {
			const d = new Date(v.at);
			const day = dayLabel(d);
			if (day !== lastDay) {
				const h = document.createElement('li');
				h.className = 'day';
				h.setAttribute('role', 'presentation');
				h.textContent = day;
				items.push(h);
				lastDay = day;
			}
			const li = document.createElement('li');
			li.setAttribute('role', 'presentation');
			const b = document.createElement('button');
			b.type = 'button';
			b.setAttribute('role', 'option');
			b.dataset.id = v.id;
			b.setAttribute('aria-selected', String(v === selected));
			b.tabIndex = v === selected ? 0 : -1;
			const t = document.createElement('span');
			t.className = 'time';
			t.textContent = time(d);
			const small = document.createElement('small');
			small.textContent = plural(v.words, 'word');
			// The day headings are hidden in a narrow window, where the list is one row.
			const dayInline = document.createElement('span');
			dayInline.className = 'day-inline';
			dayInline.textContent = `${day}, `;
			t.prepend(dayInline);
			b.title = versionLabel(v);
			b.append(t, small);
			if (KIND_TAG[v.kind]) {
				const tag = document.createElement('span');
				tag.className = `tag ${v.kind}`;
				tag.textContent = KIND_TAG[v.kind];
				tag.title = KIND_TITLE[v.kind];
				b.append(tag);
			}
			b.addEventListener('click', () => select(v));
			li.append(b);
			items.push(li);
		}
		list.replaceChildren(...items);
	}

	async function select(v: Version | null, focus = false) {
		selected = v;
		renderList();
		if (focus) list.querySelector<HTMLButtonElement>('button[aria-selected="true"]')?.focus();
		const now = host.text();
		const ticket = ++shown;
		if (!v || !slug) {
			oldHead.textContent = 'Earlier version';
			const none = document.createElement('p');
			none.className = 'placeholder';
			none.textContent = 'Nothing to compare yet. Once a version is kept, it shows here next to the text now.';
			oldText.replaceChildren(none);
			const rows = compare(now.body, now.body);
			renderRows(newText, rows.new);
			head(newText, now, null);
			summary.textContent = '';
			restoreBtn.disabled = true;
			return;
		}
		oldHead.textContent = KIND_TAG[v.kind] ? `${versionLabel(v)}, ${KIND_TAG[v.kind].toLowerCase()}` : versionLabel(v);
		restoreBtn.disabled = true;
		let then: Text;
		try {
			const res = await fetch(`/__writer/history/version?slug=${encodeURIComponent(slug)}&id=${encodeURIComponent(v.id)}`);
			const body = await res.json();
			if (!res.ok) throw new Error(body.error ?? res.statusText);
			then = body;
		} catch (err) {
			if (ticket === shown) host.toast((err as Error).message, true);
			return;
		}
		if (ticket !== shown) return;
		const c = compare(then.body.trim(), now.body.trim());
		renderRows(oldText, c.old);
		renderRows(newText, c.new);
		head(oldText, then, now);
		head(newText, now, then);
		const fields = [then.title.trim() !== now.title.trim() && 'title', then.description.trim() !== now.description.trim() && 'description'].filter(Boolean);
		const same = !c.changes && !fields.length;
		summary.textContent = same
			? 'Same as now'
			: [c.changes ? plural(c.changes, 'change') + ' in the text' : '', fields.length ? `${fields.join(' and ')} changed` : '']
					.filter(Boolean)
					.join(', ');
		restoreBtn.disabled = same;
		toFirstChange(oldText);
		toFirstChange(newText);
	}

	async function open() {
		slug = host.slug();
		if (!slug) return;
		versions = [];
		selected = null;
		list.replaceChildren();
		oldText.replaceChildren();
		newText.replaceChildren();
		summary.textContent = '';
		restoreBtn.disabled = true;
		dialog.showModal();
		await host.flush();
		try {
			const res = await fetch(`/__writer/history?slug=${encodeURIComponent(slug)}`);
			const body = await res.json();
			if (!res.ok) throw new Error(body.error ?? res.statusText);
			versions = body.versions;
			const minutes = versions.map((v) => minuteOf(new Date(v.at)));
			sharedMinutes = new Set(minutes.filter((m, i) => minutes.indexOf(m) !== i));
		} catch (err) {
			host.toast((err as Error).message, true);
		}
		await select(versions[0] ?? null);
		list.querySelector<HTMLButtonElement>('button[aria-selected="true"]')?.focus();
	}

	async function restore() {
		const v = selected;
		const s = slug;
		if (!v || !s || s !== host.slug()) return;
		restoreBtn.disabled = true;
		try {
			await host.flush();
			const res = await fetch(`/__writer/history/restore?slug=${encodeURIComponent(s)}&id=${encodeURIComponent(v.id)}`, { method: 'POST' });
			const body = await res.json();
			if (!res.ok) throw new Error(body.error ?? res.statusText);
			dialog.close();
			await host.reload();
			host.toast(`Restored the version from ${versionLabel(v)}. The text you had is kept in History.`);
		} catch (err) {
			restoreBtn.disabled = false;
			host.toast((err as Error).message, true);
		}
	}

	list.addEventListener('keydown', (e) => {
		if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
		e.preventDefault();
		const i = selected ? versions.indexOf(selected) : -1;
		const next = e.key === 'Home' ? 0 : e.key === 'End' ? versions.length - 1 : i + (e.key === 'ArrowDown' ? 1 : -1);
		if (versions[next]) select(versions[next], true);
	});
	restoreBtn.addEventListener('click', restore);
	$('history-close').addEventListener('click', () => dialog.close());
	$('history-open').addEventListener('click', open);

	return { open };
}
