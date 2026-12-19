// Local writing tool. Adds the /write page and a small file API to the dev server only.
// Nothing here is part of `astro build`, so the live site has no /write page.
import { execFile } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { AstroIntegration } from 'astro';
import { type ViteDevServer, loadEnv } from 'vite';
import { MODES, agents, modelLabel } from './agents';
import { Assistant, type CardStatus, type ChatEvent, describe } from './ai';
import { ApiBackend } from './api-backend';
import { ClaudeCodeBackend } from './claude-code';
import { HttpError, Posts, assertSlug } from './posts';
import { TRASH_DAYS, Trash } from './trash';

const run = promisify(execFile);
const MAX_BODY = 25 * 1024 * 1024;
/** The newest save each post has had, so an older one arriving late is ignored. */
const lastSeq = new Map<string, number>();
const pendingFile = (root: string, slug: string) => path.join(root, '.writer', 'inline', `${slug}.json`);

export default function writer(): AstroIntegration {
	let root = '';
	return {
		name: 'local-writer',
		hooks: {
			'astro:config:setup': ({ command, config, injectRoute }) => {
				root = fileURLToPath(config.root);
				if (command !== 'dev') return;
				injectRoute({ pattern: '/write', entrypoint: new URL('./Write.astro', import.meta.url) });
			},
			'astro:server:setup': ({ server, logger }) => {
				const posts = new Posts(root);
				// Claude runs through your Claude Code login by default (counts against your plan).
				// WRITER_AI_BACKEND=api in .env uses the Claude API instead (billed per use), with
				// ANTHROPIC_API_KEY from .env or `ant auth login` credentials.
				const env = loadEnv('development', root, ['ANTHROPIC_', 'WRITER_']);
				const backend =
					env.WRITER_AI_BACKEND === 'api'
						? new ApiBackend(env.ANTHROPIC_API_KEY || undefined)
						: new ClaudeCodeBackend(fileURLToPath(new URL('./cards-mcp.mjs', import.meta.url)));
				// Long chats are compacted once a message's context passes WRITER_COMPACT_AT tokens (default 50k).
				const ai = new Assistant(root, posts, backend, Number(env.WRITER_COMPACT_AT) || undefined);
				logger.info(`Claude assistant: ${backend.name === 'api' ? 'Claude API' : 'your Claude Code login'}`);
				scopeReloads(server);
				server.middlewares.use('/__writer', (req, res) => {
					const url = new URL(req.url ?? '/', 'http://localhost');
					const slug = url.searchParams.get('slug');
					if (req.method !== 'GET' && slug && !url.pathname.startsWith('/ai/')) lastWrite = { slug, at: Date.now() };
					handle(req, res, posts, ai, root).catch((err) => {
						const status = err instanceof HttpError ? err.status : 500;
						if (status === 500) logger.error(String(err?.stack ?? err));
						send(res, status, { error: err?.message ?? String(err) });
					});
				});
				new Trash(root, posts)
					.purge()
					.then((n) => n && logger.info(`Cleared ${n} post(s) deleted more than ${TRASH_DAYS} days ago from the trash`))
					.catch((err) => logger.warn(`Couldn't clear old posts from the trash: ${err?.message ?? err}`));
				logger.info('Writing page ready at /write');
			},
		},
	};
}

/** The post the writer last changed, so the reload it causes can be aimed at that post only. */
let lastWrite = { slug: '', at: 0 };

/**
 * When a post file changes, the dev server tells every open tab to fully reload, which
 * would reload the /write page on each autosave and lose the cursor. For changes the
 * writer just made, aim the reload at the post's own page instead: the preview iframe
 * (and any tab showing that post) reloads, and /write stays put.
 */
