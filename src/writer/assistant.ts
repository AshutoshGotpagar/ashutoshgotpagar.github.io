// Claude in the /write page.
//   Inline: Crepe's AI feature (select text → Ask Claude, or Ctrl+J). The rewrite streams
//           into the post as a diff to accept or reject.
//   Panel:  a conversation per post next to the editor. Claude's proposals arrive as cards
//           (suggested edit, note, text to insert, title options) that apply with one click.
// All calls go through the dev server (/__writer/ai/*), which holds the credentials.
import type { Crepe } from '@milkdown/crepe';
import { defaultAIIcon, defaultBuildContext, useAIInstructionTooltipAPI } from '@milkdown/crepe/feature/ai';
import type { AIFeatureConfig, AIPromptContext } from '@milkdown/crepe/feature/ai';
import { editorViewCtx, parserCtx, serializerCtx } from '@milkdown/kit/core';
import { Fragment, type Node as PMNode } from '@milkdown/kit/prose/model';
import { TextSelection, type Transaction } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import { Marked } from 'marked';
import { findQuote, normQuote, plainText, replaceHit, stripInline, type Applied } from './apply';
import { checkPost, describeIssues, type Issue } from './check';
import { layout } from './layout';
import { createSourcesPanel } from './sources-panel';
import { confirmDialog } from './ui';

export interface Host {
	slug(): string | null;
	crepe(): Crepe | null;
	post(): { title: string; description: string; body: string };
	setField(field: 'title' | 'description', value: string): void;
	/** Saves the post now: after an Apply or Undo, rather than after the typing pause. */
	saved(): void;
	toast(message: string, isError?: boolean): void;
}

type CardStatus = 'open' | 'applied' | 'dismissed';
type Card = {
	kind: 'card';
	id: string;
	tool: string;
	input: Record<string, any>;
	status: CardStatus;
	rejected?: boolean;
	later?: boolean;
	/** A set_field card he settled: the value he picked, or kept over the options (decision 0021). */
	kept?: boolean;
	value?: string;
};
type Compacted = { kind: 'compacted'; summary: string; before: number; after: number; trigger: 'auto' | 'manual' };
/** `at`: when it was sent (ISO), shown on hover. */
type Mine = { kind: 'user'; text: string; message?: string; selection?: string; at?: string };
type Reply = { kind: 'assistant'; text: string; at?: string };
/** activity: something Claude looked at (a file, a search). error: the turn failed, so it offers Retry. */
type Note = { kind: 'note'; text: string; activity?: boolean; error?: boolean };
type BriefNote = { kind: 'brief'; target: 'brief' | 'profile'; section: string; added: string[]; removed: string[] };
type Item = Mine | Reply | Note | Card | Compacted | BriefNote;

/** Chats saved before ASH-65 have unflagged activity lines; they all start like this. */
const LOOKED = /^(Read|Searched|Listed|Opened) /;
const isActivity = (it: Item): boolean => it.kind === 'note' && !it.error && (!!it.activity || LOOKED.test(it.text));

/** What an item looks like on screen, so an unchanged one keeps its element (`before` is the server's). */
const sigOf = (parts: Item[], extra = '') => extra + JSON.stringify(parts, (k, v) => (k === 'before' ? undefined : v));

