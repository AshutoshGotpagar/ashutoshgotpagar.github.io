// Claude writing assistant for the /write page. Runs inside the dev server only. Two modes:
//   inline: rewrite the selection (or write at the cursor), streamed as plain text into
//           Crepe's AI diff review.
//   chat:   a conversation per post in the side panel. Claude proposes changes through
//           tools, which the page shows as cards the author applies or dismisses.
// Claude is reached through a backend: your Claude Code login (claude-code.ts, the default)
// or the Claude API (api-backend.ts). This file holds what both share: prompts, tools,
// the voice context and the conversation shown in the panel.
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { HttpError, type Posts } from './posts';

export type CardStatus = 'open' | 'applied' | 'dismissed';
/** Where the conversation stood just before one of his messages, so it can be rewound there. */
export interface Snapshot {
	/** The backend's own marker (a session and message, or a history length). */
	checkpoint?: unknown;
	postHash: string;
	reported: Record<string, CardStatus>;
	carry?: string;
	context?: number;
}

export type DisplayItem =
	/** `text` is what the panel shows (a chip's label); `message` is what was sent, when it differs. */
	| { kind: 'user'; text: string; message?: string; selection?: string; before?: Snapshot }
	| { kind: 'assistant'; text: string }
	| { kind: 'card'; id: string; tool: string; input: Record<string, any>; status: CardStatus }
	| { kind: 'note'; text: string }
	/** The conversation before this point was summarized; Claude carries on from the summary. */
	| { kind: 'compacted'; summary: string; before: number; after: number; trigger: 'auto' | 'manual' };

export type ChatEvent =
	| { t: 'text'; text: string }
	| { t: 'card'; card: Extract<DisplayItem, { kind: 'card' }> }
	| { t: 'activity'; text: string }
	| { t: 'compacting' }
	| { t: 'compacted'; item: Extract<DisplayItem, { kind: 'compacted' }> }
	| { t: 'done'; cost: number; total: number; context: number }
	| { t: 'error'; message: string; setup?: boolean };

/** What a backend keeps between turns: API message history, or a Claude Code session id. */
export interface BackendState {
	messages?: any[];
	sessionId?: string;
	/** Tokens sent with every call whatever the conversation: system prompt and tools. */
	fixed?: number;
	/** Claude Code: the last assistant message so far, where a later rewind can branch from. */
	lastUuid?: string;
	/** Claude Code: branch the session at this message on the next turn (after a rewind). */
	forkAt?: string;
}

interface Thread {
	backend: string;
	state: BackendState;
	display: DisplayItem[];
	/** Card statuses Claude has already been told about. */
	reported: Record<string, CardStatus>;
	postHash: string;
	cost: number;
	/** Tokens Claude read on the last call: what each new message re-reads. */
	context?: number;
	/** A summary to put in front of the next message, when the backend couldn't keep it itself. */
	carry?: string;
	/** After a rewind the backend couldn't branch: start fresh, replaying the conversation as text. */
	recapNext?: boolean;
}

export interface SystemParts {
	base: string;
	/** Voice guide and published posts: stable, so backends can cache it. */
	context: string;
	rules: string;
}

export interface TurnHooks {
	text(delta: string): void;
	card(id: string, tool: string, input: unknown): void;
	/** Something Claude looked at, such as a file it read, shown as a quiet line in the panel. */
	activity(text: string): void;
}

export interface Status {
	ready: boolean;
	backend: string;
	model: string;
	/** "plan" (counts against your Claude plan) or "api" (pay per use). */
	billing: 'plan' | 'api';
	message?: string;
	setup?: boolean;
}

