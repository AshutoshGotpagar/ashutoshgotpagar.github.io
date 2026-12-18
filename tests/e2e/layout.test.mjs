// Layout and interaction checks for /write at laptop, monitor and half-screen widths. No Claude calls.
// Uses a made-up post and chat (fixture.mjs), created at the start and deleted at the end.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OUT as OUT_ROOT, launch, navigate, sleep } from './browser.mjs';
import { FIRST_PARAGRAPH, SLUG, TITLE, removeFixture, setupFixture } from './fixture.mjs';

// Run against the dev server you already have (one server per project: don't start a second).
const BASE = process.env.E2E_BASE || 'http://localhost:4321';
const OUT = join(OUT_ROOT, 'layout');
mkdirSync(OUT, { recursive: true });
setupFixture();
process.on('exit', removeFixture);
const b = await launch({ port: 9390, width: 1600, height: 1000 });
const { page } = b;
await page.send('Runtime.enable');
await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
const errs = [];
page.on('Runtime.exceptionThrown', (p) => errs.push(p.exceptionDetails?.exception?.description?.slice(0, 300)));
const js = async (e) => (await page.send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result.value;
const key = async (k, code, mods = 0, vk = 0) => { await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, modifiers: mods, windowsVirtualKeyCode: vk }); await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, modifiers: mods, windowsVirtualKeyCode: vk }); };
const size = (w, h) => page.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
const shot = async (n) => { const { data } = await page.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(`${OUT}/${n}.png`, Buffer.from(data, 'base64')); };
let fails = 0;
const ok = (c, l) => { if (!c) fails++; console.log(`${c ? 'PASS' : 'FAIL'}  ${l}`); };

await size(1512, 750);
await navigate(page, `${BASE}/write`); await js('localStorage.clear()');
await navigate(page, `${BASE}/write?post=${SLUG}`); await sleep(3000);
ok(await js(`!document.body.classList.contains('no-post')`), 'opening a post clears the empty state');
ok((await js(`document.body.dataset.pane`)) === 'preview', 'preview panel open by default on the laptop');
ok(await js(`document.getElementById('preview').src.endsWith('/blog/${SLUG}/')`), 'preview shows the post');
ok((await js(`document.getElementById('seg-preview').getAttribute('aria-pressed')`)) === 'true', 'segmented control marks Preview as open');
await js(`document.getElementById('seg-preview').click()`); await sleep(300);
ok((await js(`document.body.dataset.pane`)) === 'none', 'clicking the open panel closes it');
ok((await js(`localStorage.getItem('writer:pane')`)) === 'none', 'closed panel is remembered');
await js(`document.getElementById('seg-claude').click()`); await sleep(1200);
ok((await js(`document.body.dataset.pane`)) === 'claude', 'Claude opens from the segmented control');
ok(await js(`document.querySelectorAll('#claude-log .card').length > 3`), 'chat with cards loads in the panel');
const logAtBottom = await js(`(() => { const l = document.getElementById('claude-log'); return l.scrollHeight - l.scrollTop - l.clientHeight < 40; })()`);
ok(logAtBottom, 'chat opens scrolled to the latest message');
await js(`document.getElementById('pane-close').click()`); await sleep(300);
ok((await js(`document.body.dataset.pane`)) === 'none', 'the × closes the panel');
await js(`document.getElementById('seg-claude').click()`); await sleep(800);

// composer
await js(`(() => { const t = document.getElementById('claude-input'); t.focus(); t.value = 'line\\n'.repeat(6); t.dispatchEvent(new Event('input')); })()`);
const h = await js(`document.getElementById('claude-input').offsetHeight`);
ok(h > 90, `message box grows with its text (${h}px)`);
await js(`(() => { const t = document.getElementById('claude-input'); t.value = ''; t.dispatchEvent(new Event('input')); })()`);
ok((await js(`document.getElementById('claude-input').offsetHeight`)) < 50, 'and shrinks back when cleared');

