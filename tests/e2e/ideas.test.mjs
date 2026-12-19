// The ideas inbox in /write (ASH-76): + Idea notes a title and a line without opening a post, the
// idea shows under Ideas, and opening it offers Start writing and Start with an interview. Uses
// made-up posts. The page's requests to Claude are stubbed, so it makes no Claude calls and works
// against any backend; it never publishes.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OUT, launch, navigate, sleep } from './browser.mjs';

const BASE = process.env.E2E_BASE || 'http://localhost:4321';
const ROOT = new URL('../..', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });

const TYPED = { slug: 'e2e-idea-shelf-notes-safe-to-delete', title: 'E2E idea shelf notes (safe to delete)', line: 'Why a crooked wall changes the plan' };
const SECOND = { slug: 'e2e-idea-interview-safe-to-delete', title: 'E2E idea interview (safe to delete)', line: 'Made-up line for the interview test' };
const file = (slug) => join(ROOT, 'src/content/blog', `${slug}.md`);
const cleanup = () => {
	for (const { slug } of [TYPED, SECOND]) {
		rmSync(file(slug), { force: true });
		rmSync(join(ROOT, '.writer/ai', slug), { recursive: true, force: true });
		rmSync(join(ROOT, '.writer/briefs', `${slug}.md`), { force: true });
		rmSync(join(ROOT, '.writer/inline', `${slug}.json`), { force: true });
	}
};
cleanup();
process.on('exit', cleanup);
const frontMatter = (slug) => readFileSync(file(slug), 'utf8').split('\n---\n')[0];

const b = await launch({ width: 1512, height: 900 });
const { page } = b;
let fails = 0;
const ok = (c, l) => { if (!c) fails++; console.log(`${c ? 'PASS' : 'FAIL'}  ${l}`); };
const js = async (e) => (await page.send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result.value;
const waitFor = async (e, ms = 10000) => { for (let t = 0; t < ms; t += 100) { if (await js(e)) return true; await sleep(100); } throw new Error(`timed out waiting for: ${e}`); };
const shot = async (n) => {
	const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
	writeFileSync(`${OUT}/${n}.png`, Buffer.from(data, 'base64'));
};
const key = async (k, code, vk) => {
	await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, ...(k === 'Enter' ? { text: '\r' } : {}) });
	await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk });
};
const type = (text) => page.send('Input.insertText', { text });
const groupOf = (slug) => js(`document.querySelector('#lists a[href$="post=${slug}"]')?.closest('section')?.dataset.status ?? null`);
const open = async (slug) => {
	await js(`document.querySelector('#lists a[href$="post=${slug}"]').click()`);
	await waitFor(`location.search.includes('${slug}') && !!document.querySelector('#editor .ProseMirror')`);
	await sleep(400);
};

