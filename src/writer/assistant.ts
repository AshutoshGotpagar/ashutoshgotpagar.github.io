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
import type { Node as PMNode } from '@milkdown/kit/prose/model';
import { TextSelection } from '@milkdown/kit/prose/state';
import type { EditorView } from '@milkdown/kit/prose/view';
import { Marked } from 'marked';
import { layout } from './layout';
import { confirmDialog } from './ui';

export interface Host {
	slug(): string | null;
	crepe(): Crepe | null;
	post(): { title: string; description: string; body: string };
	setField(field: 'title' | 'description', value: string): void;
	toast(message: string, isError?: boolean): void;
}

type CardStatus = 'open' | 'applied' | 'dismissed';
type Card = { kind: 'card'; id: string; tool: string; input: Record<string, any>; status: CardStatus };
type Compacted = { kind: 'compacted'; summary: string; before: number; after: number; trigger: 'auto' | 'manual' };
type Mine = { kind: 'user'; text: string; message?: string; selection?: string };
type Item = Mine | { kind: 'assistant' | 'note'; text: string } | Card | Compacted;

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

// ---------- finding a quote in the editor ----------

const normChar = (c: string) => (/[‘’]/.test(c) ? "'" : /[“”]/.test(c) ? '"' : /\s/.test(c) ? ' ' : c);

