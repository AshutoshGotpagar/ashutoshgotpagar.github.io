// Unpublish in /write (ASH-79, decision 0022) on made-up posts: the Live badge's menu, the
// dialog's three choices, Unlisted and List again, and a taken-down draft. The page's calls to
// /__writer/unpublish and /__writer/relist are stubbed, so it never commits or pushes; the test
// checks git's HEAD is unchanged at the end. Makes no Claude calls.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OUT, launch, navigate, sleep } from './browser.mjs';

const BASE = process.env.E2E_BASE || 'http://localhost:4321';
const ROOT = new URL('../..', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });

const LIVE = 'e2e-unpublish-live';
const UNLISTED = 'e2e-unpublish-unlisted';
const GONE = 'e2e-unpublish-gone';
const file = (slug) => join(ROOT, 'src/content/blog', `${slug}.md`);
const post = (title, fm) => `---\ntitle: '${title}'\ndescription: 'Made-up post for the unpublish test'\npubDate: 2020-01-03\n${fm}\n---\n\nMade-up body, safe to delete.\n`;
const takenDownFile = join(ROOT, 'src/data/taken-down.json');
const takenDownBefore = readFileSync(takenDownFile, 'utf8');
const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
const headBefore = git('rev-parse', 'HEAD');

const cleanup = () => {
	for (const slug of [LIVE, UNLISTED, GONE]) rmSync(file(slug), { force: true });
	writeFileSync(takenDownFile, takenDownBefore);
};
cleanup();
writeFileSync(file(LIVE), post('Unpublish fixture live (safe to delete)', 'draft: false'));
writeFileSync(file(UNLISTED), post('Unpublish fixture unlisted (safe to delete)', 'draft: false\nunlisted: true'));
writeFileSync(file(GONE), post('Unpublish fixture taken down (safe to delete)', 'draft: true'));
const stubs = JSON.parse(takenDownBefore || '{}');
stubs[GONE] = { title: 'Unpublish fixture taken down (safe to delete)', takenDownAt: '2020-01-04' };
writeFileSync(takenDownFile, `${JSON.stringify(stubs, null, '\t')}\n`);
process.on('exit', cleanup);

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
const badge = (prop) => js(`document.getElementById('state-badge').${prop}`);
const menu = async () => {
	await js(`document.getElementById('state-badge').click()`);
	await waitFor(`!document.getElementById('status-menu').hidden`);
	return js(`[...document.querySelectorAll('#status-menu button')].map(b => b.dataset.action ?? b.dataset.status)`);
};
const choose = (action) => js(`document.querySelector('#status-menu [data-action="${action}"]').click()`);
const pick = (how) => js(`(() => { const i = document.querySelector('#unpublish-form input[value="${how}"]'); i.click(); return i.checked; })()`);
const okButton = () => js(`(() => { const b = document.getElementById('unpublish-ok'); return b.textContent + '|' + b.className; })()`);
const visibleChoices = () => js(`[...document.querySelectorAll('#unpublish-form label.choice')].filter(l => !l.hidden).map(l => l.dataset.how)`);
/** Replaces the page's git-changing calls with fakes that record what they were asked. */
const stubGit = () =>
	js(`(() => {
		window.__calls = [];
		const real = window.fetch;
		window.fetch = (url, init) => {
			const u = String(url);
			if (/\\/__writer\\/(unpublish|relist)/.test(u)) {
				window.__calls.push((init?.method ?? 'GET') + ' ' + u.replace(location.origin, ''));
				return Promise.resolve(new Response(JSON.stringify({ ok: true, log: ['(stubbed: nothing committed)'] }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
			}
			return real(url, init);
		};
		return true;
	})()`);
const open = async (slug, status) => {
	await navigate(page, `${BASE}/write?post=${slug}`);
	await waitFor(`!!document.querySelector('#editor .ProseMirror') && document.getElementById('state-badge').dataset.status === '${status}'`);
	await stubGit();
	await sleep(300);
};
const itemText = (slug) => js(`document.querySelector('#lists a[href$="post=${slug}"] small')?.textContent ?? null`);

