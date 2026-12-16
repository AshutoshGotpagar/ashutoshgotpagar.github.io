// Claude API backend for the writer's assistant: the Anthropic SDK, billed per use to a
// Claude Console account. Used when WRITER_AI_BACKEND=api (see ai.ts and decision 0007).
import Anthropic from '@anthropic-ai/sdk';
import { AiError, type Backend, type BackendState, type Status, type SystemParts, TOOLS, type TurnHooks, validInput } from './ai';

const MODEL = 'claude-opus-5-5';
const BETAS: Anthropic.Beta.AnthropicBeta[] = ['server-side-fallback-2026-07-01'];
/** Approximate Claude Opus 5.5 prices in USD per million tokens, for the cost hint in the panel. */
const PRICE = { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 };
const MAX_STEPS = 5;

const SDK_TOOLS: Anthropic.Beta.BetaTool[] = TOOLS.map((t) => ({ ...t, strict: true, eager_input_streaming: true }));

export class ApiBackend implements Backend {
	name = 'api';
	private client: Anthropic;
	private ready = { ok: false, at: 0 };

	constructor(apiKey?: string) {
		this.client = new Anthropic(apiKey ? { apiKey } : {});
	}

	async status(): Promise<Status> {
		const base = { backend: this.name, model: 'Claude Opus 5.5 (API)', billing: 'api' as const };
		if (this.ready.ok && Date.now() - this.ready.at < 10 * 60_000) return { ready: true, ...base };
		try {
			await this.client.models.list({ limit: 1 });
			this.ready = { ok: true, at: Date.now() };
			return { ready: true, ...base };
		} catch (err) {
			const e = toAiError(err);
			return { ready: false, ...base, message: e.message, setup: e instanceof AiError && e.setup };
		}
	}

	private system(parts: SystemParts): Anthropic.Beta.BetaTextBlockParam[] {
		// The base prompt and his writing samples rarely change, so they are cached together.
		return [
			{ type: 'text', text: parts.base },
			{ type: 'text', text: parts.context, cache_control: { type: 'ephemeral' } },
			{ type: 'text', text: parts.rules },
		];
	}

	async *inline(parts: SystemParts, prompt: string, signal: AbortSignal): AsyncGenerator<string> {
		try {
			const stream = this.client.beta.messages.stream(
				{
					model: MODEL,
					max_tokens: 8000,
					betas: BETAS,
					fallbacks: 'default',
					output_config: { effort: 'low' },
					system: this.system(parts),
					messages: [{ role: 'user', content: prompt }],
				},
				{ signal },
			);
			for await (const event of stream) {
				if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') yield event.delta.text;
			}
			const final = await stream.finalMessage();
			if (final.stop_reason === 'refusal') throw new AiError('Claude declined to rewrite this passage.');
		} catch (err) {
			throw toAiError(err);
		}
	}

