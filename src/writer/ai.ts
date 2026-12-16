// Claude writing assistant for the /write page. Runs inside the dev server only, so
// credentials never reach the browser. Two modes:
//   inline: rewrite the selection (or write at the cursor), streamed as plain text into
//           Crepe's AI diff review.
//   chat:   a conversation per post in the side panel. Claude proposes changes through
//           tools, which the page shows as cards the author applies or dismisses.
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { HttpError, type Posts } from './posts';

export const MODEL = 'claude-opus-5-5';
const BETAS: Anthropic.Beta.AnthropicBeta[] = ['server-side-fallback-2026-07-01'];
/** Approximate Claude Opus 5.5 prices in USD per million tokens, for the cost hint in the panel. */
const PRICE = { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 };
const MAX_STEPS = 5;

type Msg = Anthropic.Beta.BetaMessageParam;
type Usage = Anthropic.Beta.BetaUsage;

export type CardStatus = 'open' | 'applied' | 'dismissed';
export type DisplayItem =
	| { kind: 'user'; text: string }
	| { kind: 'assistant'; text: string }
	| { kind: 'card'; id: string; tool: string; input: Record<string, any>; status: CardStatus }
	| { kind: 'note'; text: string };

interface Thread {
	messages: Msg[];
	display: DisplayItem[];
	/** Card statuses Claude has already been told about. */
	reported: Record<string, CardStatus>;
	postHash: string;
	cost: number;
}

export type ChatEvent =
	| { t: 'text'; text: string }
	| { t: 'card'; card: Extract<DisplayItem, { kind: 'card' }> }
	| { t: 'done'; cost: number; total: number }
	| { t: 'error'; message: string; setup?: boolean };

// ---------- prompts ----------

const BASE = `You are the writing assistant built into the private editor that Ashutosh Gotpagar uses to write his blog (https://ashutoshgotpagar.github.io). He is a software developer. His posts are about things he builds, problems he solves and things he learns.

Be a good editor and thinking partner. He is the author: the ideas, experiences and opinions in a post are his, and the words should sound like him. Help him think, structure and tighten; don't take the post over.

- Match his voice, described in the voice guide and shown in his published posts below. Change as little as needed to fix a problem, and keep his phrasing where it works.
- Never invent facts, experiences, results, numbers, quotes, links or how code behaves. When a passage needs something only he knows, ask him, or leave a placeholder such as [TODO: which version?].
- Be technically precise, and point out claims or code that look wrong.
- Write plainly. No hype, filler or stock phrases ("delve", "in today's fast-paced world", "game-changer", "it's worth noting", "in conclusion").
- Posts are Markdown for an Astro blog: headings start at ##, code blocks name their language, and images are ![alt text](src).`;

const INLINE_RULES = `Rewrite the <selection> as the <instruction> asks, or, when there is no selection, write new text at the [[CURSOR]] marker in the post.

Output only the Markdown that goes into the post: no preamble, no explanation, and no code fence around it. Keep the selection's Markdown structure (lists, links, code) unless the instruction asks to change it. Don't repeat text that surrounds the selection.`;

const CHAT_RULES = `You are talking with him in a panel next to the editor. Each of his messages includes the current post, or says that it hasn't changed.

Your tools put proposals in front of him as cards he can apply with one click. Prefer them to pasting rewritten text into the chat:
- suggest_edit: a concrete rewrite of a short passage.
- comment: a note on a passage when the fix is his to make, such as missing context, a claim to check or a question.
- insert_text: new Markdown, such as an outline, a section or a paragraph, inserted after a paragraph or at the end of the post.
- set_field: options for the post's title or description.

Quote the post exactly, as plain text without Markdown syntax. Keep each quote inside one paragraph, and make it long enough to be unique: a sentence or a distinctive phrase. Nothing changes until he applies a card, and you'll be told which cards he applied or dismissed.

Keep chat replies short: a few sentences or a short list. When you need information from him, ask one question at a time.`;

const str = (description: string) => ({ type: 'string' as const, description });

