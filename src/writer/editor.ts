// Client side of the /write page: pending/published lists, new-post flow,
// WYSIWYG editor (Milkdown Crepe, saves Markdown), autosave, live preview, publish,
// and the Claude assistant (./assistant.ts).
import { Crepe } from '@milkdown/crepe';
import '@milkdown/crepe/theme/common/style.css';
import '@milkdown/crepe/theme/frame.css';
import { createAssistant } from './assistant';
import { layout } from './layout';
import { confirmDialog } from './ui';

interface PostData {
	title: string;
	description: string;
	pubDate: string;
	plannedDate: string;
	draft: boolean;
}
interface PostSummary extends PostData {
	slug: string;
	ext: string;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const pendingList = $<HTMLUListElement>('pending-list');
const publishedList = $<HTMLUListElement>('published-list');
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
const stateBadge = $('state-badge');
const statusEl = $('status');
const openLink = $<HTMLAnchorElement>('open-post');
const publishBtn = $<HTMLButtonElement>('publish');
const preview = $<HTMLIFrameElement>('preview');
const dialog = $<HTMLDialogElement>('new-dialog');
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
}

function renderLists() {
	const drafts = posts
		.filter((p) => p.draft)
		.sort((a, b) => (a.plannedDate || '9999').localeCompare(b.plannedDate || '9999') || a.title.localeCompare(b.title));
	const live = posts.filter((p) => !p.draft).sort((a, b) => b.pubDate.localeCompare(a.pubDate));

	const upNext = drafts.filter((p) => p.ext !== '.mdx').slice(0, 4);
	$('up-next').replaceChildren(...upNext.map(item));
	$('up-next-wrap').hidden = upNext.length === 0;

	$('pending-count').textContent = `(${drafts.length})`;
	$('published-count').textContent = `(${live.length})`;
	pendingList.replaceChildren(...(drafts.length ? drafts.map(item) : [none('No drafts. Start one with + New post.')]));
	publishedList.replaceChildren(...(live.length ? live.map(item) : [none('Nothing published yet.')]));
}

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
	if (p.draft) {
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
		small.textContent = `Published ${prettyDate(p.pubDate)}`;
	}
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
	setField: (field, value) => {
		const el = field === 'title' ? titleIn : descIn;
		el.value = value;
		el.dispatchEvent(new Event('input'));
	},
	toast,
});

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
		listener.markdownUpdated((_ctx, md) => {
			if (md !== baseline) scheduleSave();
			assistant.docChanged();
		});
	});
	await crepe.create();
	baseline = crepe.getMarkdown();
}

async function unmountEditor() {
	if (crepe) await crepe.destroy();
	crepe = null;
	editorRoot.replaceChildren();
}

// ---------- open / save ----------

function showState(p: PostSummary) {
	stateBadge.textContent = p.draft ? 'Draft' : 'Live';
	stateBadge.className = `state ${p.draft ? 'draft' : 'live'}`;
	plannedField.hidden = !p.draft;
	pubField.hidden = p.draft;
	publishBtn.textContent = p.draft ? 'Publish' : 'Push changes';
	publishBtn.title = p.draft
		? 'Publish today: commit this post and its images and push it live'
		: 'Commit the latest version of this post and push it live';
	openLink.href = p.draft ? `/blog/${p.slug}/` : `${LIVE_URL}/blog/${p.slug}/`;
	openLink.title = p.draft ? 'Open the draft post page in a new tab' : 'Open the live post in a new tab';
}

async function openPost(slug: string, pushHistory = true) {
	await saveNow();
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
		if (isMdx) await unmountEditor();
		else await mountEditor(body);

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

function saveNow(): Promise<void> {
	if (saveTimer === undefined) return pending;
	clearTimeout(saveTimer);
	saveTimer = undefined;
	const post = current;
	if (!post) return pending;
	const data = fields();
	const raw = crepe ? crepe.getMarkdown() : undefined;
	const body = raw === undefined ? undefined : cleanMarkdown(raw);
	pending = pending.then(async () => {
		try {
			setStatus('Saving…');
			await api(`/post?slug=${post.slug}`, { method: 'PUT', body: JSON.stringify({ data, body }) });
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
window.addEventListener('beforeunload', () => {
	saveNow();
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