export interface Backend {
	name: string;
	/** Extra chat rules for what this backend can do, such as reading the author's notes. */
	chatRules?: string;
	status(): Promise<Status>;
	inline(system: SystemParts, prompt: string, signal: AbortSignal): AsyncGenerator<string>;
	/** Runs one chat turn, including any tool calls. */
	turn(state: BackendState, system: SystemParts, prompt: string, hooks: TurnHooks, signal: AbortSignal): Promise<TurnResult>;
	/** A marker for where the conversation stands now, to rewind to later. */
	checkpoint(state: BackendState): unknown;
	/** Branches the conversation from a checkpoint. False when it can't (the caller replays a recap). */
	rewind(state: BackendState, checkpoint: unknown): boolean;
	/** Summarizes the conversation so far, so it continues from the summary with a smaller context. */
	compact(state: BackendState, system: SystemParts, focus: string, context: number, signal: AbortSignal): Promise<Compaction>;
}

export interface TurnResult {
	/** USD (0 on a plan). */
	cost: number;
	/** Context size of the turn's last call: input, cache reads and cache writes. */
	context: number;
}

export interface Compaction {
	summary: string;
	/** Context size after compacting (an estimate where the backend can't measure it). */
	after: number;
	cost: number;
	/** True when the backend dropped the history, so the summary must go in front of the next message. */
	carry: boolean;
}

/** An error to show in the panel; `setup` means Claude isn't connected. */
export class AiError extends Error {
	constructor(
		message: string,
		public setup = false,
	) {
		super(message);
	}
}

/** The backend lost the conversation (a resumed session no longer exists). */
export class SessionLost extends Error {
	constructor() {
		super('The earlier conversation could not be resumed.');
	}
}

// ---------- prompts ----------

export const BASE = `You are the writing assistant built into the private editor that Ashutosh Gotpagar uses to write his blog (https://ashutoshgotpagar.github.io). He is a software developer. His posts are about things he builds, problems he solves and things he learns.

Be a good editor and thinking partner. He is the author: the ideas, experiences and opinions in a post are his, and the words should sound like him. Help him think, structure and tighten; don't take the post over.

- Match his voice, described in the voice guide and shown in his published posts below. Change as little as needed to fix a problem, and keep his phrasing where it works.
- Never invent facts, experiences, results, numbers, quotes, links or how code behaves. When a passage needs something only he knows, ask him, or leave a placeholder such as [TODO: which version?].
- Be technically precise, and point out claims or code that look wrong.
- Write plainly. No hype, filler or stock phrases ("delve", "in today's fast-paced world", "game-changer", "it's worth noting", "in conclusion").
- Posts are Markdown for an Astro blog: headings start at ##, code blocks name their language, and images are ![alt text](src).`;

export const INLINE_RULES = `Rewrite the <selection> as the <instruction> asks, or, when there is no selection, write new text at the [[CURSOR]] marker in the post.

Output only the Markdown that goes into the post: no preamble, no explanation, and no code fence around it. Keep the selection's Markdown structure (lists, links, code) unless the instruction asks to change it. Don't repeat text that surrounds the selection.`;

export const CHAT_RULES = `You are talking with him in a panel next to the editor. Each of his messages includes the current post, or says that it hasn't changed.

Your tools put proposals in front of him as cards he can apply with one click. Prefer them to pasting rewritten text into the chat:
- suggest_edit: a concrete change to a passage: a rewrite, a removal (empty replacement), or a change of structure, such as bullets into a numbered list, one paragraph into two, or a sentence moved out of a list into its own paragraph.
- comment: a note on a passage when the fix is his to make, such as missing context, a claim to check or a question.
- insert_text: new Markdown, such as an outline, a section or a paragraph, inserted after a paragraph or at the end of the post.
- set_field: options for the post's title or description.

Quote the post exactly, as plain text without Markdown syntax or list markers. A quote may span several paragraphs or list items (put each on its own line); to change structure, quote the whole blocks involved. Make each quote long enough to be unique. Never ask him to delete or move something by hand when a suggest_edit can do it. Nothing changes until he applies a card, and you'll be told which cards he applied or dismissed.

Keep chat replies short: a few sentences or a short list. When you need information from him, ask one question at a time.`;