/** Quotes come from Claude as plain text; drop Markdown syntax it may have kept anyway. */
function normQuote(q: string) {
	return q
		.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/(\*\*|__|`|~~)/g, '')
		.replace(/^\s*(#+|[-*+]|\d+\.)\s+/, '')
		.split('')
		.map(normChar)
		.join('')
		.replace(/ +/g, ' ')
		.trim();
}

function findQuote(doc: PMNode, quote: string): { from: number; to: number } | null {
	const needle = normQuote(quote);
	if (!needle) return null;
	let hit: { from: number; to: number } | null = null;
	for (const ci of [false, true]) {
		doc.descendants((node, pos) => {
			if (hit) return false;
			if (!node.isTextblock) return true;
			let text = '';
			const map: number[] = [];
			node.forEach((child, offset) => {
				const start = pos + 1 + offset;
				if (child.isText) {
					for (let i = 0; i < child.text!.length; i++) {
						const c = normChar(child.text![i]);
						if (c === ' ' && text.endsWith(' ')) continue;
						text += c;
						map.push(start + i);
					}
				} else {
					text += '￼';
					map.push(start);
				}
			});
			const at = ci ? text.toLowerCase().indexOf(needle.toLowerCase()) : text.indexOf(needle);
			if (at >= 0) hit = { from: map[at], to: map[at + needle.length - 1] + 1 };
			return false;
		});
		if (hit) break;
	}
	return hit;
}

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
	let loadedFor: string | null = null;
	/** A reply is running on the server for the open post. */
	let busy = false;
	/** Our connection to that reply. Closing it doesn't stop Claude; stop() does. */
	let following: AbortController | null = null;
	/** Follow new content down only while he's at the bottom of the chat. */
	let stick = true;
	const jumpBtn = $<HTMLButtonElement>('claude-jump');
	let ready: boolean | null = null;
	let selection = '';

	const withView = <T>(fn: (view: EditorView, ctx: any) => T): T | null => {
		const crepe = host.crepe();
		if (!crepe) return null;
		return crepe.editor.action((ctx) => fn(ctx.get(editorViewCtx), ctx));
	};

	// ----- connection -----

	async function checkReady(force = false) {
		if (ready !== null && !force) return ready;
		try {
			const res = await fetch('/__writer/ai/status');
			const body = await res.json();
			ready = !!body.ready;
			billing = body.billing ?? billing;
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

	async function load(force = false) {
		const slug = host.slug();
		if (!slug || (loadedFor === slug && !force)) return;
		loadedFor = slug;
		items = [];
		renderAll();
		try {
			const res = await fetch(`/__writer/ai/thread?slug=${slug}`);
			const body = await res.json();
			if (host.slug() !== slug) return;
			items = body.display ?? [];
			setUsage(body.cost ?? 0, body.context ?? 0);
			renderAll();
			if (body.busy) attach(slug);
		} catch (err) {
			host.toast((err as Error).message, true);
		}
	}

	/** The header shows how much each new message re-reads (and, on the API, what the chat has cost). */
	function setUsage(cost: number, ctx: number) {
		total = cost;
		context = ctx;
		const parts: string[] = [];
		if (context > 0) parts.push(`Context ${tokens(context)}`);
		if (billing === 'api' && total > 0) parts.push(`≈ $${total < 0.01 ? total.toFixed(3) : total.toFixed(2)}`);
		costEl.textContent = parts.join(' · ') || (billing === 'plan' ? 'Uses your Claude plan' : '');
		costEl.title = context
			? `Each new message re-reads about ${tokens(context)} tokens of this conversation${billing === 'plan' ? ', counted against your Claude plan' : ''}. Long chats are compacted automatically; Compact does it now.`
			: '';
		compactBtn.hidden = !items.some((it) => it.kind === 'user');
	}

	/** Re-renders the whole chat. Keeps his reading position unless he was at the bottom. */
	function renderAll() {
		const keep = stick ? null : log.scrollTop;
		const lastCompacted = items.findLastIndex((it) => it.kind === 'compacted');
		const lastMine = items.findLastIndex((it) => it.kind === 'user');
		log.replaceChildren(...items.map((it, i) => renderItem(it, i, { editable: i > lastCompacted, last: i === lastMine })));
		if (busy) log.append(working);
		intro.hidden = items.length > 0;
		if (keep === null) scrollDown(true);
		else log.scrollTop = keep;
	}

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

	/** A quiet line at the bottom while Claude is still working, even after it starts writing. */
	const working = document.createElement('div');
	working.className = 'msg thinking';
	function setWorking(text: string) {
		working.textContent = text;
		log.append(working); // always the last thing in the chat
	}

	function renderItem(it: Item, index = -1, opts: { editable?: boolean; last?: boolean } = {}): HTMLElement {
		if (it.kind === 'card') return renderCard(it);
		if (it.kind === 'compacted') return renderCompacted(it);
		if (it.kind === 'note') {
			const el = document.createElement('div');
			el.className = 'msg note';
			el.textContent = it.text;
			return el;
		}
		const turn = document.createElement('div');
		turn.className = `turn ${it.kind === 'user' ? 'mine' : 'theirs'}`;
		const el = document.createElement('div');
		el.className = `msg ${it.kind}`;
		if (it.kind === 'assistant') el.innerHTML = render(it.text);
		else el.textContent = it.text;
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
			// After a stop or an error, Retry stays visible without hovering.
			if (opts.last && items.at(-1)?.kind === 'note') {
				turn.classList.add('last-mine');
			}
		}
		action('Copy', it.kind === 'user' ? 'Copy this message' : 'Copy this reply as Markdown', () =>
			navigator.clipboard.writeText(it.kind === 'user' ? (it.message ?? it.text) : it.text).then(
				() => host.toast('Copied.'),
				() => host.toast("Couldn't copy.", true),
			),
		);
		turn.append(el, actions);
		return turn;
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
		el.append(label, body);
		return el;
	}

	// ----- cards -----

	function renderCard(card: Card): HTMLElement {
		const el = document.createElement('div');
		el.className = `card ${card.tool} ${card.status}`;
		el.dataset.id = card.id;
		const { input: x } = card;
		const head = (label: string) => {
			const h = document.createElement('div');
			h.className = 'card-head';
			h.textContent = label;
			if (card.status !== 'open') {
				const s = document.createElement('span');
				s.className = 'card-status';
				s.textContent = card.status === 'applied' ? (card.tool === 'comment' ? 'Done' : 'Applied') : 'Dismissed';
				h.append(s);
			}
			return h;
		};
		const para = (cls: string, text: string, html = false) => {
			const p = document.createElement('div');
			p.className = cls;
			if (html) p.innerHTML = text;
			else p.textContent = text;
			return p;
		};
		const actions = document.createElement('div');
		actions.className = 'card-actions';
		const button = (label: string, fn: () => void, primary = false) => {
			const b = document.createElement('button');
			b.type = 'button';
			b.textContent = label;
			if (primary) b.className = 'primary';
			b.addEventListener('click', fn);
			actions.append(b);
			return b;
		};
		const located = () => withView((view) => findQuote(view.state.doc, x.quote ?? x.after ?? '')) ?? null;

		switch (card.tool) {
			case 'suggest_edit': {
				el.append(head('Suggested edit'), para('before', x.quote), para('after', render(x.replacement), true));
				if (x.reason) el.append(para('why', x.reason));
				if (card.status === 'open') {
					const apply = button('Apply', () => applyEdit(card), true);
					button('Show', () => show(card));
					button('Dismiss', () => setStatus(card, 'dismissed'));
					if (!located()) {
						apply.disabled = true;
						apply.title = "This passage isn't in the post anymore.";
					}
				}
				break;
			}
			case 'comment': {
				el.append(head('Note'), para('quote', x.quote), para('note', render(x.note), true));
				if (card.status === 'open') {
					button('Show', () => show(card));
					button('Done', () => setStatus(card, 'applied'));
					button('Dismiss', () => setStatus(card, 'dismissed'));
				}
				break;
			}
			case 'insert_text': {
				const where = x.after ? `Insert after “${trim(x.after, 60)}”` : 'Add at the end';
				el.append(head(where), para('insert', render(x.markdown), true));
				if (card.status === 'open') {
					button(x.after ? 'Insert' : 'Add', () => applyInsert(card), true);
					button('Copy', () => navigator.clipboard.writeText(x.markdown).then(() => host.toast('Copied.')));
					button('Dismiss', () => setStatus(card, 'dismissed'));
				}
				break;
			}
			case 'set_field': {
				el.append(head(x.field === 'title' ? 'Title options' : 'Description options'));
				const list = document.createElement('div');
				list.className = 'options';
				for (const option of x.options as string[]) {
					const b = document.createElement('button');
					b.type = 'button';
					b.className = 'option';
					b.textContent = option;
					b.disabled = card.status !== 'open';
					b.addEventListener('click', () => {
						host.setField(x.field, option);
						setStatus(card, 'applied');
						host.toast(`${x.field === 'title' ? 'Title' : 'Description'} updated.`);
					});
					list.append(b);
				}
				el.append(list);
				if (card.status === 'open') button('Dismiss', () => setStatus(card, 'dismissed'));
				break;
			}
		}
		if (actions.childElementCount) el.append(actions);
		return el;
	}

	function rerenderCard(card: Card) {
		log.querySelector(`.card[data-id="${CSS.escape(card.id)}"]`)?.replaceWith(renderCard(card));
	}

	async function setStatus(card: Card, status: CardStatus) {
		card.status = status;
		rerenderCard(card);
		const slug = host.slug();
		if (!slug) return;
		await fetch(`/__writer/ai/card?slug=${slug}`, { method: 'POST', body: JSON.stringify({ id: card.id, status }) }).catch(
			() => host.toast("Couldn't save the card's status.", true),
		);
	}

	function show(card: Card) {
		const ok = withView((view) => {
			const hit = findQuote(view.state.doc, card.input.quote ?? card.input.after ?? '');
			if (!hit) return false;
			view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, hit.from, hit.to)).scrollIntoView());
			view.focus();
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

	function applyEdit(card: Card) {
		const ok = withView((view, ctx) => {
			const hit = findQuote(view.state.doc, card.input.quote);
			if (!hit) return false;
			const parsed = parse(ctx, card.input.replacement);
			const { schema } = view.state;
			const content =
				parsed && parsed.childCount === 1 && parsed.firstChild!.isTextblock
					? parsed.firstChild!.content
					: schema.text(card.input.replacement);
			const tr = view.state.tr.replaceWith(hit.from, hit.to, content);
			const size = 'nodeSize' in content ? content.nodeSize : content.size;
			tr.setSelection(TextSelection.create(tr.doc, hit.from, hit.from + size)).scrollIntoView();
			view.dispatch(tr);
			view.focus();
			return true;
		});
		if (ok) setStatus(card, 'applied');
		else host.toast("Can't find that passage in the post anymore.", true);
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
			tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(at + 1, tr.doc.content.size)))).scrollIntoView();
			view.dispatch(tr);
			view.focus();
			return true;
		});
		if (ok) setStatus(card, 'applied');
		else host.toast("Can't find where this goes anymore. Use Copy and paste it in.", true);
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
		if (busy) {
			host.toast('Claude is still answering. Wait, or press Stop.', true);
			return false;
		}
		if (!(await checkReady(true))) {
			openPanel();
			return false;
		}
		await load();
		const sel = opts.rewindTo !== undefined ? opts.selection : selection;
		if (opts.rewindTo !== undefined) items = items.slice(0, opts.rewindTo);
		const mine: Mine = { kind: 'user', text: label || message, ...(label && label !== message ? { message } : {}), ...(sel ? { selection: sel } : {}) };
		items.push(mine);
		stick = true;
		setBusy(true);
		renderAll();
		setWorking('Claude is thinking…');
		const res = fetch(`/__writer/ai/chat?slug=${slug}`, {
			method: 'POST',
			body: JSON.stringify({ message, label, post: host.post(), selection: sel, rewindTo: opts.rewindTo }),
		});
		await follow(slug, res);
		return true;
	}

	/** Edit or Retry: rewinds to just before his message at `index` and sends `message` in its place. */
	function resend(index: number, message: string, label?: string, sel?: string) {
		return send(message, label, { rewindTo: index, selection: sel });
	}

	/** Re-attaches to a reply that is still running (after opening the post again, or a reload). */
	async function attach(slug: string) {
		if (busy) return;
		setBusy(true);
		setWorking('Claude is still answering…');
		await follow(slug, fetch(`/__writer/ai/stream?slug=${slug}`));
	}

	/** Renders a reply's events as they arrive. Leaving (another post) just stops watching. */
	async function follow(slug: string, request: Promise<Response>) {
		following?.abort();
		const watching = (following = new AbortController());
		let reply: { item: Item & { kind: 'assistant' }; el: HTMLElement } | null = null;
		let frame = 0;
		const flush = () => {
			frame = 0;
			if (reply) reply.el.innerHTML = render(reply.item.text);
			scrollDown();
		};
		const add = (it: Item, el: HTMLElement) => {
			items.push(it);
			log.insertBefore(el, working);
			scrollDown();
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
							const it = { kind: 'assistant' as const, text: '' };
							const el = document.createElement('div');
							el.className = 'msg assistant';
							reply = { item: it, el };
							add(it, el);
							setWorking('Claude is still working…');
						}
						reply.item.text += event.text;
						if (!frame) frame = requestAnimationFrame(flush);
					} else if (event.t === 'card') {
						if (frame) flush();
						reply = null;
						add(event.card, renderCard(event.card));
					} else if (event.t === 'activity') {
						if (frame) flush();
						reply = null;
						add({ kind: 'note', text: event.text }, renderItem({ kind: 'note', text: event.text }));
					} else if (event.t === 'error') {
						if (event.setup) {
							ready = false;
							showSetup(event.message);
						}
						add({ kind: 'note', text: event.message }, renderItem({ kind: 'note', text: event.message }));
					} else if (event.t === 'compacting') {
						if (frame) flush();
						reply = null;
						setWorking('Compacting the conversation…');
					} else if (event.t === 'compacted') {
						add(event.item, renderCompacted(event.item));
					} else if (event.t === 'done') {
						setUsage(event.total, event.context ?? context);
					}
				}
			}
			if (frame) flush();
		} catch (err) {
			if (!watching.signal.aborted) host.toast(`Claude: ${(err as Error).message}`, true);
		} finally {
			if (following === watching) following = null;
			// Still on this post: show the conversation exactly as the server saved it (this also adds
			// Edit, Retry and Copy). On another post, that post's own state was loaded instead.
			// Busy until then, so nothing can be clicked on a chat that is about to be re-rendered.
			if (!watching.signal.aborted && host.slug() === slug) {
				await resync(slug, true);
			}
		}
	}

	/** Reloads the saved conversation without jumping the scroll position. `finished`: a reply just ended. */
	async function resync(slug: string, finished = false) {
		try {
			const body = await (await fetch(`/__writer/ai/thread?slug=${slug}`)).json();
			if (host.slug() !== slug) return;
			if (finished) setBusy(false);
			items = body.display ?? [];
			setUsage(body.cost ?? total, body.context ?? context);
			renderAll();
			if (body.busy) attach(slug);
		} catch {
			if (finished) setBusy(false);
			renderAll();
		}
	}

	/** Stops the reply on the server; the stream then ends with "Stopped." */
	function stop() {
		const slug = host.slug();
		if (slug && busy) fetch(`/__writer/ai/stop?slug=${slug}`, { method: 'POST' });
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
		for (const b of document.querySelectorAll<HTMLButtonElement>('#claude-actions button')) b.disabled = on;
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
		for (const b of document.querySelectorAll<HTMLButtonElement>('#claude-actions button')) b.disabled = !open || busy;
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
	});
	stopBtn.addEventListener('click', stop);

	$('claude-new').addEventListener('click', async () => {
		const slug = host.slug();
		if (!slug || busy) return;
		if (
			items.length &&
			!(await confirmDialog({
				title: 'Start a new chat?',
				body: ['This conversation and its cards are deleted. Your post stays as it is.'],
				confirm: 'Delete and start again',
				danger: true,
			}))
		)
			return;
		await fetch(`/__writer/ai/thread?slug=${slug}`, { method: 'DELETE' });
		await load(true);
		setUsage(0, 0);
	});

	// Compact: like Claude's /compact. Summarizes the conversation so each new message re-reads less.
	compactBtn.addEventListener('click', async () => {
		const slug = host.slug();
		if (!slug || busy) return;
		setBusy(true);
		setWorking('Compacting the conversation…');
		scrollDown(true);
		try {
			const res = await fetch(`/__writer/ai/compact?slug=${slug}`, { method: 'POST' });
			const body = await res.json();
			if (!res.ok) throw new Error(body.error ?? res.statusText);
			setUsage(body.total ?? total, body.context ?? context);
		} catch (err) {
			host.toast(`Couldn't compact: ${(err as Error).message}`, true);
		} finally {
			setBusy(false);
			if (host.slug() === slug) await resync(slug);
		}
	});

	for (const b of document.querySelectorAll<HTMLButtonElement>('#claude-actions button')) {
		b.addEventListener('click', () => send(ACTIONS[b.dataset.action!], b.textContent!.trim()));
	}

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
		if (pane !== 'claude') return;
		checkReady();
		load();
		scrollDown();
		if (!initial && !input.disabled) setTimeout(() => input.focus(), 0);
	});

	return {
		inlineConfig,
		/** Called when another post is opened. */
		postChanged() {
			// Stop watching the old post's reply; it keeps running and is there when he comes back.
			following?.abort();
			following = null;
			setBusy(false);
			stick = true;
			syncEnabled();
			loadedFor = null;
			items = [];
			renderAll();
			setUsage(0, 0);
			if (layout.pane() === 'claude') load();
		},
	};
}

const ACTIONS: Record<string, string> = {
	interview:
		"Interview me so I can write this post. Ask me one question at a time about what I did, why, what went wrong and what I learned. After five or six answers, offer an outline built from them with insert_text.",
	outline:
		"Suggest an outline for this post from what's there so far. Offer it with insert_text as ## headings, each with a line of notes under it, and tell me in one sentence what angle it takes.",
	review:
		'Review this draft like a good editor. Leave up to eight cards on the passages that matter most, most important first: unclear or wrong points, missing context, a weak opening, places to cut. Then give me a two-sentence overall verdict.',
	title:
		'Suggest titles for this post, and separately a one-line description under 160 characters, with set_field. Make them concrete and specific, not clickbait.',
	publish:
		"Check whether this post is ready to publish: typos and grammar, broken Markdown, code blocks without a language, images without alt text, technical claims that look wrong, a weak opening or ending. Fix small things with suggest_edit cards, and finish with a short checklist of what's left.",
};

function trim(s: string, n: number) {
	const one = s.replace(/\s+/g, ' ').trim();
	return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}
