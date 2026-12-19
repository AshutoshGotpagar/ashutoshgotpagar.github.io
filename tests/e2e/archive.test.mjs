// Archive, restore, delete and the trash in /write (ASH-78, decision 0019), on a made-up post with
// one of everything that belongs to a post: images, chats, brief, sources and a kept Ctrl+J
// suggestion. Makes no Claude calls and never publishes or commits.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { OUT, launch, navigate, sleep } from './browser.mjs';
import { makeFixture } from './fixture.mjs';

const BASE = process.env.E2E_BASE || 'http://localhost:4321';
const ROOT = new URL('../..', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });

const fx = makeFixture(9);
const LIVE = 'e2e-archive-live';
const extras = {
	[join(ROOT, 'src/assets/blog', fx.slug, 'e2e-photo.png')]: 'not really a png',
	[join(ROOT, '.writer/briefs', `${fx.slug}.md`)]: '## Facts\n- E2E brief fact\n',
	[join(ROOT, '.writer/sources', fx.slug, 'e2e-notes.md')]: 'E2E source notes',
	[join(ROOT, '.writer/sources', `${fx.slug}.json`)]: '[]',
};
// The kept Ctrl+J suggestion is written once the post is open, against its saved text, so it matches.
const inlineFile = join(ROOT, '.writer/inline', `${fx.slug}.json`);
const postFile = join(ROOT, 'src/content/blog', `${fx.slug}.md`);
const chatFile = join(ROOT, '.writer/ai', fx.slug, 'chat.json');
const liveFile = join(ROOT, 'src/content/blog', `${LIVE}.md`);
const trashDir = join(ROOT, '.writer/trash');
const myTrash = () => (existsSync(trashDir) ? readdirSync(trashDir).filter((d) => d.startsWith(`${fx.slug}--`)) : []);
const cleanup = () => {
	fx.remove();
	rmSync(join(ROOT, 'src/assets/blog', fx.slug), { recursive: true, force: true });
	rmSync(liveFile, { force: true });
	for (const d of myTrash()) rmSync(join(trashDir, d), { recursive: true, force: true });
};
cleanup();
fx.setup();
for (const [f, text] of Object.entries(extras)) {
	mkdirSync(dirname(f), { recursive: true });
	writeFileSync(f, text);
}
writeFileSync(liveFile, `---\ntitle: 'Archive fixture live (safe to delete)'\ndescription: ''\npubDate: 2020-01-05\ndraft: false\n---\n\nMade-up live post.\n`);
process.on('exit', cleanup);
const frontMatter = () => readFileSync(postFile, 'utf8').split('\n---\n')[0];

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
const groupOf = (slug) => js(`document.querySelector('#lists a[href$="post=${slug}"]')?.closest('section')?.dataset.status ?? null`);
const menu = async () => {
	await js(`document.getElementById('state-badge').click()`);
	await waitFor(`!document.getElementById('status-menu').hidden`);
	return js(`[...document.querySelectorAll('#status-menu button')].map(b => b.dataset.action ?? b.dataset.status)`);
};
const choose = (action) => js(`document.querySelector('#status-menu [data-action="${action}"]').click()`);
const openFixture = async () => {
	await navigate(page, `${BASE}/write?post=${fx.slug}`);
	await waitFor(`!!document.querySelector('#editor .ProseMirror') && document.getElementById('state-badge').dataset.status === 'draft'`);
	await sleep(400);
};