/** What a compaction summary must keep, for a conversation about writing a post. */
export const COMPACT_FOCUS = `Summarize for continuing to help write this blog post. Keep: what the post is about and who it is for; every fact, experience, opinion and detail he told you, in his words where possible; decisions about structure, tone and title; useful findings from files you read and pages you searched, with their paths or links; the state of the draft and which sections still need work; cards he applied or dismissed, and why if he said; and open questions. Drop the raw file contents, search results and old copies of the post.`;

// ---------- tools (cards) ----------

const str = (description: string) => ({ type: 'string' as const, description });

export interface ToolDef {
	name: string;
	description: string;
	input_schema: { type: 'object'; additionalProperties: false; required: string[]; properties: Record<string, any> };
}

export const TOOLS: ToolDef[] = [
	{
		name: 'suggest_edit',
		description: 'Propose replacing a passage of the post with new Markdown, or removing it. The author sees the change and an Apply button.',
		input_schema: {
			type: 'object',
			additionalProperties: false,
			required: ['quote', 'replacement', 'reason'],
			properties: {
				quote: str('Exact text from the post to replace, as plain text without Markdown syntax or list markers. It may span several paragraphs or list items, one per line. To change a list or move text between blocks, quote the whole blocks involved.'),
				replacement: str('The new Markdown. Inline text for a change within a sentence; blocks (paragraphs, lists) for a change of structure. An empty string removes the quoted text, and any paragraph or list item it fully covers.'),
				reason: str('Why, in one short sentence.'),
			},
		},
	},
	{
		name: 'comment',
		description: 'Leave a note on a passage, like an editor in the margin, when the fix is for the author to make.',
		input_schema: {
			type: 'object',
			additionalProperties: false,
			required: ['quote', 'note'],
			properties: {
				quote: str('Exact text from the post the note is about, as plain text without Markdown syntax or list markers.'),
				note: str('The note, in one to three sentences.'),
			},
		},
	},
	{
		name: 'insert_text',
		description: 'Propose new Markdown to add to the post, such as an outline, a section or a paragraph. The author sees a preview and an Insert button.',
		input_schema: {
			type: 'object',
			additionalProperties: false,
			required: ['after', 'markdown'],
			properties: {
				after: str('Exact plain text from the paragraph to insert after, or an empty string to add it at the end of the post.'),
				markdown: str('The Markdown to insert.'),
			},
		},
	},
	{
		name: 'set_field',
		description: "Offer options for the post's title or its one-line description. The author picks one with a click.",
		input_schema: {
			type: 'object',
			additionalProperties: false,
			required: ['field', 'options'],
			properties: {
				field: { type: 'string', enum: ['title', 'description'] },
				options: { type: 'array', items: { type: 'string' }, description: 'Two to five options.' },
			},
		},
	},
];

/** Checks a tool input before it becomes a card; returns the problem, or null when it's fine. */
export function validInput(name: string, input: any): string | null {
	const isStr = (v: unknown) => typeof v === 'string';
	if (!input || typeof input !== 'object') return 'Input must be an object.';
	switch (name) {
		case 'suggest_edit':
			return isStr(input.quote) && input.quote && isStr(input.replacement) && isStr(input.reason)
				? null
				: 'Needs quote, replacement and reason strings.';
		case 'comment':
			return isStr(input.quote) && input.quote && isStr(input.note) ? null : 'Needs quote and note strings.';
		case 'insert_text':
			return isStr(input.after) && isStr(input.markdown) && input.markdown ? null : 'Needs after and markdown strings.';
		case 'set_field':
			return ['title', 'description'].includes(input.field) &&
				Array.isArray(input.options) &&
				input.options.length > 0 &&
				input.options.every(isStr)
				? null
				: 'Needs field (title or description) and a list of options.';
		default:
			return `Unknown tool ${name}.`;
	}
}

// ---------- assistant ----------

export interface ChatInput {
	message: string;
	label?: string;
	post: PostSnapshot;
	selection?: string;
	/** Edit or retry: rewind to just before the message at this display index first. */
	rewindTo?: number;
}

