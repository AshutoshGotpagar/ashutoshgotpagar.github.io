// Version history in /write (ASH-80, decision 0025), on a made-up post: editing keeps snapshots in
// .writer/history/<slug>/, the cap holds (the last 50 plus one per day), the History view shows a
// version next to the text now, Restore brings one back and keeps the text it replaced, and the
// history goes to the trash with its post and comes back. Makes no Claude calls, never publishes.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OUT, launch, navigate, sleep } from './browser.mjs';
import { FIRST_PARAGRAPH, makeFixture } from './fixture.mjs';

const BASE = process.env.E2E_BASE || 'http://localhost:4321';
const ROOT = new URL('../..', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });

const fx = makeFixture(21);
const histDir = join(ROOT, '.writer/history', fx.slug);
const postFile = join(ROOT, 'src/content/blog', `${fx.slug}.md`);
const trashDir = join(ROOT, '.writer/trash');
const myTrash = () => (existsSync(trashDir) ? readdirSync(trashDir).filter((d) => d.startsWith(`${fx.slug}--`)) : []);
/** Snapshot file names, newest first. */
const snaps = () => (existsSync(histDir) ? readdirSync(histDir).filter((n) => /^\d+(\.(restore|cut|publish))?\.md$/.test(n)) : []).sort((a, b) => parseInt(b) - parseInt(a));
const bodyOf = (text) => text.split('\n---\n').slice(1).join('\n---\n').trim();
const postBody = () => bodyOf(readFileSync(postFile, 'utf8'));
const snapBody = (name) => bodyOf(readFileSync(join(histDir, name), 'utf8'));
const cleanup = () => {
	fx.remove();
	for (const d of myTrash()) rmSync(join(trashDir, d), { recursive: true, force: true });
};
cleanup();
fx.setup();
process.on('exit', cleanup);
const original = postBody();

const b = await launch({ width: 1512, height: 900 });
const { page } = b;
await page.send('Runtime.enable');
const errs = [];
page.on('Runtime.exceptionThrown', (p) => errs.push(p.exceptionDetails?.exception?.description?.slice(0, 300)));
let fails = 0;
const ok = (c, l) => { if (!c) fails++; console.log(`${c ? 'PASS' : 'FAIL'}  ${l}`); };
const js = async (e) => (await page.send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result.value;
const waitFor = async (e, ms = 10000) => { for (let t = 0; t < ms; t += 100) { if (await js(e)) return true; await sleep(100); } throw new Error(`timed out waiting for: ${e}`); };
const waitFile = async (fn, label, ms = 10000) => { for (let t = 0; t < ms; t += 100) { if (fn()) return true; await sleep(100); } throw new Error(`timed out waiting for ${label}`); };
const size = (w, h) => page.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
const scheme = (value) => page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
const shot = async (n) => {
	const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
	writeFileSync(`${OUT}/${n}.png`, Buffer.from(data, 'base64'));
};
const openFixture = async () => {
	await navigate(page, `${BASE}/write?post=${fx.slug}`);
	await waitFor(`!!document.querySelector('#editor .ProseMirror') && document.getElementById('state-badge').dataset.status === 'draft'`);
	await sleep(500);
};
/** Types at the end of the post's first paragraph, then waits until the file has it. */
const type = async (text) => {
	await js(`(() => { const p = document.querySelector('#editor .ProseMirror p'); const r = document.createRange(); r.selectNodeContents(p); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); document.querySelector('#editor .ProseMirror').focus(); })()`);
	await page.send('Input.insertText', { text });
	await waitFile(() => postBody().includes(text.trim()), `the post file to have "${text.trim()}"`);
	await sleep(300); // the snapshot is written in the same request, before the reply
};
/** Makes every snapshot look as if it was taken long ago, so the next save may take one. */
const age = () => { for (const n of snaps()) utimesSync(join(histDir, n), new Date(Date.now() - 3_600_000), new Date(Date.now() - 3_600_000)); };
const openHistory = async () => {
	await js(`document.getElementById('history-open').click()`);
	await waitFor(`document.getElementById('history-dialog').open && !!document.querySelector('#history-list li')`);
	await sleep(300);
};
const marks = (col) => js(`[...document.querySelectorAll('#history-${col}-text mark, #history-${col}-text .row.${col === 'old' ? 'del' : 'ins'}')].map(m => m.textContent.trim())`);
const key = async (k, code, mods = 0, vk = 0) => {
	await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, modifiers: mods, windowsVirtualKeyCode: vk });
	await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, modifiers: mods, windowsVirtualKeyCode: vk });
};
const firstPara = () => js(`document.querySelector('#editor .ProseMirror p').textContent`);

