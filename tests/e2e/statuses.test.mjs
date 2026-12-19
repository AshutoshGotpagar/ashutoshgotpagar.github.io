// Post statuses in /write (ASH-75, decision 0018): the list groups posts by status, search and the
// status chips filter it, and the top-bar badge moves a post between Idea, Draft and Ready. Uses
// made-up posts only, makes no Claude calls, and never publishes.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OUT, launch, navigate, sleep } from './browser.mjs';
import { makeFixture } from './fixture.mjs';

const BASE = process.env.E2E_BASE || 'http://localhost:4321';
const ROOT = new URL('../..', import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });

// The draft to change: the shared fixture (with its chat), plus three small posts of the other statuses.
const fx = makeFixture(8);
fx.setup();
const extra = {
	'e2e-status-idea': "title: 'Status fixture idea (safe to delete)'\ndescription: 'A post about status fixtures'\npubDate: 2026-01-02\ndraft: true\nstatus: idea",
	'e2e-status-ready': "title: 'Status fixture ready (safe to delete)'\ndescription: ''\npubDate: 2026-01-03\nplannedDate: 2026-02-01\ndraft: true\nstatus: ready",
	'e2e-status-live': "title: 'Status fixture live (safe to delete)'\ndescription: ''\npubDate: 2020-01-04\ndraft: false",
};
const file = (slug) => join(ROOT, 'src/content/blog', `${slug}.md`);
for (const [slug, fm] of Object.entries(extra)) writeFileSync(file(slug), `---\n${fm}\n---\n\nMade-up body for ${slug}.\n`);
process.on('exit', () => {
	fx.remove();
	for (const slug of Object.keys(extra)) {
		rmSync(file(slug), { force: true });
		rmSync(join(ROOT, '.writer/ai', slug), { recursive: true, force: true });
		rmSync(join(ROOT, '.writer/inline', `${slug}.json`), { force: true });
	}
});
const frontMatter = (slug) => readFileSync(file(slug), 'utf8').split('\n---\n')[0];
const bodyOf = (slug) => readFileSync(file(slug), 'utf8').split('\n---\n').slice(1).join('\n---\n');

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
/** The section a slug is listed in, or null. */
const groupOf = (slug) => js(`document.querySelector('#lists a[href$="post=${slug}"]')?.closest('section')?.dataset.status ?? null`);
const groups = () => js(`[...document.querySelectorAll('#lists section')].map(s => s.dataset.status)`);
const search = (q) => js(`(() => { const i = document.getElementById('post-search'); i.value = ${JSON.stringify(q)}; i.dispatchEvent(new Event('input')); })()`);
const chip = (f) => js(`document.querySelector('#status-chips [data-filter="${f}"]').click()`);
const badge = () => js(`(() => { const b = document.getElementById('state-badge'); return { text: b.textContent, status: b.dataset.status, disabled: b.disabled }; })()`);
const pick = async (status) => {
	await js(`document.getElementById('state-badge').click()`);
	await waitFor(`!document.getElementById('status-menu').hidden`);
	await js(`document.querySelector('#status-menu [data-status="${status}"]').click()`);
	await waitFor(`document.getElementById('state-badge').dataset.status === '${status}'`);
	await sleep(300);
};