/** "14:05", or "18 Dec, 14:05" for an older message: the time shown on hover. */
function when(iso: string) {
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return '';
	const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
	return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${time}`;
}

/**
 * An error as he'd say it, with the raw text kept for Details: "Claude couldn't answer (error 400)."
 * Errors the app words itself ("Rate limited by the Claude API…") are plain already.
 */
function plainError(message: string): { plain: string; detail?: string } {
	const api = message.match(/^Claude API error (\d+)/);
	if (api) return { plain: `Claude couldn't answer (error ${api[1]}).`, detail: message };
	if (message.length > 200 || /\(path: |type: \w+_error|^\s*[{[]/.test(message)) return { plain: "Claude couldn't answer.", detail: message };
	return { plain: message };
}

/** Puts a Copy button on each code block of a rendered reply. Clicks are handled once, on the log. */
function decorateCode(root: HTMLElement) {
	for (const pre of root.querySelectorAll('pre')) {
		if (pre.parentElement?.classList.contains('code-block')) continue;
		const wrap = document.createElement('div');
		wrap.className = 'code-block';
		const b = document.createElement('button');
		b.type = 'button';
		b.className = 'code-copy';
		b.dataset.act = 'copy-code';
		b.textContent = 'Copy';
		b.title = 'Copy this code';
		pre.replaceWith(wrap);
		wrap.append(pre, b);
	}
}
type AgentInfo = { id: string; label: string; intro: string; starters: { label: string; message: string }[]; model: string; effort: string };

/** 41k, 950, 1.2M: token counts as people read them. */
const tokens = (n: number) => (n >= 999_500 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------- Markdown in chat replies (HTML in the reply is shown as text) ----------

const md = new Marked({ gfm: true, breaks: false });
md.use({ renderer: { html: ({ text }) => escapeHtml(text) } });
function escapeHtml(s: string) {
	return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
const render = (text: string) => md.parse(text, { async: false }) as string;

// ---------- assistant ----------

export function createAssistant(host: Host) {
	const pane = $('claude');
	const log = $('claude-log');
	const intro = $('claude-intro');
	const setup = $('claude-setup');
	const form = $<HTMLFormElement>('claude-form');
	const input = $<HTMLTextAreaElement>('claude-input');
	const sendBtn = $<HTMLButtonElement>('claude-send');
	const stopBtn = $<HTMLButtonElement>('claude-stop');
	const costEl = $('claude-cost');
	const compactBtn = $<HTMLButtonElement>('claude-compact');
	const selChip = $('claude-selection');
	const setupMsg = $('claude-setup-msg');
	let billing: 'plan' | 'api' = 'plan';
	let total = 0;
	let context = 0;

	let items: Item[] = [];
	/** The post and tab whose conversation is shown ("slug:mode"). */
	let loadedFor: string | null = null;
	/** The open tab: chat, interview, outline, draft, review or publish. Remembered per post. */
	let mode = 'chat';
	let agentList: AgentInfo[] = [];
	const tabsEl = $('claude-tabs');
	const startersEl = $('claude-starters');
	/** Where long chats are compacted: the meter is full there. From /ai/status. */
	let compactAt = 50_000;
	/** Tabs where a reply finished while he was looking at another tab. */
	const unseen = new Set<string>();
	let wasBusy: Record<string, boolean> = {};
	let pollTimer = 0;
	const modeKey = (slug: string) => `writer.claude-tab.${slug}`;
	const currentKey = () => (host.slug() ? `${host.slug()}:${mode}` : null);
	const qs = (k: string) => {
		const [s, m] = k.split(':');
		return `slug=${encodeURIComponent(s)}&mode=${m}`;
	};
	const info = () => agentList.find((a) => a.id === mode);
	/** A reply is running on the server for the open post. */
	let busy = false;
	/** Our connection to that reply. Closing it doesn't stop Claude; stop() does. */
	let following: AbortController | null = null;
	/** Follow new content down only while he's at the bottom of the chat. */
	let stick = true;
	const jumpBtn = $<HTMLButtonElement>('claude-jump');
	let ready: boolean | null = null;
	let selection = '';
	/** Review mode (ASH-64): the cards being stepped through, in order, and which one is current. */
	let review: { ids: string[]; at: number } | null = null;
	/** How to undo cards applied in this session: the post before and after, and what changed. */
	const undos = new Map<string, { before: PMNode; after: PMNode; at: number; inserted: string; original: Fragment }>();
	/**
	 * What the log shows (ASH-65): each block's first item, what it looked like, and its element.
	 * renderAll() keeps the element of every block that hasn't changed, so a finished reply only
	 * draws the new turn instead of the whole chat.
	 */
	let shown = new Map<Item, { sig: string; el: HTMLElement }>();
	/** The reply streaming in now: its element is kept up to date by follow(), not rebuilt. */
	let live: Item | null = null;
	/** A reply that failed before the server could save it: shown at the end of the chat, with Retry. */
	let failed: { message: string; detail?: string; retry: () => void } | null = null;
	let failEl: HTMLElement = document.createElement('div');

	const withView = <T>(fn: (view: EditorView, ctx: any) => T): T | null => {
		const crepe = host.crepe();
		if (!crepe) return null;
		return crepe.editor.action((ctx) => fn(ctx.get(editorViewCtx), ctx));
	};

	// ----- passages in the post: pending suggestions, and the one under the pointer -----

	// CSS Custom Highlights mark text without touching the editor's document or DOM.
	const marks: Map<string, unknown> | undefined = (globalThis as any).CSS?.highlights;
	const Highlight: (new (...r: Range[]) => unknown) | undefined = (globalThis as any).Highlight;
	const setMark = (name: string, ranges: Range[]) => {
		if (!marks || !Highlight) return;
		if (ranges.length) marks.set(name, new Highlight(...ranges));
		else marks.delete(name);
	};

	function rangeFor(view: EditorView, from: number, to: number): Range | null {
		try {
			const a = view.domAtPos(from);
			const b = view.domAtPos(to);
			const r = document.createRange();
			r.setStart(a.node, a.offset);
			r.setEnd(b.node, b.offset);
			return r;
		} catch {
			return null;
		}
	}

	const quoteOf = (card: Card) => (card.tool === 'suggest_edit' || card.tool === 'comment' ? String(card.input.quote ?? '') : '');

	/**
	 * Re-checks every open card against the post: a dotted underline on each passage that has a
	 * pending suggestion, and "Outdated" on cards whose passage has changed.
	 */
	function refreshMarks() {
		const ranges: Range[] = [];
		const visible = layout.pane() === 'claude';
		withView((view) => {
			for (const el of log.querySelectorAll<HTMLElement>('.card[data-id]')) {
				const card = items.find((i): i is Card => i.kind === 'card' && i.id === el.dataset.id);
				if (!card || card.status !== 'open' || !quoteOf(card)) continue;
				const hit = findQuote(view.state.doc, quoteOf(card));
				el.classList.toggle('outdated', !hit);
				const apply = el.querySelector<HTMLButtonElement>('.card-actions [data-act=apply]');
				if (apply && card.tool !== 'comment') {
					apply.disabled = !hit;
					apply.title = hit ? '' : "This passage isn't in the post anymore.";
				}
				const show = el.querySelector<HTMLButtonElement>('.card-actions [data-act=show]');
				if (show) show.disabled = !hit;
				if (hit && visible) {
					const r = rangeFor(view, hit.from, hit.to);
					if (r) ranges.push(r);
				}
			}
		});
		setMark('claude-pending', ranges);
		if (!visible) setMark('claude-focus', []);
	}

	let marksTimer = 0;
	let checkTimer = 0;
	const scheduleMarks = () => {
		clearTimeout(marksTimer);
		marksTimer = window.setTimeout(refreshMarks, 150);
	};

	/** Pointing at a card lights up its passage in the post. In review mode, the current card's stays lit. */
	function focusPassage(card: Card | null) {
		card ??= review ? reviewCard() : null;
		if (!card) return setMark('claude-focus', []);
		const r = withView((view) => {
			const hit = findQuote(view.state.doc, card.input.quote ?? card.input.after ?? '');
			return hit ? rangeFor(view, hit.from, hit.to) : null;
		});
		setMark('claude-focus', r ? [r] : []);
	}

	// ----- quick check: mechanical problems, found for free before a review -----

	const checkEl = $('claude-check');
	let knownPosts: string[] | undefined;
	let issues: Issue[] = [];
	const CHECK_TABS = ['review', 'publish'];
	let todoCheckOpen = true;

	async function runCheck() {
		if (!CHECK_TABS.includes(mode) || !host.slug()) {
			checkEl.hidden = true;
			issues = [];
			return;
		}
		if (!knownPosts)
			knownPosts = await fetch('/__writer/posts')
				.then((r) => r.json())
				.then((list: { slug: string }[]) => list.map((p) => p.slug))
				.catch(() => undefined);
		issues = checkPost(host.post(), knownPosts);
		const open = checkEl.querySelector('details')?.open ?? false;
		const details = document.createElement('details');
		details.open = open && issues.length > 0;
		const summary = document.createElement('summary');
		summary.textContent = issues.length
			? `Quick check: ${issues.length} thing${issues.length === 1 ? '' : 's'} to fix`
			: 'Quick check: nothing mechanical to fix';
		summary.title = 'Checked here, instantly and for free: list markers, empty items, spacing, links, headings, placeholders. Claude is told about these so it can focus on substance.';
		details.classList.toggle('clean', !issues.length);
		details.append(summary);
		const list = document.createElement('ul');
		for (const issue of issues) {
			const li = document.createElement('li');
			const what = document.createElement('span');
			what.textContent = `${issue.line ? `Line ${issue.line}: ` : ''}${issue.message}`;
			li.append(what);
			if (issue.quote) {
				const b = document.createElement('button');
				b.type = 'button';
				b.className = 'small quiet';
				b.textContent = 'Show';
				b.addEventListener('click', () => showText(issue.quote!));
				li.append(b);
			} else if (issue.line === 0) {
				const b = document.createElement('button');
				b.type = 'button';
				b.className = 'small quiet';
				b.textContent = 'Go';
				b.addEventListener('click', () => document.getElementById(issue.kind === 'no-title' ? 'title' : 'description')?.focus());
				li.append(b);
			}
			list.append(li);
		}
		details.append(list);
		checkEl.replaceChildren(details);
		if (mode === 'publish' && todo.length) checkEl.append(todoCheck());
		checkEl.hidden = false;
	}

	/** In Publish check: what To do still holds, each with a Done button. */
	function todoCheck() {
		const details = document.createElement('details');
		details.className = 'todo';
		details.open = todoCheckOpen;
		details.addEventListener('toggle', () => (todoCheckOpen = details.open));
		const summary = document.createElement('summary');
		summary.textContent = `To do: ${todo.length} item${todo.length === 1 ? '' : 's'} left`;
		summary.title = 'Work for this post you saved for later. Do or drop each before publishing.';
		const list = document.createElement('ul');
		for (const t of todo) {
			const li = document.createElement('li');
			const what = document.createElement('span');
			what.textContent = t;
			const b = document.createElement('button');
			b.type = 'button';
			b.className = 'small quiet';
			b.textContent = 'Done';
			b.title = 'Tick it off';
			b.addEventListener('click', () => changeTodo({ tick: [t] }));
			li.append(what, b);
			list.append(li);
		}
		details.append(summary, list);
		return details;
	}

	function showText(text: string) {
		const ok = withView((view) => {
			const hit = findQuote(view.state.doc, text);
			if (!hit) return false;
			reveal(view, hit.from, hit.to);
			return true;
		});
		if (!ok) host.toast("Can't find that line in the editor. It may be inside code or formatting.", true);
	}

	const backBtn = $('claude-back');
	backBtn.addEventListener('click', () => layout.setPane('claude'));
	let flashTimer = 0;

	/**
	 * Show: selects a passage and scrolls the editor so it sits in the middle, whichever box had
	 * focus (ProseMirror's own scrollIntoView skipped it when the chat box had focus). In a narrow
	 * window the panel covers the post, so it steps aside, with a button to come back.
	 */
	function reveal(view: EditorView, from: number, to: number) {
		view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)));
		view.focus();
		if (layout.overlay()) {
			layout.setPane(null);
			backBtn.hidden = false;
		}
		scrollPost(view, from, to, true);
	}

	/**
	 * Scrolls the editor so a passage sits in the middle (or, if tall, shows from its start).
	 * `flash`: briefly highlights it, for Show.
	 */
	function scrollPost(view: EditorView, from: number, to: number, flash = false) {
		// After the layout settles (the panel may just have moved), measure and scroll.
		requestAnimationFrame(() =>
			requestAnimationFrame(() => {
				const scroller = $('editor-wrap');
				const box = scroller.getBoundingClientRect();
				const top = view.coordsAtPos(from).top;
				const bottom = view.coordsAtPos(to).bottom;
				const sticky = 56; // the toolbar that sticks to the top of the editor
				const room = box.height - sticky;
				const y =
					bottom - top < room * 0.7
						? (top + bottom) / 2 - (box.top + sticky + room / 2) // fits: centre it
						: top - (box.top + sticky + room * 0.2); // tall: show it from its start
				const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
				scroller.scrollTo({ top: Math.max(0, scroller.scrollTop + y), behavior: reduce ? 'auto' : 'smooth' });
				if (!flash) return;
				const r = rangeFor(view, from, to);
				setMark('claude-flash', r ? [r] : []);
				clearTimeout(flashTimer);
				flashTimer = window.setTimeout(() => setMark('claude-flash', []), 1600);
			}),
		);
	}

	/** Review mode: shows a card's passage in the post, without moving the cursor or the focus. */
	function peek(card: Card, scroll = true) {
		const r = withView((view) => {
			const hit = findQuote(view.state.doc, card.input.quote ?? card.input.after ?? '');
			if (!hit) return null;
			if (scroll) scrollPost(view, hit.from, hit.to);
			return rangeFor(view, hit.from, hit.to);
		});
		setMark('claude-focus', r ? [r] : []);
	}

	// ----- context meter: what the next message sends -----

	async function meter() {
		const k = currentKey();
		if (!k) return;
		const m = await fetch(`/__writer/ai/meter?${qs(k)}`, { method: 'POST', body: JSON.stringify({ post: host.post() }) })
			.then((r) => r.json())
			.catch(() => null);
		if (!m || currentKey() !== k) return;
		const part = (label: string, p: { tokens: number; resend: boolean }) =>
			`${label}: ≈${tokens(p.tokens)}${p.resend ? (m.fresh ? '' : ' (changed, sent again)') : ' (unchanged, not sent again)'}`;
		const lines = [
			`Your next message in ${info()?.label ?? 'this tab'} sends about:`,
			m.fresh ? '· Instructions and tools: sent once at the start' : `· The conversation so far: ${tokens(m.conversation)} (re-read every turn)`,
			...(m.summary ? [`· The summary from the last compaction: ≈${tokens(m.summary)}`] : []),
			`· ${part('Brief', m.brief)}`,
			...(m.profile ? [`· ${part('About you', m.profile)}`] : []),
			`· ${part(m.post.body ? 'Post' : 'Title and description', m.post)}`,
			...(m.sources ? [`· ${part(`List of ${m.sources.count} source${m.sources.count === 1 ? '' : 's'}`, m.sources)}; a source's text only when Claude reads it`] : []),
			...(billing === 'plan' ? ['Counted against your Claude plan.'] : []),
			...(billing === 'api' && total > 0 ? [`This chat has cost about $${total.toFixed(2)}.`] : []),
			...(m.fresh ? [] : [`Long chats are compacted automatically at ${tokens(compactAt)}; Compact in the ⋯ menu does it now.`]),
			...(info() ? [`${info()!.label} tab: Claude ${info()!.model}, ${info()!.effort} effort.`] : []),
		];
		costEl.title = lines.join('\n');
	}
	costEl.addEventListener('mouseenter', meter);
	costEl.addEventListener('focus', meter);

	// ----- search in the chat (Ctrl+F in the panel) -----

	const searchRow = $('claude-search');
	const searchInput = $<HTMLInputElement>('claude-search-input');
	const searchCount = $('claude-search-count');
	let found: Range[] = [];
	let at = 0;

	function runSearch() {
		const q = searchInput.value.trim().toLowerCase();
		found = [];
		if (q) {
			const walker = document.createTreeWalker(log, NodeFilter.SHOW_TEXT);
			for (let n = walker.nextNode(); n; n = walker.nextNode()) {
				const text = n.nodeValue!.toLowerCase();
				for (let i = text.indexOf(q); i >= 0; i = text.indexOf(q, i + q.length)) {
					const r = document.createRange();
					r.setStart(n, i);
					r.setEnd(n, i + q.length);
					found.push(r);
				}
			}
		}
		at = Math.min(at, Math.max(0, found.length - 1));
		showFound();
	}

	function showFound() {
		setMark('claude-search', found);
		setMark('claude-search-now', found[at] ? [found[at]] : []);
		searchCount.textContent = searchInput.value.trim() ? (found.length ? `${at + 1} of ${found.length}` : 'No matches') : '';
		const el = found[at]?.startContainer.parentElement;
		if (el) {
			stick = false;
			el.scrollIntoView({ block: 'center' });
		}
	}

	function step(by: number) {
		if (!found.length) return;
		at = (at + by + found.length) % found.length;
		showFound();
	}

	function openSearch() {
		searchRow.hidden = false;
		searchInput.focus();
		searchInput.select();
		runSearch();
	}

	function closeSearch() {
		searchRow.hidden = true;
		found = [];
		setMark('claude-search', []);
		setMark('claude-search-now', []);
		input.focus();
	}

	searchInput.addEventListener('input', () => {
		at = 0;
		runSearch();
	});
	searchInput.addEventListener('keydown', (e) => {
		if (e.key === 'Enter') {
			e.preventDefault();
			step(e.shiftKey ? -1 : 1);
		}
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			closeSearch();
		}
	});
	$('claude-search-prev').addEventListener('click', () => step(-1));
	$('claude-search-next').addEventListener('click', () => step(1));
	$('claude-search-close').addEventListener('click', closeSearch);
	$('claude-find').addEventListener('click', () => (searchRow.hidden ? openSearch() : closeSearch()));
	pane.addEventListener('keydown', (e) => {
		if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
			e.preventDefault();
			openSearch();
		}
	});

	// ----- connection -----

	async function checkReady(force = false) {
		if (ready !== null && !force) return ready;
		try {
			const res = await fetch('/__writer/ai/status');
			const body = await res.json();
			ready = !!body.ready;
			billing = body.billing ?? billing;
			if (body.compactAt) compactAt = body.compactAt;
			if (!ready) showSetup(body.message ?? 'Claude is not available.');
			setUsage(total, context);
		} catch {
			ready = false;
			showSetup("Couldn't reach the dev server.");
		}
		setup.hidden = ready;
		return ready;
	}
	function showSetup(message: string) {
		setupMsg.innerHTML = render(message);
		setup.hidden = false;
	}
	$('claude-recheck').addEventListener('click', async () => {
		if (await checkReady(true)) host.toast('Claude is connected.');
		else host.toast('Still not connected. Check the steps in the panel.', true);
	});

	// ----- inline (Crepe AI feature) -----

	async function* provider(context: AIPromptContext, signal: AbortSignal): AsyncGenerator<string> {
		const slug = host.slug();
		if (!slug) throw new Error('No post open');
		const { title, description } = host.post();
		const res = await fetch(`/__writer/ai/inline?slug=${slug}`, {
			method: 'POST',
			body: JSON.stringify({ ...context, title, description }),
			signal,
		});
		if (!res.ok) {
			const body = await res.json().catch(() => ({}));
			if (body.setup) {
				ready = false;
				showSetup(body.error);
				openPanel();
			}
			throw new Error(body.error ?? `${res.status} ${res.statusText}`);
		}
		const reader = res.body!.getReader();
		const decoder = new TextDecoder();
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			yield decoder.decode(value, { stream: true });
		}
	}

	const item = (label: string, prompt: string, streamingLabel?: string) => ({ icon: defaultAIIcon, label, prompt, streamingLabel });

	const inlineConfig: AIFeatureConfig = {
		provider,
		// With no selection, mark the cursor so Claude knows where new text goes.
		buildContext: (ctx, instruction) => {
			const base = defaultBuildContext(ctx, instruction);
			const view = ctx.get(editorViewCtx);
			if (!view.state.selection.empty) return base;
			const doc = view.state.tr.insertText('[[CURSOR]]', view.state.selection.from).doc;
			return { ...base, document: ctx.get(serializerCtx)(doc) };
		},
		instructionPlaceholder: 'Tell Claude what to do with this…',
		sendAsPromptLabel: 'Ask Claude:',
		streamingIndicator: { fallbackLabel: 'Claude is writing' },
		onError: (err) => host.toast(`Claude: ${err.message}`, true),
		buildAISuggestions: (b) => {
			b.clear()
				.addItem('improve', item('Improve, keep my voice', 'Improve the writing: clearer and more direct, in my voice. Change only what needs changing.', 'Improving'))
				.addItem('tighten', item('Tighten', 'Cut filler and repetition. Keep every point and my voice.', 'Tightening'))
				.addItem('simplify', item('Simplify', 'Say this more simply, for a developer who is new to the topic.', 'Simplifying'))
				.addItem('concrete', item('Make it concrete', 'Make this more specific and concrete. Where it needs a detail only I know, add a [TODO: …] placeholder instead of inventing one.', 'Making it concrete'))
				.addItem('grammar', item('Fix grammar & spelling', 'Fix grammar, spelling and punctuation only. Change nothing else.', 'Fixing'))
				.addItem('continue', item('Continue writing', 'Continue from here with the next sentence or two, following where the post is going. Do not invent facts.', 'Writing'));
		},
	};

	function openInline() {
		const crepe = host.crepe();
		if (!crepe) return;
		crepe.editor.action((ctx) => {
			const { from, to } = ctx.get(editorViewCtx).state.selection;
			useAIInstructionTooltipAPI(ctx).show(from, to);
		});
	}

	// ----- panel -----

	function openPanel() {
		if (layout.pane() !== 'claude') layout.setPane('claude');
	}

	/**
	 * Loads the open tab's conversation. A second call while it loads waits for the same load, so
	 * a message sent right after switching tabs (a chip) can't be wiped by the load finishing later.
	 */
	let loading: Promise<void> = Promise.resolve();
	let sending = false;
	let loadGen = 0;
	function load(force = false): Promise<void> {
		const k = currentKey();
		if (!k || (loadedFor === k && !force)) return loading;
		loadedFor = k;
		const gen = ++loadGen;
		items = [];
		failed = null;
		renderAll();
		return (loading = loadThread(k, gen));
	}

	async function loadThread(k: string, gen: number) {
		try {
			if (!agentList.length) agentList = await (await fetch('/__writer/ai/agents')).json();
			renderTabs();
			const res = await fetch(`/__writer/ai/thread?${qs(k)}`);
			const body = await res.json();
			if (currentKey() !== k || gen !== loadGen) return;
			items = body.display ?? [];
			setUsage(body.cost ?? 0, body.context ?? 0);
			renderAll();
			refreshTabs();
			runCheck();
			refreshTodo();
			if (body.busy) attach(k);
		} catch (err) {
			host.toast((err as Error).message, true);
		}
	}

	// ----- tabs -----

	/** One tab per agent; a dot marks tabs with a conversation, a pulse those still answering. */
	function renderTabs() {
		tabsEl.replaceChildren(
			...agentList.map((a) => {
				const b = document.createElement('button');
				b.type = 'button';
				b.role = 'tab';
				b.dataset.mode = a.id;
				b.textContent = a.label;
				if (a.label.includes(' ')) b.dataset.short = a.label.split(' ')[0];
				b.title = `${a.intro} (${a.model}, ${a.effort} effort)`;
				b.setAttribute('aria-selected', String(a.id === mode));
				b.tabIndex = a.id === mode ? 0 : -1;
				b.addEventListener('click', () => switchMode(a.id));
				return b;
			}),
		);
		const a = info();
		$('claude-menu-info').textContent = a ? `${a.label} tab · Claude ${a.model}, ${a.effort} effort` : '';
		$('claude-menu-info').title = a ? `Change it in .env: WRITER_MODEL_${a.id.toUpperCase()}, WRITER_EFFORT_${a.id.toUpperCase()}.` : '';
		renderIntro();
		renderStarters();
		paintTabs();
	}

	// Tabs act like a tablist: arrow keys move between them, Home and End go to the ends.
	tabsEl.addEventListener('keydown', (e) => {
		const tabs = [...tabsEl.querySelectorAll<HTMLButtonElement>('button[role=tab]')];
		const at = tabs.indexOf(document.activeElement as HTMLButtonElement);
		if (at < 0) return;
		const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: tabs.length - 1 }[e.key];
		if (to === undefined) return;
		e.preventDefault();
		const next = tabs[(to + tabs.length) % tabs.length];
		switchMode(next.dataset.mode!);
		// The tabs are drawn again on a switch: keep focus on the one now selected.
		tabsEl.querySelector<HTMLButtonElement>(`button[data-mode="${next.dataset.mode}"]`)?.focus();
	});

	/** The current tab's own starters, as one quiet row above the box once the tab has a conversation. */
	function renderStarters() {
		const a = info();
		const list = a?.starters ?? [];
		startersEl.replaceChildren(
			...list.map((st) => {
				const b = document.createElement('button');
				b.type = 'button';
				b.textContent = st.label;
				b.disabled = busy || !host.slug();
				b.addEventListener('click', () => send(st.message, st.label));
				return b;
			}),
		);
		startersEl.hidden = !list.length || !items.length;
	}

	/** Tab badges: open suggestions as a count, a dot for a reply he hasn't seen. */
	let tabState: Record<string, { messages: number; open: number; busy: boolean }> = {};
	/** The open tab's count comes from what's on screen, so it follows Apply and Dismiss at once. */
	function countHere() {
		const open = items.filter((it) => it.kind === 'card' && it.status === 'open').length;
		tabState[mode] = { messages: items.filter((it) => it.kind === 'user').length, busy: tabState[mode]?.busy ?? false, open };
		paintTabs();
	}
	function paintTabs() {
		for (const b of tabsEl.querySelectorAll<HTMLButtonElement>('button')) {
			const m = b.dataset.mode!;
			const s = tabState[m];
			b.classList.toggle('has', !!s?.messages);
			b.classList.toggle('answering', !!s?.busy && m !== mode);
			b.classList.toggle('unseen', unseen.has(m) && m !== mode);
			if (s?.open) b.dataset.count = String(s.open);
			else delete b.dataset.count;
			const extra = [s?.open ? `${s.open} open suggestion${s.open === 1 ? '' : 's'}` : '', unseen.has(m) && m !== mode ? 'a new reply' : ''].filter(Boolean);
			const a = agentList.find((x) => x.id === m);
			if (a) b.title = `${a.intro} (${a.model}, ${a.effort} effort)${extra.length ? `. ${extra.join(', ')}.` : ''}`;
		}
	}

	async function refreshTabs() {
		const slug = host.slug();
		if (!slug) return;
		const state = await fetch(`/__writer/ai/overview?slug=${encodeURIComponent(slug)}`)
			.then((r) => r.json())
			.catch(() => ({}));
		if (host.slug() !== slug) return;
		// A tab that was answering and now isn't, while he looks elsewhere, has a reply he hasn't seen.
		for (const [m, s] of Object.entries(state as typeof tabState)) {
			if (wasBusy[m] && !s.busy && m !== mode) unseen.add(m);
		}
		wasBusy = Object.fromEntries(Object.entries(state as typeof tabState).map(([m, s]) => [m, s.busy]));
		tabState = state;
		paintTabs();
		// Keep watching while another tab is still answering.
		clearTimeout(pollTimer);
		if (Object.entries(tabState).some(([m, s]) => s.busy && m !== mode)) pollTimer = window.setTimeout(refreshTabs, 2500);
	}

	/** Shows another tab's conversation. A reply running in the old tab carries on. */
	function switchMode(next: string) {
		if (next === mode && loadedFor === currentKey()) return;
		following?.abort();
		following = null;
		setBusy(false);
		endReview();
		mode = next;
		unseen.delete(mode);
		const slug = host.slug();
		if (slug) localStorage.setItem(modeKey(slug), mode);
		stick = true;
		loadedFor = null;
		items = [];
		failed = null;
		renderTabs();
		renderAll();
		setUsage(0, 0);
		if (!searchRow.hidden) closeSearch();
		runCheck();
		load();
	}

	/** The empty tab: what it does, and buttons to start it. */
	function renderIntro() {
		const a = info();
		if (!a) return;
		intro.replaceChildren();
		const p = document.createElement('p');
		p.innerHTML = `<strong>${escapeHtml(a.label)}.</strong> ${escapeHtml(a.intro)}`;
		intro.append(p);
		if (a.id === 'chat') {
			const tip = document.createElement('p');
			tip.className = 'tip';
			tip.innerHTML = 'Claude is your editor, not your ghostwriter: nothing changes until you apply a card. To rewrite a passage in place, select it and press <kbd>Ctrl</kbd> <kbd>J</kbd>.';
			intro.append(tip);
		}
		if (a.starters.length) {
			const row = document.createElement('div');
			row.className = 'starters';
			for (const s of a.starters) {
				const b = document.createElement('button');
				b.type = 'button';
				b.className = 'primary';
				b.textContent = s.label;
				b.addEventListener('click', () => send(s.message, s.label));
				row.append(b);
			}
			intro.append(row);
		}
		const brief = document.createElement('p');
		brief.className = 'tip';
		brief.textContent = 'Every tab shares the brief, notes on this post that Claude keeps as you talk, and its Sources: files, text and pages you add for Claude to read.';
		intro.append(brief);
	}

	/** The header shows how much each new message re-reads (and, on the API, what the chat has cost). */
	function setUsage(cost: number, ctx: number) {
		total = cost;
		context = ctx;
		const share = Math.min(1, context / compactAt);
		const money = billing === 'api' && total > 0 ? `$${total < 0.01 ? total.toFixed(3) : total.toFixed(2)}` : '';
		costEl.querySelector<HTMLElement>('.meter-label')!.textContent = [context > 0 ? tokens(context) : '', money].filter(Boolean).join(' · ');
		costEl.querySelector<HTMLElement>('.meter-fill')!.style.width = `${Math.round(share * 100)}%`;
		costEl.classList.toggle('high', share >= 0.8);
		costEl.dataset.context = String(context);
		costEl.setAttribute('aria-valuenow', String(Math.round(share * 100)));
		costEl.setAttribute('aria-valuetext', `${tokens(context)} tokens of ${tokens(compactAt)} before compacting`);
		costEl.hidden = context <= 0 && !money;
		costEl.title = usageSummary();
		compactBtn.hidden = !items.some((it) => it.kind === 'user');
	}

	/** The meter's hover text without the breakdown: size, cost and model. */
	function usageSummary() {
		const a = info();
		return [
			`Context: about ${tokens(context)} tokens, re-read with each new message. At ${tokens(compactAt)} the chat is compacted automatically; Compact in the ⋯ menu does it now.`,
			billing === 'api' && total > 0 ? `This chat has cost about $${total.toFixed(2)}.` : billing === 'plan' ? 'Counted against your Claude plan.' : '',
			a ? `${a.label} tab: Claude ${a.model}, ${a.effort} effort.` : '',
		]
			.filter(Boolean)
			.join('\n');
	}

	type Block = { key: Item; sig: string; build: () => HTMLElement };

	/**
	 * The chat as blocks: one per item, except that a turn's activity lines become one block, and
	 * so do its brief notes, each where the first of them was.
	 */
	function blocks(): Block[] {
		const out: Block[] = [];
		const lastCompacted = items.findLastIndex((it) => it.kind === 'compacted');
		const lastMine = items.findLastIndex((it) => it.kind === 'user');
		const end = items.at(-1);
		let looked: Note[] | null = null;
		let noted: BriefNote[] | null = null;
		const lists: [Block, Item[]][] = [];
		items.forEach((it, i) => {
			if (it.kind === 'user') looked = noted = null;
			if (isActivity(it)) {
				if (looked) return void looked.push(it as Note);
				const list: Note[] = (looked = [it as Note]);
				const b: Block = { key: it, sig: '', build: () => renderActivity(list) };
				lists.push([b, list]);
				return void out.push(b);
			}
			if (it.kind === 'brief') {
				if (noted) return void noted.push(it);
				const list: BriefNote[] = (noted = [it]);
				const b: Block = { key: it, sig: '', build: () => renderBriefNotes(list) };
				lists.push([b, list]);
				return void out.push(b);
			}
			if (it.kind === 'card') return void out.push({ key: it, sig: sigOf([it]), build: () => renderCard(it) });
			const opts = {
				editable: i > lastCompacted,
				last: i === lastMine,
				// After a stop, Retry stays on his message; after an error, it's on the error.
				pinned: i === lastMine && end?.kind === 'note' && !end.error && !isActivity(end),
				retry: it === end && it.kind === 'note' && !!it.error && lastMine >= 0,
			};
			out.push({ key: it, sig: sigOf([it], `${i}:${+opts.editable}${+opts.last}${+opts.pinned}${+opts.retry}`), build: () => renderItem(it, i, opts) });
		});
		for (const [b, list] of lists) b.sig = sigOf(list);
		return out;
	}

	/**
	 * Draws the chat, keeping the element of every block that hasn't changed (ASH-65): appending a
	 * reply to a long chat touches only the new turn. Keeps his reading position unless he was at the bottom.
	 */
	function renderAll() {
		const keep = stick ? null : log.scrollTop;
		working.remove();
		failEl.remove();
		log.querySelectorAll(':scope > .card-group').forEach((g) => g.remove());
		const next = new Map<Item, { sig: string; el: HTMLElement }>();
		const els = blocks().map((b) => {
			const old = shown.get(b.key);
			const fresh = old && old.el.parentNode === log && (old.sig === b.sig || b.key === live);
			const el = fresh ? old.el : b.build();
			// A group that grew while he had it open stays open.
			if (!fresh && old?.el instanceof HTMLDetailsElement && el instanceof HTMLDetailsElement) el.open = old.el.open;
			next.set(b.key, { sig: b.sig, el });
			return el;
		});
		shown = next;
		const keepEls = new Set<Element>(els);
		for (const child of [...log.children]) if (!keepEls.has(child)) child.remove();
		let at = log.firstElementChild;
		for (const el of els) {
			if (el === at) at = at.nextElementSibling;
			else log.insertBefore(el, at);
		}
		renderGroups();
		if (review) paintReview(false);
		scheduleMarks();
		if (failed) log.append(renderFailure(failed));
		if (busy) log.append(working);
		intro.hidden = items.length > 0 || !!failed;
		startersEl.hidden = !startersEl.childElementCount || !items.length;
		countHere();
		if (keep === null) scrollDown(true);
		else {
			log.scrollTop = keep;
			if (busy) scrollDown(); // new content below: offer "↓ New"
		}
	}

	/**
	 * Server items that look the same as the ones on screen are swapped for those, so their
	 * elements (and the cards' click handlers, which hold the item) carry on.
	 */
	function adopt(next: Item[]): Item[] {
		return next.map((it, i) => (items[i] && items[i].kind === it.kind && sigOf([items[i]]) === sigOf([it]) ? items[i] : it));
	}

	/** Each reply's cards: everything between two of his messages. */
	function replies(): Card[][] {
		const out: Card[][] = [];
		let cur: Card[] = [];
		for (const it of items) {
			if (it.kind === 'user') {
				if (cur.length) out.push(cur);
				cur = [];
			} else if (it.kind === 'card') cur.push(it);
		}
		if (cur.length) out.push(cur);
		return out;
	}

	/**
	 * Before the cards of a reply with two or more: "5 suggestions · Apply all 3 edits · Review one
	 * by one". Gone once every card in it is handled.
	 */
	function renderGroups() {
		log.querySelectorAll('.card-group').forEach((g) => g.remove());
		if (busy) return;
		for (const cards of replies()) {
			const open = cards.filter((c) => c.status === 'open');
			const first = cardEl(cards[0]);
			if (cards.length < 2 || !open.length || !first) continue;
			const edits = open.filter((c) => c.tool === 'suggest_edit' && canApply(c));
			const bar = document.createElement('div');
			bar.className = 'card-group';
			const count = document.createElement('span');
			count.className = 'card-count';
			count.textContent = `${cards.length} suggestions${open.length < cards.length ? ` · ${open.length} open` : ''}`;
			bar.append(count);
			const button = (act: string, label: string, title: string, fn: () => void, primary = false) => {
				const b = document.createElement('button');
				b.type = 'button';
				b.dataset.act = act;
				b.className = primary ? 'primary small' : 'small';
				b.textContent = label;
				b.title = title;
				b.addEventListener('click', fn);
				bar.append(b);
			};
			if (edits.length >= 2) button('apply-all', `Apply all ${edits.length} edits`, 'Each one can be undone on its card.', () => applyAll(edits), true);
			button('review', 'Review one by one', 'Step through them: J and K move, A applies, D dismisses, Esc stops.', () => startReview(open));
			first.before(bar);
		}
	}

	// ----- review mode: step through a reply's suggestions, one at a time (ASH-64) -----

	const reviewBar = $('claude-review');
	const reviewPos = $('claude-review-pos');
	const reviewApply = $<HTMLButtonElement>('claude-review-apply');
	const reviewDismiss = $<HTMLButtonElement>('claude-review-dismiss');
	const reviewCard = () => (review ? cardById(review.ids[review.at]) : null);
	const smooth = (): ScrollBehavior => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');

	function startReview(cards: Card[]) {
		if (!cards.length) return;
		review = { ids: cards.map((c) => c.id), at: 0 };
		pane.classList.add('reviewing');
		reviewBar.hidden = false;
		paintReview();
		reviewBar.focus();
	}

	function endReview() {
		if (!review) return;
		review = null;
		pane.classList.remove('reviewing');
		reviewBar.hidden = true;
		log.querySelectorAll('.card.current').forEach((c) => c.classList.remove('current'));
		setMark('claude-focus', []);
	}

	/**
	 * Marks the current card and fills in the bar. `move`: also scroll the chat to the card and
	 * the post to its passage (`scrollPost: false` when he just clicked that passage).
	 */
	function paintReview(move = true, scrollPost = true) {
		if (!review) return;
		const card = reviewCard();
		if (!card) return endReview();
		log.querySelectorAll('.card.current').forEach((c) => c.classList.remove('current'));
		const el = cardEl(card);
		el?.classList.add('current');
		const open = card.status === 'open';
		reviewPos.textContent = `Suggestion ${review.at + 1} of ${review.ids.length}${open ? '' : ` · ${statusLabel(card)}`}`;
		const removing = card.tool === 'suggest_edit' && !String(card.input.replacement ?? '').trim();
		reviewApply.textContent =
			card.tool === 'comment' ? 'Done' : card.tool === 'insert_text' ? (card.input.after ? 'Insert' : 'Add') : removing ? 'Remove' : 'Apply';
		reviewApply.disabled = !open || !canApply(card);
		reviewApply.title = card.tool === 'set_field' ? 'Pick one of the options on the card.' : open && !canApply(card) ? "This passage isn't in the post anymore." : 'A';
		reviewDismiss.disabled = !open;
		if (!move) return;
		el?.scrollIntoView({ block: 'nearest', behavior: smooth() });
		peek(card, scrollPost);
	}

	function stepReview(by: number) {
		if (!review) return;
		const n = review.ids.length;
		review.at = (review.at + by + n) % n;
		paintReview();
	}

	/** Applies or dismisses the current card, then moves on to the next one still open. */
	function actOnReview(what: 'apply' | 'dismiss') {
		const card = reviewCard();
		if (!review || !card || card.status !== 'open') return;
		if (what === 'dismiss') dismissCard(card);
		else if (!canApply(card)) return host.toast(card.tool === 'set_field' ? 'Pick one of the options on the card.' : "This passage isn't in the post anymore.", true);
		else if (card.tool === 'suggest_edit') applyEdit(card);
		else if (card.tool === 'insert_text') applyInsert(card);
		else setStatus(card, 'applied');
		if (card.status === 'open') return; // it couldn't be applied; a toast says why
		const n = review.ids.length;
		for (let k = 1; k < n; k++) {
			const i = (review.at + k) % n;
			if (cardById(review.ids[i])?.status === 'open') {
				review.at = i;
				paintReview();
				reviewBar.focus();
				return;
			}
		}
		endReview();
		host.toast(n === 1 ? 'That was the only suggestion.' : `That's all ${n} suggestions.`);
		input.focus();
	}

	$('claude-review-prev').addEventListener('click', () => stepReview(-1));
	$('claude-review-next').addEventListener('click', () => stepReview(1));
	reviewApply.addEventListener('click', () => actOnReview('apply'));
	reviewDismiss.addEventListener('click', () => actOnReview('dismiss'));
	$('claude-review-close').addEventListener('click', () => {
		endReview();
		input.focus();
	});
	// J, K, A, D and Esc, wherever he is, unless he's typing. Capture, so Esc leaves review
	// before anything else (in a narrow window, layout.ts would close the panel).
	window.addEventListener(
		'keydown',
		(e) => {
			if (!review || e.ctrlKey || e.metaKey || e.altKey) return;
			const t = e.target as HTMLElement | null;
			if (t?.closest?.('input, textarea, select, [contenteditable="true"], dialog, .overlay, [role="menu"]')) return;
			const run: Record<string, () => void> = {
				j: () => stepReview(1),
				k: () => stepReview(-1),
				a: () => actOnReview('apply'),
				d: () => actOnReview('dismiss'),
				escape: () => {
					endReview();
					input.focus();
				},
			};
			const fn = run[e.key.toLowerCase()];
			if (!fn || (e.shiftKey && e.key !== 'Escape')) return;
			e.preventDefault();
			e.stopPropagation();
			fn();
		},
		true,
	);

	// ----- from the post to the card -----

	/** The open card whose marked passage holds `pos`; the smallest, if passages overlap. */
	function cardAt(view: EditorView, pos: number): Card | null {
		let best: Card | null = null;
		let size = Infinity;
		for (const el of log.querySelectorAll<HTMLElement>('.card.open[data-id]')) {
			const card = cardById(el.dataset.id!);
			if (!card || !quoteOf(card)) continue;
			const hit = findQuote(view.state.doc, quoteOf(card));
			if (hit && hit.from <= pos && pos <= hit.to && hit.to - hit.from < size) {
				best = card;
				size = hit.to - hit.from;
			}
		}
		return best;
	}

	/** Scrolls the chat to a card and flashes it; in review mode, makes it the current one. */
	function locate(card: Card) {
		const el = cardEl(card);
		if (!el) return;
		const i = review?.ids.indexOf(card.id) ?? -1;
		if (review && i >= 0) {
			review.at = i;
			paintReview(true, false);
		} else el.scrollIntoView({ block: 'center', behavior: smooth() });
		el.classList.remove('located');
		void el.offsetWidth; // restart the flash
		el.classList.add('located');
		window.setTimeout(() => el.classList.remove('located'), 1600);
	}

	// Clicking a marked passage in the post (with the panel open) finds its card.
	document.addEventListener('click', (e) => {
		if (layout.pane() !== 'claude' || !(e.target as Element | null)?.closest?.('#editor .ProseMirror')) return;
		withView((view) => {
			if (!view.state.selection.empty) return; // he's selecting text, not pointing
			const at = view.posAtCoords({ left: e.clientX, top: e.clientY });
			const card = at && cardAt(view, at.pos);
			if (card) locate(card);
		});
	});

	function nearBottom() {
		return log.scrollHeight - log.scrollTop - log.clientHeight < 48;
	}
	log.addEventListener('scroll', () => {
		stick = nearBottom();
		if (stick) jumpBtn.hidden = true;
	});
	/** Scrolls to new content if he's following along (or `force`); otherwise offers "↓ New". */
	function scrollDown(force = false) {
		if (force || stick) {
			log.scrollTop = log.scrollHeight;
			stick = true;
			jumpBtn.hidden = true;
		} else {
			jumpBtn.style.bottom = `${(log.parentElement!.querySelector('.composer') as HTMLElement).offsetHeight + 10}px`;
			jumpBtn.hidden = false;
		}
	}
	jumpBtn.addEventListener('click', () => scrollDown(true));

	// Copy on a reply's code block: the code only, as plain text.
	log.addEventListener('click', (e) => {
		const b = (e.target as Element).closest<HTMLButtonElement>('.code-copy');
		const code = b?.parentElement?.querySelector('pre')?.textContent;
		if (!b || code == null) return;
		navigator.clipboard.writeText(code.replace(/\n$/, '')).then(
			() => {
				b.textContent = 'Copied';
				window.setTimeout(() => (b.textContent = 'Copy'), 1500);
			},
			() => host.toast("Couldn't copy.", true),
		);
	});

	/** A quiet line at the bottom while Claude is still working, even after it starts writing. */
	const working = document.createElement('div');
	working.className = 'msg thinking';
	function setWorking(text: string) {
		if (working.textContent !== text) working.textContent = text;
		if (log.lastElementChild !== working) log.append(working); // always the last thing in the chat
	}

	function renderItem(
		it: Item,
		index = -1,
		opts: { editable?: boolean; last?: boolean; pinned?: boolean; retry?: boolean } = {},
	): HTMLElement {
		if (it.kind === 'card') return renderCard(it);
		if (it.kind === 'compacted') return renderCompacted(it);
		if (it.kind === 'brief') return renderBriefNotes([it]);
		if (it.kind === 'note') {
			if (it.error) {
				const p = plainError(it.text);
				return renderError(p.plain, opts.retry ? retryLast : null, p.detail);
			}
			const el = document.createElement('div');
			el.className = isActivity(it) ? 'msg note activity' : 'msg note';
			el.textContent = it.text;
			return el;
		}
		const turn = document.createElement('div');
		turn.className = `turn ${it.kind === 'user' ? 'mine' : 'theirs'}`;
		if (index >= 0) turn.dataset.index = String(index);
		const el = document.createElement('div');
		el.className = `msg ${it.kind}`;
		if (it.kind === 'assistant') {
			el.innerHTML = render(it.text);
			decorateCode(el);
		} else el.textContent = it.text;
		const actions = document.createElement('div');
		actions.className = 'msg-actions';
		const action = (label: string, title: string, fn: () => void) => {
			const b = document.createElement('button');
			b.type = 'button';
			b.textContent = label;
			b.title = title;
			b.addEventListener('click', fn);
			actions.append(b);
		};
		if (it.kind === 'user' && index >= 0) {
			if (opts.editable) action('Edit', 'Change this message and send it again', () => startEdit(turn, it, index));
			if (opts.last) action('Retry', 'Send this message again', () => resend(index, it.message ?? it.text, it.message ? it.text : undefined, it.selection));
			// After a stop, Retry stays visible without hovering.
			if (opts.pinned) turn.classList.add('last-mine');
		}
		action('Copy', it.kind === 'user' ? 'Copy this message' : 'Copy this reply as Markdown', () =>
			navigator.clipboard.writeText(it.kind === 'user' ? (it.message ?? it.text) : it.text).then(
				() => host.toast('Copied.'),
				() => host.toast("Couldn't copy.", true),
			),
		);
		const shownAt = it.at ? when(it.at) : '';
		if (shownAt) {
			const t = document.createElement('time');
			t.dateTime = it.at!;
			t.textContent = shownAt;
			t.title = new Date(it.at!).toLocaleString();
			actions.prepend(t);
		}
		turn.append(el, actions);
		return turn;
	}

	/** Retry after an error: sends his last message again, in place of the failed turn. */
	function retryLast() {
		const i = items.findLastIndex((it) => it.kind === 'user');
		const m = items[i] as Mine | undefined;
		if (m) resend(i, m.message ?? m.text, m.message ? m.text : undefined, m.selection);
	}

	/** An error in the chat (ASH-65): what went wrong, and Retry when there's something to retry. */
	function renderError(message: string, retry: (() => void) | null, detail?: string): HTMLElement {
		const el = document.createElement('div');
		el.className = 'msg error';
		el.setAttribute('role', 'alert');
		const text = document.createElement('span');
		text.className = 'error-text';
		text.textContent = message;
		el.append(text);
		if (detail) {
			const more = document.createElement('details');
			more.className = 'error-detail';
			const summary = document.createElement('summary');
			summary.textContent = 'Details';
			const code = document.createElement('code');
			code.textContent = detail;
			more.append(summary, code);
			el.append(more);
		}
		if (retry) {
			const b = document.createElement('button');
			b.type = 'button';
			b.className = 'small';
			b.dataset.act = 'retry';
			b.textContent = 'Retry';
			b.title = 'Send your last message again';
			b.addEventListener('click', retry);
			el.append(b);
		}
		return el;
	}

	/** The error of a reply that never reached the saved chat: always the last thing but the status line. */
	function renderFailure(f: NonNullable<typeof failed>) {
		failEl = renderError(
			f.message,
			() => {
				failed = null;
				failEl.remove();
				f.retry();
			},
			f.detail,
		);
		failEl.classList.add('failed');
		return failEl;
	}

	/**
	 * A turn's activity as one quiet line (ASH-65): a single read shows as itself; more become
	 * "Looked at 4 sources ▸", which opens the list.
	 */
	function renderActivity(list: Note[]): HTMLElement {
		if (list.length === 1) return renderItem(list[0]);
		const el = document.createElement('details');
		el.className = 'activity';
		const summary = document.createElement('summary');
		const blocked = list.filter((n) => n.text.endsWith('(blocked)')).length;
		summary.textContent = `Looked at ${list.length} sources${blocked ? ` · ${blocked} blocked` : ''}`;
		const ul = document.createElement('ul');
		for (const n of list) {
			const li = document.createElement('li');
			li.textContent = n.text;
			ul.append(li);
		}
		el.append(summary, ul);
		return el;
	}

	/**
	 * A turn's notes in the brief and profile as one quiet line (ASH-65): "Noted 3 things in the
	 * brief ▸" opens to what changed, with a button to open the brief itself.
	 */
	function renderBriefNotes(list: BriefNote[]): HTMLElement {
		const el = document.createElement('details');
		el.className = 'brief-notes';
		const summary = document.createElement('summary');
		summary.textContent = briefSummary(list);
		el.append(summary);
		const body = document.createElement('div');
		body.className = 'brief-body';
		for (const it of list) {
			const note = document.createElement('div');
			note.className = 'brief-note';
			const head = document.createElement('span');
			head.className = 'brief-head';
			head.textContent = `${it.target === 'brief' ? 'Brief' : 'About you'} · ${it.section}`;
			note.append(head);
			for (const [sign, lines] of [['+', it.added], ['−', it.removed]] as const) {
				for (const text of lines) {
					const line = document.createElement('span');
					line.className = sign === '+' ? 'added' : 'removed';
					line.textContent = `${sign} ${text}`;
					note.append(line);
				}
			}
			body.append(note);
		}
		const open = document.createElement('div');
		open.className = 'brief-open';
		for (const target of ['brief', 'profile'] as const) {
			if (!list.some((it) => it.target === target)) continue;
			const b = document.createElement('button');
			b.type = 'button';
			b.className = 'small quiet';
			b.dataset.act = `open-${target}`;
			b.textContent = target === 'brief' ? 'Open the brief' : 'Open what Claude knows about you';
			b.addEventListener('click', () => openNotes(target));
			open.append(b);
		}
		body.append(open);
		el.append(body);
		return el;
	}

	/** "Noted 3 things in the brief", "Noted 1 thing about you", or both. */
	function briefSummary(list: BriefNote[]) {
		const count = (t: BriefNote['target']) => list.filter((b) => b.target === t).reduce((n, b) => n + b.added.length + b.removed.length, 0);
		const things = (n: number) => `${n} thing${n === 1 ? '' : 's'}`;
		const brief = count('brief');
		const me = count('profile');
		const what = [brief ? `${things(brief)} in the brief` : '', me ? `${things(me)} about you` : ''].filter(Boolean).join(' and ');
		const removedOnly = list.every((b) => !b.added.length);
		return `${removedOnly ? 'Took out' : 'Noted'} ${what || 'nothing'}`;
	}

	/** A divider where the conversation was compacted; the summary opens below it. */
	function renderCompacted(it: Compacted): HTMLElement {
		const el = document.createElement('details');
		el.className = 'compacted';
		const label = document.createElement('summary');
		label.textContent = `${it.trigger === 'auto' ? 'Conversation compacted' : 'Compacted'} · ${tokens(it.before)} → ${tokens(it.after)} tokens`;
		label.title = 'Claude carries on from a summary of everything above. Click to read it.';
		const body = document.createElement('div');
		body.className = 'compact-summary';
		body.innerHTML = render(it.summary);
		decorateCode(body);
		el.append(label, body);
		return el;
	}

	// ----- cards -----

	/** Small icons for the cards' secondary actions. */
	const ICONS: Record<string, string> = {
		show: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
		dismiss: '<path d="M6 6l12 12M18 6 6 18"/>',
		copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
	};

	/** What a card is about, on one line: for collapsed cards. */
	function cardSummary(card: Card): string {
		const x = card.input;
		const one = (s: unknown) => plainMarkdown(String(s ?? '')).replace(/\s+/g, ' ');
		switch (card.tool) {
			case 'suggest_edit':
				return String(x.replacement ?? '').trim() ? `${one(x.quote)} → ${one(x.replacement)}` : `Remove “${one(x.quote)}”`;
			case 'comment':
				return `“${one(x.quote)}”: ${one(x.note)}`;
			case 'insert_text':
				return `${x.after ? `After “${one(x.after)}”` : 'At the end'}: ${one(x.markdown)}`;
			case 'set_field':
				return `${x.field === 'title' ? 'Title' : 'Description'}${card.value ? `: “${card.value}”` : ' options'}`;
		}
		return card.tool;
	}

	function statusLabel(card: Card) {
		if (card.status === 'applied') return card.tool === 'comment' ? 'Done' : 'Applied';
		if (card.kept) return 'Kept yours';
		return card.rejected ? 'Dismissed · not again' : card.later ? 'Dismissed · in To do' : 'Dismissed';
	}

	/**
	 * A suggestion from Claude (ASH-64). Open cards are compact: the change itself, then one line
	 * with what kind of card it is, the reason, and the actions. Applied and dismissed cards
	 * collapse to one line that opens the card again.
	 */
	function renderCard(card: Card): HTMLElement {
		const el = document.createElement('div');
		el.className = `card ${card.tool} ${card.status}`;
		el.dataset.id = card.id;
		const open = card.status === 'open';
		if (open && (card.input.quote || card.input.after)) {
			el.addEventListener('mouseenter', () => focusPassage(card));
			el.addEventListener('mouseleave', () => focusPassage(null));
		}
		const { input: x } = card;
		const para = (cls: string, text: string, html = false) => {
			const p = document.createElement('div');
			p.className = cls;
			if (html) p.innerHTML = text;
			else p.textContent = text;
			return p;
		};
		const body = document.createElement('div');
		body.className = 'card-body';
		const actions = document.createElement('div');
		actions.className = 'card-actions';
		/** `act` names a button for the code and the tests, whatever its label says. */
		const button = (act: string, label: string, fn: () => void, primary = false) => {
			const b = document.createElement('button');
			b.type = 'button';
			b.dataset.act = act;
			b.textContent = label;
			b.className = primary ? 'primary small' : 'small';
			b.addEventListener('click', fn);
			actions.append(b);
			return b;
		};
		/** A small icon button. Its label is hidden text, so screen readers still read it. */
		const icon = (act: 'show' | 'dismiss' | 'copy', label: string, title: string, fn: () => void) => {
			const b = document.createElement('button');
			b.type = 'button';
			b.dataset.act = act;
			b.className = 'icon';
			b.title = title;
			b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[act]}</svg><span class="vh">${label}</span>`;
			b.addEventListener('click', fn);
			actions.append(b);
			return b;
		};
		const dismiss = () => icon('dismiss', 'Dismiss', 'Dismiss: set it aside for now (D)', () => dismissCard(card));
		/** What kind of card this is, where the change itself doesn't say. */
		let kind = '';
		let why = '';

		switch (card.tool) {
			case 'suggest_edit': {
				const removing = !String(x.replacement ?? '').trim();
				if (removing) kind = 'Remove';
				body.append(removing ? para('before', x.quote) : diffView(x.quote, x.replacement));
				why = x.reason ?? '';
				if (open) {
					const apply = button('apply', removing ? 'Remove' : 'Apply', () => applyEdit(card), true);
					icon('show', 'Show', 'Show it in the post', () => show(card));
					dismiss();
					if (!canApply(card)) {
						apply.disabled = true;
						apply.title = "This passage isn't in the post anymore.";
					}
				}
				break;
			}
			case 'comment': {
				kind = 'Note';
				body.append(para('quote', x.quote), para('note', render(x.note), true));
				if (open) {
					button('apply', 'Done', () => setStatus(card, 'applied'));
					icon('show', 'Show', 'Show it in the post', () => show(card));
					dismiss();
				}
				break;
			}
			case 'insert_text': {
				kind = x.after ? `Insert after “${trim(x.after, 48)}”` : 'Add at the end';
				body.append(para('insert', render(x.markdown), true));
				if (open) {
					button('apply', x.after ? 'Insert' : 'Add', () => applyInsert(card), true);
					icon('copy', 'Copy', 'Copy the text', () => navigator.clipboard.writeText(x.markdown).then(() => host.toast('Copied.')));
					dismiss();
				}
				break;
			}
			case 'set_field': {
				kind = x.field === 'title' ? 'Title options' : 'Description options';
				const list = document.createElement('div');
				list.className = 'options';
				for (const option of x.options as string[]) {
					const b = document.createElement('button');
					b.type = 'button';
					b.className = 'option';
					b.textContent = option;
					b.disabled = !open;
					b.addEventListener('click', () => {
						host.setField(x.field, option);
						host.saved();
						setStatus(card, 'applied', { value: option });
						host.toast(`${x.field === 'title' ? 'Title' : 'Description'} updated.`);
					});
					list.append(b);
				}
				body.append(list);
				// Turning down the options keeps his own, which settles it for every tab. With nothing of his
				// own to keep, it's a plain Dismiss (decision 0021).
				if (open && currentField(card))
					button('keep', 'Keep mine', () => dismissCard(card)).title =
						`Keep “${trim(currentField(card)!, 80)}”. No tab will offer ${x.field === 'title' ? 'titles' : 'descriptions'} again unless you ask.`;
				else if (open) dismiss();
				break;
			}
		}

		if (open) {
			const foot = document.createElement('div');
			foot.className = 'card-foot';
			const text = document.createElement('div');
			text.className = 'why';
			if (kind) {
				const k = document.createElement('span');
				k.className = 'card-kind';
				k.textContent = kind;
				text.append(k);
			}
			if (why) text.append(document.createTextNode(why));
			foot.append(text, actions);
			el.append(body, foot);
			return el;
		}

		// Applied or dismissed: one line that opens the card, and what can still be done with it.
		el.classList.add('collapsed');
		const line = document.createElement('div');
		line.className = 'card-line';
		const toggle = document.createElement('button');
		toggle.type = 'button';
		toggle.className = 'card-toggle';
		toggle.setAttribute('aria-expanded', 'false');
		toggle.title = 'Show the whole suggestion';
		const state = document.createElement('span');
		state.className = 'card-status';
		state.textContent = statusLabel(card);
		const sum = document.createElement('span');
		sum.className = 'card-sum';
		sum.textContent = cardSummary(card);
		toggle.append(state, sum);
		toggle.addEventListener('click', () => toggle.setAttribute('aria-expanded', String(el.classList.toggle('expanded'))));
		line.append(toggle);
		const link = (act: string, label: string, title: string, fn: () => void) => {
			const b = document.createElement('button');
			b.type = 'button';
			b.dataset.act = act;
			b.className = 'card-never';
			b.textContent = label;
			b.title = title;
			b.addEventListener('click', fn);
			actions.append(b);
		};
		if (card.status === 'applied' && undos.has(card.id)) link('undo', 'Undo', 'Put the passage back as it was', () => undo(card));
		// Dismissing only sets a card aside. Keeping it for later, or never seeing it again, are separate choices.
		if (card.status === 'dismissed' && !card.rejected && !card.later && !card.kept) {
			link('later', 'Save for later', "Adds this to To do, so you don't lose it. Every tab sees it.", () => setStatus(card, 'dismissed', { later: true }));
			link('never', "Don't suggest again", 'Adds this to Rejected in the brief, so no tab suggests it again. You can remove it there.', () =>
				setStatus(card, 'dismissed', { reject: true }),
			);
		}
		if (actions.childElementCount) line.append(actions);
		if (kind) body.prepend(para('card-kind', kind));
		if (why) body.append(para('why', why));
		el.append(line, body);
		return el;
	}

	/** A title or description card's field as it is now, if he has written one. */
	function currentField(card: Card): string | null {
		if (card.tool !== 'set_field') return null;
		return host.post()[card.input.field === 'description' ? 'description' : 'title']?.trim() || null;
	}

	/**
	 * Dismiss. On title and description options with a value of his own, that means Keep mine: it
	 * settles the field for every tab (decision 0021).
	 */
	function dismissCard(card: Card) {
		const kept = currentField(card);
		return setStatus(card, 'dismissed', kept ? { value: kept } : {});
	}

	const cardEl = (card: Card) => log.querySelector<HTMLElement>(`.card[data-id="${CSS.escape(card.id)}"]`);
	const cardById = (id: string) => items.find((i): i is Card => i.kind === 'card' && i.id === id) ?? null;

	/** Whether a card's Apply (or Insert) can find its place in the post. */
	function canApply(card: Card) {
		if (card.tool === 'comment') return true;
		if (card.tool === 'set_field') return false;
		const where = card.tool === 'suggest_edit' ? card.input.quote : card.input.after;
		if (card.tool === 'insert_text' && !where) return true;
		return !!withView((view) => findQuote(view.state.doc, String(where ?? '')));
	}

	function rerenderCard(card: Card) {
		const old = cardEl(card);
		if (old) {
			const el = renderCard(card);
			old.replaceWith(el);
			shown.set(card, { sig: sigOf([card]), el });
		}
		countHere();
		renderGroups();
		if (review) paintReview(false);
	}

	async function setStatus(card: Card, status: CardStatus, how: { reject?: boolean; later?: boolean; value?: string } = {}) {
		card.status = status;
		if (how.reject) card.rejected = true;
		else if (how.later) card.later = true;
		if (how.value !== undefined) {
			card.value = how.value;
			if (status === 'dismissed') card.kept = true;
		}
		rerenderCard(card);
		const k = currentKey();
		if (!k) return;
		const ok = await fetch(`/__writer/ai/card?${qs(k)}`, { method: 'POST', body: JSON.stringify({ id: card.id, status, ...how }) })
			.then((r) => r.ok)
			.catch(() => false);
		if (!ok) return host.toast("Couldn't save the card's status.", true);
		if (how.later) {
			refreshTodo();
			host.toast('Saved to To do.');
		}
	}

	function show(card: Card) {
		const ok = withView((view) => {
			const hit = findQuote(view.state.doc, card.input.quote ?? card.input.after ?? '');
			if (!hit) return false;
			reveal(view, hit.from, hit.to);
			return true;
		});
		if (!ok) host.toast("Can't find that passage in the post anymore.", true);
	}

	function parse(ctx: any, markdown: string): PMNode | null {
		try {
			return ctx.get(parserCtx)(markdown) as PMNode;
		} catch {
			return null;
		}
	}

	/** Selects what a card put in (or places the cursor where it removed text) and dispatches. */
	function commit(view: EditorView, tr: Transaction, at: Applied | { from: number; to: number }) {
		const $from = tr.doc.resolve(Math.min(at.from, tr.doc.content.size));
		const $to = tr.doc.resolve(Math.min(at.to, tr.doc.content.size));
		tr.setSelection(at.to > at.from ? TextSelection.between($from, $to) : TextSelection.near($from)).scrollIntoView();
		view.dispatch(tr);
		if (!review) view.focus(); // in review mode, J and K keep working
		host.saved(); // an Apply or Undo is saved at once, so a reload right after keeps it
	}

	/** Applies a suggested edit. Returns null on success, or why it couldn't. */
	function tryEdit(card: Card): string | null {
		let problem = "Can't find that passage in the post anymore.";
		const ok = withView((view, ctx) => {
			const hit = findQuote(view.state.doc, card.input.quote);
			if (!hit) return false;
			const text = String(card.input.replacement ?? '');
			let content = Fragment.empty;
			if (text.trim()) {
				const parsed = parse(ctx, text);
				if (!parsed) {
					problem = "Couldn't read the suggested text.";
					return false;
				}
				content = parsed.content;
			}
			const before = view.state.doc;
			const tr = view.state.tr;
			const done = replaceHit(tr, hit, content);
			if (!done) {
				problem = "This change doesn't fit there. Use Show and make it by hand.";
				return false;
			}
			undos.set(card.id, { before, after: tr.doc, at: done.from, inserted: plainText(tr.doc, done.from, done.to), original: done.original });
			commit(view, tr, done);
			return true;
		});
		return ok ? null : problem;
	}

	function applyEdit(card: Card) {
		const problem = tryEdit(card);
		if (problem) host.toast(problem, true);
		else setStatus(card, 'applied');
	}

	/** Applies every open edit from one reply, in order, and says what couldn't be applied. */
	async function applyAll(cards: Card[]) {
		let failed = 0;
		for (const card of cards) {
			if (card.status !== 'open') continue;
			if (tryEdit(card)) failed++;
			else await setStatus(card, 'applied');
		}
		renderAll();
		const applied = cards.length - failed;
		if (!failed) host.toast(`Applied ${applied} edit${applied === 1 ? '' : 's'}.`);
		else host.toast(`Applied ${applied} of ${cards.length}. ${failed === 1 ? "One passage isn't" : `${failed} passages aren't`} in the post anymore.`, true);
	}

	function applyInsert(card: Card) {
		const ok = withView((view, ctx) => {
			const parsed = parse(ctx, card.input.markdown);
			if (!parsed) return false;
			const { doc } = view.state;
			let at = doc.content.size;
			if (card.input.after) {
				const hit = findQuote(doc, card.input.after);
				if (!hit) return false;
				at = doc.resolve(hit.from).after(1); // after the top-level block holding the quote
			}
			const tr = view.state.tr.insert(at, parsed.content);
			const end = at + parsed.content.size;
			undos.set(card.id, { before: doc, after: tr.doc, at, inserted: plainText(tr.doc, at, end), original: Fragment.empty });
			commit(view, tr, { from: at, to: end });
			return true;
		});
		if (ok) setStatus(card, 'applied');
		else host.toast("Can't find where this goes anymore. Use Copy and paste it in.", true);
	}

	/**
	 * Undoes an applied card. If the post hasn't changed since, it goes back exactly; otherwise
	 * the card's text is found again and swapped back (not possible for a removal).
	 */
	function undo(card: Card) {
		const u = undos.get(card.id);
		if (!u) return;
		const ok = withView((view) => {
			const tr = view.state.tr;
			let at: { from: number; to: number } = { from: 0, to: 0 };
			if (view.state.doc.eq(u.after)) {
				tr.replaceWith(0, tr.doc.content.size, u.before.content);
				at = { from: u.at, to: u.at };
			} else {
				if (!u.inserted.trim()) return false;
				const hit = findQuote(view.state.doc, u.inserted);
				const done = hit && replaceHit(tr, hit, u.original);
				if (!done) return false;
				at = done;
			}
			commit(view, tr, at);
			return true;
		});
		if (ok) {
			undos.delete(card.id);
			setStatus(card, 'open');
			host.toast('Undone.');
		} else host.toast("The post has changed around this edit, so it can't be undone here. Use Ctrl+Z in the post.", true);
	}

	// ----- sending -----

	function currentSelection() {
		return (
			withView((view) => {
				const { from, to, empty } = view.state.selection;
				return empty ? '' : view.state.doc.textBetween(from, to, '\n\n');
			}) ?? ''
		);
	}

	function showSelection() {
		selection = currentSelection();
		selChip.hidden = !selection;
		selChip.querySelector('span')!.textContent = `Includes your selection: “${trim(selection, 70)}”`;
	}
	input.addEventListener('focus', showSelection);
	selChip.querySelector('button')!.addEventListener('click', () => {
		selection = '';
		selChip.hidden = true;
	});

	/**
	 * Sends a message; returns false (and says why) when it can't, so the caller keeps the text.
	 * With `rewindTo`, the conversation is first rewound to just before that message (edit, retry).
	 */
	async function send(message: string, label?: string, opts: { rewindTo?: number; selection?: string } = {}): Promise<boolean> {
		const slug = host.slug();
		if (!message.trim()) return false;
		if (!slug) {
			host.toast('Open or create a post first: each chat with Claude belongs to a post.', true);
			return false;
		}
		if (busy || sending) {
			host.toast('Claude is still answering. Wait, or press Stop.', true);
			return false;
		}
		// Busy from the first moment, so a second click can't send twice while this one gets going.
		sending = true;
		try {
			if (!(await checkReady(true))) {
				openPanel();
				return false;
			}
			await load();
		} finally {
			sending = false;
		}
		const sel = opts.rewindTo !== undefined ? opts.selection : selection;
		if (opts.rewindTo !== undefined) items = items.slice(0, opts.rewindTo);
		const mine: Mine = { kind: 'user', text: label || message, ...(label && label !== message ? { message } : {}), ...(sel ? { selection: sel } : {}) };
		items.push(mine);
		const at = items.length - 1;
		failed = null;
		stick = true;
		setBusy(true);
		renderAll();
		setWorking('Thinking…');
		// If it fails: send it again in place of the saved message, or afresh if it never got saved.
		const saved = () => {
			const i = items.findLastIndex((it) => it.kind === 'user');
			return i === at && (items[i] as Mine).text === mine.text;
		};
		const retry = () => (saved() ? resend(at, message, label, sel) : send(message, label, { selection: sel, rewindTo: opts.rewindTo }));
		const k = currentKey()!;
		const res = fetch(`/__writer/ai/chat?${qs(k)}`, {
			method: 'POST',
			body: JSON.stringify({
				message,
				label,
				post: host.post(),
				selection: sel,
				rewindTo: opts.rewindTo,
				...(CHECK_TABS.includes(mode) && issues.length ? { check: describeIssues(issues) } : {}),
			}),
		});
		setTimeout(refreshTabs, 300);
		await follow(k, res, { retry, saved, what: mine.text });
		return true;
	}

	/** Edit or Retry: rewinds to just before his message at `index` and sends `message` in its place. */
	function resend(index: number, message: string, label?: string, sel?: string) {
		return send(message, label, { rewindTo: index, selection: sel });
	}

	/** Re-attaches to a reply that is still running (after opening the post again, or a reload). */
	async function attach(k: string) {
		if (busy) return;
		setBusy(true);
		setWorking('Still answering…');
		await follow(k, fetch(`/__writer/ai/stream?${qs(k)}`), { retry: () => resync(k), saved: () => true });
	}

	/**
	 * Renders a reply's events as they arrive. Leaving (another post) just stops watching. The
	 * status line says what Claude is doing; a failure shows in the chat, with `retry` (ASH-65).
	 */
	async function follow(k: string, request: Promise<Response>, turn: { retry: () => void; saved: () => boolean; what?: string }) {
		following?.abort();
		const watching = (following = new AbortController());
		let reply: { item: Reply; el: HTMLElement } | null = null;
		let frame = 0;
		let error = '';
		const flush = () => {
			frame = 0;
			if (reply) {
				reply.el.innerHTML = render(reply.item.text);
				decorateCode(reply.el);
			}
			scrollDown();
		};
		/** Ends the paragraph being written: what comes next is a new item. */
		const close = () => {
			if (frame) flush();
			reply = null;
			live = null;
		};
		const add = (it: Item) => {
			items.push(it);
			renderAll();
		};
		try {
			const res = await request;
			if (res.status === 204) return; // it finished before we got here
			if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? res.statusText);
			const reader = res.body!.getReader();
			watching.signal.addEventListener('abort', () => reader.cancel().catch(() => {}));
			const decoder = new TextDecoder();
			let buffer = '';
			while (!watching.signal.aborted) {
				const { done, value } = await reader.read();
				if (done) break;
				buffer += decoder.decode(value, { stream: true });
				let nl: number;
				while ((nl = buffer.indexOf('\n')) >= 0) {
					const line = buffer.slice(0, nl).trim();
					buffer = buffer.slice(nl + 1);
					if (!line || watching.signal.aborted) continue;
					const event = JSON.parse(line);
					if (event.t === 'text') {
						if (!reply) {
							const it: Reply = { kind: 'assistant', text: '' };
							live = it;
							add(it);
							reply = { item: it, el: shown.get(it)!.el.querySelector<HTMLElement>('.msg')! };
						}
						setWorking('Writing…');
						reply.item.text += event.text;
						if (!frame) frame = requestAnimationFrame(flush);
					} else if (event.t === 'status') {
						setWorking(event.text);
					} else if (event.t === 'card') {
						close();
						add(event.card);
						setWorking('Writing suggestions…');
					} else if (event.t === 'activity') {
						close();
						add({ kind: 'note', text: event.text, ...(LOOKED.test(event.text) ? { activity: true } : {}) });
					} else if (event.t === 'error') {
						close();
						if (event.setup) {
							ready = false;
							showSetup(event.message);
						}
						error = event.message;
						add({ kind: 'note', text: event.message, error: true });
					} else if (event.t === 'compacting') {
						close();
						setWorking('Compacting the conversation…');
					} else if (event.t === 'compacted') {
						add(event.item);
					} else if (event.t === 'brief') {
						close();
						if (!event.item.added.length && !event.item.removed.length) continue;
						add(event.item);
						setWorking('Taking notes…');
						if (event.item.target === 'brief' && event.item.section === 'To do') refreshTodo();
					} else if (event.t === 'done') {
						setUsage(event.total, event.context ?? context);
					}
				}
			}
			close();
		} catch (err) {
			close();
			if (!watching.signal.aborted) error = (err as Error).message;
		} finally {
			if (following === watching) following = null;
			// Still on this post: show the conversation exactly as the server saved it (this also adds
			// Edit, Retry and Copy). On another post, that post's own state was loaded instead.
			// Busy until then, so nothing can be clicked on a chat that is about to be re-rendered.
			if (!watching.signal.aborted && currentKey() === k) {
				await resync(k, true);
				// An error the saved chat doesn't hold (the turn failed before it was saved) stays on screen.
				const end = items.at(-1);
				const saved = turn.saved();
				if (error && !(saved && end?.kind === 'note' && end.error)) {
					const what = turn.what && turn.what.length > 60 ? `${turn.what.slice(0, 60)}…` : turn.what;
					const p = plainError(error);
					failed = { message: saved || !what ? p.plain : `Couldn't send “${what}”. ${p.plain}`, detail: p.detail, retry: turn.retry };
					renderAll();
				}
				if (error && layout.pane() !== 'claude') host.toast(`Claude: ${error}`, true);
			}
			refreshTabs();
		}
	}

	/** Reloads the saved conversation without jumping the scroll position. `finished`: a reply just ended. */
	async function resync(k: string, finished = false) {
		try {
			const body = await (await fetch(`/__writer/ai/thread?${qs(k)}`)).json();
			if (currentKey() !== k) return;
			if (finished) setBusy(false);
			items = adopt(body.display ?? []);
			setUsage(body.cost ?? total, body.context ?? context);
			renderAll();
			if (body.busy) attach(k);
		} catch {
			if (finished) setBusy(false);
			renderAll();
		}
	}

	/** Stops the reply on the server; the stream then ends with "Stopped." */
	function stop() {
		const k = currentKey();
		if (k && busy) fetch(`/__writer/ai/stop?${qs(k)}`, { method: 'POST' });
	}

	/** Edit in place: the bubble becomes a text box; sending rewinds to just before it. */
	async function startEdit(turn: HTMLElement, it: Mine, index: number) {
		if (busy) return;
		const later = items.slice(index + 1).filter((x) => x.kind === 'user').length;
		const box = document.createElement('div');
		box.className = 'edit-box';
		const ta = document.createElement('textarea');
		ta.value = it.message ?? it.text;
		const note = document.createElement('div');
		note.className = 'edit-note';
		note.textContent = later
			? `Sending removes everything after this message: ${later} more of your message${later === 1 ? '' : 's'} and Claude's replies. Claude forgets them too.`
			: "Sending replaces Claude's reply to this message.";
		const row = document.createElement('div');
		row.className = 'edit-actions';
		const cancel = document.createElement('button');
		cancel.type = 'button';
		cancel.className = 'small quiet';
		cancel.textContent = 'Cancel';
		const save = document.createElement('button');
		save.type = 'button';
		save.className = 'small primary';
		save.textContent = 'Send';
		row.append(cancel, save);
		box.append(ta, note, row);
		const original = [...turn.children];
		turn.replaceChildren(box);
		ta.focus();
		ta.setSelectionRange(ta.value.length, ta.value.length);
		const close = () => turn.replaceChildren(...original);
		const submit = async () => {
			const text = ta.value.trim();
			if (!text) return;
			if (
				later &&
				!(await confirmDialog({
					title: 'Edit this message?',
					body: [
						`Everything after it is removed: ${later} more of your messages, Claude's replies and their cards. Claude forgets them too.`,
						'Cards you already applied stay in your post.',
					],
					confirm: 'Edit and send',
				}))
			)
				return;
			const sameAsChip = it.message !== undefined && text === it.message.trim();
			await resend(index, text, sameAsChip ? it.text : undefined, it.selection);
		};
		cancel.addEventListener('click', close);
		save.addEventListener('click', submit);
		ta.addEventListener('keydown', (e) => {
			if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
				e.preventDefault();
				submit();
			}
			if (e.key === 'Escape') {
				e.preventDefault();
				close();
			}
		});
	}

	function setBusy(on: boolean) {
		busy = on;
		sendBtn.hidden = on;
		stopBtn.hidden = !on;
		pane.classList.toggle('busy', on);
		if (!on) working.remove();
		for (const b of startersEl.querySelectorAll<HTMLButtonElement>('button')) b.disabled = on;
	}

	form.addEventListener('submit', async (e) => {
		e.preventDefault();
		const text = input.value;
		const sending = send(text);
		input.value = ''; // cleared at once so a double Enter can't send twice; restored if it wasn't sent
		autosize();
		if (!(await sending)) {
			if (!input.value) input.value = text;
			autosize();
			return;
		}
		selection = '';
		selChip.hidden = true;
	});

	/** With no post open there is nothing to chat about, so the panel says so instead of a dead input. */
	const placeholder = input.placeholder;
	function syncEnabled() {
		const open = !!host.slug();
		input.disabled = !open;
		input.placeholder = open ? placeholder : 'Open or create a post to talk to Claude about it.';
		sendBtn.disabled = !open;
		for (const b of startersEl.querySelectorAll<HTMLButtonElement>('button')) b.disabled = !open || busy;
	}
	syncEnabled();
	/** The message box grows with its text, up to the CSS max-height. */
	function autosize() {
		input.style.height = 'auto';
		input.style.height = `${input.scrollHeight + 2}px`;
	}
	input.addEventListener('input', autosize);
	input.addEventListener('keydown', (e) => {
		if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
			e.preventDefault();
			form.requestSubmit();
		}
		if (e.key === 'Escape' && busy) stop();
		// ↑ in an empty box edits his last message, as in most chat apps.
		if (e.key === 'ArrowUp' && !input.value && !busy && !e.isComposing) {
			const lastCompacted = items.findLastIndex((it) => it.kind === 'compacted');
			const i = items.findLastIndex((it) => it.kind === 'user');
			const turn = log.querySelector<HTMLElement>(`.turn.mine[data-index="${i}"]`);
			if (i > lastCompacted && turn) {
				e.preventDefault();
				startEdit(turn, items[i] as Mine, i);
			}
		}
	});
	stopBtn.addEventListener('click', stop);

	// New chat: this tab starts fresh. The old conversation is archived (Past chats), and the
	// brief keeps what mattered from it.
	$('claude-new').addEventListener('click', async () => {
		const k = currentKey();
		if (!k || busy || !items.length) return;
		const res = await fetch(`/__writer/ai/new?${qs(k)}`, { method: 'POST' });
		if (!res.ok) return host.toast((await res.json().catch(() => ({}))).error ?? "Couldn't start a new chat.", true);
		await load(true);
		setUsage(0, 0);
		refreshTabs();
		host.toast('Started a new chat. The old one is in Past chats.');
	});

	// Compact: like Claude's /compact. Summarizes the conversation so each new message re-reads less.
	compactBtn.addEventListener('click', async () => {
		const k = currentKey();
		if (!k || busy) return;
		setBusy(true);
		setWorking('Compacting the conversation…');
		scrollDown(true);
		try {
			const res = await fetch(`/__writer/ai/compact?${qs(k)}`, { method: 'POST' });
			const body = await res.json();
			if (!res.ok) throw new Error(body.error ?? res.statusText);
			setUsage(body.total ?? total, body.context ?? context);
		} catch (err) {
			host.toast(`Couldn't compact: ${(err as Error).message}`, true);
		} finally {
			setBusy(false);
			if (currentKey() === k) await resync(k);
		}
	});

	// ----- the ⋯ menu: New chat, Past chats, Compact, Search -----

	const moreBtn = $<HTMLButtonElement>('claude-more');
	const menuEl = $('claude-menu');
	const menuItems = () => [...menuEl.querySelectorAll<HTMLButtonElement>('button[role=menuitem]')].filter((b) => !b.hidden);
	function openMenu() {
		const k = currentKey();
		$<HTMLButtonElement>('claude-new').disabled = !k || busy || !items.length;
		$<HTMLButtonElement>('claude-history').disabled = !k;
		$<HTMLButtonElement>('claude-find').disabled = !items.length;
		compactBtn.disabled = busy;
		menuEl.hidden = false;
		moreBtn.setAttribute('aria-expanded', 'true');
		menuItems().find((b) => !b.disabled)?.focus();
	}
	function closeMenu(focusButton = false) {
		if (menuEl.hidden) return;
		menuEl.hidden = true;
		moreBtn.setAttribute('aria-expanded', 'false');
		if (focusButton) moreBtn.focus();
	}
	moreBtn.addEventListener('click', () => (menuEl.hidden ? openMenu() : closeMenu()));
	// Choosing an item closes the menu; the item's own handler does the work.
	menuEl.addEventListener('click', (e) => {
		if ((e.target as HTMLElement).closest('button[role=menuitem]')) closeMenu();
	});
	menuEl.addEventListener('keydown', (e) => {
		const list = menuItems().filter((b) => !b.disabled);
		const at = list.indexOf(document.activeElement as HTMLButtonElement);
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			closeMenu(true);
		} else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault();
			list[(at + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus();
		} else if (e.key === 'Tab') closeMenu();
	});
	document.addEventListener('pointerdown', (e) => {
		if (!menuEl.hidden && !(e.target as HTMLElement).closest('.menu-wrap')) closeMenu();
	});

	// ----- the brief, his profile, and past chats -----

	const notesEl = $('claude-notes');
	const notesText = $<HTMLTextAreaElement>('claude-notes-text');
	const notesHint = $('claude-notes-hint');
	let notesWhich: 'brief' | 'profile' = 'brief';
	let notesDirty = false;
	const archiveEl = $('claude-archive');
	const archiveBody = $('claude-archive-body');

	function closeOverlays() {
		notesEl.hidden = true;
		archiveEl.hidden = true;
		todoEl.hidden = true;
		sourcesPanel.close();
	}

	/** Files, pasted text and saved pages for this post (decision 0017). */
	const sourcesPanel = createSourcesPanel({
		slug: () => host.slug(),
		toast: (message, error) => host.toast(message, error),
		beforeOpen: async () => {
			if (!notesEl.hidden && notesDirty) await saveNotes();
			closeOverlays();
		},
	});

	/** The brief (or his profile) as Markdown he can edit. Saved when he leaves it. */
	async function openNotes(which: 'brief' | 'profile' = 'brief') {
		const slug = host.slug();
		if (which === 'brief' && !slug) return host.toast('Open a post first: each post has its own brief.', true);
		if (!notesEl.hidden && notesDirty) await saveNotes();
		archiveEl.hidden = true;
		todoEl.hidden = true;
		sourcesPanel.close();
		notesWhich = which;
		for (const b of notesEl.querySelectorAll<HTMLButtonElement>('[data-which]')) b.setAttribute('aria-pressed', String(b.dataset.which === which));
		notesHint.textContent =
			which === 'brief'
				? 'Notes on this post that every tab reads instead of the whole conversation. Claude adds to it as you talk; change anything. One "- " line per item.'
				: 'Facts about you and your setup that every post can use, so Claude doesn’t ask again. Keep private details (emails, keys, hostnames) out.';
		notesText.value = '';
		notesText.disabled = true;
		notesEl.hidden = false;
		try {
			const res = await fetch(`/__writer/ai/notes?which=${which}${slug ? `&slug=${encodeURIComponent(slug)}` : ''}`);
			const body = await res.json();
			if (!res.ok) throw new Error(body.error ?? res.statusText);
			notesText.value = body.text ?? '';
			notesDirty = false;
		} catch (err) {
			host.toast(`Couldn't open it: ${(err as Error).message}`, true);
		} finally {
			notesText.disabled = false;
			notesText.focus();
		}
	}

	async function saveNotes() {
		const slug = host.slug();
		const res = await fetch(`/__writer/ai/notes?which=${notesWhich}${slug ? `&slug=${encodeURIComponent(slug)}` : ''}`, {
			method: 'PUT',
			body: JSON.stringify({ text: notesText.value }),
		});
		if (!res.ok) return host.toast("Couldn't save.", true);
		notesText.value = (await res.json()).text;
		notesDirty = false;
		host.toast('Saved.');
		if (notesWhich === 'brief') refreshTodo();
	}

	notesText.addEventListener('input', () => (notesDirty = true));
	for (const b of notesEl.querySelectorAll<HTMLButtonElement>('[data-which]')) {
		b.addEventListener('click', () => openNotes(b.dataset.which as 'brief' | 'profile'));
	}
	$('claude-notes-save').addEventListener('click', saveNotes);
	$('claude-notes-close').addEventListener('click', async () => {
		if (notesDirty) await saveNotes();
		notesEl.hidden = true;
	});
	$('claude-brief').addEventListener('click', () => (notesEl.hidden ? openNotes('brief') : $('claude-notes-close').click()));

	// ----- To do: work for this post that isn't done yet, kept in its brief (decision 0015) -----

	const todoEl = $('claude-todo-panel');
	const todoList = $<HTMLUListElement>('claude-todo-list');
	const todoCount = $('claude-todo-count');
	const todoInput = $<HTMLInputElement>('claude-todo-input');
	let todo: string[] = [];
	/** Items he ticked off: kept in the brief's Done section, shown struck through, untickable. */
	let doneItems: string[] = [];

	async function refreshTodo() {
		const slug = host.slug();
		if (!slug) {
			todo = [];
			doneItems = [];
			return showTodoCount();
		}
		const body = await fetch(`/__writer/ai/todo?slug=${encodeURIComponent(slug)}`)
			.then((r) => (r.ok ? r.json() : null))
			.catch(() => null);
		if (!body || host.slug() !== slug) return;
		todo = body.items ?? [];
		doneItems = body.done ?? [];
		showTodoCount();
	}

	function showTodoCount() {
		todoCount.textContent = String(todo.length);
		todoCount.hidden = !todo.length;
		$('claude-todo').setAttribute('aria-label', todo.length ? `To do, ${todo.length} item${todo.length === 1 ? '' : 's'}` : 'To do');
		$('claude-todo').title = todo.length
			? `To do: ${todo.length} thing${todo.length === 1 ? '' : 's'} for this post that ${todo.length === 1 ? "isn't" : "aren't"} done yet`
			: "To do: work for this post that isn't done yet";
		if (!todoEl.hidden) renderTodo();
		if (mode === 'publish') runCheck();
	}

	type TodoChange = { add?: string[]; tick?: string[]; untick?: string[]; clearDone?: boolean };
	/** Changes are sent one after another, so a quick tick then Clear done reach the server in that order. */
	let todoQueue: Promise<unknown> = Promise.resolve();

	function changeTodo(change: TodoChange) {
		const slug = host.slug();
		if (!slug) return;
		const { add = [], tick = [], untick = [] } = change;
		// Show it at once; the server's list replaces this when it answers.
		todo = [...todo.filter((t) => !tick.includes(t)), ...[...add, ...untick].filter((t) => !todo.includes(t))];
		doneItems = change.clearDone ? [] : [...doneItems.filter((t) => !untick.includes(t)), ...tick.filter((t) => !doneItems.includes(t))];
		showTodoCount();
		const run = todoQueue.then(() => sendTodo(slug, change));
		todoQueue = run.catch(() => {});
		return run;
	}

	async function sendTodo(slug: string, change: TodoChange) {
		const body = await fetch(`/__writer/ai/todo?slug=${encodeURIComponent(slug)}`, { method: 'POST', body: JSON.stringify(change) })
			.then((r) => (r.ok ? r.json() : null))
			.catch(() => null);
		if (host.slug() !== slug) return;
		if (!body) {
			host.toast("Couldn't save To do.", true);
			return refreshTodo();
		}
		todo = body.items ?? [];
		doneItems = body.done ?? [];
		showTodoCount();
	}

	function renderTodo() {
		const row = (text: string, done: boolean) => {
			const li = document.createElement('li');
			li.classList.toggle('done', done);
			const box = document.createElement('input');
			box.type = 'checkbox';
			box.checked = done;
			box.id = `todo-${Math.random().toString(36).slice(2, 9)}`;
			box.setAttribute('aria-label', done ? `Untick: ${text}` : `Done: ${text}`);
			box.addEventListener('change', () => changeTodo(box.checked ? { tick: [text] } : { untick: [text] }));
			const label = document.createElement('label');
			label.htmlFor = box.id;
			label.textContent = text;
			li.append(box, label);
			return li;
		};
		const rows: HTMLLIElement[] = todo.map((t) => row(t, false));
		if (doneItems.length) {
			const head = document.createElement('li');
			head.className = 'done-head';
			const label = document.createElement('span');
			label.textContent = `Done (${doneItems.length})`;
			const clear = document.createElement('button');
			clear.type = 'button';
			clear.className = 'small quiet';
			clear.textContent = 'Clear done';
			clear.title = 'Forget the ticked-off items';
			clear.addEventListener('click', () => changeTodo({ clearDone: true }));
			head.append(label, clear);
			rows.push(head, ...doneItems.map((t) => row(t, true)));
		}
		if (!rows.length) {
			const li = document.createElement('li');
			li.className = 'empty';
			li.textContent = 'Nothing to do yet. When you put something off in a chat, or Save a dismissed card for later, it shows up here.';
			rows.push(li);
		}
		todoList.replaceChildren(...rows);
	}

	async function openTodo() {
		if (!host.slug()) return host.toast('Open a post first: each post has its own To do.', true);
		if (!notesEl.hidden) {
			if (notesDirty) await saveNotes();
			notesEl.hidden = true;
		}
		archiveEl.hidden = true;
		sourcesPanel.close();
		todoEl.hidden = false;
		renderTodo();
		await refreshTodo();
		todoInput.focus();
	}

	$('claude-todo').addEventListener('click', () => (todoEl.hidden ? openTodo() : (todoEl.hidden = true)));
	$('claude-todo-close').addEventListener('click', () => (todoEl.hidden = true));
	$('claude-todo-edit').addEventListener('click', () => openNotes('brief'));
	$('claude-todo-add').addEventListener('submit', (e) => {
		e.preventDefault();
		const text = todoInput.value.replace(/\s+/g, ' ').trim();
		if (!text) return;
		todoInput.value = '';
		changeTodo({ add: [text] });
	});

	/** Conversations started over with New chat, for this post: view, reopen or delete. */
	async function openArchive() {
		const slug = host.slug();
		if (!slug) return;
		notesEl.hidden = true;
		todoEl.hidden = true;
		sourcesPanel.close();
		archiveEl.hidden = false;
		archiveBody.replaceChildren(Object.assign(document.createElement('p'), { className: 'hint', textContent: 'Loading…' }));
		const list: { id: string; mode: string; title: string; archived: string; messages: number }[] = await fetch(
			`/__writer/ai/archive?slug=${encodeURIComponent(slug)}`,
		)
			.then((r) => r.json())
			.catch(() => []);
		if (host.slug() !== slug) return;
		if (!list.length) {
			archiveBody.replaceChildren(
				Object.assign(document.createElement('p'), { className: 'hint', textContent: 'No past chats for this post. New chat puts the current conversation here.' }),
			);
			return;
		}
		archiveBody.replaceChildren(
			...list.map((a) => {
				const row = document.createElement('div');
				row.className = 'archive-row';
				const what = document.createElement('div');
				what.className = 'archive-what';
				const title = document.createElement('strong');
				title.textContent = a.title;
				const meta = document.createElement('span');
				meta.className = 'hint';
				const tab = agentList.find((x) => x.id === a.mode)?.label ?? a.mode;
				meta.textContent = `${tab} · ${a.messages} message${a.messages === 1 ? '' : 's'} · ${new Date(a.archived).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`;
				what.append(title, meta);
				const actions = document.createElement('div');
				actions.className = 'archive-actions';
				const btn = (label: string, fn: () => void, cls = 'small') => {
					const b = document.createElement('button');
					b.type = 'button';
					b.className = cls;
					b.textContent = label;
					b.addEventListener('click', fn);
					actions.append(b);
				};
				btn('View', () => viewArchived(slug, a.id, a.title));
				btn('Reopen', () => reopen(slug, a.id), 'small primary');
				btn('Delete', () => deleteArchived(slug, a.id), 'small quiet');
				row.append(what, actions);
				return row;
			}),
		);
	}

	async function viewArchived(slug: string, id: string, title: string) {
		const body = await (await fetch(`/__writer/ai/archived?slug=${encodeURIComponent(slug)}&id=${encodeURIComponent(id)}`)).json();
		const back = document.createElement('button');
		back.type = 'button';
		back.className = 'small quiet';
		back.textContent = '← Past chats';
		back.addEventListener('click', openArchive);
		const head = document.createElement('div');
		head.className = 'archive-view-head';
		const t = document.createElement('strong');
		t.textContent = title;
		head.append(back, t);
		const log = document.createElement('div');
		log.className = 'archive-log';
		for (const it of (body.display ?? []) as Item[]) {
			const el = renderItem(it);
			// Read-only: nothing in an old conversation acts on the post.
			el.querySelectorAll('.card-actions, .msg-actions').forEach((x) => x.remove());
			if (el.tagName === 'BUTTON') (el as HTMLButtonElement).disabled = true;
			log.append(el);
		}
		archiveBody.replaceChildren(head, log);
	}

	async function reopen(slug: string, id: string) {
		if (busy) return host.toast('Claude is still answering in this tab. Wait, or press Stop.', true);
		const res = await fetch(`/__writer/ai/reopen?slug=${encodeURIComponent(slug)}&id=${encodeURIComponent(id)}`, { method: 'POST' });
		const body = await res.json();
		if (!res.ok) return host.toast(body.error ?? "Couldn't reopen it.", true);
		archiveEl.hidden = true;
		switchMode(body.mode);
		await load(true);
		host.toast('Reopened. The chat that was open is in Past chats.');
	}

	async function deleteArchived(slug: string, id: string) {
		const ok = await confirmDialog({
			title: 'Delete this past chat?',
			body: ['The conversation and its cards are deleted for good. Your post and the brief stay as they are.'],
			confirm: 'Delete',
			danger: true,
		});
		if (!ok) return;
		await fetch(`/__writer/ai/archived?slug=${encodeURIComponent(slug)}&id=${encodeURIComponent(id)}`, { method: 'DELETE' });
		openArchive();
	}

	$('claude-history').addEventListener('click', () => (archiveEl.hidden ? openArchive() : (archiveEl.hidden = true)));
	$('claude-archive-close').addEventListener('click', () => (archiveEl.hidden = true));
	pane.addEventListener('keydown', (e) => {
		if (e.key === 'Escape' && (!notesEl.hidden || !archiveEl.hidden || !todoEl.hidden)) {
			e.stopPropagation();
			if (!notesEl.hidden) $('claude-notes-close').click();
			else if (!todoEl.hidden) todoEl.hidden = true;
			else archiveEl.hidden = true;
		}
	});

	// Ctrl+J: ask Claude about the selection, inline.
	window.addEventListener('keydown', (e) => {
		if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'j' && document.activeElement?.closest('#editor')) {
			e.preventDefault();
			openInline();
		}
	});

	let firstPane = true;
	layout.onPane((pane) => {
		const initial = firstPane;
		firstPane = false;
		refreshMarks();
		if (pane === 'claude') backBtn.hidden = true;
		if (pane !== 'claude') return;
		checkReady();
		load();
		scrollDown();
		if (!initial && !input.disabled) setTimeout(() => input.focus(), 0);
	});

	return {
		inlineConfig,
		/** Opens the panel on a tab and sends a message there, as one of its starters would (ASH-76). */
		start(tab: string, message: string, label?: string): Promise<boolean> {
			openPanel();
			switchMode(tab);
			return send(message, label);
		},
		/** Called as he edits the post: re-checks the cards' passages and the quick check. */
		docChanged() {
			scheduleMarks();
			clearTimeout(checkTimer);
			checkTimer = window.setTimeout(runCheck, 400);
		},
		/** Called when another post is opened. */
		postChanged() {
			// Stop watching the old post's reply; it keeps running and is there when he comes back.
			following?.abort();
			following = null;
			setBusy(false);
			stick = true;
			syncEnabled();
			closeOverlays();
			closeMenu();
			endReview();
			unseen.clear();
			wasBusy = {};
			tabState = {};
			clearTimeout(pollTimer);
			const slug = host.slug();
			mode = (slug && localStorage.getItem(modeKey(slug))) || 'chat';
			knownPosts = undefined;
			if (!searchRow.hidden) closeSearch();
			setMark('claude-pending', []);
			setMark('claude-focus', []);
			loadedFor = null;
			items = [];
			failed = null;
			if (agentList.length) renderTabs();
			renderAll();
			setUsage(0, 0);
			todo = [];
			showTodoCount();
			refreshTodo();
			sourcesPanel.postChanged();
			if (layout.pane() === 'claude') load();
		},
	};
}