try {
	await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
	await openFixture();
	const bodyBefore = readFileSync(postFile, 'utf8').split('\n---\n').slice(1).join('\n---\n');

	// ----- archive -----
	const items = await menu();
	ok(JSON.stringify(items) === JSON.stringify(['idea', 'draft', 'ready', 'archive', 'delete']), `the badge menu offers the statuses, then Archive and Delete… (${items})`);
	await shot('archive-menu');
	await choose('archive');
	await waitFor(`document.getElementById('state-badge').dataset.archived === 'true'`);
	await sleep(300);
	ok(/^archived: true$/m.test(frontMatter()) && /^draft: true$/m.test(frontMatter()), 'Archive writes archived: true and keeps draft: true');
	ok((await groupOf(fx.slug)) === 'archived', '…and moves it to the Archived group');
	ok((await js(`document.querySelector('#lists section[data-status="archived"] details').open`)) === false, '…which starts collapsed');
	ok((await js(`!!document.querySelector('#status-chips [data-filter="archived"]')`)) === true, '…with an Archived chip');
	ok((await js(`document.getElementById('state-badge').textContent`)) === 'Archived' && (await js(`!document.getElementById('archived-bar').hidden`)), 'the badge says Archived, and the archived bar shows');
	await js(`document.querySelector('#lists section[data-status="archived"] summary').click()`);
	await sleep(200);
	await shot('archive-archived');
	ok(JSON.stringify(await menu()) === JSON.stringify(['restore', 'delete']), 'an archived post\'s menu offers Restore and Delete…');
	await js(`document.getElementById('state-badge').click()`); // close it

	// ----- restore from the bar, archive again, restore from the menu -----
	await js(`document.getElementById('archived-restore').click()`);
	await waitFor(`document.getElementById('state-badge').dataset.archived === 'false'`);
	await sleep(300);
	ok(!/archived/.test(frontMatter()) && (await groupOf(fx.slug)) === 'draft', 'Restore on the bar removes the key and puts it back in Drafts');
	ok((await js(`document.getElementById('archived-bar').hidden`)) === true, '…and hides the bar');
	await menu();
	await choose('archive');
	await waitFor(`document.getElementById('state-badge').dataset.archived === 'true'`);
	await menu();
	await choose('restore');
	await waitFor(`document.getElementById('state-badge').dataset.archived === 'false'`);
	await sleep(300);
	ok(!/archived/.test(frontMatter()), 'Restore in the menu works too');
	ok(readFileSync(postFile, 'utf8').split('\n---\n').slice(1).join('\n---\n') === bodyBefore, 'the body is unchanged by archive and restore');

	// A kept Ctrl+J suggestion that matches the post, so it should survive delete, restore and opening.
	await js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true }))`);
	await waitFor(`document.getElementById('status').textContent.startsWith('Saved')`);
	const saved = await (await fetch(`${BASE}/__writer/post?slug=${fx.slug}`)).json();
	extras[inlineFile] = JSON.stringify({ base: saved.body, suggested: saved.body.replace('three weekends', 'four weekends'), rejected: [], instruction: 'e2e' });
	writeFileSync(inlineFile, extras[inlineFile]);

	// ----- delete: cancel, then confirm -----
	await menu();
	await choose('delete');
	await waitFor(`document.getElementById('confirm-dialog').open`);
	ok((await js(`document.getElementById('confirm-title').textContent`)).startsWith('Delete "Layout fixture 9'), 'Delete… asks first');
	ok((await js(`document.getElementById('confirm-ok').className`)) === 'danger', '…with a red Delete button');
	await shot('archive-delete-confirm');
	await js(`document.getElementById('confirm-cancel').click()`);
	await sleep(400);
	ok(existsSync(postFile) && myTrash().length === 0, 'Cancel deletes nothing');

	await menu();
	await choose('delete');
	await waitFor(`document.getElementById('confirm-dialog').open`);
	await js(`document.getElementById('confirm-ok').click()`);
	await waitFor(`document.body.classList.contains('no-post')`);
	await sleep(400);
	ok(!existsSync(postFile) && !existsSync(chatFile), 'Delete removes the post and its chats from the project');
	ok(Object.keys(extras).every((f) => !existsSync(f)), '…and its images, brief, sources and kept Ctrl+J suggestion');
	ok(myTrash().length === 1, `…into one trash folder (${myTrash()})`);
	ok((await js(`location.pathname + location.search`)) === '/write' && (await groupOf(fx.slug)) === null, 'the page goes back to no post, and the list drops it');
	ok((await js(`document.getElementById('trash-count').textContent`)) !== '', `the Trash button shows a count (${await js(`document.getElementById('trash-count').textContent`)})`);
	ok((await js(`document.getElementById('toast').textContent`)).includes('Moved'), '…and a toast says where it went');

	// ----- the trash -----
	await js(`document.getElementById('trash-open').click()`);
	await waitFor(`!!document.querySelector('#trash-list li[data-id^="${fx.slug}--"]')`);
	const row = await js(`document.querySelector('#trash-list li[data-id^="${fx.slug}--"]').textContent`);
	ok(row.includes('Layout fixture 9') && row.includes('Draft') && row.includes('gone for good'), `Trash lists it with its status and when it goes (${row.replace(/\s+/g, ' ')})`);
	await shot('archive-trash');
	await js(`document.querySelector('#trash-list li[data-id^="${fx.slug}--"] button').click()`);
	await waitFor(`location.search.includes('${fx.slug}') && !!document.querySelector('#editor .ProseMirror')`);
	await sleep(400);
	ok(existsSync(postFile) && readFileSync(postFile, 'utf8').split('\n---\n').slice(1).join('\n---\n') === bodyBefore, 'Restore puts the post back, unchanged, and opens it');
	// The editor saves a restored Ctrl+J suggestion again (without its instruction), so compare its text.
	const same = (f, text) => (f === inlineFile ? ((a, b) => a.base === b.base && a.suggested === b.suggested)(JSON.parse(readFileSync(f, 'utf8')), JSON.parse(text)) : readFileSync(f, 'utf8') === text);
	const changed = Object.entries(extras).filter(([f, text]) => !existsSync(f) || !same(f, text)).map(([f]) => `${f.replace(ROOT, '')}: ${existsSync(f) ? 'changed' : 'missing'}`);
	ok(existsSync(chatFile) && changed.length === 0, `…with its chats, images, brief, sources and Ctrl+J suggestion${changed.length ? ` (${changed.join('; ')})` : ''}`);
	ok(myTrash().length === 0, '…and empties its trash folder');
	ok((await groupOf(fx.slug)) === 'draft', '…back in Drafts');

	// ----- published posts -----
	const res = await fetch(`${BASE}/__writer/post?slug=${LIVE}`, { method: 'DELETE' });
	ok(res.status === 409 && existsSync(liveFile), `the server refuses to delete a published post (${res.status})`);
	const res2 = await fetch(`${BASE}/__writer/post?slug=${LIVE}`, { method: 'PUT', body: JSON.stringify({ data: { archived: true } }) });
	ok(res2.status === 409 && !/archived/.test(readFileSync(liveFile, 'utf8')), `…or archive one (${res2.status})`);
	await js(`document.querySelector('#lists a[href$="post=${LIVE}"]').click()`);
	await waitFor(`document.getElementById('state-badge').dataset.status === 'published'`);
	const liveMenu = await menu();
	ok(JSON.stringify(liveMenu) === JSON.stringify(['unpublish']), `a published post's menu offers only Unpublish…, not Delete (${liveMenu})`);
	await js(`document.getElementById('state-badge').click()`);

	// ----- dark -----
	await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
	await openFixture();
	await menu();
	await sleep(200);
	await shot('archive-menu-dark');
} catch (e) {
	fails++;
	console.log(`FAIL  ${e.message}`);
} finally {
	await b.close();
}
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