try {
	await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
	await navigate(page, `${BASE}/write`);
	await waitFor(`document.querySelectorAll('#lists section').length > 0`);

	// ----- capture, by keyboard -----
	await js(`document.getElementById('new-idea').click()`);
	await waitFor(`document.getElementById('idea-dialog').open`);
	ok((await js(`document.activeElement?.name`)) === 'title', '+ Idea opens a dialog with the title focused');
	await shot('idea-dialog');
	const t0 = Date.now();
	await type(TYPED.title);
	await key('Tab', 'Tab', 9);
	await type(TYPED.line);
	await key('Enter', 'Enter', 13);
	await waitFor(`!document.getElementById('idea-dialog').open && !!document.querySelector('#lists a[href$="post=${TYPED.slug}"]')`);
	ok(Date.now() - t0 < 3000, `title, Tab, line, Enter saves it (${Date.now() - t0} ms)`);
	ok(/^status: idea$/m.test(frontMatter(TYPED.slug)) && /^draft: true$/m.test(frontMatter(TYPED.slug)), 'the file is an idea: status: idea, draft: true');
	ok(frontMatter(TYPED.slug).includes(TYPED.line), '…with the line as its description');
	ok((await groupOf(TYPED.slug)) === 'idea', 'it is listed under Ideas');
	ok((await js(`document.querySelector('#lists a[href$="post=${TYPED.slug}"] small').textContent`)) === TYPED.line, '…with its line under the title');
	ok((await js(`document.body.classList.contains('no-post') && !location.search.includes('${TYPED.slug}')`)) === true, 'saving an idea does not open it');
	ok((await js(`!document.getElementById('toast').hidden && document.getElementById('toast').textContent.includes('Idea saved')`)) === true, '…and says it was saved');
	await shot('idea-saved');

	// Cancel saves nothing.
	await js(`document.getElementById('new-idea').click()`);
	await waitFor(`document.getElementById('idea-dialog').open`);
	await type('E2E idea never saved');
	await js(`document.getElementById('idea-cancel').click()`);
	await sleep(300);
	ok((await js(`document.getElementById('idea-dialog').open`)) === false && !(await js(`!!document.querySelector('#lists a[href*="e2e-idea-never-saved"]')`)), 'Cancel closes the dialog and saves nothing');

	// ----- open an idea, Start writing -----
	await open(TYPED.slug);
	ok((await js(`!document.getElementById('idea-bar').hidden`)) === true, 'an open idea shows the idea bar');
	ok((await js(`document.getElementById('state-badge').textContent`)) === 'Idea', '…and the badge says Idea');
	await shot('idea-open');
	await js(`document.getElementById('idea-start').click()`);
	await waitFor(`document.getElementById('state-badge').dataset.status === 'draft'`);
	await sleep(300);
	ok(!/^status:/m.test(frontMatter(TYPED.slug)) && /^draft: true$/m.test(frontMatter(TYPED.slug)), 'Start writing makes it a Draft (no status key)');
	ok((await js(`document.getElementById('idea-bar').hidden`)) === true, '…hides the idea bar');
	ok((await groupOf(TYPED.slug)) === 'draft', '…moves it to Drafts');
	ok((await js(`!!document.activeElement?.closest('#editor')`)) === true, '…and puts the cursor in the editor');
	await sleep(1000); // the editor's focus doesn't save, but give any save time to land
	ok(frontMatter(TYPED.slug).includes(TYPED.line), 'the line stays as the description');

	// A draft never shows the idea bar.
	await navigate(page, `${BASE}/write?post=${TYPED.slug}`);
	await waitFor(`document.getElementById('state-badge').dataset.status === 'draft'`);
	ok((await js(`document.getElementById('idea-bar').hidden`)) === true, 'after a reload the draft has no idea bar');

	// ----- Start with an interview -----
	const created = await (await fetch(`${BASE}/__writer/new`, { method: 'POST', body: JSON.stringify({ title: SECOND.title, description: SECOND.line, status: 'idea' }) })).json();
	ok(created.slug === SECOND.slug && /^status: idea$/m.test(frontMatter(SECOND.slug)), 'POST /new with status: idea makes an idea');
	await navigate(page, `${BASE}/write`);
	await waitFor(`!!document.querySelector('#lists a[href$="post=${SECOND.slug}"]')`);
	// Stub Claude: report ready, record what would be sent, and fail the request.
	await js(`(() => {
		window.__sent = [];
		const real = window.fetch;
		window.fetch = (url, init) => {
			const u = String(url);
			if (u.startsWith('/__writer/ai/status')) return Promise.resolve(new Response(JSON.stringify({ ready: true, billing: 'plan' }), { headers: { 'content-type': 'application/json' } }));
			if (u.startsWith('/__writer/ai/chat') && init?.method === 'POST') {
				window.__sent.push({ url: u, ...JSON.parse(init.body) });
				return Promise.resolve(new Response(JSON.stringify({ error: 'Stubbed by ideas.test.mjs' }), { status: 503, headers: { 'content-type': 'application/json' } }));
			}
			return real(url, init);
		};
	})()`);
	await open(SECOND.slug);
	await js(`document.getElementById('idea-interview').click()`);
	await waitFor(`window.__sent.length > 0`);
	const sent = await js(`window.__sent[0]`);
	ok(!/^status:/m.test(frontMatter(SECOND.slug)), 'Start with an interview makes it a Draft');
	ok((await js(`document.body.dataset.pane`)) === 'claude', '…opens the Claude panel');
	ok((await js(`document.querySelector('#claude-tabs [aria-selected="true"]')?.dataset.mode`)) === 'interview', '…on the Interview tab');
	ok(sent.url.includes('mode=interview') && sent.message.startsWith('Interview me about this post'), `…and sends the interview starter there (${sent.url.split('?')[1]})`);
	ok(sent.post?.title === SECOND.title && sent.post?.description === SECOND.line, "…with the idea's title and line in the post it sends");
	ok(sent.label === 'Interview me about this idea', `…labelled "Interview me about this idea" in the chat (${sent.label})`);
	await shot('idea-interview');

	// ----- dark -----
	await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
	await js(`document.getElementById('new-idea').click()`);
	await sleep(300);
	await shot('idea-dialog-dark');
	await js(`document.getElementById('idea-cancel').click()`);
} catch (e) {
	fails++;
	console.log(`FAIL  ${e.message}`);
} finally {
	await b.close();
}
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