// list toggle on wide screens
await js(`document.getElementById('list-toggle').click()`); await sleep(300);
ok((await js(`document.body.dataset.list`)) === 'closed', 'list hides on the laptop');
await js(`document.getElementById('list-toggle').click()`); await sleep(300);
ok((await js(`document.body.dataset.list`)) === 'open', 'and comes back');

// focus mode
await js(`document.querySelector('#editor .ProseMirror').focus()`);
await key('.', 'Period', 2, 190); await sleep(300);
ok((await js(`document.body.dataset.list + '/' + document.body.dataset.pane`)) === 'closed/none', 'Ctrl+. hides the list and the panel');
await key('.', 'Period', 2, 190); await sleep(300);
ok((await js(`document.body.dataset.list + '/' + document.body.dataset.pane`)) === 'open/claude', 'Ctrl+. again restores them');

// editing + autosave still work in the new scroller
await js(`(() => { const p = document.querySelector('#editor .ProseMirror p'); const r = document.createRange(); r.selectNodeContents(p); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); document.querySelector('#editor .ProseMirror').focus(); })()`);
await page.send('Input.insertText', { text: ' XYZ' }); await sleep(1600);
const saved = await js(`fetch('/__writer/post?slug=${SLUG}').then(r => r.json()).then(j => j.body.includes(${JSON.stringify(FIRST_PARAGRAPH + ' XYZ')}))`);
ok(saved, 'typing in the editor autosaves');
ok(/Saved/.test(await js(`document.getElementById('status').textContent`)), 'app bar shows "Saved"');
await js(`(() => { const t = document.getElementById('title'); t.value = ${JSON.stringify(TITLE + ' 2')}; t.dispatchEvent(new Event('input')); })()`); await sleep(1400);
ok(await js(`fetch('/__writer/post?slug=${SLUG}').then(r => r.json()).then(j => j.data.title.endsWith(' 2'))`), 'title edits save');

// Title and description: wrap long text, stay one line of text, Enter moves on
const titleH = () => js(`document.getElementById('title').offsetHeight`);
const oneLine = await titleH();
await js(`(() => { const t = document.getElementById('title'); t.focus(); t.value = 'A much longer title that cannot possibly fit on one line of this editor column at all'; t.dispatchEvent(new Event('input')); })()`);
await sleep(200);
ok((await titleH()) > oneLine * 1.6, `a long title wraps onto more lines (${oneLine}px → ${await titleH()}px)`);
await js(`(() => { const t = document.getElementById('title'); t.value = 'Pasted\\nwith a line break'; t.dispatchEvent(new Event('input')); })()`);
ok((await js(`document.getElementById('title').value`)) === 'Pasted with a line break', 'line breaks in the title become spaces');
await key('Enter', 'Enter', 0, 13); await sleep(100);
ok((await js(`document.activeElement.id`)) === 'description', 'Enter in the title moves to the description');
await key('Enter', 'Enter', 0, 13); await sleep(100);
ok(await js(`document.activeElement.classList.contains('ProseMirror')`), 'Enter in the description moves into the post');
ok((await titleH()) === oneLine, 'the title shrinks back when it is short again');
await js(`(() => { const t = document.getElementById('title'); t.value = ${JSON.stringify(TITLE)}; t.dispatchEvent(new Event('input')); })()`);
await sleep(1400);

// Focus ring on the title only after keyboard navigation
await js(`document.getElementById('title').focus()`);
ok((await js(`getComputedStyle(document.getElementById('title')).outlineStyle`)) === 'none', 'no focus ring on the title after a click');
await key('Tab', 'Tab', 1, 9); await sleep(100); // Shift+Tab back from the description
await js(`document.getElementById('title').focus()`);
ok((await js(`getComputedStyle(document.getElementById('title')).outlineStyle`)) !== 'none', 'a focus ring after moving by keyboard');
await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 700, y: 400, button: 'left', clickCount: 1 });
await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 700, y: 400, button: 'left', clickCount: 1 });