function scopeReloads(server: ViteDevServer) {
	const channels = new Set([server.environments?.client?.hot, server.ws].filter(Boolean));
	for (const channel of channels) {
		const original = channel.send.bind(channel);
		channel.send = ((payload: any, ...rest: any[]) => {
			if (
				payload?.type === 'full-reload' &&
				(!payload.path || payload.path === '*') &&
				lastWrite.slug &&
				Date.now() - lastWrite.at < 5000
			) {
				payload = { ...payload, path: `/blog/${lastWrite.slug}/index.html` };
			}
			return original(payload, ...rest);
		}) as typeof channel.send;
	}
}

async function handle(req: IncomingMessage, res: ServerResponse, posts: Posts, ai: Assistant, root: string) {
	const url = new URL(req.url ?? '/', 'http://localhost');
	const route = `${req.method} ${url.pathname}`;
	const slug = () => assertSlug(url.searchParams.get('slug'));
	/** Which tab's conversation: chat (the default), interview, outline, draft, review or publish. */
	const mode = () => {
		const m = url.searchParams.get('mode') ?? 'chat';
		if (!MODES.includes(m as (typeof MODES)[number])) throw new HttpError(400, `Unknown mode ${m}`);
		return m;
	};

	switch (route) {
		case 'GET /posts':
			return send(res, 200, await posts.list());

		case 'GET /post':
			return send(res, 200, await posts.read(slug()));

		case 'PUT /post': {
			const { data, body, seq } = JSON.parse((await readBody(req)).toString('utf8'));
			const s = slug();
			// A save sent while leaving the page can overtake one still on its way: the newer wins.
			if (typeof seq === 'number') {
				if (seq < (lastSeq.get(s) ?? 0)) return send(res, 200, { ok: true, stale: true });
				lastSeq.set(s, seq);
			}
			await posts.write(s, data ?? {}, typeof body === 'string' ? body : undefined);
			return send(res, 200, { ok: true });
		}

		// A Ctrl+J suggestion waiting for Accept or Reject, kept so a reload doesn't lose it.
		case 'GET /ai/pending': {
			const text = await readFile(pendingFile(root, slug()), 'utf8').catch(() => 'null');
			return send(res, 200, JSON.parse(text));
		}

		case 'PUT /ai/pending': {
			const file = pendingFile(root, slug());
			const review = JSON.parse((await readBody(req)).toString('utf8') || 'null');
			if (!review) await rm(file, { force: true });
			else {
				if (typeof review.base !== 'string' || typeof review.suggested !== 'string') throw new HttpError(400, 'Expected base and suggested');
				await mkdir(path.dirname(file), { recursive: true });
				await writeFile(file, JSON.stringify({ base: review.base, suggested: review.suggested, rejected: Array.isArray(review.rejected) ? review.rejected : [], instruction: String(review.instruction ?? '') }));
			}
			return send(res, 200, { ok: true });
		}

		// Delete moves an unpublished post and everything that belongs to it to the trash for
		// 30 days (ASH-78, decision 0019). Archive is PUT /post with data.archived.
		case 'DELETE /post': {
			const s = slug();
			if (ai.answering(s)) throw new HttpError(409, 'Claude is still answering in this post. Wait, or press Stop, then delete it.');
			const file = posts.file(s);
			const tracked = !!file && (await run('git', ['ls-files', '--error-unmatch', '--', path.relative(root, file)], { cwd: root }).then(() => true, () => false));
			return send(res, 200, await new Trash(root, posts).delete(s, tracked));
		}

		case 'GET /trash':
			return send(res, 200, await new Trash(root, posts).list());

		case 'POST /trash/restore':
			return send(res, 200, await new Trash(root, posts).restore(url.searchParams.get('id') ?? ''));

		case 'POST /new': {
			const { title, description, plannedDate, status } = JSON.parse((await readBody(req)).toString('utf8'));
			const created = await posts.create(
				String(title ?? '').trim(),
				String(description ?? '').trim(),
				String(plannedDate ?? ''),
				status === 'idea' ? 'idea' : 'draft',
			);
			return send(res, 200, { slug: created });
		}

		case 'POST /image': {
			const name = url.searchParams.get('name') ?? 'image.png';
			const s = slug();
			if (!posts.file(s)) throw new HttpError(404, `No post named ${s}`);
			return send(res, 200, { src: await posts.saveImage(s, name, await readBody(req)) });
		}

		case 'GET /image': {
			const { bytes, type } = await posts.readImage(url.searchParams.get('src') ?? '');
			res.setHeader('Content-Type', type);
			res.setHeader('Cache-Control', 'no-store');
			return res.end(bytes);
		}

		case 'POST /publish':
			return send(res, 200, await publish(slug(), posts, root));

		// ----- Claude -----

		case 'GET /ai/status':
			return send(res, 200, await ai.status());

		// The tabs: each one's job, model and effort, as configured.
		case 'GET /ai/agents':
			return send(
				res,
				200,
				agents.map((a) => ({ id: a.id, label: a.label, intro: a.intro, starters: a.starters, model: modelLabel(a.model), effort: a.effort })),
			);

		case 'POST /ai/meter': {
			const body = JSON.parse((await readBody(req)).toString('utf8'));
			return send(res, 200, await ai.meter(slug(), mode(), body.post ?? { title: '', description: '', body: '' }));
		}

		case 'GET /ai/overview':
			return send(res, 200, await ai.overview(slug()));

		case 'GET /ai/thread': {
			const s = slug();
			const m = mode();
			const { display, cost, context } = await ai.thread(s, m);
			// Snapshots are for the server's rewinds; the page doesn't need them.
			const shown = display.map((d) => (d.kind === 'user' ? { ...d, before: undefined } : d));
			return send(res, 200, { display: shown, cost, context: context ?? 0, busy: ai.isBusy(s, m) });
		}

		case 'POST /ai/compact':
			return send(res, 200, await ai.compact(slug(), mode(), abortOnClose(res)));

		// Every conversation, archive, the brief and the sources of a post. Only the tests use this.
		case 'DELETE /ai/thread':
			await ai.clear(slug());
			return send(res, 200, { ok: true });

		case 'POST /ai/card': {
			const { id, status, reject, later, value } = JSON.parse((await readBody(req)).toString('utf8'));
			if (!['open', 'applied', 'dismissed'].includes(status)) throw new HttpError(400, 'Bad status.');
			await ai.setCard(slug(), mode(), String(id), status as CardStatus, {
				reject: reject === true,
				later: later === true,
				value: typeof value === 'string' ? value : undefined,
			});
			return send(res, 200, { ok: true });
		}

		// The post's To do list, from its brief (decision 0015): read it, add items, tick them off
		// (they move to Done), untick them, clear Done.
		case 'GET /ai/todo':
			return send(res, 200, await ai.todoList(slug()));

		case 'POST /ai/todo': {
			const { add, remove, tick, untick, clearDone } = JSON.parse((await readBody(req)).toString('utf8'));
			const list = (v: unknown) => (Array.isArray(v) ? v.map(String).filter((x) => x.trim()) : []);
			return send(res, 200, await ai.changeTodo(slug(), { add: list(add), remove: list(remove), tick: list(tick), untick: list(untick), clearDone: clearDone === true }));
		}

		// New chat: the tab's conversation is archived (never deleted) and it starts fresh.
		case 'POST /ai/new':
			return send(res, 200, await ai.newChat(slug(), mode()));

		case 'GET /ai/archive':
			return send(res, 200, await ai.archives(slug()));

		case 'GET /ai/archived': {
			const t = await ai.archived(slug(), String(url.searchParams.get('id')));
			return send(res, 200, { display: t.display.map((d) => (d.kind === 'user' ? { ...d, before: undefined } : d)) });
		}

		case 'POST /ai/reopen':
			return send(res, 200, await ai.reopen(slug(), String(url.searchParams.get('id'))));

		case 'DELETE /ai/archived':
			await ai.deleteArchived(slug(), String(url.searchParams.get('id')));
			return send(res, 200, { ok: true });

		// The post's brief and his profile, as Markdown he can edit.
		case 'GET /ai/notes': {
			const which = url.searchParams.get('which') === 'profile' ? 'profile' : 'brief';
			return send(res, 200, { text: await ai.notes.text(which, which === 'brief' ? slug() : undefined) });
		}

		case 'PUT /ai/notes': {
			const which = url.searchParams.get('which') === 'profile' ? 'profile' : 'brief';
			const { text } = JSON.parse((await readBody(req)).toString('utf8'));
			await ai.notes.setText(which, String(text ?? ''), which === 'brief' ? slug() : undefined);
			return send(res, 200, { text: await ai.notes.text(which, which === 'brief' ? slug() : undefined) });
		}

		// The post's sources (decision 0017): files, pasted text and saved pages Claude can read.
		case 'GET /ai/sources':
			return send(res, 200, { items: await ai.sources.list(slug()) });

		case 'POST /ai/sources': {
			const s = slug();
			if (!posts.file(s)) throw new HttpError(404, `No post named ${s}`);
			const kind = url.searchParams.get('kind');
			const body = await readBody(req);
			let added: { source: unknown; warning?: string };
			if (kind === 'file') added = { source: await ai.sources.addFile(s, url.searchParams.get('name') ?? 'file', body) };
			else {
				const json = JSON.parse(body.toString('utf8') || '{}');
				if (kind === 'text') added = { source: await ai.sources.addText(s, String(json.name ?? ''), String(json.text ?? '')) };
				else if (kind === 'link') added = await ai.sources.addLink(s, String(json.url ?? ''), String(json.name ?? ''));
				else throw new HttpError(400, 'kind must be file, text or link.');
			}
			return send(res, 200, { ...added, items: await ai.sources.list(s) });
		}

		case 'GET /ai/source':
			return send(res, 200, { text: await ai.sources.readText(slug(), String(url.searchParams.get('file'))) });

		case 'PUT /ai/source': {
			const json = JSON.parse((await readBody(req)).toString('utf8') || '{}');
			const change = {
				...(typeof json.name === 'string' ? { name: json.name } : {}),
				...(typeof json.text === 'string' ? { text: json.text } : {}),
			};
			const source = await ai.sources.update(slug(), String(url.searchParams.get('file')), change);
			return send(res, 200, { source, items: await ai.sources.list(slug()) });
		}

		case 'POST /ai/source/refresh': {
			const refreshed = await ai.sources.refresh(slug(), String(url.searchParams.get('file')));
			return send(res, 200, { ...refreshed, items: await ai.sources.list(slug()) });
		}

		case 'DELETE /ai/source':
			await ai.sources.remove(slug(), String(url.searchParams.get('file')));
			return send(res, 200, { items: await ai.sources.list(slug()) });

		case 'POST /ai/inline': {
			const body = JSON.parse((await readBody(req)).toString('utf8'));
			const signal = abortOnClose(res);
			const chunks = ai.inline(slug(), body, signal);
			let started = false;
			try {
				for await (const chunk of chunks) {
					if (!started) {
						res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
						started = true;
					}
					res.write(chunk);
				}
				if (!started) res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
				return res.end();
			} catch (err) {
				if (signal.aborted) return res.end();
				if (!started) return send(res, 502, { error: describe(err).message, setup: describe(err).setup });
				return res.destroy(err as Error); // the editor shows the error and keeps the original text
			}
		}

		// A reply runs on its own: closing this connection (another post, a reload) doesn't stop it.
		case 'POST /ai/chat': {
			const body = JSON.parse((await readBody(req)).toString('utf8'));
			const s = slug();
			const m = mode();
			ai.start(s, m, {
				message: String(body.message ?? ''),
				label: body.label ? String(body.label) : undefined,
				post: body.post ?? { title: '', description: '', body: '' },
				selection: body.selection,
				check: body.check ? String(body.check).slice(0, 4000) : undefined,
				rewindTo: Number.isInteger(body.rewindTo) ? body.rewindTo : undefined,
			});
			return follow(res, ai, s, m);
		}

		// Re-attach to a reply in progress: everything so far, then the rest. 204 when none is running.
		case 'GET /ai/stream':
			return follow(res, ai, slug(), mode());

		case 'POST /ai/stop':
			ai.stop(slug(), mode());
			return send(res, 200, { ok: true });

		default:
			throw new HttpError(404, `Unknown writer route: ${route}`);
	}
}

