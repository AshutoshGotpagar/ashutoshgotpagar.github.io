// Quieter messages (ASH-65), against the fake API: a turn's activity and brief notes collapse to
// one line each, the status line says what Claude is doing, errors show in the chat with Retry,
// code blocks have Copy, times show on hover, and finishing a reply in a long chat keeps the
// elements of everything before it.
// Makes no real Claude calls: the dev server must be started against fake-anthropic.mjs (see README).
// Creates the post e2e-messages-fixture and its chat, and deletes both when it ends.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { OUT as OUT_ROOT, launch, navigate, sleep } from './browser.mjs';

const BASE = process.env.E2E_BASE || 'http://localhost:4321';
const ROOT = new URL('../..', import.meta.url).pathname;
const OUT = join(OUT_ROOT, 'messages');
mkdirSync(OUT, { recursive: true });
const SLUG = 'e2e-messages-fixture';
const FAKE_LOG = process.env.FAKE_LOG || join(homedir(), '.cache/headless-tests/fake.jsonl');
const POST = join(ROOT, 'src/content/blog', `${SLUG}.md`);
const CHAT_DIR = join(ROOT, '.writer/ai', SLUG);
const status = await fetch(`${BASE}/__writer/ai/status`).then((r) => r.json());
if (status.backend !== 'api') {
	console.error('Start the dev server with the fake API first (README: "Assistant test"). Refusing to spend real Claude usage.');
	process.exit(2);
}

// ----- a made-up post with a 100-message chat -----

const CODE = 'bun run build\nbun run preview';
const at = (i) => new Date(Date.UTC(2026, 11, 18, 9, 0) + i * 60_000).toISOString();
const display = [];
for (let t = 0; t < 50; t++) {
	display.push({ kind: 'user', text: `Question ${t + 1} about the bookshelf.`, at: at(2 * t) });
	if (t === 10) {
		for (const f of ['plan.md', 'tools.md', 'wood.md', 'wall.md']) display.push({ kind: 'note', text: `Read ~/notes/${f}`, activity: true });
	}
	// Chats saved before ASH-65 have unflagged activity lines.
	if (t === 20) for (const q of ['cleat', 'stud', 'level']) display.push({ kind: 'note', text: `Searched the web for "${q}"` });
	if (t === 30) {
		display.push({ kind: 'brief', target: 'brief', section: 'Facts', added: ['E2E: three weekends', 'E2E: one wall'], removed: [] });
		display.push({ kind: 'brief', target: 'brief', section: 'Angle', added: ['E2E: patience over tools'], removed: [] });
	}
	const text = t === 40 ? `Build it like this:\n\n\`\`\`sh\n${CODE}\n\`\`\`\n\nThen open it.` : `Answer ${t + 1}: measure twice.`;
	display.push({ kind: 'assistant', text, at: at(2 * t + 1) });
}
const thread = { backend: 'api', state: {}, postHash: '', cost: 0, reported: {}, display };

writeFileSync(POST, `---\ntitle: 'Messages fixture (safe to delete)'\ndescription: ''\npubDate: 2026-01-01\ndraft: true\n---\n\nA bookshelf post for the messages test.\n`);
rmSync(CHAT_DIR, { recursive: true, force: true });
mkdirSync(CHAT_DIR, { recursive: true });
writeFileSync(join(CHAT_DIR, 'chat.json'), JSON.stringify(thread, null, '\t'));

// ----- browser -----

