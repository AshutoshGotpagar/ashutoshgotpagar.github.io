// Reloading the page right after an edit keeps it: an applied card, an accepted Ctrl+J rewrite,
// a Ctrl+J suggestion still waiting for Accept, and never the half-written text of a reply that is
// still streaming. Needs the dev server on the fake API (see README.md).
import { launch, navigate, sleep } from './browser.mjs';
import { makeFixture } from './fixture.mjs';

const BASE = process.env.E2E_BASE || 'http://localhost:4321';
const status = await fetch(`${BASE}/__writer/ai/status`).then((r) => r.json());
if (status.backend !== 'api' || !status.ready) throw new Error('Run the dev server against the fake API first (see README.md).');

const fx = makeFixture(9);
fx.setup();
process.on('exit', () => fx.remove());
const b = await launch({ width: 1512, height: 900 });
const { page } = b;
await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
await page.send('Emulation.setDeviceMetricsOverride', { width: 1512, height: 900, deviceScaleFactor: 1, mobile: false });

let fails = 0;
const ok = (c, l) => { if (!c) fails++; console.log(`${c ? 'PASS' : 'FAIL'}  ${l}`); };
const js = async (e) => (await page.send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result.value;
const waitFor = async (e, ms = 10000) => { for (let t = 0; t < ms; t += 100) { if (await js(e)) return true; await sleep(100); } throw new Error(`timed out waiting for: ${e}`); };
const postUrl = `${BASE}/__writer/post?slug=${fx.slug}`;
const body = async () => (await (await fetch(postUrl)).json()).body;
const open = async () => { await navigate(page, `${BASE}/write?post=${fx.slug}`); await sleep(2500); };
const reviewShown = () => js(`document.querySelector('.milkdown-ai-diff-actions')?.dataset.show === 'true'`);
const acceptAll = () => js(`[...document.querySelectorAll('.milkdown-ai-diff-actions button')].find(b => /accept/i.test(b.textContent)).click()`);
const key = async (k, code, vk, mods = 0) => {
	for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: k, code, modifiers: mods, windowsVirtualKeyCode: vk });
};
/** Selects the paragraph starting with `start` and opens Ctrl+J. */
const ctrlJ = async (start) => {
	await js(`(() => {
		const p = [...document.querySelectorAll('#editor .ProseMirror p')].find(p => p.textContent.startsWith(${JSON.stringify(start)}));
		const r = document.createRange(); r.selectNodeContents(p);
		const s = getSelection(); s.removeAllRanges(); s.addRange(r);
		document.querySelector('#editor .ProseMirror').focus();
	})()`);
	await sleep(300);
	await key('j', 'KeyJ', 74, 2);
	await waitFor(`!!document.querySelector('.milkdown-ai-instruction [role=option]') && getComputedStyle(document.querySelector('.milkdown-ai-instruction')).display !== 'none'`);
};
const tighten = async (start) => {
	await ctrlJ(start);
	await js(`[...document.querySelectorAll('.milkdown-ai-instruction [role=option]')].find(e => e.textContent.trim() === 'Tighten').click()`);
	await waitFor(`document.querySelector('.milkdown-ai-diff-actions')?.dataset.show === 'true'`);
	await sleep(300);
};

try {
	const cur = await (await fetch(postUrl)).json();
	await fetch(postUrl, { method: 'PUT', body: JSON.stringify({ data: cur.data, body: 'Intro paragraph that rambles a bit.\n\nFirst para for Ctrl J.\n\nSecond para for Ctrl J.\n\nThird para left pending.\n\nFourth para streams slowly.\n' }) });
	await open();
	if ((await js(`document.body.dataset.pane`)) !== 'claude') { await js(`document.getElementById('seg-claude').click()`); await sleep(800); }
	await js(`[...document.querySelectorAll('#claude-tabs button')].find(b => b.textContent === 'Chat').click()`); await sleep(800);
	await js(`(() => { document.getElementById('claude-input').value = 'STRUCTURE please'; document.getElementById('claude-form').requestSubmit(); })()`);
	await waitFor(`[...document.querySelectorAll('#claude-log .card.open')].some(c => c.textContent.includes('Intro paragraph'))`);
	await waitFor(`!document.getElementById('claude').classList.contains('busy')`);
	await sleep(500);

	// 1. Apply a card, reload at once.
	await js(`[...document.querySelectorAll('#claude-log .card.open')].find(c => c.textContent.includes('Intro paragraph')).querySelector('button.primary').click()`);
	await sleep(150);
	await open();
	ok((await body()).includes('A short intro.'), 'an applied card survives a reload 150 ms later');

	// 2. Accept a Ctrl+J rewrite, reload at once.
	await tighten('First para');
	await acceptAll();
	await sleep(150);
	await open();
	ok(!(await body()).includes('First para for Ctrl J.'), 'an accepted Ctrl+J rewrite survives a reload 150 ms later');

	// 3. A Ctrl+J suggestion not accepted yet comes back after a reload, and the post is unchanged until Accept.
	const before = await body();
	await tighten('Third para');
	await sleep(150);
	await open();
	ok((await reviewShown()) && (await body()) === before, 'an unaccepted Ctrl+J suggestion is shown again after a reload; the post stays as it was');
	ok(await js(`[...document.querySelectorAll('.milkdown-ai-diff-actions button')].find(b => /retry/i.test(b.textContent))?.disabled === true`), 'Retry is off for a restored suggestion (it no longer knows which passage it was for)');
	await acceptAll();
	await sleep(150);
	await open();
	const pending = await (await fetch(`${BASE}/__writer/ai/pending?slug=${fx.slug}`)).json();
	ok((await body()) !== before && !(await reviewShown()) && pending === null, 'accepting it after the reload saves the post and clears the kept suggestion');

	// 4. A save while a Ctrl+J reply is still streaming (Ctrl+S here; editing the title does the
	// same) keeps the post as it was, not the reply's half-written text. So does a reload.
	await ctrlJ('Fourth para');
	await page.send('Input.insertText', { text: 'SLOW rewrite' });
	await key('Enter', 'Enter', 13);
	await waitFor(`document.querySelector('#editor .ProseMirror').textContent.includes('A slow reply')`, 15000);
	await key('s', 'KeyS', 83, 2);
	await sleep(1000);
	const midStream = await body();
	ok(!midStream.includes('A slow reply') && midStream.includes('Fourth para streams slowly.'), 'Ctrl+S while a Ctrl+J reply streams saves the post without the half-written reply');
	await open();
	ok(!(await body()).includes('A slow reply'), 'reloading mid-reply leaves no half-written text in the post');
} catch (err) {
	fails++;
	console.log('FAIL ', err.message);
}

console.log(`\n${fails} failed`);
await b.close();
process.exit(fails ? 1 : 0);
