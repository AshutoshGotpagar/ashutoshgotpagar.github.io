// Panel bugs, checked in a real page: a card that quotes an image's alt text is found and
// applies (ASH-73), ticked To do items are still there after a reload (ASH-72), and a title
// picked or kept from a title card is recorded as settled in the brief (ASH-85). Uses a
// made-up post; works against any dev server backend, and makes no Claude calls.
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { launch, navigate, sleep } from './browser.mjs';
import { makeFixture } from './fixture.mjs';

const BASE = process.env.E2E_BASE || 'http://localhost:4321';
const ROOT = new URL('../..', import.meta.url).pathname;
const OUT = join(homedir(), '.cache/headless-tests/out/my-site');
mkdirSync(OUT, { recursive: true });
const fx = makeFixture(7);
fx.setup();
process.on('exit', () => fx.remove());

const ALT = 'Clicking avatars to switch accounts';
const postUrl = `${BASE}/__writer/post?slug=${fx.slug}`;
const cur = await (await fetch(postUrl)).json();
await fetch(postUrl, { method: 'PUT', body: JSON.stringify({ data: cur.data, body: 'Before the GIF.\n\n![1.00](/favicon.svg)\n\nAfter the GIF.\n' }) });
writeFileSync(
	join(ROOT, '.writer/ai', fx.slug, 'chat.json'),
	JSON.stringify({
		backend: 'fixture',
		state: {},
		postHash: '',
		cost: 0,
		reported: {},
		display: [
			{ kind: 'user', text: 'Review the alt text.' },
			// What the real card sent: the alt text as the quote, the whole image as the replacement.
			{ kind: 'card', id: 'alt_1', tool: 'suggest_edit', input: { quote: '1.00', replacement: `![${ALT}](/favicon.svg)`, reason: 'The alt text is currently "1.00".' }, status: 'open' },
			{ kind: 'card', id: 'alt_2', tool: 'suggest_edit', input: { quote: ALT, replacement: 'Switching accounts from the header', reason: 'Plain text changes only the alt text.' }, status: 'open' },
			{ kind: 'card', id: 'title_1', tool: 'set_field', input: { field: 'title', options: ['E2E title one', 'E2E title two'] }, status: 'open' },
			{ kind: 'card', id: 'title_2', tool: 'set_field', input: { field: 'title', options: ['E2E title three', 'E2E title four'] }, status: 'open' },
			{ kind: 'card', id: 'desc_1', tool: 'set_field', input: { field: 'description', options: ['E2E description one'] }, status: 'open' },
		],
	}),
);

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
const body = async () => (await (await fetch(postUrl)).json()).body;
const open = async () => {
	await navigate(page, `${BASE}/write?post=${fx.slug}`);
	await sleep(2500);
	if ((await js(`document.body.dataset.pane`)) !== 'claude') { await js(`document.getElementById('seg-claude').click()`); await sleep(800); }
	await js(`[...document.querySelectorAll('#claude-tabs button')].find(b => b.textContent === 'Chat').click()`);
	await sleep(800);
};
const card = (id) => `document.querySelector('#claude-log .card[data-id="${id}"]')`;
const button = (id, label) => `[...${card(id)}.querySelectorAll('.card-actions button')].find(b => b.textContent === '${label}')`;