// Ctrl+J opens Claude's inline menu (no call is made until an option is chosen)
await js(`(() => { const p = document.querySelector('#editor .ProseMirror p'); const r = document.createRange(); r.selectNodeContents(p); const s = getSelection(); s.removeAllRanges(); s.addRange(r); document.querySelector('#editor .ProseMirror').focus(); })()`);
await sleep(200);
await key('j', 'KeyJ', 2, 74); await sleep(600);
ok(await js(`!!document.querySelector('.milkdown-ai-instruction [role=option]')`), 'Ctrl+J opens the inline Claude menu');
await shot('ctrlj');
await key('Escape', 'Escape', 0, 27); await sleep(300);

// slash menu position in the new scroller
await js(`document.getElementById('editor-wrap').scrollTop = 600`); await sleep(200);
await js(`(() => { const ps = [...document.querySelectorAll('#editor .ProseMirror p')]; const p = ps[6]; const r = document.createRange(); r.selectNodeContents(p); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); })()`);
await page.send('Input.insertText', { text: '\n' }); await sleep(100);
await key('Enter', 'Enter', 0, 13); await sleep(200);
await page.send('Input.insertText', { text: '/' }); await sleep(600);
const slash = await js(`(() => { const m = document.querySelector('.milkdown-slash-menu'); if (!m || getComputedStyle(m).display === 'none') return null; const r = m.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), h: innerHeight }; })()`);
ok(slash && slash.top >= 48 && slash.bottom <= slash.h, `slash menu fits on screen (${JSON.stringify(slash)})`);
await shot('slash');
await key('Escape', 'Escape', 0, 27); await key('Backspace', 'Backspace', 0, 8); await sleep(200);

// New chat archives (nothing is deleted, so it doesn't ask); Past chats brings it back
await js(`document.getElementById('claude-new').click()`); await sleep(600);
ok(await js(`!document.getElementById('confirm-dialog').open && !document.querySelector('#claude-log .card') && !document.getElementById('claude-intro').hidden`), 'New chat starts the tab over without asking');
await js(`document.getElementById('claude-history').click()`); await sleep(600);
ok(await js(`document.querySelectorAll('#claude-archive .archive-row').length === 1`), 'the old chat is in Past chats');
await shot('pastchats');
await js(`[...document.querySelectorAll('#claude-archive .archive-row button')].find(b => b.textContent === 'Reopen').click()`); await sleep(800);
ok(await js(`document.querySelectorAll('#claude-log .card').length > 3 && document.getElementById('claude-archive').hidden`), 'Reopen brings the chat back');

// narrow window: drawer + overlay behaviour
await size(746, 750); await sleep(500);
ok((await js(`document.body.dataset.list + '/' + document.body.dataset.pane`)) === 'closed/none', 'half width: editor only, list and panel closed');
await js(`document.getElementById('list-toggle').click()`); await sleep(300);
ok((await js(`document.body.dataset.list`)) === 'drawer' && !(await js(`document.getElementById('scrim').hidden`)), 'list opens as a drawer with a scrim');
await key('Escape', 'Escape', 0, 27); await sleep(300);
ok((await js(`document.body.dataset.list`)) === 'closed', 'Esc closes the drawer');
await js(`document.getElementById('list-toggle').click()`); await sleep(300);
await js(`[...document.querySelectorAll('#pending-list a')].find(a => !a.href.includes(${JSON.stringify(SLUG)})).click()`); await sleep(2000);
ok((await js(`document.body.dataset.list`)) === 'closed', 'choosing a post closes the drawer');
await js(`document.getElementById('seg-claude').click()`); await sleep(600);
ok((await js(`document.body.dataset.pane`)) === 'claude', 'Claude opens over the editor');
await js(`document.getElementById('list-toggle').click()`); await sleep(300);
ok((await js(`document.body.dataset.list + '/' + document.body.dataset.pane`)) === 'drawer/none', 'opening the list closes the overlay panel');
await key('Escape', 'Escape', 0, 27); await sleep(200);
await size(1512, 750); await sleep(500);
ok((await js(`document.body.dataset.list`)) === 'open' && (await js(`document.body.dataset.pane`)) === 'claude', 'widening the window restores the remembered layout');