/** The chips under the chat: each one's tab, and the message it sends there. */
/** Inline Markdown as the plain text a reader sees; line breaks and list markers stay. */
function plainMarkdown(s: string) {
	return s
		.split('\n')
		.map(stripInline)
		.join('\n')
		.replace(/\n{2,}/g, '\n')
		.trim();
}

/**
 * A suggested edit as one passage: removed words struck through, new words highlighted.
 * Falls back to before and after for very long passages.
 */
function diffView(quote: string, replacement: string): HTMLElement {
	// Words with the space after them, so spaces never match on their own.
	const a = normQuote(quote).match(/\S+\s*/g) ?? [];
	const b = plainMarkdown(replacement).match(/\S+\s*/g) ?? [];
	const el = document.createElement('div');
	if (a.length * b.length > 200_000) {
		el.className = 'diff-long';
		const before = document.createElement('div');
		before.className = 'before';
		before.textContent = quote;
		const after = document.createElement('div');
		after.className = 'after';
		after.innerHTML = render(replacement);
		el.append(before, after);
		return el;
	}
	const same = (x: string, y: string) => x.trim() === y.trim();
	// Longest common subsequence of words.
	const w = b.length + 1;
	const dp = new Uint16Array((a.length + 1) * w);
	for (let i = a.length - 1; i >= 0; i--)
		for (let j = b.length - 1; j >= 0; j--)
			dp[i * w + j] = same(a[i], b[j]) ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
	const parts: { t: 'same' | 'del' | 'ins'; s: string }[] = [];
	const push = (t: 'same' | 'del' | 'ins', s: string) => {
		const last = parts.at(-1);
		if (last && last.t === t) last.s += s;
		else parts.push({ t, s });
	};
	let i = 0;
	let j = 0;
	while (i < a.length || j < b.length) {
		if (i < a.length && j < b.length && same(a[i], b[j])) {
			push('same', b[j]);
			i++;
			j++;
		} else if (i < a.length && (j === b.length || dp[(i + 1) * w + j] >= dp[i * w + j + 1])) push('del', a[i++]);
		else push('ins', b[j++]);
	}
	el.className = 'diff';
	for (const part of parts) {
		const span = document.createElement(part.t === 'same' ? 'span' : part.t);
		span.textContent = part.s;
		el.append(span);
	}
	return el;
}

function trim(s: string, n: number) {
	const one = s.replace(/\s+/g, ' ').trim();
	return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}
