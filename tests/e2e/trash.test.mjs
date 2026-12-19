// Delete forever and Empty trash in /write (ASH-86) on a made-up post. Delete forever runs for
// real, on the test's own trash item only. Empty trash is stubbed in the page, because the trash
// also holds Ashutosh's own deleted posts: the test checks they're all still there at the end.
// Makes no Claude calls and never commits.
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OUT, launch, navigate, sleep } from './browser.mjs';

const BASE = process.env.E2E_BASE || 'http://localhost:4321';
const ROOT = new URL('../..', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });

const SLUG = 'e2e-trash-forever';
const postFile = join(ROOT, 'src/content/blog', `${SLUG}.md`);
const briefFile = join(ROOT, '.writer/briefs', `${SLUG}.md`);
const trashDir = join(ROOT, '.writer/trash');
const items = () => (existsSync(trashDir) ? readdirSync(trashDir) : []);
const mine = () => items().filter((d) => d.startsWith(`${SLUG}--`));
const cleanup = () => {
	rmSync(postFile, { force: true });
	rmSync(briefFile, { force: true });
	for (const d of mine()) rmSync(join(trashDir, d), { recursive: true, force: true });
};
cleanup();
const othersBefore = items().sort();
writeFileSync(postFile, `---\ntitle: 'Trash fixture (safe to delete)'\ndescription: ''\npubDate: 2020-01-06\ndraft: true\n---\n\nMade-up body.\n`);
mkdirSync(join(ROOT, '.writer/briefs'), { recursive: true });
writeFileSync(briefFile, '## Facts\n- E2E trash brief\n');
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

try {
	const res = await fetch(`${BASE}/__writer/post?slug=${SLUG}`, { method: 'DELETE' });
	const item = await res.json();
	ok(res.ok && mine().length === 1 && !existsSync(briefFile), `the made-up post is in the trash with its brief (${res.status})`);
	const bad = await fetch(`${BASE}/__writer/trash`, { method: 'DELETE' });
	ok(bad.status === 400, `DELETE /trash with neither id nor all=1 is refused (${bad.status})`);
	const escape = await fetch(`${BASE}/__writer/trash?id=${encodeURIComponent('../briefs')}`, { method: 'DELETE' });
	ok(escape.status === 400, `an id outside the trash is refused (${escape.status})`);

	await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
	await navigate(page, `${BASE}/write`);
	await waitFor(`!!document.querySelector('#lists a')`);
	// Empty trash goes to a fake: the real trash holds Ashutosh's deleted posts too.
	await js(`(() => {
		window.__calls = [];
		const real = window.fetch;
		window.fetch = (url, init) => {
			const u = String(url);
			if (/\\/__writer\\/trash\\?all=1/.test(u)) {
				window.__calls.push((init?.method ?? 'GET') + ' ' + u.replace(location.origin, ''));
				return Promise.resolve(new Response(JSON.stringify({ gone: 0 }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
			}
			return real(url, init);
		};
		return true;
	})()`);
	await js(`document.getElementById('trash-open').click()`);
	const row = `document.querySelector('#trash-list li[data-id="${item.id}"]')`;
	await waitFor(`!!${row}`);
	ok((await js(`[...${row}.querySelectorAll('button')].map(b => b.textContent).join('|')`)) === 'Restore|Delete forever', 'each item has Restore and Delete forever');
	ok((await js(`document.getElementById('trash-empty').hidden`)) === false, 'Empty trash shows while the trash has items');
	await shot('trash-dialog');

	// Delete forever: cancel first, then confirm.
	await js(`${row}.querySelector('[data-action="forget"]').click()`);
	await waitFor(`document.getElementById('confirm-dialog').open`);
	ok(/^Delete “Trash fixture \(safe to delete\)” forever\?$/.test(await js(`document.getElementById('confirm-title').textContent`)), 'Delete forever asks first');
	ok((await js(`document.getElementById('confirm-ok').className`)) === 'danger', '…with a red button');
	await shot('trash-forever-confirm');
	await js(`document.getElementById('confirm-cancel').click()`);
	await sleep(300);
	ok(mine().length === 1 && (await js(`document.getElementById('trash-dialog').open`)), 'Cancel keeps it, and the trash stays open');
	await js(`${row}.querySelector('[data-action="forget"]').click()`);
	await waitFor(`document.getElementById('confirm-dialog').open`);
	await js(`document.getElementById('confirm-ok').click()`);
	await waitFor(`!${row}`);
	ok(mine().length === 0, 'Delete forever removes its folder from .writer/trash');
	ok(JSON.stringify(items().sort()) === JSON.stringify(othersBefore), `…and nothing else in the trash (${othersBefore.length} other item(s) untouched)`);

	// Empty trash, against the fake.
	if (othersBefore.length) {
		await js(`document.getElementById('trash-empty').click()`);
		await waitFor(`document.getElementById('confirm-dialog').open`);
		ok(/can’t be undone/.test(await js(`document.getElementById('confirm-body').textContent`)) && (await js(`document.getElementById('confirm-ok').textContent`)) === 'Empty trash', 'Empty trash asks first, and says it can’t be undone');
		await shot('trash-empty-confirm');
		await js(`document.getElementById('confirm-ok').click()`);
		await waitFor(`window.__calls.length === 1`);
		ok((await js(`window.__calls[0]`)) === 'DELETE /__writer/trash?all=1', 'Empty trash sends DELETE /trash?all=1');
	} else {
		console.log('SKIP  Empty trash in the page: the trash has no other items to show it with');
	}

	// Dark
	await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
	await sleep(200);
	await shot('trash-dialog-dark');
} catch (e) {
	fails++;
	console.log(`FAIL  ${e.message}`);
} finally {
	await b.close();
}
ok(othersBefore.every((d) => existsSync(join(trashDir, d))), 'every item that was already in the trash is still there');
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