// Show on a card: one click, the passage centred under the toolbar, even right after typing in the
// chat box (ProseMirror skipped its own scroll then). In a narrow window the panel steps aside.
const mouse = async (x, y) => {
	for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
		await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
};
const clickEl = async (expr) => {
	await js(`(${expr}).scrollIntoView({ block: 'nearest' })`);
	await sleep(150);
	const r = await js(`(() => { const r = (${expr}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
	await mouse(r.x, r.y);
};
const showBtn = `[...document.querySelectorAll('#claude-log .card-actions button')].find(b => b.textContent === 'Show' && b.closest('.card').textContent.includes('The fix was patience'))`;
const offExpr = `(() => {
	const s = getSelection(); if (!s.rangeCount) return null;
	const r = s.getRangeAt(0).getBoundingClientRect(), box = document.getElementById('editor-wrap').getBoundingClientRect();
	return Math.round((r.top + r.bottom) / 2 - (box.top + 56 + (box.height - 56) / 2)) + 0; // + 0: -0 can't be sent back as a value
})()`;
const offCentre = () => js(offExpr);
const filler = Array.from({ length: 40 }, (_, i) => `Filler paragraph ${i + 1}, long enough to wrap onto a second line in the editor at most widths.`).join('\n\n');
await js(`fetch('/__writer/post?slug=${SLUG}').then(r => r.json()).then(j => fetch('/__writer/post?slug=${SLUG}', { method: 'PUT', body: JSON.stringify({ data: j.data, body: ${JSON.stringify(FIRST_PARAGRAPH)} + '\\n\\n' + ${JSON.stringify(filler)} + '\\n\\nThe fix was patience more than tools.\\n' }) }))`);
await navigate(page, `${BASE}/write?post=${SLUG}`); await sleep(2500);
if ((await js(`document.body.dataset.pane`)) !== 'claude') { await js(`document.getElementById('seg-claude').click()`); await sleep(800); }
await clickEl(`document.getElementById('claude-input')`); await sleep(200);
await clickEl(showBtn); await sleep(1200);
const off1 = await offCentre();
ok((await js(`getSelection().toString()`)) === 'The fix was patience more than tools.' && Math.abs(off1) < 60, `Show works on the first click after typing in the chat box, passage centred (${off1}px off)`);
await shot('show-centred');
await size(746, 750); await sleep(500);
await js(`document.getElementById('seg-claude').click()`); await sleep(700);
await js(`document.getElementById('editor-wrap').scrollTop = 0`);
await js(`${showBtn}.scrollIntoView({ block: 'center' })`); await sleep(200);
const chatTop = await js(`document.getElementById('claude-log').scrollTop`);
await clickEl(showBtn); await sleep(1200);
const off2 = await offCentre();
ok((await js(`document.body.dataset.pane`)) === 'none' && !(await js(`document.getElementById('claude-back').hidden`)) && Math.abs(off2) < 60, `narrow window: the panel steps aside so the passage shows, centred (${off2}px off), with Back to Claude`);
await shot('show-narrow');
await js(`document.getElementById('claude-back').click()`); await sleep(600);
ok((await js(`document.body.dataset.pane`)) === 'claude' && (await js(`document.getElementById('claude-back').hidden`)) && Math.abs((await js(`document.getElementById('claude-log').scrollTop`)) - chatTop) < 5, 'Back to Claude returns to the chat where it was');
await size(1512, 750); await sleep(300);

console.log(`\n${fails} failed; page errors:`, JSON.stringify(errs));
await b.close();
process.exit(fails || errs.length ? 1 : 0);