try {
	await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
	await navigate(page, `${BASE}/write`);
	await waitFor(`document.querySelectorAll('#lists section').length > 0`);

	// ----- grouping -----
	const order = await groups();
	ok(order.join() === order.filter((s) => ['idea', 'draft', 'ready', 'published'].includes(s)).join() && order.indexOf('idea') < order.indexOf('draft') && order.indexOf('draft') < order.indexOf('ready') && order.indexOf('ready') < order.indexOf('published'), `groups in order Ideas, Drafts, Ready, Published (${order})`);
	ok((await groupOf('e2e-status-idea')) === 'idea', 'an idea is listed under Ideas');
	ok((await groupOf(fx.slug)) === 'draft', 'a post with only draft: true is listed under Drafts');
	ok((await groupOf('e2e-status-ready')) === 'ready', 'a ready post is listed under Ready');
	ok((await groupOf('e2e-status-live')) === 'published', 'a published post is listed under Published');
	ok((await js(`document.querySelector('#lists a[href$="post=e2e-status-idea"] small').textContent`)) === 'A post about status fixtures', 'an idea shows its line under the title');
	ok((await js(`document.querySelector('#lists a[href$="post=e2e-status-ready"] small').textContent`)).includes('Feb 1, 2026'), 'a ready post shows its target date');
	await shot('status-list');

	// ----- search -----
	await search('status fixture');
	await sleep(100);
	const found = await js(`[...document.querySelectorAll('#lists a')].map(a => a.href.split('post=')[1])`);
	ok(found.length === 3 && found.every((s) => s.startsWith('e2e-status-')), `search finds posts by title (${found})`);
	ok((await groups()).join() === 'idea,ready,published', `…and hides groups with no match (${await groups()})`);
	ok(/^\(1 of \d+\)$/.test(await js(`document.querySelector('#lists section[data-status="published"] .count').textContent`)), '…and counts show "n of m"');
	await search('e2e-layout-fixture-8');
	await sleep(100);
	ok((await groupOf(fx.slug)) === 'draft' && (await js(`document.querySelectorAll('#lists a').length`)) === 1, 'search matches the slug too');
	await search('zzz no such post');
	await sleep(100);
	ok((await js(`document.querySelector('#lists .none')?.textContent`))?.startsWith('No posts match'), 'no match says so');
	await js(`document.getElementById('post-search').focus()`);
	await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
	await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
	await sleep(100);
	ok((await js(`document.getElementById('post-search').value`)) === '' && (await groupOf('e2e-status-live')) === 'published', 'Escape clears the search');

	// ----- chips -----
	await chip('ready');
	await sleep(100);
	ok((await groups()).join() === 'ready', 'the Ready chip shows only Ready');
	ok((await js(`document.querySelector('#status-chips [data-filter="ready"]').getAttribute('aria-pressed')`)) === 'true', '…and is pressed');
	await chip('ready');
	await sleep(100);
	ok((await groups()).length >= 4 && (await js(`document.querySelector('#status-chips [data-filter="all"]').getAttribute('aria-pressed')`)) === 'true', 'clicking it again shows all');

	// ----- the badge -----
	const before = bodyOf(fx.slug);
	await js(`document.querySelector('#lists a[href$="post=${fx.slug}"]').click()`);
	await waitFor(`document.getElementById('state-badge').dataset.status === 'draft' && !!document.querySelector('#editor .ProseMirror')`);
	await sleep(500);
	ok((await badge()).text === 'Draft' && !(await badge()).disabled, 'the badge shows Draft and can be clicked');
	await js(`document.getElementById('state-badge').click()`);
	await waitFor(`!document.getElementById('status-menu').hidden`);
	const items = await js(`[...document.querySelectorAll('#status-menu [data-status]')].map(b => [b.dataset.status, b.getAttribute('aria-checked')])`);
	ok(JSON.stringify(items) === JSON.stringify([['idea', 'false'], ['draft', 'true'], ['ready', 'false']]), `the menu offers Idea, Draft and Ready, with Draft ticked (${JSON.stringify(items)})`);
	ok((await js(`document.activeElement?.dataset.status`)) === 'draft', '…and focuses the current status');
	await shot('status-menu');
	await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
	await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
	await sleep(100);
	ok((await js(`document.getElementById('status-menu').hidden`)) === true && (await js(`document.activeElement?.id`)) === 'state-badge', 'Escape closes the menu and returns focus to the badge');

	await pick('ready');
	ok(/^status: ready$/m.test(frontMatter(fx.slug)) && /^draft: true$/m.test(frontMatter(fx.slug)), 'Ready writes status: ready and keeps draft: true');
	ok((await groupOf(fx.slug)) === 'ready', '…and the post moves to Ready in the list');
	ok((await badge()).text === 'Ready', '…and the badge says Ready');
	await shot('status-ready');

	await pick('idea');
	ok(/^status: idea$/m.test(frontMatter(fx.slug)) && (await groupOf(fx.slug)) === 'idea', 'Idea writes status: idea and moves it to Ideas');

	await pick('draft');
	ok(!/^status:/m.test(frontMatter(fx.slug)) && (await groupOf(fx.slug)) === 'draft', 'Draft removes the status key and moves it back to Drafts');
	ok(bodyOf(fx.slug) === before, 'the post body is unchanged by status changes');

	await navigate(page, `${BASE}/write?post=${fx.slug}`);
	await waitFor(`document.getElementById('state-badge').dataset.status === 'draft'`);
	await pick('ready');
	await navigate(page, `${BASE}/write?post=${fx.slug}`);
	await waitFor(`document.getElementById('state-badge').textContent === 'Ready'`);
	ok((await groupOf(fx.slug)) === 'ready', 'a status survives a reload');

	// ----- published posts -----
	await js(`document.querySelector('#lists a[href$="post=e2e-status-live"]').click()`);
	await waitFor(`document.getElementById('state-badge').dataset.status === 'published'`);
	ok((await badge()).text === 'Live', 'a published post shows Live');
	await js(`document.getElementById('state-badge').click()`);
	await waitFor(`!document.getElementById('status-menu').hidden`);
	const liveItems = await js(`[...document.querySelectorAll('#status-menu button')].map(b => b.dataset.action ?? b.dataset.status)`);
	ok(JSON.stringify(liveItems) === JSON.stringify(['unpublish']), `…and its menu has no statuses, only Unpublish… (ASH-79) (${liveItems})`);
	await js(`document.getElementById('state-badge').click()`);
	const res = await fetch(`${BASE}/__writer/post?slug=e2e-status-live`, { method: 'PUT', body: JSON.stringify({ data: { status: 'ready' } }) });
	ok(res.status === 409 && /^draft: false$/m.test(frontMatter('e2e-status-live')) && !/^status:/m.test(frontMatter('e2e-status-live')), `the server refuses a status change on a published post (${res.status})`);

	// ----- dark -----
	await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
	await js(`document.querySelector('#lists a[href$="post=${fx.slug}"]').click()`);
	await waitFor(`document.getElementById('state-badge').dataset.status === 'ready'`);
	await sleep(400);
	await js(`document.getElementById('state-badge').click()`);
	await sleep(200);
	await shot('status-menu-dark');
} catch (e) {
	fails++;
	console.log(`FAIL  ${e.message}`);
} finally {
	await b.close();
}
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