export interface Run {
	events: ChatEvent[];
	listeners: Set<(e: ChatEvent) => void>;
	controller: AbortController;
}

export interface PostSnapshot {
	title: string;
	description: string;
	body: string;
}

export class Assistant {
	private dir: string;
	private busy = new Set<string>();
	/** Replies in progress. They run whether or not a page is watching; only stop() ends one early. */
	private runs = new Map<string, Run>();

	constructor(
		private root: string,
		private posts: Posts,
		private backend: Backend,
		/** Compact automatically once a turn's context passes this many tokens. */
		private compactAt = 50_000,
	) {
		this.dir = path.join(root, '.writer', 'ai');
	}

	status() {
		return this.backend.status();
	}

	/** The base prompt, his voice guide and his latest published posts, plus the mode's rules. */
	private async system(slug: string, rules: string): Promise<SystemParts> {
		const voice = await readFile(path.join(this.root, 'docs', 'voice.md'), 'utf8').catch(() => '');
		const published = (await this.posts.list())
			.filter((p) => !p.draft && p.slug !== slug && p.ext === '.md')
			.sort((a, b) => b.pubDate.localeCompare(a.pubDate))
			.slice(0, 3);
		const samples: string[] = [];
		for (const p of published) {
			const { body } = await this.posts.read(p.slug);
			samples.push(`<post title="${p.title.replace(/"/g, "'")}">\n${body.trim()}\n</post>`);
		}
		const context = [
			voice && `<voice_guide>\n${voice.trim()}\n</voice_guide>`,
			samples.length &&
				`<published_posts>\nHis own published writing, to learn his voice from. Don't quote it back.\n${samples.join('\n')}\n</published_posts>`,
		]
			.filter(Boolean)
			.join('\n\n');
		return { base: BASE, context: context || 'No voice guide or published posts yet.', rules };
	}

	// ----- inline -----

	/** Streams the replacement text for a selection. */
	async *inline(
		slug: string,
		ctx: { title?: string; description?: string; document: string; selection: string; instruction: string },
		signal: AbortSignal,
	): AsyncGenerator<string> {
		const prompt = [
			`<post>\n<title>${ctx.title ?? ''}</title>\n<description>${ctx.description ?? ''}</description>\n<body>\n${ctx.document}\n</body>\n</post>`,
			ctx.selection ? `<selection>\n${ctx.selection}\n</selection>` : '',
			`<instruction>\n${ctx.instruction}\n</instruction>`,
		]
			.filter(Boolean)
			.join('\n\n');
		yield* this.backend.inline(await this.system(slug, INLINE_RULES), prompt, signal);
	}

	// ----- chat -----

	private file(slug: string) {
		return path.join(this.dir, `${slug}.json`);
	}

	async thread(slug: string): Promise<Thread> {
		try {
			return JSON.parse(await readFile(this.file(slug), 'utf8'));
		} catch {
			return { backend: this.backend.name, state: {}, display: [], reported: {}, postHash: '', cost: 0 };
		}
	}

	private async save(slug: string, thread: Thread) {
		await mkdir(this.dir, { recursive: true });
		await writeFile(this.file(slug), JSON.stringify(thread));
	}

	async clear(slug: string) {
		if (this.busy.has(slug)) throw new HttpError(409, 'Claude is still answering.');
		await rm(this.file(slug), { force: true });
	}

	async setCard(slug: string, id: string, status: CardStatus) {
		const thread = await this.thread(slug);
		const card = thread.display.find((d) => d.kind === 'card' && d.id === id);
		if (!card || card.kind !== 'card') throw new HttpError(404, 'No such card.');
		card.status = status;
		await this.save(slug, thread);
	}