try {
	await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });

	// ----- a live post -----
	await open(LIVE, 'published');
	ok((await badge('textContent')) === 'Live' && (await badge('disabled')) === false, 'a live post shows Live, and the badge opens a menu');
	const items = await menu();
	ok(JSON.stringify(items) === JSON.stringify(['unpublish']), `its menu offers Unpublish… (${items})`);
	await shot('unpublish-menu');
	await choose('unpublish');
	await waitFor(`document.getElementById('unpublish-dialog').open`);
	ok(JSON.stringify(await visibleChoices()) === JSON.stringify(['takedown', 'unlist', 'delete']), 'the dialog offers Take down, Unlist and Delete');
	ok((await js(`document.querySelector('#unpublish-form input[value="takedown"]').checked`)) === true, 'Take down is the default');
	ok((await okButton()) === 'Take down|primary', `…and the button says Take down (${await okButton()})`);
	await shot('unpublish-dialog');
	await pick('delete');
	ok((await okButton()) === 'Delete post|danger', 'picking Delete turns the button into a red Delete post');
	ok(/Trash brings it back as a draft/.test(await js(`document.getElementById('unpublish-hint').textContent`)), '…and says what Trash gives back');
	await shot('unpublish-dialog-delete');
	await pick('unlist');
	ok((await okButton()) === 'Unlist|primary', 'picking Unlist says Unlist');
	await js(`document.getElementById('unpublish-cancel').click()`);
	await sleep(200);
	ok((await js(`document.getElementById('unpublish-dialog').open`)) === false && (await js(`window.__calls.length`)) === 0, 'Cancel closes it and sends nothing');

	// Escape cancels too, and the dialog resets to Take down when it opens again.
	await menu();
	await choose('unpublish');
	await waitFor(`document.getElementById('unpublish-dialog').open`);
	ok((await js(`document.querySelector('#unpublish-form input[value="takedown"]').checked`)) === true, 'it opens on Take down again');
	await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
	await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
	await sleep(200);
	ok((await js(`document.getElementById('unpublish-dialog').open`)) === false && (await js(`window.__calls.length`)) === 0, 'Escape closes it and sends nothing');

	// Confirming sends the choice (to the stub).
	await menu();
	await choose('unpublish');
	await waitFor(`document.getElementById('unpublish-dialog').open`);
	await pick('unlist');
	await js(`document.getElementById('unpublish-ok').click()`);
	await waitFor(`window.__calls.length === 1`);
	const call = await js(`window.__calls[0]`);
	ok(call === `POST /__writer/unpublish?slug=${LIVE}&how=unlist`, `Unlist sends POST /unpublish with how=unlist (${call})`);

	// ----- an unlisted post -----
	await open(UNLISTED, 'published');
	ok((await badge('textContent')) === 'Unlisted' && (await badge('className')) === 'state unlisted', 'an unlisted post shows Unlisted');
	ok(/Unlisted/.test(await itemText(UNLISTED)), `…and the list says so (${await itemText(UNLISTED)})`);
	const unlistedItems = await menu();
	ok(JSON.stringify(unlistedItems) === JSON.stringify(['relist', 'unpublish']), `its menu offers List again and Unpublish… (${unlistedItems})`);
	await shot('unpublish-unlisted-menu');
	await choose('unpublish');
	await waitFor(`document.getElementById('unpublish-dialog').open`);
	ok(JSON.stringify(await visibleChoices()) === JSON.stringify(['takedown', 'delete']), 'its dialog leaves out Unlist');
	await js(`document.getElementById('unpublish-cancel').click()`);
	await sleep(200);
	await menu();
	await choose('relist');
	await waitFor(`window.__calls.length === 1`);
	ok((await js(`window.__calls[0]`)) === `POST /__writer/relist?slug=${UNLISTED}`, 'List again sends POST /relist');

	// ----- a taken-down draft -----
	await open(GONE, 'draft');
	ok(/Taken down/.test(await itemText(GONE)), `a taken-down draft says so in the list (${await itemText(GONE)})`);
	const goneItems = await menu();
	ok(goneItems.includes('delete'), 'it has the usual draft menu, with Delete…');
	await choose('delete');
	await waitFor(`document.getElementById('confirm-dialog').open`);
	ok(/taken down” page comes off the site too/.test(await js(`document.getElementById('confirm-body').textContent`)), 'Delete warns that its taken-down page comes off the site, with a push');
	await shot('unpublish-gone-delete');
	await js(`document.getElementById('confirm-cancel').click()`);
	await sleep(200);

	// ----- dark -----
	await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
	await open(LIVE, 'published');
	await menu();
	await choose('unpublish');
	await waitFor(`document.getElementById('unpublish-dialog').open`);
	await sleep(200);
	await shot('unpublish-dialog-dark');
	await js(`document.getElementById('unpublish-cancel').click()`);
} catch (e) {
	fails++;
	console.log(`FAIL  ${e.message}`);
} finally {
	await b.close();
}
ok(git('rev-parse', 'HEAD') === headBefore, 'nothing was committed');
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
