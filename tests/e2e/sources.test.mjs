// The Sources sheet (ASH-70, decision 0017): paste text, edit and rename it, save a link (served
// by a little page server in this script) and refresh it, add a file through the picker and by
// dropping it on the panel, remove one, and screenshots of the sheet at the four panel sizes.
// Uses no Claude: any dev server will do, but it must have been started after this feature
// (the writer's routes load when the server starts).
// node tests/e2e/sources.test.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { OUT as OUT_ROOT, launch, navigate, sleep } from './browser.mjs';
import { makeFixture } from './fixture.mjs';

const BASE = process.env.E2E_BASE || 'http://localhost:4321';
const probe = await fetch(`${BASE}/__writer/ai/sources?slug=e2e-probe`);
if (!probe.ok) throw new Error(`${BASE} has no Sources routes yet: restart its dev server.`);

// A page for the link test, and a count of fetches, to show a saved page isn't fetched again.
let fetches = 0;
const ARTICLE = `<!doctype html><html><head><title>Wall anchors explained</title></head><body><nav>Home · Shop · Newsletter</nav><article><h1>Wall anchors explained</h1>${'<p>A drywall anchor spreads the load behind the board, so the screw does not pull straight out when the shelf is loaded with books over time. </p>'.repeat(5)}</article><footer>Footer junk</footer></body></html>`;
const site = createServer((req, res) => {
	fetches++;
	res.writeHead(200, { 'Content-Type': 'text/html' }).end(ARTICLE);
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const pageUrl = `http://127.0.0.1:${site.address().port}/anchors`;

const fx = makeFixture(7);
fx.setup();
process.on('exit', () => fx.remove());
const b = await launch({ width: 1512, height: 900 });
const { page } = b;
await page.send('Runtime.enable');
await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
await page.send('Emulation.setDeviceMetricsOverride', { width: 1512, height: 900, deviceScaleFactor: 1, mobile: false });
const errors = [];
page.on('Runtime.exceptionThrown', (p) => errors.push(p.exceptionDetails?.exception?.description?.slice(0, 200)));

let fails = 0;
const ok = (c, l) => {
	if (!c) fails++;
	console.log(`${c ? 'PASS' : 'FAIL'}  ${l}`);
};
const js = async (e) => (await page.send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result.value;
const waitFor = async (e, ms = 10000) => {
	for (let t = 0; t < ms; t += 100) {
		if (await js(e)) return true;
		await sleep(100);
	}
	return false;
};
const api = async (path) => (await fetch(`${BASE}/__writer/ai/${path}${path.includes('?') ? '&' : '?'}slug=${fx.slug}`)).json();
const rows = () => js(`[...document.querySelectorAll('#claude-sources-list .source-row')].map(r => r.querySelector('strong, input').textContent || r.querySelector('input')?.value)`);
const click = (sel) => js(`document.querySelector(${JSON.stringify(sel)}).click()`);
const rowButton = (name, label) =>
	js(`(() => { const r = [...document.querySelectorAll('#claude-sources-list .source-row')].find(r => r.textContent.includes(${JSON.stringify(name)})); const b = r && [...r.querySelectorAll('button, a')].find(x => x.textContent === ${JSON.stringify(label)}); if (!b) return 'missing'; b.click(); return 'ok'; })()`);
const setValue = (sel, v) => js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.value = ${JSON.stringify(v)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);

try {
	await navigate(page, `${BASE}/write?post=${fx.slug}`);
	await sleep(2500);
	if ((await js(`document.body.dataset.pane`)) !== 'claude') {
		await click('#seg-claude');
		await sleep(1000);
	}

	ok(await js(`document.getElementById('claude-sources-count').hidden`), 'no count while the post has no sources');
	await click('#claude-sources-btn');
	ok(await waitFor(`!document.getElementById('claude-sources').hidden`), 'the Sources button opens the sheet');
	ok(await js(`document.getElementById('claude-sources-list').textContent.includes('No sources yet')`), 'an empty sheet says what can go in it');

	// Pasted text.
	await click('#claude-sources-text');
	ok(await js(`!document.getElementById('claude-sources-editor').hidden && document.getElementById('claude-sources-list').hidden`), 'Paste text opens the editor in place of the list');
	await setValue('#claude-sources-name', 'Call notes');
	await setValue('#claude-sources-body', 'He said the shelf took three weekends.');
	await js(`document.getElementById('claude-sources-editor').requestSubmit()`);
	ok(await waitFor(`document.querySelectorAll('#claude-sources-list .source-row').length === 1`), 'saving adds a row');
	ok(JSON.stringify(await rows()) === '["Call notes"]', 'the row shows the name he gave');
	ok(await js(`document.getElementById('claude-sources-count').textContent === '1' && !document.getElementById('claude-sources-count').hidden`), 'the button counts it');
	const [text] = (await api('sources')).items;
	ok(text?.kind === 'text' && text.file === 'call-notes.md', 'saved as call-notes.md');

	// Edit it.
	ok((await rowButton('Call notes', 'Edit')) !== 'missing', 'pasted text has Edit');
	ok(await waitFor(`document.getElementById('claude-sources-body').value === 'He said the shelf took three weekends.'`), 'Edit loads the saved text');
	await setValue('#claude-sources-body', 'Three weekends, and the wall was not straight.');
	await js(`document.getElementById('claude-sources-editor').requestSubmit()`);
	await waitFor(`!document.getElementById('claude-sources-list').hidden`);
	ok((await api(`source?file=${text.file}`)).text === 'Three weekends, and the wall was not straight.', 'the edit is saved to the file');

	// Rename it in place.
	await rowButton('Call notes', 'Rename');
	await waitFor(`!!document.querySelector('#claude-sources-list .source-rename')`);
	await js(`(() => { const i = document.querySelector('#claude-sources-list .source-rename'); i.value = 'Phone call notes'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
	ok(await waitFor(`document.querySelector('#claude-sources-list .source-row strong')?.textContent === 'Phone call notes'`), 'Rename changes the name in the list');
	ok((await api('sources')).items[0].file === 'call-notes.md', 'renaming keeps the file name');

	// A link: fetched by the dev server once, then only on Refresh.
	await click('#claude-sources-link');
	await setValue('#claude-sources-url', pageUrl);
	await js(`document.getElementById('claude-sources-link-form').requestSubmit()`);
	ok(await waitFor(`[...document.querySelectorAll('#claude-sources-list .source-row')].some(r => r.textContent.includes('Wall anchors explained'))`), 'Add link saves the page under its title');
	ok(await js(`[...document.querySelectorAll('#claude-sources-list .source-row')].find(r => r.textContent.includes('Wall anchors')).textContent.includes('Page from 127.0.0.1')`), 'the row says where the page came from');
	ok(fetches === 1, 'the page was fetched once');
	await api('sources');
	await navigate(page, `${BASE}/write?post=${fx.slug}`);
	await sleep(2000);
	await click('#claude-sources-btn');
	await waitFor(`document.querySelectorAll('#claude-sources-list .source-row').length === 2`);
	ok(fetches === 1, 'listing and reopening read the saved copy, not the page');
	await rowButton('Wall anchors', 'Refresh');
	ok(await waitFor(`document.getElementById('claude-sources-status').hidden`) && fetches === 2, 'Refresh fetches it again');
	ok(await js(`[...document.querySelectorAll('#claude-sources-list .source-row')].find(r => r.textContent.includes('Wall anchors')).querySelector('a')?.href === ${JSON.stringify(pageUrl)}`), 'Open links to the page');

	// A file through the picker.
	const dir = join(homedir(), '.cache', 'headless-tests', 'files');
	mkdirSync(dir, { recursive: true });
	const notes = join(dir, 'cut-list.txt');
	writeFileSync(notes, 'Cut list: four shelves at 80 cm.');
	const { root } = await page.send('DOM.getDocument', {});
	const { nodeId } = await page.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#claude-sources-input' });
	await page.send('DOM.setFileInputFiles', { nodeId, files: [notes] });
	ok(await waitFor(`[...document.querySelectorAll('#claude-sources-list .source-row')].some(r => r.textContent.includes('cut-list.txt'))`), 'Add file uploads the chosen file');

	// A file dropped on the panel, with the sheet closed: the sheet opens and the file is added.
	await click('#claude-sources-close');
	await js(`(() => {
		const panel = document.getElementById('claude');
		const dt = new DataTransfer();
		dt.items.add(new File(['<html><body><h2>Hinges</h2><p>Use two per door.</p></body></html>'], 'hinges.html', { type: 'text/html' }));
		panel.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true, cancelable: true }));
		window.__dropShown = !document.getElementById('claude-drop').hidden;
		panel.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
	})()`);
	ok(await js(`window.__dropShown`), 'dragging files over the panel shows the drop hint');
	ok(await waitFor(`!document.getElementById('claude-sources').hidden && [...document.querySelectorAll('#claude-sources-list .source-row')].some(r => r.textContent.includes('hinges.html'))`), 'a dropped file opens the sheet and is added');
	ok(await js(`[...document.querySelectorAll('#claude-sources-list .source-row')].find(r => r.textContent.includes('hinges.html')).textContent.includes('kept as Markdown')`), 'an .html file is converted, and the row says so');
	ok(await js(`document.getElementById('claude-drop').hidden`), 'the drop hint goes away');

	// A file Claude can't read is refused with a reason.
	await js(`(() => {
		const dt = new DataTransfer();
		dt.items.add(new File(['PK'], 'photos.zip', { type: 'application/zip' }));
		document.getElementById('claude').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
	})()`);
	ok(await waitFor(`[...document.querySelectorAll('.toast, #toast, [role=alert], [role=status]')].some(t => t.textContent.includes("can't read .zip"))`), 'a .zip is refused, saying why');

	// Screenshots of the sheet with four sources, at the panel audit's four sizes, light and dark.
	const out = join(OUT_ROOT, 'panel');
	const overflow = [];
	for (const scheme of ['light', 'dark']) {
		mkdirSync(join(out, scheme), { recursive: true });
		await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
		for (const [name, width, height] of [['laptop', 1512, 750], ['monitor', 1536, 790], ['third', 1000, 750], ['half', 746, 750]]) {
			await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
			await sleep(500);
			// Narrow windows fold the panel away; bring it and the sheet back.
			if (!(await js(`document.getElementById('claude-sources').getBoundingClientRect().width > 0`))) {
				await click('#seg-claude');
				await sleep(800);
				if (await js(`document.getElementById('claude-sources').hidden`)) await click('#claude-sources-btn');
				await sleep(800);
			}
			const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
			writeFileSync(join(out, scheme, `${name}-p13-sources.png`), Buffer.from(data, 'base64'));
			const o = await js(`[...document.querySelectorAll('#claude-sources *, .pane-head *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && r.right > innerWidth + 1; }).map(e => e.id || e.className || e.tagName).slice(0, 4)`);
			if (o.length) overflow.push(`${scheme} ${name}: ${o.join(', ')}`);
		}
	}
	ok(!overflow.length, `nothing spills out of the sheet or header at any size${overflow.length ? `: ${overflow.join('; ')}` : ''}`);
	await page.send('Emulation.setDeviceMetricsOverride', { width: 1512, height: 900, deviceScaleFactor: 1, mobile: false });

	// Remove asks first, then the row and the file go.
	await rowButton('Phone call notes', 'Remove');
	await waitFor(`document.getElementById('confirm-dialog').open`);
	await click('#confirm-ok');
	ok(await waitFor(`![...document.querySelectorAll('#claude-sources-list .source-row')].some(r => r.textContent.includes('Phone call notes'))`), 'Remove takes it off the list after asking');
	ok(!(await api('sources')).items.some((s) => s.file === 'call-notes.md'), 'and from the post');
	ok(await js(`document.getElementById('claude-sources-count').textContent === '3'`), 'the count follows');

	ok(!errors.length, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
} finally {
	await b.close();
	site.close();
	fx.remove();
}
console.log(`\n${fails ? `${fails} failed` : 'all passed'}; screenshots in ${join(OUT_ROOT, 'panel')}`);
process.exit(fails ? 1 : 0);