try {
	// ----- ASH-73: alt text -----
	await open();
	await waitFor(`!!${card('alt_1')}`);
	await sleep(500);
	ok((await js(`${card('alt_1')}.classList.contains('outdated')`)) === false, 'a card quoting an image\'s alt text is not Outdated');
	ok((await js(`!${button('alt_1', 'Apply')}.disabled && !${button('alt_1', 'Show')}.disabled`)) === true, '…and its Apply and Show buttons work');
	await js(`${button('alt_1', 'Apply')}.click()`);
	for (let t = 0; t < 30 && !(await body()).includes(ALT); t++) await sleep(100);
	ok((await body()).includes(`![${ALT}](/favicon.svg)`), `Apply swaps the image for the new one (${JSON.stringify((await body()).split('\n')[2])})`);
	ok((await body()).includes('Before the GIF.') && (await body()).includes('After the GIF.'), '…and leaves the text around it alone');
	await sleep(400);
	ok((await js(`${card('alt_2')}.classList.contains('outdated')`)) === false, 'a card quoting the new alt text finds it');
	await js(`${button('alt_2', 'Apply')}.click()`);
	for (let t = 0; t < 30 && !(await body()).includes('Switching accounts from the header'); t++) await sleep(100);
	ok((await body()).includes('![Switching accounts from the header](/favicon.svg)'), 'plain text as the replacement changes only the alt text');
	ok((await js(`document.querySelectorAll('#editor .ProseMirror img').length`)) === 1, '…and the image stays in the post');
	await shot('fix-alt-text');

	// ----- ASH-72: ticked To do items survive a reload -----
	const todo = (change) => fetch(`${BASE}/__writer/ai/todo?slug=${fx.slug}`, { method: 'POST', body: JSON.stringify(change) }).then((r) => r.json());
	await todo({ add: ['E2E: record a GIF', 'E2E: check the version'] });
	await open();
	await js(`document.getElementById('claude-todo').click()`);
	await waitFor(`document.querySelectorAll('#claude-todo-list li:not(.empty)').length === 2`);
	await js(`[...document.querySelectorAll('#claude-todo-list li')].find(l => l.textContent.includes('record a GIF')).querySelector('input').click()`);
	await waitFor(`document.getElementById('claude-todo-count').textContent === '1'`);
	await sleep(500);
	await open(); // the reload
	await js(`document.getElementById('claude-todo').click()`);
	await waitFor(`!!document.querySelector('#claude-todo-list li.done')`);
	const done = await js(`[...document.querySelectorAll('#claude-todo-list li.done')].map(l => [l.textContent, l.querySelector('input').checked])`);
	ok(done.length === 1 && done[0][0].includes('record a GIF') && done[0][1] === true, `after a reload the ticked item is still listed, ticked (${JSON.stringify(done)})`);
	ok((await js(`document.querySelector('#claude-todo-list li.done-head')?.textContent.startsWith('Done (1)')`)) === true, '…under a "Done (1)" heading');
	ok((await js(`document.getElementById('claude-todo-count').textContent`)) === '1', '…and the count is only what is left');
	await shot('fix-todo-done');
	await js(`document.querySelector('#claude-todo-list li.done input').click()`);
	await waitFor(`document.getElementById('claude-todo-count').textContent === '2'`);
	ok((await todo({})).done.length === 0, 'unticking moves it back to To do');
	await js(`[...document.querySelectorAll('#claude-todo-list li')].find(l => l.textContent.includes('check the version')).querySelector('input').click()`);
	await waitFor(`!!document.querySelector('#claude-todo-list li.done-head button')`);
	await js(`document.querySelector('#claude-todo-list li.done-head button').click()`);
	await waitFor(`!document.querySelector('#claude-todo-list li.done')`);
	let after = await todo({});
	for (let t = 0; t < 30 && after.done.length; t++) { await sleep(100); after = await todo({}); } // the page sends changes in order
	ok(after.done.length === 0 && after.items.length === 1, `Clear done forgets ticked items (${JSON.stringify(after)})`);

	// ----- ASH-85: a title picked or kept is settled for every tab -----
	const decisions = async () => (await (await fetch(`${BASE}/__writer/ai/notes?slug=${fx.slug}`)).json()).text.match(/## Decisions\n[^\n]*\n((?:- .*\n?)*)/)?.[1].trim() ?? '';
	await open();
	await waitFor(`!!${card('title_1')}`);
	ok((await js(`!!${button('title_1', 'Keep mine')} && !${button('title_1', 'Dismiss')}`)) === true, 'a title card offers Keep mine in place of Dismiss');
	ok((await js(`!!${button('desc_1', 'Dismiss')} && !${button('desc_1', 'Keep mine')}`)) === true, '…but an empty description has nothing to keep: plain Dismiss');
	await shot('fix-title-open');
	await js(`${button('title_1', 'Keep mine')}.click()`);
	for (let t = 0; t < 30 && !(await decisions()); t++) await sleep(100);
	ok((await decisions()) === `- Title: "${fx.title}" (he kept his own over the options offered; settled)`, `Keep mine records his title under Decisions (${JSON.stringify(await decisions())})`);
	ok((await js(`${card('title_1')}.querySelector('.card-status').textContent`)) === 'Kept yours', '…and the card says Kept yours');
	ok((await js(`!${card('title_1')}.querySelector('.card-never')`)) === true, '…with no Save for later or Don\'t suggest again');
	await js(`[...${card('title_2')}.querySelectorAll('.option')].find(b => b.textContent === 'E2E title four').click()`);
	for (let t = 0; t < 30 && !(await decisions()).includes('four'); t++) await sleep(100);
	ok((await decisions()) === '- Title: "E2E title four" (he picked it; settled)', `picking an option replaces it (${JSON.stringify(await decisions())})`);
	ok((await js(`document.getElementById('title').value`)) === 'E2E title four', '…and fills the title field');
	await js(`${button('desc_1', 'Dismiss')}.click()`);
	await sleep(600);
	ok(!(await decisions()).includes('Description'), 'a plain Dismiss settles nothing');
	await open(); // the reload
	await waitFor(`!!${card('title_1')}`);
	ok((await js(`${card('title_1')}.querySelector('.card-status').textContent`)) === 'Kept yours', 'after a reload the card still says Kept yours');
	await shot('fix-title-settled');
} catch (e) {
	fails++;
	console.log(`FAIL  ${e.message}`);
} finally {
	await b.close();
}
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
