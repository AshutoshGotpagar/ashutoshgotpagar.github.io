// Screenshots of /write at four window sizes, in light and dark, for reviewing by eye.
// node tests/e2e/screenshots.mjs [light|dark|both] [size]   (sizes: laptop, monitor, third, half)
// Runs up to 4 workers in parallel: isolated contexts in one browser, each with its own fixture post.
// E2E_WORKERS=1 runs them one after another.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OUT as OUT_ROOT, launch, navigate, sleep } from './browser.mjs';
import { makeFixture } from './fixture.mjs';

// Run against the dev server you already have (one server per project: don't start a second).
const BASE = process.env.E2E_BASE || 'http://localhost:4321';
const [schemeArg = 'both', only] = process.argv.slice(2);
const SIZES = [['laptop', 1512, 750], ['monitor', 1536, 790], ['third', 1000, 750], ['half', 746, 750]];
const schemes = schemeArg === 'both' ? ['light', 'dark'] : [schemeArg];
const tasks = schemes.flatMap((scheme) => SIZES.filter(([name]) => !only || name.startsWith(only)).map((size) => ({ scheme, size })));
const WORKERS = Math.min(Number(process.env.E2E_WORKERS || 4), tasks.length);

const started = Date.now();
const b = await launch({ width: 1600, height: 1000 });
const errors = [];
const report = [];

async function runWorker(n) {
	const fixture = makeFixture(n);
	fixture.setup();
	process.on('exit', fixture.remove);
	const w = await b.worker({ width: 1600, height: 1000 });
	const { page } = w;
	await page.send('Runtime.enable');
	await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
	page.on('Runtime.exceptionThrown', (p) => errors.push(p.exceptionDetails?.exception?.description?.slice(0, 200)));
	const js = async (e) => (await page.send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result.value;
	const overflow = () => js(`(() => { const o = []; for (const el of document.querySelectorAll('body *')) { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); if (r.width && r.right > innerWidth + 1 && cs.visibility !== 'hidden' && !el.closest('[style*="visibility"], iframe, .milkdown-top-bar') && cs.position !== 'fixed') o.push((el.id || el.className || el.tagName).toString().slice(0, 30) + ':' + Math.round(r.right)); } return [...new Set(o)].slice(0, 6); })()`);
	const textTop = () => js(`Math.round(document.querySelector('#editor .ProseMirror')?.getBoundingClientRect().top ?? -1)`);
	const key = async (k, code, modifiers, vk) => {
		await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, modifiers, windowsVirtualKeyCode: vk });
		await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, modifiers, windowsVirtualKeyCode: vk });
	};

	for (let task = tasks.shift(); task; task = tasks.shift()) {
		const { scheme, size: [name, width, height] } = task;
		const out = join(OUT_ROOT, 'screens', scheme);
		mkdirSync(out, { recursive: true });
		const shot = async (step) => {
			const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
			writeFileSync(join(out, `${name}-${step}.png`), Buffer.from(data, 'base64'));
		};
		await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
		await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
		await navigate(page, `${BASE}/write`);
		await js(`localStorage.clear()`);
		await navigate(page, `${BASE}/write`);
		await sleep(1500);
		await shot('1-empty');
		await navigate(page, `${BASE}/write?post=${fixture.slug}`);
		await sleep(3500);
		await shot('2-preview');
		const line = [`${scheme} ${name}: text starts at y=${await textTop()}`, `overflow ${JSON.stringify(await overflow())}`, `list ${await js('document.body.dataset.list')}`];
		await js(`document.getElementById('seg-claude').click()`);
		await sleep(1500);
		await shot('3-claude');
		line.push(`claude overflow ${JSON.stringify(await overflow())}`);
		await js(`document.getElementById('editor-wrap').scrollTop = 1400`);
		await sleep(400);
		await shot('4-scrolled');
		await js(`document.getElementById('list-toggle').click()`);
		await sleep(500);
		await shot('5-list-toggled');
		await js(`document.getElementById('list-toggle').click()`);
		await sleep(300);
		await key('.', 'Period', 2, 190);
		await sleep(500);
		await shot('6-focus');
		await js(`document.getElementById('publish').click()`);
		await sleep(500);
		await shot('7-confirm');
		await js(`document.getElementById('confirm-cancel').click()`);
		await sleep(200);
		report.push(line.join(' | '));
	}
	await w.close();
	fixture.remove();
}

await Promise.all(Array.from({ length: WORKERS }, (_, i) => runWorker(i + 1)));
const peak = b.memoryPeakMB();
await b.close();
console.log(report.sort().join('\n'));
console.log(`\n${WORKERS} worker(s), ${Math.round((Date.now() - started) / 1000)} s, browser memory peak ${peak} MB`);
console.log('page errors:', JSON.stringify(errors));
console.log('screenshots in', join(OUT_ROOT, 'screens'));
process.exit(errors.length ? 1 : 0);
