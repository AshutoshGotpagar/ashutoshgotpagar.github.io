// Screenshots of every state of the Claude panel at four window sizes, light and dark, for the
// panel audit (ASH-62) and for checking each slice of ASH-58 by eye.
// node tests/e2e/panel-screens.mjs [light|dark|both] [size]   (sizes: laptop, monitor, third, half)
// Needs a dev server on the fake API (README: "Assistant test"): streaming and the error state
// send real messages. Up to 4 workers, each with its own fixture post, chats and brief.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OUT as OUT_ROOT, launch, navigate, sleep } from './browser.mjs';
import { FIRST_PARAGRAPH, makeFixture } from './fixture.mjs';

const BASE = process.env.E2E_BASE || 'http://localhost:4321';
const ROOT = new URL('../..', import.meta.url).pathname;
const status = await fetch(`${BASE}/__writer/ai/status`).then((r) => r.json());
if (status.backend !== 'api') {
	console.error('Start the dev server with the fake API first (README: "Assistant test"). Refusing to spend real Claude usage.');
	process.exit(2);
}
const [schemeArg = 'both', only] = process.argv.slice(2);
const SIZES = [['laptop', 1512, 750], ['monitor', 1536, 790], ['third', 1000, 750], ['half', 746, 750]];
const schemes = schemeArg === 'both' ? ['light', 'dark'] : [schemeArg];
const tasks = schemes.flatMap((scheme) => SIZES.filter(([name]) => !only || name.startsWith(only)).map((size) => ({ scheme, size })));
const WORKERS = Math.min(Number(process.env.E2E_WORKERS || 4), tasks.length);

const card = (id, tool, input, status = 'open', extra = {}) => ({ kind: 'card', id: `panel_${id}`, tool, input, status, ...extra });
const STEP = 'Choosing step 1 looked simple on paper.';

/** A Review tab after a full review: activity lines, brief notes, a long verdict and five cards. */
const review = {
	backend: 'fixture',
	state: {},
	postHash: '',
	cost: 0.42,
	context: 31_000,
	reported: {},
	display: [
		{ kind: 'user', text: 'Review draft', message: 'Review this draft.' },
		{ kind: 'note', text: 'Read ~/notes/bookshelf.md' },
		{ kind: 'note', text: 'Read ~/notes/tools.md' },
		{ kind: 'note', text: 'Searched the web for “french cleat load per screw”' },
		{ kind: 'note', text: 'Opened https://example.com/french-cleats' },
		{
			kind: 'assistant',
			text: '**Verdict.** A warm, honest build story with a clear hook. The ending stops instead of landing, and the middle repeats itself.\n\n**Story**\n- The hook (three weekends, not one) is buried in the second sentence.\n- No ending: say what you would do differently, in one line.\n\n**Structure**\n- "Cutting and sanding" and "Putting it on the wall" say the same thing five times.\n\n**Visuals and the page**\n- A before-and-after photo would replace a paragraph.\n- 1,100 words with no image: break it up.\n\n**Do first**\n1. Move the surprise into the first line.\n2. Cut the repeated steps to one real mistake.\n3. Add the photo.',
		},
		card(1, 'suggest_edit', { quote: FIRST_PARAGRAPH, replacement: 'It took three weekends to build one bookshelf for the hallway.', reason: 'Lead with the surprise.' }),
		card(2, 'suggest_edit', { quote: STEP, replacement: '', reason: 'Repeats the section above.' }),
		card(3, 'comment', { quote: 'The plan fit on one page.', note: 'A photo of the one-page plan here would show it better than the sentence.' }),
		card(4, 'insert_text', { after: 'The fix was patience more than tools.', markdown: "## What I'd tell you\n\nMeasure the wall first. [TODO: the one tool you'd buy again]" }),
		card(5, 'comment', { quote: 'The wood did not care about the plan.', note: 'Which wood? Readers will want to know.' }, 'dismissed'),
		{ kind: 'brief', target: 'brief', section: 'To do', added: ['Take a before-and-after photo of the hallway'], removed: [] },
		{ kind: 'brief', target: 'brief', section: 'Decisions', added: ['End with one thing to do differently'], removed: [] },
	],
};

const brief = `# Brief

## Facts
- Built a bookshelf for the hallway; it took three weekends.
- The wall was not straight.

## Angle
- A personal build story, not a how-to.

## Decisions
- End with one thing to do differently

## To do
- Take a before-and-after photo of the hallway
- Check which screws the cleat used

## Sources
- ~/notes/bookshelf.md: the timeline and the tools
`;

const archived = {
	...review,
	display: [{ kind: 'user', text: 'Interview me about the bookshelf.' }, { kind: 'assistant', text: 'What made you build it yourself?' }],
	archived: '2026-12-17T10:00:00.000Z',
};