	async turn(state: BackendState, parts: SystemParts, prompt: string, hooks: TurnHooks, signal: AbortSignal) {
		const messages = (state.messages ??= []) as Anthropic.Beta.BetaMessageParam[];
		messages.push({ role: 'user', content: prompt }); // history is append-only
		const system = this.system(parts);
		let cost = 0;
		let context = 0;
		try {
			for (let step = 0; step < MAX_STEPS; step++) {
				const stream = this.client.beta.messages.stream(
					{
						model: MODEL,
						max_tokens: 16000,
						betas: BETAS,
						fallbacks: 'default',
						output_config: { effort: 'medium' },
						cache_control: { type: 'ephemeral' },
						system,
						tools: SDK_TOOLS,
						messages,
					},
					{ signal },
				);
				stream.on('text', (delta) => hooks.text(delta));
				stream.on('contentBlock', (block) => {
					if (block.type === 'tool_use') hooks.card(block.id, block.name, block.input);
				});

				const message = await stream.finalMessage();
				cost += costOf(message.usage);
				context = contextOf(message.usage);
				messages.push({ role: 'assistant', content: message.content as Anthropic.Beta.BetaContentBlockParam[] });

				if (message.stop_reason === 'refusal') throw new AiError('Claude declined to continue this request.');
				const calls = message.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
				if (message.stop_reason !== 'tool_use' || calls.length === 0) {
					if (message.stop_reason === 'max_tokens') throw new AiError('The reply was cut off. Ask Claude to continue.');
					break;
				}
				// Cards don't change the post by themselves, so the tool "result" is just that it was shown.
				messages.push({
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
			return { cost, context };
		} catch (err) {
			throw toAiError(err);
		}
	}

	checkpoint(state: BackendState) {
		return { length: state.messages?.length ?? 0 };
	}

	/** History is append-only, so a rewind keeps the prefix up to the checkpoint: a valid branch. */
	rewind(state: BackendState, checkpoint: unknown) {
		const length = (checkpoint as { length?: number })?.length;
		if (typeof length !== 'number' || length > (state.messages?.length ?? 0)) return false;
		state.messages = (state.messages ?? []).slice(0, length);
		return true;
	}

	/**
	 * The API has no /compact here, so ask for the summary inside the conversation (same system
	 * and tools, so it reads from the prompt cache), then start the history over. The assistant
	 * puts the summary in front of the next message.
	 */
	async compact(state: BackendState, parts: SystemParts, focus: string, _context: number, signal: AbortSignal) {
		const messages = (state.messages ?? []) as Anthropic.Beta.BetaMessageParam[];
		if (!messages.length) throw new AiError('There is no conversation to compact yet.');
		const system = this.system(parts);
		const request: Anthropic.Beta.BetaMessageParam = {
			role: 'user',
			content: `<compact_request>\n${focus}\n\nWrite only the summary, as Markdown. Don't call any tools.\n</compact_request>`,
		};
		try {
			const message = await this.client.beta.messages
				.stream(
					{
						model: MODEL,
						max_tokens: 8000,
						betas: BETAS,
						fallbacks: 'default',
						output_config: { effort: 'medium' },
						cache_control: { type: 'ephemeral' },
						system,
						tools: SDK_TOOLS,
						messages: [...messages, request],
					},
					{ signal },
				)
				.finalMessage();
			if (message.stop_reason === 'refusal') throw new AiError('Claude declined to summarize this conversation.');
			const summary = message.content
				.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
				.map((b) => b.text)
				.join('')
				.trim();
			if (!summary) throw new AiError('Claude returned an empty summary.');
			state.messages = [];
			// No call has measured the new context yet: estimate it as system, tools and summary.
			const after = Math.round((JSON.stringify(system).length + JSON.stringify(SDK_TOOLS).length + summary.length) / 4);
			return { summary, after, cost: costOf(message.usage), carry: true };
		} catch (err) {
			throw toAiError(err);
		}
	}
}

function contextOf(u: Anthropic.Beta.BetaUsage) {
	return (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
}

function costOf(u: Anthropic.Beta.BetaUsage) {
	return (
		((u.input_tokens ?? 0) * PRICE.input +
			(u.output_tokens ?? 0) * PRICE.output +
			(u.cache_creation_input_tokens ?? 0) * PRICE.cacheWrite +
			(u.cache_read_input_tokens ?? 0) * PRICE.cacheRead) /
		1_000_000
	);
}

const API_SETUP =
	'Connect the Claude API: sign in with `ant auth login` (a Claude Console account; API usage is billed there), or put `ANTHROPIC_API_KEY=…` in `.env` and restart `bun run dev`.';

function toAiError(err: unknown): Error {
	if (err instanceof AiError) return err;
	if (err instanceof Anthropic.CredentialsError || err instanceof Anthropic.AuthenticationError) return new AiError(API_SETUP, true);
	if (err instanceof Anthropic.RateLimitError) return new AiError('Rate limited by the Claude API. Try again in a minute.');
	if (err instanceof Anthropic.APIConnectionError) return new AiError('Could not reach the Claude API. Check your connection.');
	if (err instanceof Anthropic.APIError) return new AiError(`Claude API error ${err.status ?? ''}: ${err.message}`);
	return err as Error;
}
