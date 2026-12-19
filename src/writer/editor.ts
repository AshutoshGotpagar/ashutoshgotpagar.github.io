// Client side of the /write page: post lists grouped by status, new-post flow,
// WYSIWYG editor (Milkdown Crepe, saves Markdown), autosave, live preview, publish,
// and the Claude assistant (./assistant.ts).
import { Crepe } from '@milkdown/crepe';
import { editorViewCtx, serializerCtx } from '@milkdown/kit/core';
import { diffPluginKey, startDiffReviewCmd } from '@milkdown/kit/plugin/diff';
import { streamingPluginKey } from '@milkdown/kit/plugin/streaming';
import type { Node } from '@milkdown/kit/prose/model';
import { Plugin } from '@milkdown/kit/prose/state';
import { $prose, callCommand } from '@milkdown/kit/utils';
import '@milkdown/crepe/theme/common/style.css';
import '@milkdown/crepe/theme/frame.css';
import { CHOOSABLE, type ChoosableStatus, type PostStatus, STATUSES, STATUS_GROUP, STATUS_LABEL } from '../lib/status';
import { createAssistant } from './assistant';
import { createHistoryView } from './history-view';
import { layout } from './layout';
import { confirmDialog } from './ui';

interface PostData {
	title: string;
	description: string;
	pubDate: string;
	plannedDate: string;
	draft: boolean;
	status: PostStatus;
	archived: boolean;
	/** Live but left out of lists, RSS and the sitemap (ASH-79). */
	unlisted: boolean;
	/** Taken down: its URL shows a taken-down page until it's published again or deleted. */
	takenDown: boolean;
}
interface PostSummary extends PostData {
	slug: string;
	ext: string;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const listsEl = $('lists');
const searchIn = $<HTMLInputElement>('post-search');
const chipsEl = $('status-chips');
const empty = $('empty');
const wrap = $('editor-wrap');
const editorRoot = $('editor');
const mdxNote = $('mdx-note');
const titleIn = $<HTMLTextAreaElement>('title');
const descIn = $<HTMLTextAreaElement>('description');

// Title and description are textareas so long text wraps, but each stays one line of text:
// Enter moves on (title → description → post), pasted line breaks become spaces, and the
// height follows the text.
function fitField(el: HTMLTextAreaElement) {
	el.style.height = 'auto';
	el.style.height = `${el.scrollHeight}px`;
}
const fitFields = () => [titleIn, descIn].forEach(fitField);
for (const el of [titleIn, descIn]) {
	el.addEventListener('input', () => {
		if (/[\r\n]/.test(el.value)) {
			const at = el.selectionStart;
			el.value = el.value.replace(/\r?\n/g, ' ');
			el.setSelectionRange(at, at);
		}
		fitField(el);
	});
	el.addEventListener('keydown', (e) => {
		if (e.key !== 'Enter' || e.isComposing) return;
		e.preventDefault();
		if (el === titleIn) descIn.focus();
		else document.querySelector<HTMLElement>('#editor .ProseMirror')?.focus();
	});
}
// Show focus rings on the title and description only when moving around by keyboard.
addEventListener('keydown', (e) => e.key === 'Tab' && document.body.classList.add('keyboard-nav'), true);
addEventListener('pointerdown', () => document.body.classList.remove('keyboard-nav'), true);

// Refit when the column's width changes (window resize, panels opening), not on our own height changes.
let fieldsWidth = 0;
new ResizeObserver(([entry]) => {
	const width = Math.round(entry.contentRect.width);
	if (width === fieldsWidth) return;
	fieldsWidth = width;
	requestAnimationFrame(fitFields);
}).observe(titleIn.parentElement!);
const plannedIn = $<HTMLInputElement>('plannedDate');
const pubIn = $<HTMLInputElement>('pubDate');
const plannedField = $('planned-field');
const pubField = $('pub-field');
const stateBadge = $<HTMLButtonElement>('state-badge');
const statusMenu = $('status-menu');
const statusEl = $('status');
const openLink = $<HTMLAnchorElement>('open-post');
const publishBtn = $<HTMLButtonElement>('publish');
const preview = $<HTMLIFrameElement>('preview');
const dialog = $<HTMLDialogElement>('new-dialog');
const ideaDialog = $<HTMLDialogElement>('idea-dialog');
const ideaForm = $<HTMLFormElement>('idea-form');
const ideaBar = $('idea-bar');
const archivedBar = $('archived-bar');
const trashDialog = $<HTMLDialogElement>('trash-dialog');
const trashList = $<HTMLUListElement>('trash-list');
const unpublishDialog = $<HTMLDialogElement>('unpublish-dialog');
const unpublishForm = $<HTMLFormElement>('unpublish-form');
const newForm = $<HTMLFormElement>('new-form');
const toastEl = $('toast');

const LIVE_URL = 'https://ashutoshgotpagar.github.io';

let posts: PostSummary[] = [];
let current: PostSummary | null = null;
let crepe: Crepe | null = null;
let baseline = '';
let saveTimer: number | undefined;
let pending: Promise<void> = Promise.resolve();

// ---------- helpers ----------

async function api<T = any>(path: string, init?: RequestInit): Promise<T> {
	const res = await fetch(`/__writer${path}`, init);
	const body = await res.json().catch(() => ({}));
	if (!res.ok) throw new Error(body.error ?? `${res.status} ${res.statusText}`);
	return body as T;
}

let toastTimer: number | undefined;
function toast(message: string, isError = false) {
	toastEl.textContent = message;
	toastEl.classList.toggle('error', isError);
	toastEl.hidden = false;
	clearTimeout(toastTimer);
	toastTimer = window.setTimeout(() => (toastEl.hidden = true), isError ? 9000 : 5000);
}

function setStatus(text: string, isError = false) {
	statusEl.textContent = text;
	statusEl.classList.toggle('error', isError);
}

function todayStr() {
	return new Date().toLocaleDateString('en-CA');
}

function daysUntil(date: string) {
	const ms = new Date(`${date}T00:00:00`).valueOf() - new Date(`${todayStr()}T00:00:00`).valueOf();
	return Math.round(ms / 86_400_000);
}

function prettyDate(date: string) {
	return new Date(`${date}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

// ---------- lists ----------

async function loadPosts() {
	posts = await api<PostSummary[]>('/posts');
	renderLists();
	refreshTrashCount();
}

// The list shows posts grouped by status (decision 0018). Drafts and Ready sort by target date,
// Published newest first. Search matches the title (and the slug); a chip shows one status.
// Archived posts (decision 0019) leave their status group for a collapsed Archived group.
type Filter = PostStatus | 'archived' | 'all';
type Groups = Record<PostStatus | 'archived', PostSummary[]>;
let filter: Filter = 'all';
let archivedOpen = false;

const EMPTY: Record<PostStatus, string> = {
	idea: 'No ideas yet.',
	draft: 'No drafts. Start one with + New post.',
	ready: 'Nothing ready to publish.',
	published: 'Nothing published yet.',
};

const byTarget = (a: PostSummary, b: PostSummary) =>
	(a.plannedDate || '9999').localeCompare(b.plannedDate || '9999') || a.title.localeCompare(b.title);

function grouped(): Groups {
	const groups = Object.fromEntries([...STATUSES, 'archived'].map((s) => [s, [] as PostSummary[]])) as Groups;
	for (const p of posts) groups[p.archived ? 'archived' : (p.status ?? (p.draft ? 'draft' : 'published'))].push(p);
	groups.archived.sort((a, b) => a.title.localeCompare(b.title));
	groups.idea.sort((a, b) => b.pubDate.localeCompare(a.pubDate) || a.title.localeCompare(b.title));
	groups.draft.sort(byTarget);
	groups.ready.sort(byTarget);
	groups.published.sort((a, b) => b.pubDate.localeCompare(a.pubDate));
	return groups;
}

function matches(p: PostSummary, query: string) {
	return !query || `${p.title}\n${p.slug}`.toLowerCase().includes(query);
}

function renderChips(groups: Groups) {
	const chip = (value: Filter, label: string) => {
		const b = document.createElement('button');
		b.type = 'button';
		b.dataset.filter = value;
		b.textContent = label;
		b.setAttribute('aria-pressed', String(filter === value));
		b.addEventListener('click', () => {
			filter = filter === value ? 'all' : value;
			renderLists();
		});
		return b;
	};
	chipsEl.replaceChildren(
		chip('all', 'All'),
		...STATUSES.filter((s) => groups[s].length || filter === s).map((s) => chip(s, `${STATUS_GROUP[s]} ${groups[s].length}`)),
		...(groups.archived.length || filter === 'archived' ? [chip('archived', `Archived ${groups.archived.length}`)] : []),
	);
}

function renderLists() {
	const groups = grouped();
	const query = searchIn.value.trim().toLowerCase();

	// Up next: what is closest to going out, ready posts first. Ideas aren't started yet.
	const upNext = [...groups.ready, ...groups.draft].filter((p) => p.ext !== '.mdx').slice(0, 4);
	$('up-next').replaceChildren(...upNext.map(item));
	$('up-next-wrap').hidden = upNext.length === 0;

	renderChips(groups);
	const sections: HTMLElement[] = [];
	for (const status of STATUSES) {
		if (filter !== 'all' && filter !== status) continue;
		const all = groups[status];
		const shown = all.filter((p) => matches(p, query));
		// Without a search, Drafts and Published always show (with a hint when empty), and Ideas and
		// Ready only once they have posts. With a search, only groups with matches show.
		const keep = query ? shown.length > 0 : all.length > 0 || filter === status || status === 'draft' || status === 'published';
		if (!keep) continue;
		const section = document.createElement('section');
		section.dataset.status = status;
		const h3 = document.createElement('h3');
		const count = document.createElement('span');
		count.className = 'count';
		count.textContent = query ? `(${shown.length} of ${all.length})` : `(${all.length})`;
		h3.append(`${STATUS_GROUP[status]} `, count);
		const ul = document.createElement('ul');
		ul.replaceChildren(...(shown.length ? shown.map(item) : [none(EMPTY[status])]));
		section.append(h3, ul);
		sections.push(section);
	}
	// Archived: collapsed unless its chip is on or a search finds something in it.
	const archived = groups.archived.filter((p) => matches(p, query));
	if ((filter === 'all' || filter === 'archived') && (query ? archived.length : groups.archived.length || filter === 'archived')) {
		const section = document.createElement('section');
		section.dataset.status = 'archived';
		const details = document.createElement('details');
		details.open = archivedOpen || filter === 'archived' || !!query;
		details.addEventListener('toggle', () => {
			if (!query && filter === 'all') archivedOpen = details.open;
		});
		const summary = document.createElement('summary');
		const h3 = document.createElement('h3');
		const count = document.createElement('span');
		count.className = 'count';
		count.textContent = query ? `(${archived.length} of ${groups.archived.length})` : `(${groups.archived.length})`;
		h3.append('Archived ', count);
		summary.append(h3);
		const ul = document.createElement('ul');
		ul.replaceChildren(...(archived.length ? archived.map(item) : [none('Nothing archived.')]));
		details.append(summary, ul);
		section.append(details);
		sections.push(section);
	}
	if (!sections.length) sections.push(none(query ? `No posts match “${searchIn.value.trim()}”.` : 'No posts.'));
	listsEl.replaceChildren(...sections);
}

searchIn.addEventListener('input', renderLists);
searchIn.addEventListener('keydown', (e) => {
	if (e.key === 'Escape' && searchIn.value) {
		e.stopPropagation();
		searchIn.value = '';
		renderLists();
	}
});

function none(text: string) {
	const li = document.createElement('li');
	li.className = 'none';
	li.textContent = text;
	return li;
}

function item(p: PostSummary) {
	const li = document.createElement('li');
	const a = document.createElement('a');
	a.href = `/write?post=${p.slug}`;
	a.className = p.slug === current?.slug ? 'active' : '';
	a.textContent = p.title || p.slug;

	const small = document.createElement('small');
	if (p.status === 'idea') {
		small.textContent = p.description || 'Idea';
	} else if (p.draft) {
		if (p.plannedDate) {
			const d = daysUntil(p.plannedDate);
			small.textContent =
				d < 0
					? `Overdue by ${-d} day${d === -1 ? '' : 's'} · ${prettyDate(p.plannedDate)}`
					: d === 0
						? 'Due today'
						: `Due in ${d} day${d === 1 ? '' : 's'} · ${prettyDate(p.plannedDate)}`;
			if (d < 0) small.className = 'overdue';
			else if (d <= 3) small.className = 'soon';
		} else {
			small.textContent = 'No target date';
		}
	} else {
		small.textContent = `Published ${prettyDate(p.pubDate)}${p.unlisted ? ' · Unlisted' : ''}`;
	}
	if (p.draft && p.takenDown) small.textContent += ' · Taken down';
	if (p.ext === '.mdx') small.textContent += ' · MDX';
	a.append(small);

	a.addEventListener('click', (e) => {
		e.preventDefault();
		openPost(p.slug);
	});
	li.append(a);
	return li;
}

// ---------- Claude ----------

const assistant = createAssistant({
	slug: () => current?.slug ?? null,
	crepe: () => crepe,
	post: () => ({
		title: titleIn.value,
		description: descIn.value,
		body: crepe ? cleanMarkdown(crepe.getMarkdown()) : '',
	}),
	saved: () => {
		scheduleSave();
		saveNow();
	},
	setField: (field, value) => {
		const el = field === 'title' ? titleIn : descIn;
		el.value = value;
		el.dispatchEvent(new Event('input'));
	},
	toast,
});

// ---------- history (ASH-80, decision 0025) ----------

createHistoryView({
	slug: () => current?.slug ?? null,
	text: () => ({ title: titleIn.value, description: descIn.value, body: cleanMarkdown(docMarkdown() ?? '') }),
	async flush() {
		const raw = docMarkdown();
		if (saveTimer !== undefined || (raw !== undefined && raw !== baseline)) scheduleSave();
		await saveNow();
	},
	reload: reloadText,
	toast,
});

/** Shows the post's saved title, description and body again, as after a restore. */
async function reloadText() {
	const post = current;
	if (!post) return;
	const { data, body } = await api<{ data: PostData; body: string }>(`/post?slug=${post.slug}`);
	if (current !== post) return;
	titleIn.value = data.title;
	descIn.value = data.description;
	fitFields();
	Object.assign(post, { title: data.title, description: data.description });
	const summary = posts.find((p) => p.slug === post.slug);
	if (summary) Object.assign(summary, { title: data.title, description: data.description });
	await mountEditor(body);
	await restoreReview(post.slug);
	renderLists();
	document.title = `${data.title || post.slug} · Write`;
	setStatus('Restored');
	assistant.docChanged();
}

// ---------- editor ----------

async function uploadImage(file: File): Promise<string> {
	if (!current) throw new Error('No post open');
	const name = file.name && file.name !== 'image.png' ? file.name : `pasted.${file.type.split('/')[1] || 'png'}`;
	setStatus('Uploading image…');
	try {
		const { src } = await api<{ src: string }>(`/image?slug=${current.slug}&name=${encodeURIComponent(name)}`, {
			method: 'POST',
			body: file,
		});
		setStatus('Image added');
		return src;
	} catch (err) {
		setStatus('Image upload failed', true);
		toast((err as Error).message, true);
		throw err;
	}
}

/** Images are stored relative to the post file; show them through the writer API. */
function proxyImage(src: string) {
	return src.startsWith('../../assets/') ? `/__writer/image?src=${encodeURIComponent(src)}` : src;
}

async function mountEditor(markdown: string) {
	if (crepe) await crepe.destroy();
	editorRoot.replaceChildren();
	crepe = new Crepe({
		root: editorRoot,
		defaultValue: markdown,
		features: {
			[Crepe.Feature.TopBar]: true,
			[Crepe.Feature.Latex]: false,
			[Crepe.Feature.AI]: true,
		},
		featureConfigs: {
			[Crepe.Feature.Placeholder]: {
				text: 'Start writing… Type / for headings, lists, code and images. Paste images straight in.',
				mode: 'doc',
			},
			[Crepe.Feature.AI]: assistant.inlineConfig,
			[Crepe.Feature.Toolbar]: { aiLabel: 'Ask Claude (Ctrl+J)' },
			[Crepe.Feature.ImageBlock]: {
				onUpload: uploadImage,
				blockOnUpload: uploadImage,
				inlineOnUpload: uploadImage,
				proxyDomURL: proxyImage,
			},
		},
	});
	crepe.on((listener) => {
		listener.markdownUpdated(() => {
			if (docMarkdown() !== baseline) scheduleSave();
			assistant.docChanged();
		});
	});
	crepe.editor.use(reviewWatch);
	await crepe.create();
	baseline = crepe.getMarkdown();
}

const serialize = (doc: Node) => crepe!.editor.action((ctx) => ctx.get(serializerCtx)(doc));

/**
 * The post as it should be saved. While a Ctrl+J reply streams in, its half-written text sits in
 * the document; the post is the document from before it started.
 */
function docMarkdown(): string | undefined {
	if (!crepe) return undefined;
	const view = crepe.editor.action((ctx) => ctx.get(editorViewCtx));
	const streaming = streamingPluginKey.getState(view.state);
	return streaming?.active ? serialize(streaming.originalDoc) : crepe.getMarkdown();
}

// ---------- Ctrl+J suggestions waiting for Accept or Reject ----------
// The editor keeps a suggestion only in memory, beside the unchanged post. It is saved to
// .writer/inline/<slug>.json as it changes and shown again when the post is opened.

type PendingReview = { base: string; suggested: string; rejected: { fromB: number; toB: number }[]; instruction: string };
let reviewTimer: number | undefined;
let reviewSaved = false;

function pendingReview(): PendingReview | null {
	if (!crepe) return null;
	return crepe.editor.action((ctx) => {
		const view = ctx.get(editorViewCtx);
		const diff = diffPluginKey.getState(view.state);
		if (!diff?.active) return null;
		const session = ctx.get('aiSession' as never) as { lastInstruction?: string } | undefined;
		return {
			base: serialize(view.state.doc),
			suggested: serialize(diff.newDoc),
			rejected: diff.rejectedRanges,
			instruction: session?.lastInstruction ?? '',
		};
	});
}

function reviewBody(): string | null {
	const p = pendingReview();
	if (!p && !reviewSaved) return null; // nothing to save, nothing to clear
	return JSON.stringify(p);
}

function saveReview() {
	clearTimeout(reviewTimer);
	reviewTimer = undefined;
	const slug = current?.slug;
	const body = reviewBody();
	if (!slug || body === null) return;
	reviewSaved = body !== 'null';
	api(`/ai/pending?slug=${slug}`, { method: 'PUT', body }).catch((err) => toast(`Couldn't keep the Ctrl+J suggestion: ${(err as Error).message}`, true));
}

/** Watches the review: saves the suggestion as it changes, and the post the moment a review ends. */
const reviewWatch = $prose(
	() =>
		new Plugin({
			view: () => ({
				update(view, prev) {
					const now = diffPluginKey.getState(view.state);
					const before = diffPluginKey.getState(prev);
					if (now === before) return;
					clearTimeout(reviewTimer);
					reviewTimer = window.setTimeout(saveReview, 300);
					// Accepted or rejected: save the post now rather than after the typing pause.
					if (before?.active && !now?.active) window.setTimeout(() => (scheduleSave(), saveNow()), 0);
				},
			}),
		}),
);

/** Shows a suggestion kept from before a reload, if the post hasn't changed since. */
async function restoreReview(slug: string) {
	reviewSaved = false;
	const saved = await api<PendingReview | null>(`/ai/pending?slug=${slug}`).catch(() => null);
	if (!saved || !crepe || current?.slug !== slug) return;
	reviewSaved = true;
	if (cleanMarkdown(saved.base) !== cleanMarkdown(crepe.getMarkdown())) {
		saveReview(); // no review is open, so this clears it
		toast('A Ctrl+J suggestion from before the reload no longer matches the post, so it was dropped.', true);
		return;
	}
	crepe.editor.action((ctx) => {
		// Crepe shows Accept all / Reject all only for reviews it thinks Claude started. Retry stays
		// off: it would need the passage the request was for, which a reload doesn't keep.
		const session = ctx.get('aiSession' as never) as Record<string, unknown>;
		ctx.set('aiSession' as never, { ...session, diffOwnedByAI: true, lastInstruction: '' } as never);
		callCommand(startDiffReviewCmd.key, saved.suggested)(ctx);
		const view = ctx.get(editorViewCtx);
		for (const r of saved.rejected) view.dispatch(view.state.tr.setMeta(diffPluginKey, { type: 'reject', ...r }));
	});
	toast('Your Ctrl+J suggestion is back. Accept or reject it in the post.');
}

async function unmountEditor() {
	if (crepe) await crepe.destroy();
	crepe = null;
	editorRoot.replaceChildren();
}

// ---------- open / save ----------

const STATUS_HINT: Record<ChoosableStatus, string> = {
	idea: 'Not started: a title and a few notes',
	draft: 'Being written',
	ready: 'Done, waiting to be published',
};

function showState(p: PostSummary) {
	const status = p.status ?? (p.draft ? 'draft' : 'published');
	const live = status === 'published';
	stateBadge.textContent = live ? (p.unlisted ? 'Unlisted' : 'Live') : p.archived ? 'Archived' : STATUS_LABEL[status];
	stateBadge.className = `state ${live ? (p.unlisted ? 'unlisted' : 'live') : p.archived ? 'archived' : status}`;
	stateBadge.dataset.status = status;
	stateBadge.dataset.archived = String(p.archived);
	stateBadge.dataset.unlisted = String(!!p.unlisted);
	ideaBar.hidden = status !== 'idea' || p.archived;
	archivedBar.hidden = !p.archived;
	stateBadge.title = live
		? p.unlisted
			? 'Live at its URL, but not in the lists, RSS or the sitemap. List it again or unpublish it.'
			: 'Published. Take it down, unlist it or delete it.'
		: p.takenDown
			? 'Taken down: its URL shows a taken-down page until you publish it again. Change the status'
			: 'Change the status';
	closeStatusMenu();
	plannedField.hidden = !p.draft;
	pubField.hidden = p.draft;
	publishBtn.textContent = p.draft ? 'Publish' : 'Push changes';
	publishBtn.title = p.draft
		? 'Publish today: commit this post and its images and push it live'
		: 'Commit the latest version of this post and push it live';
	openLink.href = p.draft ? `/blog/${p.slug}/` : `${LIVE_URL}/blog/${p.slug}/`;
	openLink.title = p.draft ? 'Open the draft post page in a new tab' : 'Open the live post in a new tab';
}

function closeStatusMenu(focusBadge = false) {
	if (statusMenu.hidden) return;
	statusMenu.hidden = true;
	stateBadge.setAttribute('aria-expanded', 'false');
	if (focusBadge) stateBadge.focus();
}

function openStatusMenu() {
	if (!current) return;
	const now = current.status;
	const action = (id: string, label: string, hint: string, run: () => void, danger = false) => {
		const b = document.createElement('button');
		b.type = 'button';
		b.setAttribute('role', 'menuitem');
		b.dataset.action = id;
		if (danger) b.className = 'danger-text';
		const small = document.createElement('small');
		small.textContent = hint;
		b.append(label, small);
		b.addEventListener('click', () => {
			closeStatusMenu(true);
			run();
		});
		return b;
	};
	const show = (...items: HTMLElement[]) => {
		statusMenu.replaceChildren(...items);
		statusMenu.hidden = false;
		stateBadge.setAttribute('aria-expanded', 'true');
		statusMenu.querySelector<HTMLButtonElement>('button')?.focus();
	};
	if (!current.draft) {
		// A live post (ASH-79): list it again if it's unlisted, or unpublish it.
		show(
			...(current.unlisted ? [action('relist', 'List again', 'Back in the blog list, RSS and the sitemap', () => relist()), document.createElement('hr')] : []),
			action('unpublish', 'Unpublish…', current.unlisted ? 'Take it down or delete it' : 'Take it down, unlist it or delete it', () => unpublish(), true),
		);
		return;
	}
	const del = action('delete', 'Delete…', current.takenDown ? 'Moves it to Trash and removes its taken-down page' : 'Moves it to Trash for 30 days', () => deletePost(), true);
	if (current.archived) {
		statusMenu.replaceChildren(action('restore', 'Restore', `Back to ${STATUS_GROUP[now]}`, () => setArchived(false)), document.createElement('hr'), del);
		statusMenu.hidden = false;
		stateBadge.setAttribute('aria-expanded', 'true');
		statusMenu.querySelector<HTMLButtonElement>('button')?.focus();
		return;
	}
	statusMenu.replaceChildren(
		...CHOOSABLE.map((s) => {
			const b = document.createElement('button');
			b.type = 'button';
			b.setAttribute('role', 'menuitemradio');
			b.setAttribute('aria-checked', String(s === now));
			b.dataset.status = s;
			const hint = document.createElement('small');
			hint.textContent = STATUS_HINT[s];
			b.append(STATUS_LABEL[s], hint);
			b.addEventListener('click', () => {
				closeStatusMenu(true);
				setPostStatus(s);
			});
			return b;
		}),
		document.createElement('hr'),
		action('archive', 'Archive', 'Set it aside under Archived', () => setArchived(true)),
		del,
	);
	statusMenu.hidden = false;
	stateBadge.setAttribute('aria-expanded', 'true');
	statusMenu.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
}

stateBadge.addEventListener('click', () => (statusMenu.hidden ? openStatusMenu() : closeStatusMenu()));
statusMenu.addEventListener('keydown', (e) => {
	const items = [...statusMenu.querySelectorAll<HTMLButtonElement>('button')];
	const i = items.indexOf(document.activeElement as HTMLButtonElement);
	if (e.key === 'Escape') {
		e.preventDefault();
		e.stopPropagation();
		closeStatusMenu(true);
	} else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
		e.preventDefault();
		items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
	} else if (e.key === 'Tab') closeStatusMenu();
});
document.addEventListener('pointerdown', (e) => {
	if (!statusMenu.hidden && !(e.target as Element).closest('.status-wrap')) closeStatusMenu();
});

/** Changes the open post's front matter (status or archived) after any pending save. */
async function changePost(change: Partial<Pick<PostData, 'status' | 'archived'>>, done: string) {
	const post = current;
	if (!post) return;
	await saveNow();
	pending = pending.then(async () => {
		try {
			await api(`/post?slug=${post.slug}`, { method: 'PUT', body: JSON.stringify({ data: change, seq: nextSeq() }) });
			Object.assign(post, change);
			const summary = posts.find((p) => p.slug === post.slug);
			if (summary) Object.assign(summary, change);
			if (current === post) showState(post);
			renderLists();
			setStatus(done);
		} catch (err) {
			toast((err as Error).message, true);
		}
	});
	return pending;
}

/** Moves the open post between Idea, Draft and Ready: only the front matter's `status` changes. */
async function setPostStatus(status: ChoosableStatus) {
	if (!current || current.status === status) return;
	return changePost({ status }, `Marked ${STATUS_LABEL[status]}`);
}

/** Archive sets a post aside, Restore brings it back to its status group (ASH-78). */
async function setArchived(archived: boolean) {
	if (!current || current.archived === archived) return;
	await changePost({ archived }, archived ? 'Archived' : 'Restored');
	if (current) toast(archived ? "Archived. It's listed under Archived until you restore it." : `Restored to ${STATUS_GROUP[current.status]}.`);
}
$('archived-restore').addEventListener('click', () => setArchived(false));

// ---------- delete and trash (ASH-78, decision 0019) ----------

interface TrashItem {
	id: string;
	slug: string;
	title: string;
	status: PostStatus;
	archived: boolean;
	deletedAt: string;
	expiresAt: string;
	tracked: boolean;
}

/** Back to the empty page, as if no post had been opened. */
async function closePost() {
	current = null;
	await unmountEditor();
	wrap.hidden = true;
	empty.hidden = false;
	mdxNote.hidden = true;
	preview.src = 'about:blank';
	layout.setPostOpen(false);
	history.pushState({}, '', '/write');
	document.title = 'Write · my-site';
	setStatus('');
	assistant.postChanged();
}

async function deletePost() {
	const post = current;
	if (!post || !post.draft) return;
	const title = titleIn.value || post.slug;
	const ok = await confirmDialog({
		title: `Delete "${title}"?`,
		body: [
			'It moves to Trash with its images, Claude chats, brief and sources.',
			'You can restore it from Trash, at the bottom of the post list, for 30 days.',
			...(post.takenDown ? ['Its “taken down” page comes off the site too, so its URL stops working. That commits and pushes to main.'] : []),
		],
		confirm: 'Delete',
		danger: true,
	});
	if (!ok || current !== post) return;
	await saveNow();
	if (reviewTimer !== undefined) saveReview(); // a kept Ctrl+J suggestion goes to the trash with it
	await pending;
	try {
		const item = await api<TrashItem & { log?: string[] }>(`/post?slug=${post.slug}`, { method: 'DELETE' });
		await closePost();
		await loadPosts();
		toast(
			`Moved “${item.title || item.slug}” to Trash.` +
				(item.tracked ? ' Its file was in git, so git shows it as deleted until you restore it or commit that.' : '') +
				(item.log ? `\n${item.log.join('\n')}` : ''),
		);
	} catch (err) {
		toast((err as Error).message, true);
	}
}

// ---------- unpublish (ASH-79, decision 0022) ----------

const UNPUBLISH_OK = { takedown: 'Take down', unlist: 'Unlist', delete: 'Delete post' } as const;
type How = keyof typeof UNPUBLISH_OK;

function unpublishChoice(): How {
	return (new FormData(unpublishForm).get('how') as How) ?? 'takedown';
}

function showUnpublishChoice() {
	const how = unpublishChoice();
	const ok = $<HTMLButtonElement>('unpublish-ok');
	ok.textContent = UNPUBLISH_OK[how];
	ok.className = how === 'delete' ? 'danger' : 'primary';
	$('unpublish-hint').textContent =
		how === 'delete'
			? 'This commits and pushes to main. The page is gone in a minute or two; restoring it from Trash brings it back as a draft, not live.'
			: 'This commits and pushes to main. The site updates in a minute or two.';
}
unpublishForm.addEventListener('change', showUnpublishChoice);
$('unpublish-cancel').addEventListener('click', () => unpublishDialog.close());

/** Asks how to unpublish the open live post: Take down (the default), Unlist or Delete. */
function askUnpublish(post: PostSummary): Promise<How | null> {
	$('unpublish-title').textContent = `Unpublish “${titleIn.value || post.slug}”?`;
	unpublishForm.querySelector<HTMLElement>('[data-how="unlist"]')!.hidden = post.unlisted;
	unpublishForm.querySelector<HTMLInputElement>('input[value="takedown"]')!.checked = true;
	showUnpublishChoice();
	unpublishDialog.returnValue = '';
	unpublishDialog.showModal();
	unpublishForm.querySelector<HTMLInputElement>('input[value="takedown"]')!.focus();
	return new Promise((resolve) => {
		const done = (e: SubmitEvent) => {
			e.preventDefault();
			unpublishDialog.close('ok');
		};
		unpublishForm.addEventListener('submit', done, { once: true });
		unpublishDialog.addEventListener(
			'close',
			() => {
				unpublishForm.removeEventListener('submit', done);
				resolve(unpublishDialog.returnValue === 'ok' ? unpublishChoice() : null);
			},
			{ once: true },
		);
	});
}

/** After a change on the server, shows the open post as it is now. */
async function refreshOpenPost(slug: string) {
	await loadPosts();
	const updated = posts.find((p) => p.slug === slug);
	if (current?.slug !== slug || !updated) return;
	Object.assign(current, updated);
	pubIn.value = updated.pubDate;
	plannedIn.value = updated.plannedDate;
	showState(current);
}

async function unpublish() {
	const post = current;
	if (!post || post.draft) return;
	const how = await askUnpublish(post);
	if (!how || current !== post) return;
	await saveNow();
	await pending;
	setStatus(how === 'delete' ? 'Deleting…' : how === 'unlist' ? 'Unlisting…' : 'Taking down…');
	try {
		const result = await api<{ log: string[] }>(`/unpublish?slug=${post.slug}&how=${how}`, { method: 'POST' });
		const log = result.log.join('\n');
		if (how === 'delete') {
			await closePost();
			await loadPosts();
			toast(`Deleted “${post.title || post.slug}” from the site. Your copy is in Trash as a draft for 30 days.\n${log}`);
			return;
		}
		await refreshOpenPost(post.slug);
		setStatus(how === 'unlist' ? 'Unlisted' : 'Taken down');
		toast(
			how === 'unlist'
				? `Unlisted. It's still at ${LIVE_URL}/blog/${post.slug}/ but out of the lists, RSS and the sitemap.\n${log}`
				: `Taken down. It's a draft again, only on this laptop, and its URL says it was taken down.\n${log}`,
		);
	} catch (err) {
		setStatus('Not changed', true);
		toast((err as Error).message, true);
	}
}

async function relist() {
	const post = current;
	if (!post || !post.unlisted) return;
	await saveNow();
	await pending;
	setStatus('Listing again…');
	try {
		const result = await api<{ log: string[] }>(`/relist?slug=${post.slug}`, { method: 'POST' });
		await refreshOpenPost(post.slug);
		setStatus('Listed');
		toast(`Listed again: back in the blog list, RSS and the sitemap.\n${result.log.join('\n')}`);
	} catch (err) {
		setStatus('Not changed', true);
		toast((err as Error).message, true);
	}
}

async function refreshTrashCount() {
	const items = await api<TrashItem[]>('/trash').catch(() => null);
	if (!items) return null;
	$('trash-count').textContent = items.length ? `(${items.length})` : '';
	return items;
}

function ago(iso: string) {
	const mins = Math.round((Date.now() - new Date(iso).valueOf()) / 60_000);
	if (mins < 1) return 'just now';
	if (mins < 60) return `${mins} min ago`;
	const hours = Math.round(mins / 60);
	if (hours < 24) return `${hours} h ago`;
	const days = Math.round(hours / 24);
	return `${days} day${days === 1 ? '' : 's'} ago`;
}

async function renderTrash() {
	const items = (await refreshTrashCount()) ?? [];
	$('trash-empty').hidden = !items.length;
	if (!items.length) {
		trashList.replaceChildren(none('Trash is empty.'));
		return;
	}
	trashList.replaceChildren(
		...items.map((t) => {
			const li = document.createElement('li');
			li.dataset.id = t.id;
			const what = document.createElement('div');
			what.className = 'what';
			const small = document.createElement('small');
			const gone = new Date(t.expiresAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
			small.textContent = `${STATUS_LABEL[t.status]}${t.archived ? ', archived' : ''} · deleted ${ago(t.deletedAt)} · gone for good ${gone}`;
			what.append(t.title || t.slug, small);
			const restore = document.createElement('button');
			restore.type = 'button';
			restore.textContent = 'Restore';
			restore.addEventListener('click', async () => {
				restore.disabled = true;
				try {
					await api(`/trash/restore?id=${encodeURIComponent(t.id)}`, { method: 'POST' });
					trashDialog.close();
					await loadPosts();
					await openPost(t.slug);
					toast(`Restored “${t.title || t.slug}”.`);
				} catch (err) {
					restore.disabled = false;
					toast((err as Error).message, true);
				}
			});
			const forget = document.createElement('button');
			forget.type = 'button';
			forget.className = 'danger-quiet';
			forget.dataset.action = 'forget';
			forget.textContent = 'Delete forever';
			forget.addEventListener('click', () => deleteForever(t));
			const actions = document.createElement('div');
			actions.className = 'item-actions';
			actions.append(restore, forget);
			li.append(what, actions);
			return li;
		}),
	);
}

// Delete forever and Empty trash (ASH-86): the only ways to lose a post sooner than 30 days.
// They live in the trash only, so a post is always trashed first.

async function deleteForever(t: TrashItem) {
	const ok = await confirmDialog({
		title: `Delete “${t.title || t.slug}” forever?`,
		body: ['It goes for good, with its images, Claude chats, brief and sources. This can’t be undone.'],
		confirm: 'Delete forever',
		danger: true,
	});
	if (!ok) return;
	try {
		await api(`/trash?id=${encodeURIComponent(t.id)}`, { method: 'DELETE' });
		await renderTrash();
		toast(`Deleted “${t.title || t.slug}” for good.`);
	} catch (err) {
		toast((err as Error).message, true);
	}
}

$('trash-empty').addEventListener('click', async () => {
	const n = trashList.querySelectorAll('li[data-id]').length;
	const ok = await confirmDialog({
		title: 'Empty the trash?',
		body: [`${n === 1 ? 'The post' : `All ${n} posts`} in the trash go for good, with their images, Claude chats, briefs and sources. This can’t be undone.`],
		confirm: 'Empty trash',
		danger: true,
	});
	if (!ok) return;
	try {
		const { gone } = await api<{ gone: number }>('/trash?all=1', { method: 'DELETE' });
		await renderTrash();
		toast(`Emptied the trash: ${gone} post${gone === 1 ? '' : 's'} deleted for good.`);
	} catch (err) {
		toast((err as Error).message, true);
	}
});

$('trash-open').addEventListener('click', async () => {
	trashList.replaceChildren();
	trashDialog.showModal();
	await renderTrash();
});
$('trash-close').addEventListener('click', () => trashDialog.close());

async function openPost(slug: string, pushHistory = true) {
	await saveNow();
	if (reviewTimer !== undefined) saveReview(); // the old post's open suggestion, before its editor goes
	try {
		const { data, body, ext } = await api<{ data: PostData; body: string; ext: string }>(`/post?slug=${slug}`);
		current = { slug, ext, ...data };
		titleIn.value = data.title;
		descIn.value = data.description;
		plannedIn.value = data.plannedDate;
		pubIn.value = data.pubDate;
		showState(current);
		setStatus('');
		empty.hidden = true;
		wrap.hidden = false;
		fitFields();
		layout.setPostOpen(true);
		layout.closeDrawer();
		wrap.scrollTop = 0;

		const isMdx = ext === '.mdx';
		mdxNote.hidden = !isMdx;
		$('history-open').hidden = isMdx; // MDX posts are edited outside /write, so they keep no history
		if (isMdx) await unmountEditor();
		else {
			await mountEditor(body);
			await restoreReview(slug);
		}

		renderLists();
		loadPreview(slug);
		assistant.postChanged();
		if (pushHistory) history.pushState({ slug }, '', `/write?post=${slug}`);
		document.title = `${data.title || slug} · Write`;
		if (!data.title) titleIn.focus();
	} catch (err) {
		toast((err as Error).message, true);
	}
}

function fields(): Partial<PostData> {
	const data: Partial<PostData> = { title: titleIn.value, description: descIn.value };
	if (current?.draft) data.plannedDate = plannedIn.value;
	else if (pubIn.value) data.pubDate = pubIn.value;
	return data;
}

/** The editor writes empty paragraphs as `<br />`; drop them so the Markdown file stays clean. */
function cleanMarkdown(md: string) {
	const out: string[] = [];
	let fence: string | null = null;
	for (const line of md.split('\n')) {
		const marker = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
		if (marker && (!fence || marker.startsWith(fence))) fence = fence ? null : marker;
		if (!fence) {
			if (/^[ \t]*(?:[-*+]|\d+\.)?[ \t]*<br\s*\/?>[ \t]*$/.test(line)) continue; // empty paragraph or list item
			if (line.trim() === '' && out.length && out[out.length - 1].trim() === '') continue; // collapse blank lines
		}
		out.push(line);
	}
	return `${out.join('\n').trim()}\n`;
}

function scheduleSave() {
	if (!current) return;
	setStatus('Editing…');
	clearTimeout(saveTimer);
	saveTimer = window.setTimeout(saveNow, 700);
}

let saveSeq = 0;
const nextSeq = () => (saveSeq = Math.max(Date.now(), saveSeq + 1));

function saveNow(): Promise<void> {
	if (saveTimer === undefined) return pending;
	clearTimeout(saveTimer);
	saveTimer = undefined;
	const post = current;
	if (!post) return pending;
	const data = fields();
	const raw = docMarkdown();
	const body = raw === undefined ? undefined : cleanMarkdown(raw);
	const seq = nextSeq();
	pending = pending.then(async () => {
		try {
			setStatus('Saving…');
			await api(`/post?slug=${post.slug}`, { method: 'PUT', body: JSON.stringify({ data, body, seq }) });
			if (raw !== undefined) baseline = raw;
			const summary = posts.find((p) => p.slug === post.slug);
			if (summary) Object.assign(summary, data);
			Object.assign(post, data);
			renderLists();
			setStatus(`Saved ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);
			// The dev server reloads the preview iframe itself once the post is re-rendered.
		} catch (err) {
			setStatus('Not saved', true);
			toast((err as Error).message, true);
		}
	});
	return pending;
}

for (const input of [titleIn, descIn]) input.addEventListener('input', () => {
	scheduleSave();
	assistant.docChanged();
});
for (const input of [plannedIn, pubIn]) input.addEventListener('change', () => (scheduleSave(), saveNow()));

window.addEventListener('keydown', (e) => {
	if ((e.ctrlKey || e.metaKey) && e.key === 's') {
		e.preventDefault();
		if (current) {
			scheduleSave();
			saveNow();
		}
	}
});
// ---------- leaving the page ----------
// An ordinary save is cancelled when the page goes away, and the editor reports a change only after
// a short pause. So on the way out, unsaved work is sent at once with keepalive, which outlives the
// page. keepalive requests are limited to 64 KB; anything bigger asks before leaving.

const KEEPALIVE_MAX = 60_000;
const bytes = (s: string) => new TextEncoder().encode(s).length;

/** Sends what isn't saved yet. False if it was too big to send this way. */
function flushOnLeave(): boolean {
	const post = current;
	if (!post) return true;
	let ok = true;
	const raw = docMarkdown();
	if (saveTimer !== undefined || (raw !== undefined && raw !== baseline)) {
		const payload = JSON.stringify({ data: fields(), body: raw === undefined ? undefined : cleanMarkdown(raw), seq: nextSeq() });
		if (bytes(payload) <= KEEPALIVE_MAX) {
			clearTimeout(saveTimer);
			saveTimer = undefined;
			fetch(`/__writer/post?slug=${post.slug}`, { method: 'PUT', body: payload, keepalive: true });
			if (raw !== undefined) baseline = raw;
		} else ok = false;
	}
	const review = reviewBody();
	if (review !== null) {
		if (bytes(review) <= KEEPALIVE_MAX) {
			clearTimeout(reviewTimer);
			reviewSaved = review !== 'null';
			fetch(`/__writer/ai/pending?slug=${post.slug}`, { method: 'PUT', body: review, keepalive: true });
		} else ok = false;
	}
	return ok;
}

window.addEventListener('beforeunload', (e) => {
	if (flushOnLeave()) return;
	// Too big to send on the way out: save normally and ask the browser to hold the page.
	scheduleSave();
	saveNow();
	saveReview();
	e.preventDefault();
});
window.addEventListener('pagehide', () => flushOnLeave());
// Switching away (another app, sleep, a reboot into another OS): save while the page is still alive.
document.addEventListener('visibilitychange', () => {
	if (document.visibilityState !== 'hidden' || !current) return;
	if (saveTimer !== undefined || docMarkdown() !== baseline) {
		scheduleSave();
		saveNow();
	}
	if (reviewTimer !== undefined) saveReview();
});

// ---------- preview ----------

async function waitForPage(slug: string) {
	// A new post takes a moment to show up in the content collection.
	for (let i = 0; i < 20; i++) {
		const res = await fetch(`/blog/${slug}/`, { method: 'HEAD' }).catch(() => null);
		if (res?.ok) return;
		await new Promise((r) => setTimeout(r, 300));
	}
}

async function loadPreview(slug: string) {
	await waitForPage(slug);
	if (current?.slug === slug) preview.src = `/blog/${slug}/`;
}

let refreshTimer: number | undefined;
function refreshPreview(slug: string) {
	clearTimeout(refreshTimer);
	refreshTimer = window.setTimeout(async () => {
		if (current?.slug !== slug || layout.pane() !== 'preview') return;
		await waitForPage(slug);
		const win = preview.contentWindow;
		const y = win?.scrollY ?? 0;
		preview.addEventListener('load', () => preview.contentWindow?.scrollTo(0, y), { once: true });
		if (win && preview.src.endsWith(`/blog/${slug}/`)) win.location.reload();
		else preview.src = `/blog/${slug}/`;
	}, 300);
}

layout.onPane((pane) => {
	if (pane === 'preview' && current) refreshPreview(current.slug);
});

// ---------- new post ----------

function openNewDialog() {
	newForm.reset();
	dialog.showModal();
}
$('new-post').addEventListener('click', openNewDialog);
$('empty-new').addEventListener('click', openNewDialog);
$('new-cancel').addEventListener('click', () => dialog.close());

newForm.addEventListener('submit', async (e) => {
	e.preventDefault();
	const form = new FormData(newForm);
	try {
		const { slug } = await api<{ slug: string }>('/new', {
			method: 'POST',
			body: JSON.stringify({
				title: form.get('title'),
				description: form.get('description'),
				plannedDate: form.get('plannedDate'),
			}),
		});
		dialog.close();
		await loadPosts();
		await openPost(slug);
		toast('Draft created. It saves as you type, and stays private until you publish.');
	} catch (err) {
		toast((err as Error).message, true);
	}
});

// ---------- ideas (ASH-76) ----------
// + Idea saves a title and one line as a post with status: idea, without opening it, so an idea
// takes seconds to note down. Opening an idea shows a bar to start writing it.

$('new-idea').addEventListener('click', () => {
	ideaForm.reset();
	ideaDialog.showModal();
});
$('idea-cancel').addEventListener('click', () => ideaDialog.close());

ideaForm.addEventListener('submit', async (e) => {
	e.preventDefault();
	const form = new FormData(ideaForm);
	try {
		await api('/new', {
			method: 'POST',
			body: JSON.stringify({ title: form.get('title'), description: form.get('description'), status: 'idea' }),
		});
		ideaDialog.close();
		await loadPosts();
		toast(`Idea saved under Ideas: “${String(form.get('title')).trim()}”`);
	} catch (err) {
		toast((err as Error).message, true);
	}
});

/** Turns the open idea into a Draft. Resolves true once it is one. */
async function startIdea(): Promise<boolean> {
	await setPostStatus('draft');
	return current?.status === 'draft';
}

$('idea-start').addEventListener('click', async () => {
	if (!(await startIdea())) return;
	editorRoot.querySelector<HTMLElement>('.ProseMirror')?.focus();
});

// The Interview tab gets the post with its title and description, so the idea's line is its starting point.
$('idea-interview').addEventListener('click', async () => {
	if (!(await startIdea())) return;
	assistant.start('interview', 'Interview me about this post. It has only just stopped being an idea: start from its title and the line in its description.', 'Interview me about this idea');
});

// ---------- publish ----------

publishBtn.addEventListener('click', async () => {
	if (!current) return;
	const post = current;
	const first = post.draft;
	const title = titleIn.value || post.slug;
	const ok = await confirmDialog(
		first
			? {
					title: `Publish "${title}"?`,
					body: [
						"It's dated today, then only this post and its images are committed and pushed to GitHub.",
						`It goes live in a minute or two at \`${LIVE_URL}/blog/${post.slug}/\``,
						...(post.takenDown ? ['It replaces the “taken down” page at that URL.'] : []),
					],
					confirm: 'Publish',
				}
			: {
					title: `Update "${title}" on the site?`,
					body: ['Only this post and its images are committed and pushed to GitHub. The live page updates in a minute or two.'],
					confirm: 'Push changes',
				},
	);
	if (!ok) return;
	publishBtn.disabled = true;
	setStatus('Publishing…');
	try {
		scheduleSave();
		await saveNow();
		const result = await api<{ log: string[] }>(`/publish?slug=${post.slug}`, { method: 'POST' });
		await loadPosts();
		if (current?.slug === post.slug) {
			const updated = posts.find((p) => p.slug === post.slug);
			if (updated) {
				Object.assign(current, updated);
				pubIn.value = updated.pubDate;
				plannedIn.value = '';
				showState(current);
			}
		}
		setStatus('Published');
		toast(`${result.log.join('\n')}\nLive in a minute or two: ${LIVE_URL}/blog/${post.slug}/`);
	} catch (err) {
		setStatus('Not published', true);
		toast((err as Error).message, true);
	} finally {
		publishBtn.disabled = false;
	}
});

// ---------- start ----------

window.addEventListener('popstate', () => {
	const slug = new URLSearchParams(location.search).get('post');
	if (slug) openPost(slug, false);
});

await loadPosts();
const initial = new URLSearchParams(location.search).get('post');
if (initial) openPost(initial, false);