function seed(fixture) {
	fixture.setup(); // the post and its Chat tab
	const dir = join(ROOT, '.writer/ai', fixture.slug);
	writeFileSync(join(dir, 'review.json'), JSON.stringify(review));
	mkdirSync(join(dir, 'archive'), { recursive: true });
	writeFileSync(join(dir, 'archive', 'interview-2026-12-17T10-00-00-000Z.json'), JSON.stringify(archived));
	mkdirSync(join(ROOT, '.writer/briefs'), { recursive: true });
	writeFileSync(join(ROOT, '.writer/briefs', `${fixture.slug}.md`), brief);
}

const started = Date.now();
const b = await launch({ width: 1600, height: 1000 });
const errors = [];
const report = [];

async function runWorker(n) {
	const fixture = makeFixture(10 + n);
	process.on('exit', fixture.remove);
	const w = await b.worker({ width: 1600, height: 1000 });
	const { page } = w;
	await page.send('Runtime.enable');
	await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
	page.on('Runtime.exceptionThrown', (p) => errors.push(p.exceptionDetails?.exception?.description?.slice(0, 200)));
	const js = async (e) => (await page.send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result.value;
	const overflow = () =>
		js(`(() => { const o = []; for (const el of document.querySelectorAll('#claude *, .pane-head *')) { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); if (r.width && r.right > innerWidth + 1 && cs.visibility !== 'hidden' && cs.position !== 'fixed') o.push((el.id || el.className || el.tagName).toString().slice(0, 30) + ':' + Math.round(r.right)); } const t = document.getElementById('claude-tabs'); if (t && t.scrollWidth > t.clientWidth + 1) o.push('tabs scroll'); return [...new Set(o)].slice(0, 6); })()`);
	const waitFor = async (expr, ms = 10000) => {
		for (let t = 0; t < ms; t += 100) {
			if (await js(expr)) return true;
			await sleep(100);
		}
		return false;
	};
	const tab = async (mode) => {
		await js(`document.querySelector('#claude-tabs button[data-mode=${mode}]').click()`);
		await waitFor(`document.querySelector('#claude-tabs [aria-selected=true]')?.dataset.mode === '${mode}'`);
		await sleep(700);
	};
	const send = (text) => js(`(() => { const i = document.getElementById('claude-input'); i.value = ${JSON.stringify(text)}; document.getElementById('claude-form').requestSubmit(); })()`);
	const idle = () => waitFor(`!document.getElementById('claude').classList.contains('busy')`, 15000);

	for (let task = tasks.shift(); task; task = tasks.shift()) {
		const { scheme, size: [name, width, height] } = task;
		seed(fixture);
		const out = join(OUT_ROOT, 'panel', scheme);
		mkdirSync(out, { recursive: true });
		const found = [];
		const shot = async (step) => {
			const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
			writeFileSync(join(out, `${name}-${step}.png`), Buffer.from(data, 'base64'));
			const o = await overflow();
			if (o.length) found.push(`${step}: ${o.join(', ')}`);
		};
		await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
		await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
		await navigate(page, `${BASE}/write?post=${fixture.slug}`);
		await js(`localStorage.clear()`);
		await navigate(page, `${BASE}/write?post=${fixture.slug}`);
		await sleep(2500);
		await js(`document.getElementById('seg-claude').click()`);
		await sleep(1200);

		await tab('interview');
		await shot('p01-empty-tab');
		await tab('chat');
		await shot('p02-chat');
		await tab('review');
		await js(`document.querySelector('#claude-log .msg.user')?.scrollIntoView({ block: 'start' })`);
		await sleep(300);
		await shot('p03-review-top');
		await js(`document.querySelector('#claude-log .card')?.scrollIntoView({ block: 'start' })`);
		await sleep(300);
		await shot('p04-review-cards');
		await js(`document.getElementById('claude-log').scrollTop = 1e6`);
		await sleep(300);
		await shot('p05-review-end');
		await tab('chat');
		await send('SLOW please');
		await sleep(2500);
		await shot('p06-streaming');
		await idle();
		await send('FAIL PLEASE');
		await idle();
		await sleep(400);
		await shot('p07-error');
		await js(`document.getElementById('claude-brief').click()`);
		await sleep(800);
		await shot('p08-brief');
		await js(`document.getElementById('claude-notes-close').click()`);
		await sleep(300);
		await js(`document.getElementById('claude-todo').click()`);
		await sleep(800);
		await shot('p09-todo');
		await js(`document.getElementById('claude-todo-close').click()`);
		await js(`document.getElementById('claude-history').click()`);
		await sleep(800);
		await shot('p10-past-chats');
		await js(`document.getElementById('claude-archive-close').click()`);
		await js(`document.getElementById('claude-find').click()`);
		await sleep(200);
		await js(`(() => { const i = document.getElementById('claude-search-input'); i.value = 'bookshelf'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
		await sleep(500);
		await shot('p11-search');
		await js(`document.getElementById('claude-search-close').click()`);
		await tab('publish');
		await shot('p12-publish-check');
		report.push(`${scheme} ${name}: ${found.length ? `overflow ${JSON.stringify(found)}` : 'no overflow'}`);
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
console.log('screenshots in', join(OUT_ROOT, 'panel'));
process.exit(errors.length ? 1 : 0);