/** Marks the post as published, then commits and pushes only that post and its images. */
async function publish(slug: string, posts: Posts, root: string) {
	const git = (...args: string[]) => run('git', args, { cwd: root });
	const branch = (await git('branch', '--show-current')).stdout.trim();
	if (branch !== 'main') {
		throw new HttpError(409, `Publishing pushes to main, but the repo is on "${branch}". Switch to main first.`);
	}

	const { data } = await posts.read(slug);
	if (data.draft) await posts.markPublished(slug); // draft: false, pubDate: today, no plannedDate

	const file = path.relative(root, posts.file(slug)!);
	const paths = [file];
	const assets = path.relative(root, posts.assetsDir(slug));
	if ((await git('ls-files', '--others', '--cached', '--', assets)).stdout.trim()) paths.push(assets);

	await git('add', '--', ...paths);
	const staged = (await git('diff', '--cached', '--name-only', '--', ...paths)).stdout.trim();
	const log: string[] = [];
	if (staged) {
		const verb = data.draft ? 'Publish' : 'Update';
		await git('commit', '-m', `${verb} post: ${data.title}`, '--', ...paths);
		log.push(`Committed ${staged.split('\n').length} file(s).`);
	} else {
		log.push('Nothing new to commit.');
	}

	const ahead = (await git('rev-list', '--count', '@{u}..HEAD').catch(() => ({ stdout: '1' }))).stdout.trim();
	if (ahead !== '0') {
		const out = await git('push');
		log.push((out.stderr || out.stdout).trim() || 'Pushed.');
	} else {
		log.push('Already pushed.');
	}
	return { ok: true, log, url: `/blog/${slug}/` };
}

