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
export type DisplayItem =
	| { kind: 'user'; text: string }
	| { kind: 'assistant'; text: string }
	| { kind: 'card'; id: string; tool: string; input: Record<string, any>; status: CardStatus }
	| { kind: 'note'; text: string };

export type ChatEvent =
	| { t: 'text'; text: string }
	| { t: 'card'; card: Extract<DisplayItem, { kind: 'card' }> }
	| { t: 'activity'; text: string }
	| { t: 'done'; cost: number; total: number }
	| { t: 'error'; message: string; setup?: boolean };

/** What a backend keeps between turns: API message history, or a Claude Code session id. */
export interface BackendState {
	messages?: any[];
	sessionId?: string;
}

interface Thread {
	backend: string;
	state: BackendState;
	display: DisplayItem[];
	/** Card statuses Claude has already been told about. */
	reported: Record<string, CardStatus>;
	postHash: string;
	cost: number;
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
	/** Runs one chat turn, including any tool calls, and returns its cost in USD (0 on a plan). */
	turn(state: BackendState, system: SystemParts, prompt: string, hooks: TurnHooks, signal: AbortSignal): Promise<number>;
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
- suggest_edit: a concrete rewrite of a short passage.
- comment: a note on a passage when the fix is his to make, such as missing context, a claim to check or a question.
- insert_text: new Markdown, such as an outline, a section or a paragraph, inserted after a paragraph or at the end of the post.
- set_field: options for the post's title or description.

Quote the post exactly, as plain text without Markdown syntax. Keep each quote inside one paragraph, and make it long enough to be unique: a sentence or a distinctive phrase. Nothing changes until he applies a card, and you'll be told which cards he applied or dismissed.

Keep chat replies short: a few sentences or a short list. When you need information from him, ask one question at a time.`;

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
		description: 'Propose replacing a short passage of the post with a rewrite. The author sees a card with the before and after, and an Apply button.',
		input_schema: {
			type: 'object',
			additionalProperties: false,
			required: ['quote', 'replacement', 'reason'],
			properties: {
				quote: str('Exact text from the post to replace, as plain text without Markdown syntax, within one paragraph.'),
				replacement: str('The new text, as inline Markdown.'),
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
				quote: str('Exact text from the post the note is about, as plain text without Markdown syntax, within one paragraph.'),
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

export interface PostSnapshot {
	title: string;
	description: string;
	body: string;
}

export class Assistant {
	private dir: string;
	private busy = new Set<string>();

	constructor(
		private root: string,
		private posts: Posts,
		private backend: Backend,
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

	/** One chat turn: streams Claude's reply and cards to `emit`. */
	async chat(
		slug: string,
		input: { message: string; label?: string; post: PostSnapshot; selection?: string },
		emit: (e: ChatEvent) => void,
		signal: AbortSignal,
	) {
		if (this.busy.has(slug)) throw new HttpError(409, 'Claude is still answering.');
		this.busy.add(slug);
		const thread = await this.thread(slug);
		if (thread.backend !== this.backend.name) {
			// Switched between the API and Claude Code: start a fresh conversation underneath.
			thread.backend = this.backend.name;
			thread.state = {};
			thread.postHash = '';
		}
		const reportedBefore = { ...thread.reported };
		let cost = 0;
		try {
			const prompt = this.userTurn(thread, input);
			thread.display.push({ kind: 'user', text: input.label || input.message });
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
			const rules = [CHAT_RULES, this.backend.chatRules].filter(Boolean).join('\n\n');
			const system = await this.system(slug, rules);
			try {
				cost = await this.backend.turn(thread.state, system, prompt, hooks, signal);
			} catch (err) {
				if (!(err instanceof SessionLost)) throw err;
				// Start a new session that carries the conversation so far, so nothing is lost.
				thread.postHash = '';
				const fresh = `${this.recap(thread)}\n\n${this.userTurn(thread, input)}`;
				cost = await this.backend.turn(thread.state, system, fresh, hooks, signal);
			}
		} catch (err) {
			// Claude may not have seen this turn, so send the post and card feedback again next time.
			thread.postHash = '';
			thread.reported = reportedBefore;
			if (signal.aborted) thread.display.push({ kind: 'note', text: 'Stopped.' });
			else {
				const { message, setup } = describe(err);
				thread.display.push({ kind: 'note', text: message });
				emit({ t: 'error', message, setup });
			}
		} finally {
			thread.cost += cost;
			await this.save(slug, thread);
			this.busy.delete(slug);
			emit({ t: 'done', cost, total: thread.cost });
		}
	}

	/** The conversation so far, as text, for a new session that replaces a lost one. */
	private recap(thread: Thread) {
		const lines: string[] = [];
		for (const d of thread.display.slice(0, -1)) {
			if (d.kind === 'user') lines.push(`Author: ${d.text}`);
			else if (d.kind === 'assistant') lines.push(`You: ${d.text}`);
			else if (d.kind === 'card') {
				const what = d.input.quote ?? d.input.after ?? d.input.field ?? '';
				lines.push(`[Your ${d.tool} card${what ? ` on "${String(what).slice(0, 80)}"` : ''}: ${d.status}]`);
			}
		}
		const text = lines.join('\n\n');
		const recent = text.length > 60_000 ? `…\n${text.slice(-60_000)}` : text;
		return `<earlier_conversation>\nYour earlier conversation with him about this post. The session that held it expired, so it is replayed here. Carry on from it.\n\n${recent}\n</earlier_conversation>`;
	}

	/** The message Claude sees: card feedback, the post (if it changed), the selection and the message. */
	private userTurn(thread: Thread, input: { message: string; post: PostSnapshot; selection?: string }) {
		const parts: string[] = [];

		const changes: string[] = [];
		for (const d of thread.display) {
			if (d.kind !== 'card' || d.status === 'open' || thread.reported[d.id] === d.status) continue;
			const what = d.input.quote ?? d.input.after ?? d.input.field ?? '';
			changes.push(`- ${d.status} your ${d.tool} card${what ? ` on "${String(what).slice(0, 80)}"` : ''}`);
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