	/**
	 * Starts a reply that keeps running if the page goes away (another post, a reload). Pages
	 * follow it with subscribe(); stop() ends it. `rewindTo` first rewinds the conversation to
	 * just before that message (edit or retry).
	 */
	start(slug: string, input: ChatInput): Run {
		if (this.busy.has(slug)) throw new HttpError(409, 'Claude is still answering.');
		const run: Run = { events: [], listeners: new Set(), controller: new AbortController() };
		this.runs.set(slug, run);
		const emit = (e: ChatEvent) => {
			run.events.push(e);
			for (const listener of run.listeners) listener(e);
			if (e.t === 'done') this.runs.delete(slug);
		};
		this.chat(slug, input, emit, run.controller.signal).catch((err) => {
			emit({ t: 'error', message: describe(err).message });
			emit({ t: 'done', cost: 0, total: 0, context: 0 });
		});
		return run;
	}

	/** Follows a reply in progress: everything so far, then what comes next. Null when none is running. */
	subscribe(slug: string, listener: (e: ChatEvent) => void): (() => void) | null {
		const run = this.runs.get(slug);
		if (!run) return null;
		for (const e of run.events) listener(e);
		run.listeners.add(listener);
		return () => run.listeners.delete(listener);
	}

	stop(slug: string) {
		this.runs.get(slug)?.controller.abort();
	}

	isBusy(slug: string) {
		return this.busy.has(slug);
	}

	/** One chat turn: streams Claude's reply and cards to `emit`. */
	private async chat(slug: string, input: ChatInput, emit: (e: ChatEvent) => void, signal: AbortSignal) {
		if (this.busy.has(slug)) throw new HttpError(409, 'Claude is still answering.');
		this.busy.add(slug);
		let cost = 0;
		const thread = await this.thread(slug).catch((err) => {
			this.busy.delete(slug);
			throw err;
		});
		try {
			if (thread.backend !== this.backend.name) {
				// Switched between the API and Claude Code: start a fresh conversation underneath.
				thread.backend = this.backend.name;
				thread.state = {};
				thread.postHash = '';
				thread.recapNext = thread.display.length > 0;
			}
			if (input.rewindTo !== undefined) this.rewind(thread, input.rewindTo);

			// Where things stand before this message, so it can be edited or retried later.
			const before: Snapshot = {
				checkpoint: thread.recapNext ? undefined : this.backend.checkpoint(thread.state),
				postHash: thread.postHash,
				reported: { ...thread.reported },
				carry: thread.carry,
				context: thread.context,
			};
			let ok = false;
			try {
				const recap = thread.recapNext ? `${this.recap(thread.display)}\n\n` : '';
				if (thread.recapNext) {
					thread.state = {};
					thread.postHash = '';
					before.postHash = '';
				}
				const prompt = recap + this.userTurn(thread, input);
				thread.recapNext = false;
				thread.display.push({
					kind: 'user',
					text: input.label || input.message,
					...(input.label && input.label !== input.message ? { message: input.message } : {}),
					...(input.selection?.trim() ? { selection: input.selection } : {}),
					before,
				});
				await this.save(slug, thread);

				let text: Extract<DisplayItem, { kind: 'assistant' }> | null = null;
				const hooks: TurnHooks = {
					text: (delta) => {
						if (!text) thread.display.push((text = { kind: 'assistant', text: '' }));
						text.text += delta;
						emit({ t: 'text', text: delta });
					},
					card: (id, tool, toolInput) => {
						text = null; // text after a card starts a new paragraph in the panel
						if (validInput(tool, toolInput)) return; // Claude was told the input was invalid
						const card = { kind: 'card' as const, id, tool, input: toolInput as Record<string, any>, status: 'open' as const };
						thread.display.push(card);
						emit({ t: 'card', card });
					},
					activity: (line) => {
						text = null;
						thread.display.push({ kind: 'note', text: line });
						emit({ t: 'activity', text: line });
					},
				};
				const system = await this.chatSystem(slug);
				let result: TurnResult;
				try {
					result = await this.backend.turn(thread.state, system, prompt, hooks, signal);
				} catch (err) {
					if (!(err instanceof SessionLost)) throw err;
					// Start a new session that carries the conversation so far, so nothing is lost.
					thread.postHash = '';
					thread.carry = undefined;
					const fresh = `${this.recap(thread.display.slice(0, -1))}\n\n${this.userTurn(thread, input)}`;
					result = await this.backend.turn(thread.state, system, fresh, hooks, signal);
				}
				cost += result.cost;
				thread.context = result.context;
				ok = true;
			} catch (err) {
				// Claude may not have seen this turn, so send the post and card feedback again next time.
				thread.postHash = '';
				thread.reported = before.reported;
				thread.carry = before.carry;
				const message = signal.aborted ? 'Stopped.' : describe(err).message;
				thread.display.push({ kind: 'note', text: message });
				if (signal.aborted) emit({ t: 'activity', text: message });
				else emit({ t: 'error', message, setup: describe(err).setup });
			} finally {
				thread.cost += cost;
				await this.save(slug, thread);
			}
			// Compact now, while the conversation is still in the prompt cache, rather than when he next writes.
			if (ok && !signal.aborted && (thread.context ?? 0) >= this.compactAt) {
				try {
					cost += await this.compactThread(slug, thread, 'auto', emit, signal);
				} catch (err) {
					// The conversation still works uncompacted; say so and carry on.
					const note = { kind: 'note' as const, text: `Couldn't compact the conversation: ${describe(err).message}` };
					thread.display.push(note);
					emit({ t: 'activity', text: note.text });
				}
				await this.save(slug, thread);
			}
		} finally {
			this.busy.delete(slug);
		}
		emit({ t: 'done', cost, total: thread.cost, context: thread.context ?? 0 });
	}

