// Claude Code backend for the writer's assistant: runs `claude -p` with your Claude login,
// so usage counts against your Claude plan instead of a separately billed API account.
// The default; WRITER_AI_BACKEND=api switches to api-backend.ts (see decision 0007).
//
// Every run is isolated from your normal Claude Code setup: no built-in tools, no user or
// project settings (so no hooks or plugins), only the writer's own MCP server, and a
// working folder outside any repo (so no CLAUDE.md). Chats are resumable Claude Code
// sessions stored under that folder's project in ~/.claude/projects.
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { AiError, type Backend, type BackendState, type Status, type SystemParts, TOOLS, type TurnHooks } from './ai';

const MODEL = 'opus';
const CWD = path.join(os.homedir(), '.cache', 'my-site-writer');
const MCP_PREFIX = 'mcp__writer__';
const run = promisify(execFile);

const SETUP_MISSING =
	"Claude Code isn't installed, or `claude` isn't on the PATH of the terminal that runs `bun run dev`.";
const SETUP_LOGIN = 'Sign in to Claude Code first: run `claude auth login` in a terminal, then press Check again.';

/** Options shared by every run: Claude only, none of your Claude Code customizations. */
const ISOLATED = ['--tools', '', '--setting-sources', '', '--strict-mcp-config', '--disable-slash-commands'];

export class ClaudeCodeBackend implements Backend {
	name = 'claude-code';
	private ready = { ok: false, at: 0 };

	/** `mcpScript` is the path of cards-mcp.mjs. */
	constructor(private mcpScript: string) {}

	async status(): Promise<Status> {
		const base = { backend: this.name, model: 'Claude Opus (your Claude login)', billing: 'plan' as const };
		if (this.ready.ok && Date.now() - this.ready.at < 10 * 60_000) return { ready: true, ...base };
		try {
			const { stdout } = await run('claude', ['auth', 'status', '--json'], { env: childEnv(), timeout: 20_000 });
			if (!JSON.parse(stdout).loggedIn) return { ready: false, ...base, message: SETUP_LOGIN, setup: true };
			this.ready = { ok: true, at: Date.now() };
			return { ready: true, ...base };
		} catch (err: any) {
			if (err?.code === 'ENOENT') return { ready: false, ...base, message: SETUP_MISSING, setup: true };
			// `claude auth status` exits non-zero when signed out.
			if (/"loggedIn"\s*:\s*false/.test(err?.stdout ?? '')) return { ready: false, ...base, message: SETUP_LOGIN, setup: true };
			return { ready: false, ...base, message: `Couldn't check Claude Code: ${err?.message ?? err}` };
		}
	}

	async *inline(parts: SystemParts, prompt: string, signal: AbortSignal): AsyncGenerator<string> {
		const args = [...ISOLATED, '--model', MODEL, '--effort', 'low', '--no-session-persistence', '--system-prompt', join(parts)];
		for await (const event of claude(args, prompt, signal)) {
			const delta = textDelta(event);
			if (delta) yield delta;
		}
	}

	async turn(state: BackendState, parts: SystemParts, prompt: string, hooks: TurnHooks, signal: AbortSignal) {
		const mcp = {
			mcpServers: {
				writer: {
					type: 'stdio',
					command: process.execPath,
					args: [this.mcpScript],
					env: {
						WRITER_TOOLS: JSON.stringify(TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.input_schema }))),
					},
				},
			},
		};
		const resuming = !!state.sessionId;
		const session = state.sessionId ?? randomUUID();
		const args = [
			...ISOLATED,
			'--model', MODEL,
			'--effort', 'medium',
			'--max-turns', '8',
			'--mcp-config', JSON.stringify(mcp),
			'--allowedTools', TOOLS.map((t) => MCP_PREFIX + t.name).join(','),
			'--system-prompt', join(parts),
			...(resuming ? ['--resume', session] : ['--session-id', session]),
		];
		const seen = new Set<string>();
		try {
			for await (const event of claude(args, prompt, signal)) {
				const delta = textDelta(event);
				if (delta) hooks.text(delta);
				if (event.type === 'assistant') {
					for (const block of event.message?.content ?? []) {
						if (block.type !== 'tool_use' || seen.has(block.id) || !block.name?.startsWith(MCP_PREFIX)) continue;
						seen.add(block.id);
						hooks.card(block.id, block.name.slice(MCP_PREFIX.length), block.input);
					}
				}
				// Keep the session as soon as it exists, so a stopped reply can still be resumed.
				if ((event.type === 'system' || event.type === 'result') && event.session_id) state.sessionId = event.session_id;
			}
		} catch (err) {
			if (resuming && /no conversation found|session.*not found/i.test((err as Error).message)) {
				state.sessionId = undefined;
				throw new AiError("The earlier conversation couldn't be resumed, so your next message starts a new one.");
			}
			throw err;
		}
		return 0; // counts against your Claude plan; nothing is billed per call
	}
}

const join = (p: SystemParts) => `${p.base}\n\n${p.context}\n\n${p.rules}`;

function textDelta(event: any): string | null {
	if (event.type !== 'stream_event') return null;
	const e = event.event;
	return e?.type === 'content_block_delta' && e.delta?.type === 'text_delta' ? e.delta.text : null;
}

/** The environment for `claude`, minus the markers of any Claude Code session that started the dev server. */
function childEnv() {
	const env = { ...process.env };
	delete env.CLAUDECODE;
	delete env.CLAUDE_CODE_ENTRYPOINT;
	return env;
}

/** Runs `claude -p` with the prompt on stdin and yields its stream-json events. */
async function* claude(args: string[], prompt: string, signal: AbortSignal): AsyncGenerator<any> {
	await mkdir(CWD, { recursive: true });
	const child = spawn('claude', ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', ...args], {
		cwd: CWD,
		env: childEnv(),
		stdio: ['pipe', 'pipe', 'pipe'],
	});
	const stop = () => child.kill('SIGTERM');
	signal.addEventListener('abort', stop, { once: true });
	let stderr = '';
	child.stderr.on('data', (d) => (stderr += d));
	const exited = new Promise<number | null>((resolve, reject) => {
		child.on('error', reject);
		child.on('close', resolve);
	});
	exited.catch(() => {}); // awaited below; avoid an unhandled rejection if we stop early
	child.stdin.on('error', () => {});
	child.stdin.end(prompt);

	let result: any = null;
	try {
		for await (const line of createInterface({ input: child.stdout })) {
			if (!line.trim()) continue;
			let event: any;
			try {
				event = JSON.parse(line);
			} catch {
				continue;
			}
			if (event.type === 'result') result = event;
			yield event;
		}
		let code: number | null;
		try {
			code = await exited;
		} catch (err: any) {
			if (err?.code === 'ENOENT') throw new AiError(SETUP_MISSING, true);
			throw err;
		}
		if (signal.aborted) throw new AiError('Stopped.');
		if (result?.is_error || code !== 0) {
			const message = String(result?.result || result?.errors?.join?.(' ') || stderr.trim() || `claude exited with code ${code}`);
			const setup = /not logged in|\/login|authentication|invalid api key|oauth/i.test(message);
			throw new AiError(setup ? SETUP_LOGIN : `Claude Code: ${message.slice(0, 400)}`, setup);
		}
	} finally {
		signal.removeEventListener('abort', stop);
		if (child.exitCode === null) child.kill('SIGTERM');
	}
}