/** Aborts when the browser goes away (Stop button, closed tab), so Claude stops generating. */
/** Streams a reply's events as NDJSON until it's done, or until the page goes away. */
function follow(res: ServerResponse, ai: Assistant, slug: string, mode: string) {
	let unsubscribe: (() => void) | null = null;
	unsubscribe = ai.subscribe(slug, mode, (event: ChatEvent) => {
		if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' });
		if (!res.writableEnded) res.write(`${JSON.stringify(event)}\n`);
		if (event.t === 'done') {
			unsubscribe?.();
			res.end();
		}
	});
	if (!unsubscribe) {
		res.writeHead(204);
		return res.end();
	}
	if (res.writableEnded) unsubscribe(); // it finished while replaying
	res.on('close', () => unsubscribe?.());
}

function abortOnClose(res: ServerResponse) {
	const controller = new AbortController();
	res.on('close', () => {
		if (!res.writableEnded) controller.abort();
	});
	return controller.signal;
}

function readBody(req: IncomingMessage): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let size = 0;
		req.on('data', (chunk: Buffer) => {
			size += chunk.length;
			if (size > MAX_BODY) {
				reject(new HttpError(413, 'File too large (max 25 MB).'));
				req.destroy();
				return;
			}
			chunks.push(chunk);
		});
		req.on('end', () => resolve(Buffer.concat(chunks)));
		req.on('error', reject);
	});
}

function send(res: ServerResponse, status: number, body: unknown) {
	if (res.headersSent) return;
	res.statusCode = status;
	res.setHeader('Content-Type', 'application/json');
	res.setHeader('Cache-Control', 'no-store');
	res.end(JSON.stringify(body));
}