const TOOLS: Anthropic.Beta.BetaTool[] = [
	{
		name: 'suggest_edit',
		description: 'Propose replacing a short passage of the post with a rewrite. The author sees a card with the before and after, and an Apply button.',
		strict: true,
		eager_input_streaming: true,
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
		strict: true,
		eager_input_streaming: true,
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
		strict: true,
		eager_input_streaming: true,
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
		strict: true,
		eager_input_streaming: true,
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

/** Tool inputs stream without server-side validation, so check them before showing a card. */
function validInput(name: string, input: any): string | null {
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
	private client: Anthropic;
	private dir: string;
	private busy = new Set<string>();
	private ready: { ok: boolean; at: number } = { ok: false, at: 0 };

	constructor(
		private root: string,
		private posts: Posts,
		apiKey?: string,
	) {
		this.client = new Anthropic(apiKey ? { apiKey } : {});
		this.dir = path.join(root, '.writer', 'ai');
	}

	/** Whether Claude can be reached with the credentials on this machine. */
	async status() {
		if (this.ready.ok && Date.now() - this.ready.at < 10 * 60_000) return { ready: true, model: MODEL };
		try {
			await this.client.models.list({ limit: 1 });
			this.ready = { ok: true, at: Date.now() };
			return { ready: true, model: MODEL };
		} catch (err) {
			return { ready: false, model: MODEL, ...describe(err) };
		}
	}

	// ----- context shared by both modes -----

	private async system(slug: string, rules: string): Promise<Anthropic.Beta.BetaTextBlockParam[]> {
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
		// The base prompt and his writing samples rarely change, so they are cached together.
		return [
			{ type: 'text', text: BASE },
			{ type: 'text', text: context || 'No voice guide or published posts yet.', cache_control: { type: 'ephemeral' } },
			{ type: 'text', text: rules },
		];
	}

	// ----- inline -----

	/** Streams the replacement text for a selection. */
	async *inline(
		slug: string,
		ctx: { title?: string; description?: string; document: string; selection: string; instruction: string },
		signal: AbortSignal,
	): AsyncGenerator<string> {
		const parts = [
			`<post>\n<title>${ctx.title ?? ''}</title>\n<description>${ctx.description ?? ''}</description>\n<body>\n${ctx.document}\n</body>\n</post>`,
			ctx.selection ? `<selection>\n${ctx.selection}\n</selection>` : '',
			`<instruction>\n${ctx.instruction}\n</instruction>`,
		].filter(Boolean);
		const stream = this.client.beta.messages.stream(
			{
				model: MODEL,
				max_tokens: 8000,
				betas: BETAS,
				fallbacks: 'default',
				output_config: { effort: 'low' },
				system: await this.system(slug, INLINE_RULES),
				messages: [{ role: 'user', content: parts.join('\n\n') }],
			},
			{ signal },
		);
		for await (const event of stream) {
			if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') yield event.delta.text;
		}
		const final = await stream.finalMessage();
		if (final.stop_reason === 'refusal') throw new HttpError(422, 'Claude declined to rewrite this passage.');
	}

	// ----- chat -----

	private file(slug: string) {
		return path.join(this.dir, `${slug}.json`);
	}

	async thread(slug: string): Promise<Thread> {
		try {
			return JSON.parse(await readFile(this.file(slug), 'utf8'));
		} catch {
			return { messages: [], display: [], reported: {}, postHash: '', cost: 0 };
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

	/** One chat turn: runs Claude until it stops calling tools, streaming events to `emit`. */
	async chat(
		slug: string,
		input: { message: string; label?: string; post: PostSnapshot; selection?: string },
		emit: (e: ChatEvent) => void,
		signal: AbortSignal,
	) {
		if (this.busy.has(slug)) throw new HttpError(409, 'Claude is still answering.');
		this.busy.add(slug);
		const thread = await this.thread(slug);
		const usage: Usage[] = [];
		try {
			thread.messages.push({ role: 'user', content: this.userTurn(thread, input) });
			thread.display.push({ kind: 'user', text: input.label || input.message });
			await this.save(slug, thread);

			const system = await this.system(slug, CHAT_RULES);
			for (let step = 0; step < MAX_STEPS; step++) {
				let text: Extract<DisplayItem, { kind: 'assistant' }> | null = null;
				const stream = this.client.beta.messages.stream(
					{
						model: MODEL,
						max_tokens: 16000,
						betas: BETAS,
						fallbacks: 'default',
						output_config: { effort: 'medium' },
						cache_control: { type: 'ephemeral' },
						system,
						tools: TOOLS,
						messages: thread.messages,
					},
					{ signal },
				);
				stream.on('text', (delta) => {
					if (!text) thread.display.push((text = { kind: 'assistant', text: '' }));
					text.text += delta;
					emit({ t: 'text', text: delta });
				});
				stream.on('contentBlock', (block) => {
					if (block.type !== 'tool_use') return;
					text = null; // text after a card starts a new paragraph in the panel
					if (validInput(block.name, block.input)) return; // reported back to Claude below
					const card = { kind: 'card' as const, id: block.id, tool: block.name, input: block.input as any, status: 'open' as const };
					thread.display.push(card);
					emit({ t: 'card', card });
				});

				const message = await stream.finalMessage();
				usage.push(message.usage);
				thread.messages.push({ role: 'assistant', content: message.content as Anthropic.Beta.BetaContentBlockParam[] });

				if (message.stop_reason === 'refusal') {
					thread.display.push({ kind: 'note', text: 'Claude declined to continue this request.' });
					emit({ t: 'error', message: 'Claude declined to continue this request.' });
					break;
				}
				const calls = message.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
				if (message.stop_reason !== 'tool_use' || calls.length === 0) {
					if (message.stop_reason === 'max_tokens') emit({ t: 'error', message: 'The reply was cut off. Ask Claude to continue.' });
					break;
				}
				// Cards don't change the post by themselves, so the tool "result" is just that it was shown.
				thread.messages.push({
					role: 'user',
					content: calls.map((call) => {
						const problem = validInput(call.name, call.input);
						return {
							type: 'tool_result' as const,
							tool_use_id: call.id,
							content: problem ?? 'Shown to the author as a card.',
							...(problem ? { is_error: true } : {}),
						};
					}),
				});
			}
		} catch (err) {
			if (!signal.aborted) {
				const { message, setup } = describe(err);
				emit({ t: 'error', message, setup });
			} else {
				thread.display.push({ kind: 'note', text: 'Stopped.' });
			}
		} finally {
			const cost = usage.reduce((sum, u) => sum + costOf(u), 0);
			thread.cost += cost;
			await this.save(slug, thread);
			this.busy.delete(slug);
			emit({ t: 'done', cost, total: thread.cost });
		}
	}

	/** The user message Claude sees: card feedback, the post (if it changed), the selection and the message. */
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

function costOf(u: Usage) {
	return (
		((u.input_tokens ?? 0) * PRICE.input +
			(u.output_tokens ?? 0) * PRICE.output +
			(u.cache_creation_input_tokens ?? 0) * PRICE.cacheWrite +
			(u.cache_read_input_tokens ?? 0) * PRICE.cacheRead) /
		1_000_000
	);
}

/** Turns SDK errors into a message for the panel; `setup` means Claude isn't connected. */
export function describe(err: unknown): { message: string; setup?: boolean } {
	if (err instanceof Anthropic.CredentialsError || err instanceof Anthropic.AuthenticationError) {
		return { message: 'Claude is not connected on this machine yet.', setup: true };
	}
	if (err instanceof Anthropic.RateLimitError) return { message: 'Rate limited by the Claude API. Try again in a minute.' };
	if (err instanceof Anthropic.APIConnectionError) return { message: 'Could not reach the Claude API. Check your connection.' };
	if (err instanceof Anthropic.APIError) return { message: `Claude API error ${err.status ?? ''}: ${err.message}` };
	if (err instanceof HttpError) return { message: err.message };
	return { message: (err as Error)?.message ?? String(err) };
}