	/**
	 * Rewinds the conversation to just before his message at `index`: the message and everything
	 * after it go, and the backend branches from the snapshot taken before it. Without a usable
	 * snapshot (older chats, or the first message after a compaction), the next turn starts a
	 * fresh session from a recap instead.
	 */
	private rewind(thread: Thread, index: number) {
		const item = thread.display[index];
		if (!item || item.kind !== 'user') throw new HttpError(400, 'That message is not one of yours.');
		if (index < thread.display.findLastIndex((d) => d.kind === 'compacted')) {
			throw new HttpError(400, "Messages from before the conversation was compacted can't be edited.");
		}
		thread.display = thread.display.slice(0, index);
		const b = item.before;
		if (b?.checkpoint !== undefined && this.backend.rewind(thread.state, b.checkpoint)) {
			thread.postHash = b.postHash;
			thread.reported = b.reported;
			thread.carry = b.carry;
			thread.context = b.context;
		} else {
			thread.reported = b?.reported ?? thread.reported;
			thread.carry = undefined;
			thread.context = undefined;
			thread.recapNext = true;
		}
	}

	/** Compacts a conversation on request (the panel's Compact button). */
	async compact(slug: string, signal: AbortSignal) {
		if (this.busy.has(slug)) throw new HttpError(409, 'Claude is still answering.');
		this.busy.add(slug);
		try {
			const thread = await this.thread(slug);
			if (!thread.display.some((d) => d.kind === 'user')) throw new HttpError(400, 'There is no conversation to compact yet.');
			if (thread.backend !== this.backend.name || (!thread.state.sessionId && !thread.state.messages?.length)) {
				throw new HttpError(400, 'This conversation has no live session to compact. It will start a fresh one on your next message.');
			}
			let item: Extract<DisplayItem, { kind: 'compacted' }> | undefined;
			await this.compactThread(slug, thread, 'manual', (e) => e.t === 'compacted' && (item = e.item), signal);
			await this.save(slug, thread);
			return { item, context: thread.context ?? 0, total: thread.cost };
		} finally {
			this.busy.delete(slug);
		}
	}