const b = await launch({ width: 1600, height: 1000 });
const { page } = b;
await page.send('Runtime.enable');
await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
await page.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
const errors = [];
page.on('Runtime.exceptionThrown', (p) => errors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text));
const js = async (e) => {
	const r = await page.send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true });
	if (r.exceptionDetails) throw new Error(`${e}\n→ ${r.exceptionDetails.exception?.description}`);
	return r.result.value;
};
const shot = async (n) => {
	const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
	writeFileSync(`${OUT}/${n}.png`, Buffer.from(data, 'base64'));
};
const waitFor = async (expr, label, ms = 8000) => {
	for (let t = 0; t < ms; t += 100) {
		if (await js(expr)) return true;
		await sleep(100);
	}
	await shot('timeout').catch(() => {});
	const state = await js(`({ busy: document.getElementById('claude').classList.contains('busy'), log: document.getElementById('claude-log').innerText.slice(-400) })`).catch(() => null);
	throw new Error(`timed out waiting for: ${label}\n${JSON.stringify(state)}\npage errors: ${JSON.stringify(errors)}`);
};
let fails = 0;
const ok = (cond, label) => {
	if (!cond) fails++;
	console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}`);
};
const say = (t) => js(`(() => { const i = document.getElementById('claude-input'); i.value = ${JSON.stringify(t)}; document.getElementById('claude-form').requestSubmit(); })()`);
const busy = () => js(`document.getElementById('claude').classList.contains('busy')`);
const busyDone = (ms = 15000) => waitFor(`!document.getElementById('claude').classList.contains('busy')`, 'reply finished', ms);
const sent = () => readFileSync(FAKE_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.body?.tools);
const textOf = (m) => (typeof m.content === 'string' ? m.content : m.content.map((c) => c.text ?? '').join(''));

try {
	await navigate(page, `${BASE}/write?post=${SLUG}`);
	await js(`localStorage.clear()`);
	await navigate(page, `${BASE}/write?post=${SLUG}`);
	await sleep(1500);
	await js(`document.getElementById('seg-claude').click()`);
	await waitFor(`document.querySelectorAll('#claude-log > .turn').length >= 100`, 'the long chat');
	ok((await js(`document.querySelectorAll('#claude-log > .turn').length`)) === 100, 'the fixture chat shows its 100 messages');

	// 1. A turn that reads 4 files shows one activity line, which opens to the list.
	const groups = await js(`[...document.querySelectorAll('#claude-log > details.activity')].map(d => ({ summary: d.querySelector('summary').textContent, items: [...d.querySelectorAll('li')].map(l => l.textContent) }))`);
	ok(groups.length === 2, `each turn's activity is one line (${groups.length} lines)`);
	ok(groups[0]?.summary === 'Looked at 4 sources' && groups[0].items.length === 4 && groups[0].items[0] === 'Read ~/notes/plan.md', `four reads become "Looked at 4 sources" (${groups[0]?.summary})`);
	ok(groups[1]?.summary === 'Looked at 3 sources', 'older chats, saved without the activity flag, collapse too');
	ok((await js(`document.querySelectorAll('#claude-log > .msg.note').length`)) === 0, 'no separate line per read or search');
	ok(await js(`(() => { const d = document.querySelector('#claude-log > details.activity'); const closed = !d.open && !d.querySelector('ul').checkVisibility(); d.querySelector('summary').click(); return closed && d.open && d.querySelector('ul').checkVisibility(); })()`), 'the line opens on click to show each read');

	// 2. Brief notes: one line per turn.
	const brief = await js(`[...document.querySelectorAll('#claude-log > details.brief-notes')].map(d => d.querySelector('summary').textContent)`);
	ok(brief.length === 1 && brief[0] === 'Noted 3 things in the brief', `a turn's brief notes are one line (${JSON.stringify(brief)})`);
	ok(await js(`(() => { const d = document.querySelector('#claude-log > details.brief-notes'); d.open = true; return d.textContent.includes('Brief · Facts') && d.textContent.includes('+ E2E: one wall') && !!d.querySelector('[data-act=open-brief]'); })()`), 'it opens to what was noted, with a button to open the brief');

	// 3. Code blocks have Copy; times show on hover.
	await js(`(() => { window.__copied = null; navigator.clipboard.writeText = async (t) => { window.__copied = t; }; })()`);
	ok(await js(`!!document.querySelector('#claude-log .msg.assistant .code-block > pre + .code-copy')`), 'a code block in a reply has a Copy button');
	await js(`document.querySelector('#claude-log .code-copy').click()`);
	await sleep(100);
	ok((await js(`window.__copied`)) === CODE && (await js(`document.querySelector('#claude-log .code-copy').textContent`)) === 'Copied', 'Copy copies just the code, and says so');
	const times = await js(`[...document.querySelectorAll('#claude-log > .turn .msg-actions time')].map(t => t.textContent)`);
	ok(times.length === 100 && times.every((t) => /\d{1,2}[:.]\d{2}/.test(t)), `each message has its time in the hover bar (${times[0]})`);
	ok(await js(`getComputedStyle(document.querySelector('#claude-log > .turn .msg-actions')).opacity === '0'`), '…which stays hidden until hovered');
	await shot('m01-collapsed');

	// 4. Finishing a reply in a 100-message chat doesn't rebuild the log.
	await js(`(() => {
		const log = document.getElementById('claude-log');
		window.__first = [...log.children].filter(e => !e.matches('.card-group, .thinking'));
		window.__removed = 0;
		window.__observer = new MutationObserver((list) => {
			for (const m of list) for (const n of m.removedNodes) if (n.nodeType === 1 && n.matches('.turn, details, .card') && !n.isConnected) window.__removed++;
		});
		window.__observer.observe(log, { childList: true });
	})()`);
	await say('Hello there, a short one.');
	await waitFor(`document.getElementById('claude').classList.contains('busy')`, 'reply started');
	await busyDone();
	await sleep(300);
	const kept = await js(`(() => { window.__observer.disconnect(); const log = document.getElementById('claude-log'); return { kept: window.__first.filter(e => e.parentNode === log).length, of: window.__first.length, removed: window.__removed }; })()`);
	ok(kept.kept >= kept.of - 1 && kept.removed <= 3, `finishing a reply keeps the chat's elements: ${kept.kept} of ${kept.of} kept, ${kept.removed} replaced`);
	ok(await js(`[...document.querySelectorAll('#claude-log .msg.assistant')].at(-1).textContent.includes('Here is a reply')`), 'the new reply is shown');
	ok(await js(`!!document.querySelector('#claude-log > .turn.mine:last-of-type, #claude-log > .turn.mine') && !![...document.querySelectorAll('#claude-log > .turn.mine')].at(-1).querySelector('time')`), 'the new message has its time too');
	ok(await js(`[...[...document.querySelectorAll('#claude-log > .turn.mine')].at(-1).querySelectorAll('.msg-actions button')].some(b => b.textContent === 'Retry') && ![...[...document.querySelectorAll('#claude-log > .turn.mine')].at(-2).querySelectorAll('.msg-actions button')].some(b => b.textContent === 'Retry')`), 'Retry moved to the new last message');

	// 5. The status line says what Claude is doing.
	await say('SLOW status line');
	await waitFor(`[...document.querySelectorAll('#claude-log .msg.assistant')].some(e => e.textContent.includes('word2'))`, 'slow reply started');
	ok((await js(`document.querySelector('#claude-log > :last-child.thinking')?.textContent`)) === 'Writing…', 'while the reply streams, the status line says "Writing…"');
	await busyDone(20000);
	// A reply that reads files (stubbed: only the Claude Code backend reads files).
	await js(`(() => {
		window.__real = window.fetch;
		window.fetch = (url, init) => {
			const u = String(url);
			if (!(u.startsWith('/__writer/ai/chat') && init?.method === 'POST')) return window.__real(url, init);
			const enc = new TextEncoder();
			const lines = [
				[0, { t: 'status', text: 'Reading README.md…' }],
				[900, { t: 'activity', text: 'Read ~/notes/README.md' }],
				[0, { t: 'status', text: 'Searching your notes…' }],
				[300, { t: 'activity', text: 'Searched ~/notes for "cleat"' }],
				[0, { t: 'activity', text: 'Read ~/notes/a.md' }],
				[0, { t: 'activity', text: 'Read ~/notes/b.md' }],
				[0, { t: 'text', text: 'Found it.' }],
				[1500, { t: 'done', cost: 0, total: 0, context: 0 }],
			];
			const body = new ReadableStream({ async start(c) { for (const [wait, e] of lines) { c.enqueue(enc.encode(JSON.stringify(e) + '\\n')); await new Promise(r => setTimeout(r, wait)); } c.close(); } });
			window.fetch = window.__real;
			return Promise.resolve(new Response(body, { headers: { 'content-type': 'application/x-ndjson' } }));
		};
	})()`);
	await say('Check my notes (stubbed)');
	await waitFor(`document.querySelector('#claude-log > .thinking')?.textContent === 'Reading README.md…'`, 'status: reading', 3000);
	ok(true, 'the status line says "Reading README.md…" while a file is read');
	await waitFor(`[...document.querySelectorAll('#claude-log .msg.assistant')].some(e => e.textContent.trim() === 'Found it.')`, 'stubbed reply text', 4000);
	const live = await js(`[...document.querySelectorAll('#claude-log > details.activity')].map(d => d.querySelector('summary').textContent)`);
	ok(!(await js(`[...document.querySelectorAll('#claude-log > .turn.mine')].at(-1).classList.contains('last-mine')`)), 'an activity line at the end doesn\'t pin Retry on his message');
	ok(live.length === 3 && live[2] === 'Looked at 4 sources', `as reads stream in, they gather in one line (${live.at(-1)})`);
	await busyDone();

	// 6. An API error shows in the chat, with a Retry that works.
	await say('FAIL PLEASE');
	await busyDone();
	await sleep(300);
	const error = await js(`(() => { const e = [...document.querySelectorAll('#claude-log > .msg.error')]; return { n: e.length, last: document.querySelector('#claude-log > :last-child')?.matches('.msg.error'), text: e[0]?.querySelector('.error-text').textContent, detail: e[0]?.querySelector('details.error-detail:not([open]) code')?.textContent, retry: !!e[0]?.querySelector('[data-act=retry]') }; })()`);
	ok(error.n === 1 && error.last && error.retry, 'the error is the last thing in the chat, with Retry');
	ok(error.text === "Claude couldn't answer (error 400)." && error.detail?.includes('Fake error'), `it says so plainly, with the API's text behind Details (${error.text})`);
	ok(await js(`document.getElementById('toast').hidden || !document.getElementById('toast').textContent.includes('Fake error')`), '…and not a toast, with the panel open');
	await shot('m02-error');
	const before = sent().length;
	await js(`document.querySelector('#claude-log .msg.error [data-act=retry]').click()`);
	await waitFor(`document.getElementById('claude').classList.contains('busy') || ${before} < 0`, 'retry started', 3000).catch(() => {});
	await busyDone();
	await sleep(300);
	const after = sent();
	ok(after.length === before + 1 && after.at(-1).body.messages.filter((m) => m.role === 'user' && textOf(m).includes('FAIL PLEASE')).length === 1, 'Retry sends the message again, once');
	ok((await js(`[...document.querySelectorAll('#claude-log .msg.user')].filter(e => e.textContent === 'FAIL PLEASE').length`)) === 1 && (await js(`document.querySelectorAll('#claude-log > .msg.error').length`)) === 1, 'the chat shows the message and its error once, not twice');

	// 7. A request that fails before the server saves anything: the error stays, and Retry sends it.
	await js(`(() => {
		window.__real = window.fetch;
		window.fetch = (url, init) => {
			if (String(url).startsWith('/__writer/ai/chat') && init?.method === 'POST') {
				window.fetch = window.__real;
				return Promise.resolve(new Response(JSON.stringify({ error: 'Stubbed: the server is down.' }), { status: 503, headers: { 'content-type': 'application/json' } }));
			}
			return window.__real(url, init);
		};
	})()`);
	await say('After the outage');
	await busyDone();
	await sleep(300);
	const failure = await js(`(() => { const e = document.querySelector('#claude-log > .msg.error.failed'); return e && { text: e.textContent, retry: !!e.querySelector('[data-act=retry]'), last: document.querySelector('#claude-log > :last-child') === e }; })()`);
	ok(!!failure && failure.retry && failure.last && failure.text.includes('After the outage') && failure.text.includes('server is down'), `a failed request shows in the chat, naming the message (${failure?.text})`);
	await js(`document.querySelector('#claude-log > .msg.error.failed [data-act=retry]').click()`);
	await waitFor(`[...document.querySelectorAll('#claude-log .msg.user')].some(e => e.textContent === 'After the outage')`, 'retried message', 5000);
	await busyDone();
	await sleep(300);
	ok((await js(`!document.querySelector('#claude-log .msg.error.failed') && [...document.querySelectorAll('#claude-log .msg.user')].filter(e => e.textContent === 'After the outage').length === 1`)) && textOf(sent().at(-1).body.messages.at(-1)).includes('After the outage'), 'Retry sends it, and the error goes');
	await shot('m03-after-retry');
} catch (err) {
	fails++;
	console.log(`FAIL  ${err.message}`);
} finally {
	console.log(`${fails} failed; page errors:`, JSON.stringify(errors));
	await b.close();
	// Clean up only what this test made.
	await fetch(`${BASE}/__writer/ai/thread?slug=${SLUG}`, { method: 'DELETE' }).catch(() => {});
	rmSync(CHAT_DIR, { recursive: true, force: true });
	rmSync(POST, { force: true });
	rmSync(join(ROOT, '.writer/briefs', `${SLUG}.md`), { force: true });
}
process.exit(fails || errors.length ? 1 : 0);
