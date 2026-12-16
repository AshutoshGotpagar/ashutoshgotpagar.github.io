// Screenshots of /write at four window sizes, for reviewing by eye.
// node tests/e2e/screenshots.mjs [light|dark] [size]   (sizes: laptop, monitor, third, half)
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OUT as OUT_ROOT, launch, navigate, sleep } from './browser.mjs';
import { FIRST_PARAGRAPH, SLUG, TITLE, removeFixture, setupFixture } from './fixture.mjs';

// Run against the dev server you already have (one server per project: don't start a second).
const BASE = process.env.E2E_BASE || 'http://localhost:4321';
const [scheme = 'light', only] = process.argv.slice(2);
const out = join(OUT_ROOT, 'screens', scheme);
mkdirSync(out, { recursive: true });
const SIZES = [['laptop', 1512, 750], ['monitor', 1536, 790], ['third', 1000, 750], ['half', 746, 750]];
setupFixture();
process.on('exit', removeFixture);
const b = await launch({ width: 1600, height: 1000 });
const { page } = b;
await page.send('Runtime.enable');
const errs = [];
page.on('Runtime.exceptionThrown', (p) => errs.push(p.exceptionDetails?.exception?.description?.slice(0, 200)));
await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
const js = async (e) => (await page.send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result.value;
const shot = async (n) => { const { data } = await page.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(`${out}/${n}.png`, Buffer.from(data, 'base64')); };
const overflow = () => js(`(() => { const o = []; for (const el of document.querySelectorAll('body *')) { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); if (r.width && r.right > innerWidth + 1 && cs.visibility !== 'hidden' && !el.closest('[style*="visibility"], iframe, .milkdown-top-bar') && cs.position !== 'fixed') o.push((el.id || el.className || el.tagName).toString().slice(0, 30) + ':' + Math.round(r.right)); } return [...new Set(o)].slice(0, 6); })()`);
const chrome = () => js(`Math.round(document.querySelector('#editor .ProseMirror')?.getBoundingClientRect().top ?? -1)`);
for (const [name, w, h] of SIZES) {
	if (only && !name.startsWith(only)) continue;
	await page.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
	await navigate(page, `${BASE}/write`);
	await js(`localStorage.clear()`);
	await navigate(page, `${BASE}/write`);
	await sleep(1500);
	await shot(`${name}-1-empty`);
	await navigate(page, `${BASE}/write?post=${SLUG}`);
	await sleep(3500);
	await shot(`${name}-2-preview`);
	console.log(name, 'text starts at y =', await chrome(), '| overflow:', JSON.stringify(await overflow()), '| list:', await js('document.body.dataset.list'));
	await js(`document.getElementById('seg-claude').click()`);
	await sleep(1500);
	await shot(`${name}-3-claude`);
	console.log(name, 'claude overflow:', JSON.stringify(await overflow()));
	await js(`document.getElementById('editor-wrap').scrollTop = 1400`);
	await sleep(400);
	await shot(`${name}-4-scrolled`);
	await js(`document.getElementById('list-toggle').click()`);
	await sleep(500);
	await shot(`${name}-5-list-toggled`);
	await js(`document.getElementById('list-toggle').click()`);
	await sleep(300);
	await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: '.', code: 'Period', modifiers: 2, windowsVirtualKeyCode: 190 });
	await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: '.', code: 'Period', modifiers: 2, windowsVirtualKeyCode: 190 });
	await sleep(500);
	await shot(`${name}-6-focus`);
	await js(`document.getElementById('publish').click()`);
	await sleep(500);
	await shot(`${name}-7-confirm`);
	await js(`document.getElementById('confirm-cancel').click()`);
	await sleep(200);
}
console.log('errors:', JSON.stringify(errs), '\nscreenshots in', out);
await b.close();