	private async compactThread(
		slug: string,
		thread: Thread,
		trigger: 'auto' | 'manual',
		emit: (e: ChatEvent) => void,
		signal: AbortSignal,
	): Promise<number> {
		emit({ t: 'compacting' });
		const before = thread.context ?? 0;
		const result = await this.backend.compact(thread.state, await this.chatSystem(slug), COMPACT_FOCUS, before, signal);
		const item = { kind: 'compacted' as const, summary: result.summary, before, after: result.after, trigger };
		thread.display.push(item);
		thread.context = result.after;
		thread.cost += result.cost;
		thread.carry = result.carry ? result.summary : undefined;
		thread.postHash = ''; // the summary describes the post; send the real thing with the next message
		emit({ t: 'compacted', item });
		return result.cost;
	}

	private chatSystem(slug: string) {
		return this.system(slug, [CHAT_RULES, this.backend.chatRules].filter(Boolean).join('\n\n'));
	}

	/** A conversation as text, for a new session that replaces a lost or rewound one. */
	private recap(items: DisplayItem[]) {
		const lines: string[] = [];
		const last = items.findLastIndex((d) => d.kind === 'compacted');
		if (last >= 0) {
			const c = items[last] as Extract<DisplayItem, { kind: 'compacted' }>;
			lines.push(`Summary of the conversation before this point:\n${c.summary}`);
		}
		for (const d of items.slice(last + 1)) {
			if (d.kind === 'user') lines.push(`Author: ${d.text}`);
			else if (d.kind === 'assistant') lines.push(`You: ${d.text}`);
			else if (d.kind === 'card') {
				const what = d.input.quote ?? d.input.after ?? d.input.field ?? '';
				lines.push(`[Your ${d.tool} card${what ? ` on "${String(what).slice(0, 80)}"` : ''}: ${d.status}]`);
			}
		}
		const text = lines.join('\n\n');
		const recent = text.length > 60_000 ? `…\n${text.slice(-60_000)}` : text;
		return `<earlier_conversation>\nYour earlier conversation with him about this post, replayed here because the session that held it is gone. Carry on from it.\n\n${recent}\n</earlier_conversation>`;
	}

	/** The message Claude sees: card feedback, the post (if it changed), the selection and the message. */
	private userTurn(thread: Thread, input: { message: string; post: PostSnapshot; selection?: string }) {
		const parts: string[] = [];
		if (thread.carry) {
			parts.push(
				`<conversation_summary>\nYour conversation with him about this post so far was compacted into this summary. Carry on from it.\n\n${thread.carry}\n</conversation_summary>`,
			);
			thread.carry = undefined;
		}

		const changes: string[] = [];
		for (const d of thread.display) {
			if (d.kind !== 'card' || (thread.reported[d.id] ?? 'open') === d.status) continue;
			const what = d.input.quote ?? d.input.after ?? d.input.field ?? '';
			const did = d.status === 'open' ? 'undid (after applying)' : d.status;
			changes.push(`- ${did} your ${d.tool} card${what ? ` on "${String(what).slice(0, 80)}"` : ''}`);
			thread.reported[d.id] = d.status;
		}
		if (changes.length) parts.push(`<card_feedback>\nSince your last reply, the author:\n${changes.join('\n')}\n</card_feedback>`);

		const { title, description, body } = input.post;
		const hash = createHash('sha256').update(JSON.stringify([title, description, body])).digest('hex');
		parts.push(
			hash === thread.postHash
				? '<post>(unchanged since my last message)</post>'
				: `<post>\n<title>${title}</title>\n<description>${description}</description>\n<body>\n${body}\n</body>\n</post>`,
		);
		thread.postHash = hash;

		if (input.selection?.trim()) parts.push(`<selected_in_editor>\n${input.selection.trim()}\n</selected_in_editor>`);
		parts.push(input.message);
		return parts.join('\n\n');
	}
}

export function describe(err: unknown): { message: string; setup?: boolean } {
	if (err instanceof AiError) return { message: err.message, setup: err.setup };
	if (err instanceof HttpError) return { message: err.message };
	return { message: (err as Error)?.message ?? String(err) };
}