try {
	await scheme('light');
	await openFixture();

	// ----- editing makes snapshots -----
	ok(snaps().length === 0, 'opening a post without editing keeps no version');
	await openHistory();
	ok((await js(`document.querySelector('#history-list li.none')?.textContent ?? ''`)).includes('No earlier versions'), 'History says there are no versions yet');
	ok((await js(`document.getElementById('history-restore').disabled`)) === true, '…and Restore is off');
	ok((await js(`document.getElementById('history-new-text').textContent`)).includes(FIRST_PARAGRAPH), '…and the text now shows on the right');
	await shot('history-empty');
	await js(`document.getElementById('history-close').click()`);
	await shot('history-appbar');
	await js(`document.getElementById('history-open').click()`);
	await waitFor(`document.getElementById('history-dialog').open`);
	await js(`document.getElementById('history-close').click()`);
	await waitFor(`!document.getElementById('history-dialog').open`);

	await type(' EDIT-ONE');
	ok(snaps().length === 1 && /^\d+\.md$/.test(snaps()[0]), `the first edit keeps a version (${snaps()})`);
	ok(snaps().length === 1 && snapBody(snaps()[0]) === original, '…holding the text from before the edit');
	await type(' EDIT-TWO');
	ok(snaps().length === 1, 'another edit a moment later adds none: one version every few minutes at most');
	age();
	await type(' EDIT-THREE');
	const [newest] = snaps();
	ok(snaps().length === 2 && snapBody(newest).includes('EDIT-TWO') && !snapBody(newest).includes('EDIT-THREE'), `a few minutes on, the next edit keeps the text it replaced (${snaps().length} versions)`);

	// ----- the History view -----
	await openHistory();
	const rows = await js(`[...document.querySelectorAll('#history-list button[data-id]')].map(b => b.dataset.id)`);
	ok(JSON.stringify(rows) === JSON.stringify(snaps().map((n) => n.slice(0, -3))), `it lists the versions, newest first (${rows.length})`);
	ok((await js(`document.querySelector('#history-list li.day')?.textContent`)) === 'Today', '…under a day heading');
	ok((await js(`document.querySelector('#history-list button[aria-selected="true"]')?.dataset.id`)) === rows[0], '…with the newest selected');
	ok(JSON.stringify(await marks('new')) === JSON.stringify(['EDIT-THREE']), `the text now marks only what's new since that version (${await marks('new')})`);
	ok((await js(`document.getElementById('history-old-text').textContent`)).includes('EDIT-TWO'), '…and the version shows on the left');
	ok((await js(`document.getElementById('history-summary').textContent`)) === '1 change in the text', `…with a summary (${await js(`document.getElementById('history-summary').textContent`)})`);
	ok(await js(`(() => { const h = [...document.querySelectorAll('#history-old-text .row.heading')]; return h.length > 0 && h.every(r => !r.textContent.startsWith('#')); })()`), 'headings show as headings, without their #s');
	await shot('history-compare');

	await js(`document.querySelector('#history-list button[data-id="${rows[1]}"]').click()`);
	await waitFor(`!document.getElementById('history-old-text').textContent.includes('EDIT-ONE')`);
	ok(JSON.stringify(await marks('new')) === JSON.stringify(['EDIT-ONE EDIT-TWO EDIT-THREE']), `picking the older version compares that one (${await marks('new')})`);
	await js(`document.getElementById('history-list').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))`);
	await waitFor(`document.querySelector('#history-list button[aria-selected="true"]')?.dataset.id === '${rows[0]}' && document.getElementById('history-old-text').textContent.includes('EDIT-ONE')`);
	ok(true, 'Arrow Up moves to the newer version');
	await js(`document.getElementById('history-list').dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))`);
	await waitFor(`document.querySelector('#history-list button[aria-selected="true"]')?.dataset.id === '${rows[1]}' && !document.getElementById('history-old-text').textContent.includes('EDIT-ONE') && !document.getElementById('history-restore').disabled`);

	// ----- Restore -----
	await js(`document.getElementById('history-restore').click()`);
	await waitFor(`!document.getElementById('history-dialog').open`);
	await waitFor(`!document.querySelector('#editor .ProseMirror p').textContent.includes('EDIT')`);
	await sleep(1200); // let any save the remounted editor makes go through
	ok((await firstPara()) === FIRST_PARAGRAPH, 'Restore puts the old text back in the editor');
	ok(postBody() === original, '…and in the post file');
	const fm = readFileSync(postFile, 'utf8').split('\n---\n')[0];
	ok(/^draft: true$/m.test(fm) && fm.includes(fx.title), '…keeping the title and the status');
	const afterRestore = snaps();
	ok(afterRestore.length === 3 && afterRestore[0].endsWith('.restore.md') && snapBody(afterRestore[0]).includes('EDIT-THREE'), `…after keeping the text it replaced as a version (${afterRestore})`);
	ok((await js(`document.getElementById('toast').textContent`)).startsWith('Restored the version from Today'), `…and says so (${await js(`document.getElementById('toast').textContent`)})`);

	await openHistory();
	ok((await js(`document.querySelector('#history-list button[aria-selected="true"] .tag')?.textContent`)) === 'Before a restore', 'the kept text is marked "Before a restore"');
	await shot('history-before-restore');
	await js(`document.getElementById('history-restore').click()`);
	await waitFor(`!document.getElementById('history-dialog').open && document.querySelector('#editor .ProseMirror p').textContent.includes('EDIT-THREE')`);
	await sleep(1200);
	ok(postBody().includes('EDIT-ONE EDIT-TWO EDIT-THREE'), 'restoring it undoes the restore');
	await openHistory();
	const same = await js(`(() => { const b = [...document.querySelectorAll('#history-list button[data-id$=".restore"]')].at(-1); b.click(); return b.dataset.id; })()`);
	const sameShown = await waitFor(`document.querySelector('#history-list button[aria-selected="true"]')?.dataset.id === '${same}' && document.getElementById('history-summary').textContent === 'Same as now'`).catch(() => false);
	ok(sameShown && (await js(`document.getElementById('history-restore').disabled`)), `a version with the same text as now says so, and Restore is off (${await js(`document.getElementById('history-summary').textContent`)})`);
	await js(`document.getElementById('history-close').click()`);

	// ----- a big cut keeps a version at once, even mid-stretch -----
	const beforeCut = snaps().length;
	const textBeforeCut = postBody();
	await js(`document.querySelector('#editor .ProseMirror').focus()`);
	await key('a', 'KeyA', 2, 65);
	await key('Backspace', 'Backspace', 0, 8);
	await waitFile(() => postBody().length < 20, 'the post to be emptied');
	await sleep(300);
	ok(snaps().length === beforeCut + 1 && snaps()[0].endsWith('.cut.md') && snapBody(snaps()[0]) === textBeforeCut, `select all and delete keeps the text that went, as a "cut" version (${snaps()[0]})`);
	await key('z', 'KeyZ', 2, 90);
	await waitFile(() => postBody().includes('EDIT-THREE'), 'undo to bring the text back');
	await sleep(1200);
	ok(snaps().length === beforeCut + 1, 'undoing it keeps no further version');
	await openHistory();
	ok((await js(`document.querySelector('#history-list button[aria-selected="true"] .tag')?.textContent`)) === 'Before a cut', 'History marks it "Before a cut"');
	ok((await js(`document.getElementById('history-old-label').textContent`)).endsWith(', before a cut'), '…in the column head too');
	await shot('history-before-cut');
	await js(`document.getElementById('history-close').click()`);
	await waitFor(`!document.getElementById('history-dialog').open`);

	// ----- dark, and a narrow window -----
	await js(`document.getElementById('history-open').click()`);
	await waitFor(`document.getElementById('history-dialog').open && !!document.querySelector('#history-list button')`);
	await js(`[...document.querySelectorAll('#history-list button')].at(-1).click()`);
	await sleep(500);
	await scheme('dark');
	await sleep(200);
	await shot('history-compare-dark');
	await size(756, 820);
	await sleep(400);
	const fits = await js(`(() => { const d = document.getElementById('history-dialog'); return d.scrollWidth <= d.clientWidth + 1 && d.getBoundingClientRect().right <= innerWidth; })()`);
	ok(fits, 'at half width the dialog fits, with the versions in one row above the two columns');
	await shot('history-half-dark');
	await scheme('light');
	await sleep(200);
	await shot('history-half');
	await js(`document.getElementById('history-close').click()`);
	await shot('history-appbar-half');
	await page.send('Emulation.clearDeviceMetricsOverride');

	// ----- the cap: the last 50, plus one per day -----
	rmSync(histDir, { recursive: true, force: true });
	mkdirSync(histDir, { recursive: true });
	const seeded = Array.from({ length: 70 }, (_, i) => Date.now() - 3_600_000 - i * 4 * 3_600_000); // every 4 hours, about 12 days
	for (const t of seeded) {
		writeFileSync(join(histDir, `${t}.md`), `---\ntitle: '${fx.title}'\ndescription: ''\npubDate: 2026-01-01\ndraft: true\n---\n\nSeeded made-up version from ${new Date(t).toISOString()}.\n`);
		utimesSync(join(histDir, `${t}.md`), new Date(t), new Date(t));
	}
	await openFixture();
	await type(' EDIT-FOUR');
	const kept = snaps().map((n) => parseInt(n));
	const day = (t) => new Date(t).toLocaleDateString('en-CA');
	const all = [...new Set([...seeded, ...kept])].sort((a, b) => b - a);
	const older = kept.slice(50);
	ok(kept.length > 50 && kept.length < 71, `the cap holds: ${kept.length} kept of ${all.length}`);
	ok(JSON.stringify(kept.slice(0, 50)) === JSON.stringify(all.slice(0, 50)), '…the newest 50 are all there');
	ok(new Set(older.map(day)).size === older.length && older.every((t) => all.find((x) => day(x) === day(t)) === t), `…and past those, one per day, the newest of it (${older.length})`);
	ok(new Set(kept.map(day)).size === new Set(all.map(day)).size, '…so every day still has a version');
	await openHistory();
	ok((await js(`document.querySelectorAll('#history-list button[data-id]').length`)) === kept.length, 'History lists every kept version');
	await js(`document.querySelectorAll('#history-list button[data-id]')[60]?.scrollIntoView({ block: 'center' })`);
	await shot('history-long-list');
	await js(`document.getElementById('history-close').click()`);

	// ----- trash: the history goes with its post, and comes back -----
	await navigate(page, 'about:blank');
	const names = snaps();
	const del = await fetch(`${BASE}/__writer/post?slug=${fx.slug}`, { method: 'DELETE' });
	const item = await del.json();
	ok(del.ok && !existsSync(histDir) && existsSync(join(trashDir, item.id, 'history')), `Delete moves the history to the trash with the post (${del.status})`);
	ok(readdirSync(join(trashDir, item.id, 'history')).length === names.length, '…all of it');
	const back = await fetch(`${BASE}/__writer/trash/restore?id=${encodeURIComponent(item.id)}`, { method: 'POST' });
	ok(back.ok && JSON.stringify(snaps()) === JSON.stringify(names), `Restore from the trash brings it back (${back.status})`);

	// ----- the server refuses bad requests -----
	const bad = await fetch(`${BASE}/__writer/history/restore?slug=${fx.slug}&id=../../etc`, { method: 'POST' });
	const gone = await fetch(`${BASE}/__writer/history/version?slug=${fx.slug}&id=123`);
	ok(bad.status === 400 && gone.status === 404, `a bad or missing version is refused (${bad.status}, ${gone.status})`);
	ok(errs.length === 0, `no page errors${errs.length ? `: ${errs.join(' | ')}` : ''}`);
} catch (e) {
	fails++;
	console.log(`FAIL  ${e.message}`);
	console.log(`      toast: ${await js(`document.getElementById('toast').hidden ? '(none)' : document.getElementById('toast').textContent`).catch(() => '?')}`);
} finally {
	await b.close();
}
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
