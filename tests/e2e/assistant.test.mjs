// End-to-end test of the Claude panel and inline rewrite on /write, against the fake API.
// Makes no real Claude calls: the dev server must be started against fake-anthropic.mjs (see README).
// Creates the post ai-test-post and its chat, and deletes both when it ends.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { OUT as OUT_ROOT, launch, navigate, sleep } from './browser.mjs';

// Run against the dev server you already have (one server per project: don't start a second).
const BASE = process.env.E2E_BASE || 'http://localhost:4321';
const ROOT = new URL('../..', import.meta.url).pathname;
const OUT = join(OUT_ROOT, 'assistant');
mkdirSync(OUT, { recursive: true });
const SLUG = 'ai-test-post';
const FAKE_LOG = process.env.FAKE_LOG || join(homedir(), '.cache/headless-tests/fake.jsonl');
const POST = join(ROOT, 'src/content/blog', `${SLUG}.md`);
const status = await fetch(`${BASE}/__writer/ai/status`).then((r) => r.json());
if (status.backend !== 'api') {
	console.error('Start the dev server with the fake API first (README: "Assistant test"). Refusing to spend real Claude usage.');
	process.exit(2);
}
const api = (path, method, body) => fetch(`${BASE}/__writer${path}`, { method, body: body && JSON.stringify(body) });
if (!existsSync(POST)) await api('/new', 'POST', { title: 'AI test post', description: 'Testing Claude', plannedDate: '' });
await api(`/ai/thread?slug=${SLUG}`, 'DELETE');
await api(`/post?slug=${SLUG}`, 'PUT', {
	data: { title: 'AI test post', description: 'Testing Claude' },
	body: 'I spent a weekend moving my site to Astro. It was honestly really quite a lot easier than I expected it to be.\n\nThe build takes 2 seconds.\n\nNext I want to add comments.\n',
});
const b = await launch({ width: 1600, height: 1000 });
const { page } = b;
await page.send('Runtime.enable');
await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
const errors = [];
page.on('Runtime.exceptionThrown', (p) => errors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text));
page.on('Runtime.consoleAPICalled', (p) => p.type === 'error' && errors.push(p.args.map((a) => a.value ?? a.description).join(' ')));
await page.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
const js = async (e) => {
	const r = await page.send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true });
	if (r.exceptionDetails) throw new Error(`${e}\n→ ${r.exceptionDetails.exception?.description}`);
	return r.result.value;
};
const shot = async (n) => {
	const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
	writeFileSync(`${OUT}/${n}.png`, Buffer.from(data, 'base64'));
};
const waitFor = async (expr, label, ms = 8000) => {
	for (let t = 0; t < ms; t += 100) {
		if (await js(expr)) return true;
		await sleep(100);
	}
	await shot('timeout').catch(() => {});
	const state = await js(`({ tab: document.querySelector('#claude-tabs [aria-selected=true]')?.textContent, busy: document.getElementById('claude').classList.contains('busy'), log: document.getElementById('claude-log').innerText.slice(-400), toasts: [...document.querySelectorAll('.toast')].map(t => t.textContent) })`).catch(() => null);
	throw new Error(`timed out waiting for: ${label}\n${JSON.stringify(state)}\npage errors: ${JSON.stringify(errors)}`);
};
const click = (sel) => js(`document.querySelector(${JSON.stringify(sel)}).click()`);
const key = async (k, code, modifiers, vk) => {
	await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, modifiers, windowsVirtualKeyCode: vk });
	await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, modifiers, windowsVirtualKeyCode: vk });
};
const clickText = (sel, text) =>
	js(`[...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.textContent.trim() === ${JSON.stringify(text)}).click()`);
const editorText = () => js(`document.querySelector('#editor .ProseMirror').innerText`);
const tab = async (label) => {
	await clickText('#claude-tabs button', label);
	await waitFor(`document.querySelector('#claude-tabs [aria-selected=true]')?.textContent === ${JSON.stringify(label)}`, `${label} tab`);
	await sleep(400);
};
let fails = 0;
const ok = (cond, label) => {
	if (!cond) fails++;
	console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}`);
};
const busyDone = (ms) => waitFor(`!document.getElementById('claude').classList.contains('busy')`, 'reply finished', ms);

await navigate(page, `${BASE}/write?post=ai-test-post`);
await js(`localStorage.clear()`); // start from the default layout every run
await navigate(page, `${BASE}/write?post=ai-test-post`);
await js(`localStorage.clear()`); // start from the default layout every run
await navigate(page, `${BASE}/write?post=ai-test-post`);
await sleep(2500);

// 1. Open the panel
await click('#seg-claude');
await sleep(500);
ok(await js(`document.body.dataset.pane === 'claude' && !document.getElementById('claude-intro').hidden`), 'Claude tab opens with the intro');
ok(await js(`document.getElementById('claude-setup').hidden`), 'no "not connected" notice when the API answers');
await shot('c1-intro');

// 2. Review → cards (each tab's starters are in its empty state)
await tab('Review');
await clickText('#claude-intro .starters button', 'Review draft');
await waitFor(`document.querySelectorAll('#claude-log .card').length === 2`, 'two review cards');
await busyDone();
ok((await js(`document.querySelector('#claude-log .msg.user').textContent`)) === 'Review draft', 'chip shows as a short user message');
ok(await js(`[...document.querySelectorAll('#claude-log .msg.assistant')].some(e => e.textContent.includes('Overall: a solid start'))`), 'Claude continues after the cards (tool loop)');
await shot('c2-review');

// 3. Apply the suggested edit
await js(`[...document.querySelectorAll('#claude-log .card.suggest_edit button')].find(b => b.textContent === 'Apply').click()`);
await sleep(300);
const t1 = await editorText();
ok(t1.includes('It was easier than I expected.') && !t1.includes('honestly really'), 'Apply rewrites the passage in the editor');
ok(await js(`!!document.querySelector('#editor .ProseMirror strong')?.textContent.includes('easier')`), 'Markdown in the replacement keeps its formatting (bold)');
ok(await js(`document.querySelector('#claude-log .card.suggest_edit').classList.contains('applied')`), 'card shows as applied');
await sleep(1500);
ok(readFileSync(POST, 'utf8').includes('It was **easier** than I expected.'), 'the change autosaves to the Markdown file');

// 4. Show the comment's passage
await js(`[...document.querySelectorAll('#claude-log .card.comment button')].find(b => b.textContent === 'Show').click()`);
await sleep(200);
ok((await js(`getSelection().toString()`)) === 'The build takes 2 seconds.', 'Show selects the quoted passage in the editor');

// 5. Follow-up chat: Claude is told about the applied card; the selection is included
await js(`document.getElementById('claude-input').focus()`);
await sleep(100);
ok(await js(`!document.getElementById('claude-selection').hidden`), 'the editor selection shows as a chip in the panel');
await js(`(() => { const i = document.getElementById('claude-input'); i.value = 'Thanks! What else?'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
await waitFor(`[...document.querySelectorAll('#claude-log .msg.assistant')].some(e => e.textContent.includes('I see you applied my edit'))`, 'feedback reply');
await busyDone();
ok(await js(`!!document.querySelector('#claude-log .msg.assistant li')`), 'replies render Markdown (list)');
const repliesBefore = await js(`document.querySelectorAll('#claude-log .msg.assistant').length`);
await js(`(() => { const i = document.getElementById('claude-input'); i.value = 'And now?'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
await waitFor(`document.querySelectorAll('#claude-log .msg.assistant').length > ${repliesBefore} && [...document.querySelectorAll('#claude-log .msg.assistant')].at(-1).textContent.includes('(post unchanged)')`, 'unchanged post marker');
await busyDone();
ok(true, 'an unchanged post is not sent again');

// 6. Title options
await tab('Publish check');
await clickText('#claude-intro .starters button', 'Title & description');
await waitFor(`!!document.querySelector('#claude-log .card.set_field')`, 'title card');
await busyDone();
await js(`[...document.querySelectorAll('#claude-log .card.set_field .option')][0].click()`);
await sleep(1500);
ok((await js(`document.getElementById('title').value`)) === 'Moving my site to Astro in a weekend', 'picking a title fills the title field');
ok(readFileSync(POST, 'utf8').includes('title: "Moving my site to Astro in a weekend"') || readFileSync(POST, 'utf8').includes('title: Moving my site to Astro in a weekend'), 'the new title is saved');

// 7. Outline → insert
await tab('Outline');
await clickText('#claude-intro .starters button', 'Suggest an outline');
await waitFor(`!!document.querySelector('#claude-log .card.insert_text')`, 'insert card');
await busyDone();
await shot('c3-cards');
await js(`[...document.querySelectorAll('#claude-log .card.insert_text button')].find(b => b.textContent === 'Insert').click()`);
await sleep(300);
const order = await js(`[...document.querySelectorAll('#editor .ProseMirror > *')].map(e => e.tagName + ':' + e.textContent.slice(0, 25))`);
const iBuild = order.findIndex((s) => s.includes('The build takes'));
ok(order[iBuild + 1]?.startsWith('H2:Why I moved') && order[iBuild + 3]?.startsWith('H2:What broke') && order.at(-1).startsWith('P:Next I want'), `insert lands right after the quoted paragraph (${order.join(' / ')})`);

// 8. Inline: select a sentence, Ctrl+J, pick "Tighten", accept the diff
await js(`(() => {
	const p = [...document.querySelectorAll('#editor .ProseMirror p')].find(p => p.textContent.startsWith('Next I want'));
	const r = document.createRange(); r.selectNodeContents(p);
	const s = getSelection(); s.removeAllRanges(); s.addRange(r);
	document.querySelector('#editor .ProseMirror').focus();
})()`);
await sleep(300);
await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'j', code: 'KeyJ', modifiers: 2, windowsVirtualKeyCode: 74 });
await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'j', code: 'KeyJ', modifiers: 2, windowsVirtualKeyCode: 74 });
await waitFor(`!!document.querySelector('.milkdown-ai-instruction [role=option]') && getComputedStyle(document.querySelector('.milkdown-ai-instruction')).display !== 'none'`, 'inline AI menu');
ok(true, 'Ctrl+J opens the inline Claude menu');
const labels = await js(`[...document.querySelectorAll('.milkdown-ai-instruction [role=option]')].map(e => e.textContent.trim())`);
ok(labels.includes('Tighten') && !labels.some((l) => /tone/i.test(l)), `custom suggestions shown (${labels.join(', ')})`);
await shot('c4-inline-menu');
await js(`[...document.querySelectorAll('.milkdown-ai-instruction [role=option]')].find(e => e.textContent.trim() === 'Tighten').click()`);
await waitFor(`!!document.querySelector('.milkdown-ai-diff-actions-btn-accept')`, 'diff review');
await sleep(300);
await shot('c5-inline-diff');
await click('.milkdown-ai-diff-actions-btn-accept');
await sleep(500);
const t2 = await editorText();
ok(t2.includes('It was easier than I expected.') && !t2.includes('Next I want to add comments'), 'accepting the inline diff replaces the selection');
await sleep(1500);

// 9. Reload: the conversation and card states persist
await navigate(page, `${BASE}/write?post=ai-test-post`);
await sleep(2500);
// Each chip ran in its own tab; the page reopens the last one used.
await waitFor(`document.querySelector('#claude-tabs [aria-selected=true]')?.textContent === 'Outline' && document.querySelectorAll('#claude-log .card').length === 1`, 'the Outline tab and its card after reload');
ok(await js(`document.querySelector('#claude-log .card.insert_text').classList.contains('applied')`), 'after a reload, the last tab used is open, with its card applied');
await tab('Publish check');
await waitFor(`!!document.querySelector('#claude-log .card.set_field')`, 'title card in Publish check');
ok(await js(`document.querySelector('#claude-log .card.set_field').classList.contains('applied')`), 'the Title & description chip ran in the Publish check tab');
await tab('Review');
await waitFor(`document.querySelectorAll('#claude-log .card').length === 2`, 'review cards');
ok(await js(`document.querySelector('#claude-log .card.suggest_edit').classList.contains('applied')`), 'the Review tab kept its cards and their states');
const meterLabel = () => js(`document.querySelector('#claude-cost .meter-label').textContent`);
ok(/^\d+(k)? · \$/.test(await meterLabel()) && (await js(`parseFloat(document.querySelector('#claude-cost .meter-fill').style.width) > 0`)), `the context meter shows the size, cost and a filling bar (${await meterLabel()})`);
await shot('c6-reloaded');

// 10. Compact on request, like /compact: a divider with the summary, a smaller context, and the next
//     message starts from the summary in a fresh history.
const header = () => js(`document.getElementById('claude-cost').dataset.context`);
const ctxOf = (t) => Number(t) || 0;
// A long message first, so there is something to compact in this tab.
await js(`(() => { const i = document.getElementById('claude-input'); i.value = 'Some notes: ' + 'the old build took ages. '.repeat(700); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
await waitFor(`document.getElementById('claude').classList.contains('busy')`, 'long message sent');
await busyDone();
const ctxBefore = ctxOf(await header());
ok(await js(`!document.getElementById('claude-compact').hidden`), 'a Compact button is shown once there is a conversation');
await click('#claude-compact');
await waitFor(`!!document.querySelector('#claude-log details.compacted')`, 'compacted divider');
await busyDone();
const divider = await js(`document.querySelector('#claude-log details.compacted summary').textContent`);
ok(/^Compacted · \d+k? → \d+k? tokens$/.test(divider), `the divider shows the sizes before and after (${divider})`);
await click('#claude-log details.compacted summary');
ok((await js(`document.querySelector('#claude-log details.compacted .compact-summary').textContent`)).includes('moved his site to Astro'), 'the summary opens under the divider');
ok(ctxOf(await header()) < ctxBefore, `the context shrinks (${ctxBefore} → ${ctxOf(await header())})`);
await js(`(() => { const i = document.getElementById('claude-input'); i.value = 'What next?'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
await waitFor(`[...document.querySelectorAll('#claude-log .msg.assistant')].some(e => e.textContent.includes('I have the summary'))`, 'reply after compaction');
await busyDone();
const sent = readFileSync(FAKE_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.body?.tools).at(-1).body.messages;
ok(sent.length === 1 && sent[0].content.includes('<conversation_summary>') && sent[0].content.includes('<body>'), 'the next message starts a fresh history with the summary and the full post');

// 11. Compact automatically when a turn's context passes the threshold (50k by default)
await js(`(() => { const i = document.getElementById('claude-input'); i.value = 'LONG CONTEXT please'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
await waitFor(`document.querySelectorAll('#claude-log details.compacted').length === 2`, 'automatic compaction');
await busyDone();
ok((await js(`[...document.querySelectorAll('#claude-log details.compacted summary')].at(-1).textContent`)).match(/^Conversation compacted · 6\dk → /), 'a long turn is compacted automatically');
await navigate(page, `${BASE}/write?post=ai-test-post`);
await sleep(2500);
ok((await js(`document.querySelectorAll('#claude-log details.compacted').length`)) === 2, 'compactions are still shown after a reload');
await shot('c7-compacted');

// Helpers for the reply-handling checks below
const say = (t) => js(`(() => { const i = document.getElementById('claude-input'); i.value = ${JSON.stringify(t)}; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
const lastSent = () => readFileSync(FAKE_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.body?.tools).at(-1).body.messages;
const textOf = (m) => (typeof m.content === 'string' ? m.content : m.content.map((c) => c.text ?? '').join(''));
const replyDone = (marker) => waitFor(`[...document.querySelectorAll('#claude-log .msg.assistant')].some(e => e.textContent.includes(${JSON.stringify(marker)}))`, `reply with ${marker}`, 20000);
const openOther = () => js(`[...document.querySelectorAll('#lists a')].find(a => !a.href.includes('ai-test-post')).click()`);
const openTest = () => js(`[...document.querySelectorAll('#lists a')].find(a => a.href.includes('ai-test-post')).click()`);
const notes = () => js(`[...document.querySelectorAll('#claude-log .msg.note')].map(n => n.textContent)`);

// 12. Leaving the post mid-reply doesn't stop it; coming back shows it still answering, then finished
await say('SLOW one, then I leave');
await waitFor(`[...document.querySelectorAll('#claude-log .msg.assistant')].some(e => e.textContent.includes('word2'))`, 'slow reply started');
ok((await js(`document.querySelector('#claude-log > :last-child').classList.contains('thinking')`)), 'a working line stays at the bottom after the first words');
await openOther();
await sleep(1500);
await openTest();
await sleep(1200);
ok(await js(`document.getElementById('claude').classList.contains('busy') && ['Still answering…', 'Writing…'].includes(document.querySelector('#claude-log .msg.thinking')?.textContent)`), 'back on the post, the reply is still running');
await replyDone('END.');
await busyDone();
ok(!(await notes()).includes('Stopped.'), 'switching posts did not stop the reply');

// 13. A reload mid-reply re-attaches too
await say('SLOW two, then I reload');
await waitFor(`[...document.querySelectorAll('#claude-log .msg.assistant')].some(e => e.textContent.includes('word2') && !e.textContent.includes('END'))`, 'second slow reply started');
await navigate(page, `${BASE}/write?post=ai-test-post`);
await sleep(2500);
await replyDone('END.');
await busyDone();
ok(!(await notes()).includes('Stopped.'), 'a reload did not stop the reply, and the panel picked it up again');

// 14. Scrolling up while it streams: no jumping, and "↓ New" brings him back
await say('SLOW three, I scroll up');
await waitFor(`[...document.querySelectorAll('#claude-log .msg.assistant')].some(e => e.textContent.includes('word2') && !e.textContent.includes('END'))`, 'third slow reply started');
await js(`(() => { const l = document.getElementById('claude-log'); l.scrollTop = 0; l.dispatchEvent(new Event('scroll')); })()`);
await sleep(1200);
ok((await js(`document.getElementById('claude-log').scrollTop`)) < 50, 'the chat stays where he scrolled to while the reply streams');
ok(await js(`!document.getElementById('claude-jump').hidden`), '"↓ New" appears');
await click('#claude-jump');
await sleep(200);
ok(await js(`(() => { const l = document.getElementById('claude-log'); return l.scrollHeight - l.scrollTop - l.clientHeight < 48; })()`), '"↓ New" scrolls to the latest');
await replyDone('END.');
await busyDone();

// 15. Stop, then Retry: the stopped message is sent again, not duplicated
await say('SLOW four, stop me');
await waitFor(`[...document.querySelectorAll('#claude-log .msg.assistant')].some(e => e.textContent.includes('word2') && !e.textContent.includes('END'))`, 'fourth slow reply started');
await click('#claude-stop');
await waitFor(`[...document.querySelectorAll('#claude-log .msg.note')].some(n => n.textContent === 'Stopped.')`, 'stopped note', 10000);
await busyDone();
const retry = await js(`(() => { const t = [...document.querySelectorAll('#claude-log .turn.mine')].at(-1); const b = [...t.querySelectorAll('.msg-actions button')].find(b => b.textContent === 'Retry'); return !!b && getComputedStyle(t.querySelector('.msg-actions')).opacity === '1'; })()`);
ok(retry, 'after a stop, Retry shows on the stopped message without hovering');
await js(`[...[...document.querySelectorAll('#claude-log .turn.mine')].at(-1).querySelectorAll('.msg-actions button')].find(b => b.textContent === 'Retry').click()`);
await waitFor(`document.getElementById('claude').classList.contains('busy')`, 'retry started');
await busyDone(20000);
const afterRetry = lastSent();
ok(afterRetry.filter((m) => m.role === 'user' && textOf(m).includes('SLOW four, stop me')).length === 1, 'the retried message reached Claude once, not twice');
ok((await js(`[...document.querySelectorAll('#claude-log .msg.user')].filter(e => e.textContent.includes('SLOW four')).length`)) === 1 && !(await notes()).includes('Stopped.'), 'the panel shows the message once, without the stopped reply');

// 16. Copy is offered on replies
ok(await js(`[...document.querySelectorAll('#claude-log .turn.theirs .msg-actions button')].some(b => b.textContent === 'Copy')`), 'replies have a Copy button');

// 17. Edit an earlier message (the first since the last compaction): confirm, then everything after it goes
const firstMine = await js(`(() => { const items = [...document.querySelectorAll('#claude-log > *')]; const lastC = items.findLastIndex(e => e.matches('details.compacted')); return items.slice(lastC + 1).filter(e => e.matches('.turn.mine')).length; })()`);
ok(firstMine >= 2, `several messages since the last compaction (${firstMine})`);
ok(await js(`(() => { const t = [...document.querySelectorAll('#claude-log details.compacted')]; const before = t.length ? [...document.querySelectorAll('#claude-log > *')].slice(0, [...document.querySelectorAll('#claude-log > *')].indexOf(t.at(-1))) : []; return before.filter(e => e.matches('.turn.mine')).every(e => ![...e.querySelectorAll('button')].some(b => b.textContent === 'Edit')); })()`), 'messages from before a compaction have no Edit');
await js(`(() => { const items = [...document.querySelectorAll('#claude-log > *')]; const lastC = items.findLastIndex(e => e.matches('details.compacted')); const t = items.slice(lastC + 1).find(e => e.matches('.turn.mine')); [...t.querySelectorAll('.msg-actions button')].find(b => b.textContent === 'Edit').click(); })()`);
ok(await js(`!!document.querySelector('#claude-log .edit-box textarea')`), 'Edit opens the message in a text box');
await js(`(() => { const ta = document.querySelector('#claude-log .edit-box textarea'); ta.value = 'EDITED: what is the strongest section?'; ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
await waitFor(`document.getElementById('confirm-dialog').open`, 'edit confirmation');
ok((await js(`document.getElementById('confirm-body').textContent`)).includes('removed'), 'editing an earlier message asks first, saying what is removed');
await click('#confirm-ok');
await waitFor(`[...document.querySelectorAll('#claude-log .msg.user')].some(e => e.textContent.startsWith('EDITED'))`, 'edited message shown');
await busyDone();
ok((await js(`[...document.querySelectorAll('#claude-log .msg.user')].map(e => e.textContent)`)).at(-1).startsWith('EDITED') && !(await js(`document.getElementById('claude-log').textContent`)).includes('SLOW'), 'the edited message replaces it, and the later messages are gone');
const afterEdit = lastSent();
ok(textOf(afterEdit.at(-1)).includes('EDITED') && !afterEdit.some((m) => textOf(m).includes('SLOW')), 'Claude is sent the edited message without the removed branch');
await navigate(page, `${BASE}/write?post=ai-test-post`);
await sleep(2500);
ok(!(await js(`document.getElementById('claude-log').textContent`)).includes('SLOW'), 'the rewind is saved: a reload shows the edited conversation');
await shot('c8-edited');

// 18. Cards that change structure: a list becomes numbered with its conclusion on its own line,
//     a bullet is removed (no empty bullet left), Apply all, and Undo.
await api(`/post?slug=${SLUG}`, 'PUT', {
	data: { title: 'AI test post', description: 'Testing Claude' },
	body: "Intro paragraph that rambles a bit.\n\n- One idea: a picker.\n- What I cared about:\n  - Switching should be quick and easy.\n  - I should see which accounts are available.\n  - It should feel like part of YouTube itself. So the switcher went into YouTube's own header.\n- Remove me please.\n- The split: Hyprland makes the windows act like one.\n",
});
await navigate(page, `${BASE}/write?post=ai-test-post`);
await sleep(2500);
await js(`(() => { const i = document.getElementById('claude-input'); i.value = 'STRUCTURE please'; document.getElementById('claude-form').requestSubmit(); })()`);
await waitFor(`document.querySelectorAll('#claude-log .card.suggest_edit.open').length === 3`, 'three structural cards');
await busyDone();
await sleep(300);
ok(await js(`[...document.querySelectorAll('#claude-log .card.open .card-kind')].some(k => k.textContent === 'Remove') && [...document.querySelectorAll('#claude-log .card.open [data-act=apply]')].some(b => b.textContent === 'Remove')`), 'a removal card says so');
ok(await js(`(() => { const d = [...document.querySelectorAll('#claude-log .card.open .diff')].at(-1); return !!d && d.querySelector('del')?.textContent.includes('rambles') && d.querySelector('ins')?.textContent.includes('short'); })()`), 'an edit shows removed words struck through and new words highlighted');
const allBtn = `[...document.querySelectorAll('#claude-log .card-group button')].find(b => b.textContent === 'Apply all 3 edits')`;
ok(await js(`!!${allBtn}`), '"Apply all 3 edits" is offered after the reply');
await shot('c9-structure-cards');
await js(`${allBtn}.click()`);
await sleep(1800);
const saved = readFileSync(POST, 'utf8');
ok(/\n\s*1\. Switching should be quick and easy\.\n\s*2\. I should see/.test(saved), 'bullets became a numbered list in the saved Markdown');
ok(/\n\s*So the switcher went into YouTube's own header\./.test(saved) && !saved.includes('itself. So the switcher'), 'the conclusion is its own paragraph, not stuck onto point 3');
ok(!saved.includes('\\.') && !saved.includes('Remove me please'), 'no escaped numbers, and the removed bullet is gone');
ok(!/^\s*[-*]\s*$/m.test(saved), 'no empty bullet left behind');
ok(saved.includes('A short intro.') && saved.includes('- The split: Hyprland'), 'the inline edit applied, and the rest of the list is untouched');
ok(await js(`document.querySelectorAll('#claude-log .card.suggest_edit.applied').length >= 3 && !document.querySelector('#claude-log .card-group [data-act=apply-all]')`), 'all three cards show as applied, and Apply all is gone');
await shot('c10-structure-applied');
// Undo the last one (post unchanged since: exact), then the first (post changed since: found and swapped back).
const undoOn = (quoteStart) => js(`(() => { const c = [...document.querySelectorAll('#claude-log .card.suggest_edit.applied')].find(c => c.querySelector('.diff, .before')?.textContent.includes(${JSON.stringify(quoteStart)})); [...c.querySelectorAll('button')].find(b => b.textContent === 'Undo').click(); })()`);
await undoOn('rambles');
await sleep(300);
ok((await editorText()).includes('Intro paragraph that rambles a bit.'), 'Undo puts the old text back');
await undoOn('Switching');
await sleep(1800);
const undone = readFileSync(POST, 'utf8');
ok(/- Switching should be quick and easy\./.test(undone) && !/1\. Switching/.test(undone), 'Undo of the list change brings the bullets back');
ok(await js(`document.querySelectorAll('#claude-log .card.suggest_edit.open').length === 2`), 'undone cards are open again');

// 19. Tabs: each job has its own conversation, model and effort; all of them share the brief.
const PROFILE = join(ROOT, '.writer/profile.md');
const BRIEF = join(ROOT, '.writer/briefs', `${SLUG}.md`);
// Without this test's line, even if a crashed run left it behind; put back as it was at the end.
const profileBefore = existsSync(PROFILE) ? readFileSync(PROFILE, 'utf8').replace(/^- E2E: .*\n/gm, '') : null;
if (profileBefore !== null) writeFileSync(PROFILE, profileBefore);
const sentTo = () => readFileSync(FAKE_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.body?.tools).at(-1).body;
await tab('Interview');
await sleep(500);
ok(await js(`document.querySelector('#claude-tabs [aria-selected=true]').textContent === 'Interview' && !document.getElementById('claude-intro').hidden`), 'the Interview tab opens empty, with its intro');
ok(await js(`document.getElementById('claude-menu-info').textContent === 'Interview tab · Claude Sonnet, low effort'`), 'the ⋯ menu names the tab\'s model and effort (Sonnet, low)');
await js(`[...document.querySelectorAll('#claude-intro .starters button')].find(b => b.textContent === 'Interview me').click()`);
await waitFor(`document.querySelectorAll('#claude-log .brief-note').length >= 2`, 'brief notes in the chat');
await busyDone();
const interviewReq = sentTo();
ok(interviewReq.model === 'claude-sonnet-5-5' && interviewReq.output_config?.effort === 'low', `Interview runs on Sonnet at low effort (${interviewReq.model}, ${interviewReq.output_config?.effort})`);
ok(interviewReq.tools.map((t) => t.name).sort().join() === 'update_brief,update_profile', 'Interview gets only the brief and profile tools');
ok(readFileSync(BRIEF, 'utf8').includes('- He moved the site in one weekend.'), 'the fact is saved in the brief file');
ok(readFileSync(PROFILE, 'utf8').includes('E2E: writes on a test laptop'), 'the setup fact is saved in the profile');
ok(await js(`[...document.querySelectorAll('#claude-log .brief-note')].some(n => n.textContent.includes('Brief · Facts') && n.textContent.includes('one weekend'))`), 'the chat shows what was noted');
ok((await js(`[...document.querySelectorAll('#claude-log > details.brief-notes summary')].map(s => s.textContent).join('|')`)) === 'Noted 1 thing in the brief and 1 thing about you', 'the turn\'s notes are one line: "Noted 1 thing in the brief and 1 thing about you"');
await shot('c11-interview');
// Another tab reads the brief without the interview's conversation.
await tab('Chat');
await waitFor(`document.querySelector('#claude-tabs [aria-selected=true]').textContent === 'Chat'`, 'chat tab');
await sleep(600);
await js(`(() => { const i = document.getElementById('claude-input'); i.value = 'BRIEF CHECK'; document.getElementById('claude-form').requestSubmit(); })()`);
await waitFor(`document.getElementById('claude-log').textContent.includes('Brief says') || document.getElementById('claude-log').textContent.includes('Brief is silent')`, 'brief check reply');
await busyDone();
ok((await js(`document.getElementById('claude-log').textContent`)).includes('Brief says: one weekend.'), 'the Chat tab sees the brief the Interview tab wrote');
ok(await js(`document.querySelector('#claude-tabs button[data-mode=interview]').classList.contains('has')`), 'the Interview tab is marked as having a conversation');
// Review: Opus at high effort, cards only.
await tab('Review');
await sleep(800);
ok(await js(`document.getElementById('claude-menu-info').textContent === 'Review tab · Claude Opus, high effort'`), 'Review shows Opus, high');
// The brief, by hand.
await click('#claude-brief');
await waitFor(`!document.getElementById('claude-notes').hidden && document.getElementById('claude-notes-text').value.includes('one weekend')`, 'brief editor');
await js(`(() => { const t = document.getElementById('claude-notes-text'); t.value = t.value.replace('- He moved the site in one weekend.', '- He moved the site in one weekend.\\n- Typed by hand.'); t.dispatchEvent(new Event('input')); })()`);
await click('#claude-notes-close');
await sleep(500);
ok(readFileSync(BRIEF, 'utf8').includes('- Typed by hand.') && (await js(`document.getElementById('claude-notes').hidden`)), 'edits to the brief save when it closes');
await shot('c12-review-tab');
// Dismiss only hides a card; "Don't suggest again" puts it under Rejected.
await tab('Chat');
await sleep(800);
await js(`(() => { const i = document.getElementById('claude-input'); i.value = 'STRUCTURE again'; document.getElementById('claude-form').requestSubmit(); })()`);
await waitFor(`document.querySelectorAll('#claude-log .card.suggest_edit.open').length === 3`, 'cards to dismiss');
await busyDone();
await js(`(() => { const c = [...document.querySelectorAll('#claude-log .card.suggest_edit.open')].find(c => c.textContent.includes('Remove me please')); [...c.querySelectorAll('button')].find(b => b.textContent === 'Dismiss').click(); })()`);
await sleep(500);
const rejectedLine = () => /## Rejected\n(_.*_\n)?- suggest_edit on "Remove me please\./.test(readFileSync(BRIEF, 'utf8'));
ok(!rejectedLine() && (await js(`[...document.querySelectorAll('#claude-log .card.dismissed')].some(c => c.textContent.includes('Remove me please') && c.querySelector('.card-never'))`)), 'Dismiss only sets a card aside: nothing goes under Rejected, and the card offers "Don\'t suggest again"');
await js(`[...[...document.querySelectorAll('#claude-log .card.dismissed')].find(c => c.textContent.includes('Remove me please')).querySelectorAll('.card-never')].find(b => b.textContent === "Don't suggest again").click()`);
await sleep(500);
ok(rejectedLine() && (await js(`[...document.querySelectorAll('#claude-log .card.dismissed')].find(c => c.textContent.includes('Remove me please')).textContent.includes('not again')`)), '"Don\'t suggest again" lists it under Rejected in the brief');
// To do (decision 0015): "Save for later" on a dismissed card, Claude noting what he puts off,
// adding and ticking off by hand, and the list in Publish check.
const todoSection = () => (readFileSync(BRIEF, 'utf8').match(/## To do\n(?:_.*_\n)?((?:- .*\n)*)/)?.[1] ?? '');
const doneSection = () => (readFileSync(BRIEF, 'utf8').match(/## Done\n(?:_.*_\n)?((?:- .*\n)*)/)?.[1] ?? '');
const todoCount = () => js(`(() => { const c = document.getElementById('claude-todo-count'); return c.hidden ? 0 : Number(c.textContent); })()`);
await js(`(() => { const c = [...document.querySelectorAll('#claude-log .card.suggest_edit.open')].find(c => c.textContent.includes('Intro paragraph that rambles')); [...c.querySelectorAll('button')].find(b => b.textContent === 'Dismiss').click(); })()`);
await sleep(400);
ok(await js(`[...[...document.querySelectorAll('#claude-log .card.dismissed')].find(c => c.textContent.includes('Intro paragraph that rambles')).querySelectorAll('.card-never')].map(b => b.textContent).join() === "Save for later,Don't suggest again"`), 'a dismissed card offers "Save for later" next to "Don\'t suggest again"');
await js(`[...[...document.querySelectorAll('#claude-log .card.dismissed')].find(c => c.textContent.includes('Intro paragraph that rambles')).querySelectorAll('.card-never')].find(b => b.textContent === 'Save for later').click()`);
await waitFor(`document.getElementById('claude-todo-count').textContent === '1'`, 'To do count 1');
ok(todoSection().includes('- [ ] Change "Intro paragraph that rambles a bit." to "A short intro.": Tighter.') && (await js(`[...document.querySelectorAll('#claude-log .card.dismissed')].find(c => c.textContent.includes('Intro paragraph that rambles')).textContent.includes('in To do') && !document.querySelector('#claude-log .card.dismissed .card-never + .card-never')`)) === true, '"Save for later" puts the card under To do in the brief, and the panel shows a count');
await js(`(() => { const i = document.getElementById('claude-input'); i.value = "Good idea, I'll record that GIF LATER please"; document.getElementById('claude-form').requestSubmit(); })()`);
await waitFor(`[...document.querySelectorAll('#claude-log .brief-note')].some(n => n.textContent.includes('To do'))`, 'Claude notes a to-do');
await busyDone();
await waitFor(`document.getElementById('claude-todo-count').textContent === '2'`, 'To do count 2');
ok(todoSection().includes('E2E: record a GIF of the switcher'), 'what he puts off in a chat, Claude adds to To do, and the count follows');
const lastBody = readFileSync(FAKE_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.body?.tools).at(-1).body;
ok(JSON.stringify(lastBody.system).includes('To do is his list of work for this post'), 'Claude is told what To do is for');
await click('#claude-todo');
await waitFor(`!document.getElementById('claude-todo-panel').hidden && document.querySelectorAll('#claude-todo-list li:not(.empty)').length === 2`, 'To do list');
await js(`(() => { const i = document.getElementById('claude-todo-input'); i.value = 'E2E: typed to-do'; document.getElementById('claude-todo-add').requestSubmit(); })()`);
await waitFor(`document.querySelectorAll('#claude-todo-list li:not(.empty)').length === 3`, 'added by hand');
await sleep(300);
ok(todoSection().includes('E2E: typed to-do') && (await todoCount()) === 3, 'he can add to-dos by hand');
await shot('c16-todo');
const tick = (text) => js(`[...document.querySelectorAll('#claude-todo-list li')].find(l => l.textContent.includes(${JSON.stringify(text)})).querySelector('input').click()`);
await tick('record a GIF');
await waitFor(`document.getElementById('claude-todo-count').textContent === '2'`, 'ticked');
await sleep(300);
ok(!todoSection().includes('record a GIF') && doneSection().includes('- [x] E2E: record a GIF') && (await js(`[...document.querySelectorAll('#claude-todo-list li.done')].some(l => l.textContent.includes('record a GIF'))`)), 'ticking an item moves it to Done in the brief, shown struck through (ASH-72)');
await click('#claude-todo-close');
await click('#claude-todo');
await waitFor(`!document.getElementById('claude-todo-panel').hidden && !!document.querySelector('#claude-todo-list li.done')`, 'reopened list');
ok((await js(`[...document.querySelectorAll('#claude-todo-list li.done')].some(l => l.textContent.includes('record a GIF') && l.querySelector('input').checked)`)) === true, '…and it is still there, ticked, when the list is opened again');
await tick('record a GIF');
await waitFor(`document.getElementById('claude-todo-count').textContent === '3'`, 'unticked');
await sleep(300);
ok(todoSection().includes('record a GIF') && !doneSection().includes('record a GIF'), 'unticking puts it back');
await tick('record a GIF');
await waitFor(`document.getElementById('claude-todo-count').textContent === '2'`, 'ticked again');
await click('#claude-todo-close');
// [x] in the brief ticks one off too.
await click('#claude-brief');
await waitFor(`!document.getElementById('claude-notes').hidden && document.getElementById('claude-notes-text').value.includes('- [ ] E2E: typed to-do')`, 'brief with boxes');
await js(`(() => { const t = document.getElementById('claude-notes-text'); t.value = t.value.replace('- [ ] E2E: typed to-do', '- [x] E2E: typed to-do'); t.dispatchEvent(new Event('input')); })()`);
await click('#claude-notes-close');
await waitFor(`document.getElementById('claude-todo-count').textContent === '1'`, 'ticked in the brief');
ok(!todoSection().includes('typed to-do') && doneSection().includes('typed to-do'), 'writing [x] in the brief moves an item to Done');
await tab('Publish check');
await waitFor(`!!document.querySelector('#claude-check details.todo')`, 'To do in Publish check');
ok((await js(`document.querySelector('#claude-check details.todo summary').textContent`)) === 'To do: 1 item left', 'Publish check lists what To do still holds');
await shot('c17-publish-todo');
const tabsOver = await js(`(() => { const t = document.getElementById('claude-tabs'); return t.scrollWidth - t.clientWidth; })()`);
ok(tabsOver <= 1, `every tab still fits beside To do and Brief, without scrolling (${tabsOver}px over)`);
await js(`[...document.querySelectorAll('#claude-check details.todo button')].find(b => b.textContent === 'Done').click()`);
await waitFor(`!document.querySelector('#claude-check details.todo') && document.getElementById('claude-todo-count').hidden`, 'all done');
for (let t = 0; t < 30 && todoSection() !== ''; t++) await sleep(100);
ok(todoSection() === '' && doneSection().includes('record a GIF'), `…and Done there ticks it off (${JSON.stringify(todoSection())})`);
await tab('Chat');
await sleep(500);
// Claude repeating its whole answer after a tool call shows it once, keeping anything new after it.
await js(`(() => { const i = document.getElementById('claude-input'); i.value = 'ECHO please'; document.getElementById('claude-form').requestSubmit(); })()`);
await waitFor(`document.getElementById('claude-log').textContent.includes('One more thing: add a GIF.')`, 'the echoed reply');
await busyDone();
const echoCount = () => js(`document.getElementById('claude-log').textContent.split('The opening works, the ending is missing').length - 1`);
ok((await echoCount()) === 1, 'a reply Claude repeats after a tool call is shown once, with the new sentence kept');
await navigate(page, `${BASE}/write?post=${SLUG}`);
await sleep(2500);
await tab('Chat');
await sleep(800);
ok((await echoCount()) === 1, '…and saved once');
// New chat archives; Past chats can view, reopen and delete.
const chatMessages = await js(`document.querySelectorAll('#claude-log .msg.user').length`);
await click('#claude-new');
await waitFor(`!document.getElementById('claude-intro').hidden && !document.querySelector('#claude-log .msg')`, 'fresh chat');
ok(true, 'New chat empties the tab');
await click('#claude-history');
await waitFor(`document.querySelectorAll('#claude-archive .archive-row').length === 1`, 'one past chat');
ok((await js(`document.querySelector('#claude-archive .archive-row').textContent`)).includes(`Chat · ${chatMessages} message`), 'Past chats lists it with its tab and size');
await js(`[...document.querySelectorAll('#claude-archive .archive-row button')].find(b => b.textContent === 'View').click()`);
await waitFor(`document.querySelectorAll('#claude-archive .archive-log .msg.user').length === ${chatMessages}`, 'archived conversation shown');
ok(await js(`!document.querySelector('#claude-archive .archive-log .card-actions') && !document.querySelector('#claude-archive .archive-log .msg-actions')`), 'a past chat is read-only (no Apply or Edit)');
await shot('c13-past-chat');
await js(`[...document.querySelectorAll('#claude-archive button')].find(b => b.textContent === '← Past chats').click()`);
await waitFor(`document.querySelectorAll('#claude-archive .archive-row').length === 1`, 'list again');
await js(`[...document.querySelectorAll('#claude-archive .archive-row button')].find(b => b.textContent === 'Reopen').click()`);
await waitFor(`document.querySelectorAll('#claude-log .msg.user').length === ${chatMessages}`, 'reopened');
ok(await js(`document.getElementById('claude-archive').hidden`), 'Reopen brings the conversation back into the tab');
await click('#claude-new');
await sleep(500);
await click('#claude-history');
await waitFor(`document.querySelectorAll('#claude-archive .archive-row').length === 1`, 'archived again');
await js(`[...document.querySelectorAll('#claude-archive .archive-row button')].find(b => b.textContent === 'Delete').click()`);
await waitFor(`document.getElementById('confirm-dialog').open`, 'delete confirmation');
await click('#confirm-ok');
await waitFor(`!!document.querySelector('#claude-archive .hint') && !document.querySelector('#claude-archive .archive-row')`, 'deleted');
ok(true, 'deleting a past chat asks first, then removes it');
await click('#claude-archive-close');
// Editing a message takes back what it noted in the brief.
await tab('Interview');
await waitFor(`document.querySelectorAll('#claude-log .msg.user').length === 1`, 'interview conversation');
await js(`[...document.querySelector('#claude-log .turn.mine').querySelectorAll('.msg-actions button')].find(b => b.textContent === 'Edit').click()`);
await js(`(() => { const ta = document.querySelector('#claude-log .edit-box textarea'); ta.value = 'Ask me about the build instead.'; ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
await waitFor(`[...document.querySelectorAll('#claude-log .msg.user')].some(e => e.textContent.startsWith('Ask me about the build'))`, 'edited interview message');
await busyDone();
ok(!readFileSync(BRIEF, 'utf8').includes('one weekend') && !readFileSync(PROFILE, 'utf8').includes('E2E: writes on a test laptop'), 'editing the message takes its notes back out of the brief and profile');
ok(readFileSync(BRIEF, 'utf8').includes('- Typed by hand.'), 'what he typed into the brief stays');
// 20. Polish: passages marked in the post, live "Outdated", ↑ to edit, search, the meter, and the
//     quick check (whose findings go to Claude instead of being repeated by it).
await api(`/post?slug=${SLUG}`, 'PUT', {
	data: { title: 'AI test post', description: '' },
	body: "Intro paragraph that rambles a bit.\n\n- One idea: a picker.\n- What I cared about:\n  - Switching should be quick and easy.\n  - I should see which accounts are available.\n  - It should feel like part of YouTube itself. So the switcher went into YouTube's own header.\n- Remove me please.\n- 1\\. Escaped by mistake.\n\nTwo  spaces here.\n",
});
await navigate(page, `${BASE}/write?post=ai-test-post`);
await sleep(2500);
await tab('Chat');
await js(`(() => { const i = document.getElementById('claude-input'); i.value = 'STRUCTURE marks'; document.getElementById('claude-form').requestSubmit(); })()`);
await waitFor(`document.querySelectorAll('#claude-log .card.suggest_edit.open').length === 3`, 'three open cards');
await busyDone();
await sleep(400);
const pending = () => js(`CSS.highlights.get('claude-pending')?.size ?? 0`);
ok((await pending()) === 3, `each open card's passage is marked in the post (${await pending()})`);
await js(`[...document.querySelectorAll('#claude-log .card.open')].find(c => c.textContent.includes('Intro paragraph')).dispatchEvent(new MouseEvent('mouseenter'))`);
ok((await js(`[...CSS.highlights.get('claude-focus') ?? []].map(r => r.toString()).join()`)) === 'Intro paragraph that rambles a bit.', 'pointing at a card lights up its passage');
await shot('c14-passage-marks');
await js(`[...document.querySelectorAll('#claude-log .card.open')].find(c => c.textContent.includes('Intro paragraph')).dispatchEvent(new MouseEvent('mouseleave'))`);
ok(!(await js(`CSS.highlights.has('claude-focus')`)), 'and stops when the pointer leaves');
// He rewrites the intro: its card is outdated straight away, not only when Apply is pressed.
await js(`(() => {
	const p = [...document.querySelectorAll('#editor .ProseMirror p')].find(p => p.textContent.startsWith('Intro paragraph'));
	const r = document.createRange(); r.selectNodeContents(p);
	const s = getSelection(); s.removeAllRanges(); s.addRange(r);
	document.querySelector('#editor .ProseMirror').focus();
})()`);
await page.send('Input.insertText', { text: 'A new intro I wrote.' });
await waitFor(`document.querySelectorAll('#claude-log .card.outdated').length === 1`, 'outdated card');
ok(await js(`(() => { const c = document.querySelector('#claude-log .card.outdated'); return c.textContent.includes('Intro paragraph') && c.querySelector('button.primary').disabled; })()`), 'a card whose passage changed shows Outdated at once, with Apply disabled');
ok((await pending()) === 2, 'and its passage is no longer marked');
// ↑ in the empty box edits the last message.
await js(`(() => { const i = document.getElementById('claude-input'); i.value = ''; i.focus(); i.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })); })()`);
await waitFor(`!!document.querySelector('#claude-log .edit-box textarea')`, 'edit box');
ok((await js(`document.querySelector('#claude-log .edit-box textarea').value`)) === 'STRUCTURE marks', '↑ in an empty box edits your last message');
await js(`document.querySelector('#claude-log .edit-box textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
// Search in the chat.
await js(`document.getElementById('claude-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true }))`);
ok(await js(`!document.getElementById('claude-search').hidden && document.activeElement.id === 'claude-search-input'`), 'Ctrl+F in the panel opens search');
await js(`(() => { const s = document.getElementById('claude-search-input'); s.value = 'switcher'; s.dispatchEvent(new Event('input')); })()`);
await sleep(200);
const count = await js(`document.getElementById('claude-search-count').textContent`);
ok(/^1 of [1-9]\d*$/.test(count) && (await js(`CSS.highlights.get('claude-search-now')?.size`)) === 1, `matches are counted and highlighted (${count})`);
await shot('c15-search');
await js(`document.getElementById('claude-search-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
ok(await js(`document.getElementById('claude-search').hidden && !CSS.highlights.has('claude-search')`), 'Esc closes search and clears its highlights');
// The meter.
await js(`document.getElementById('claude-cost').dispatchEvent(new MouseEvent('mouseenter'))`);
await waitFor(`document.getElementById('claude-cost').title.startsWith('Your next message in Chat sends about')`, 'meter');
const meterText = await js(`document.getElementById('claude-cost').title`);
ok(/The conversation so far: \d/.test(meterText) && /Brief: ≈\d+ \(unchanged, not sent again\)/.test(meterText) && /Post: ≈\d+.*\(changed, sent again\)/.test(meterText), `the meter says what the next message sends (${meterText.split('\n').slice(1, 5).join(' | ')})`);
// The quick check, in the Review tab.
await tab('Review');
await waitFor(`!document.getElementById('claude-check').hidden`, 'quick check');
const summary = await js(`document.querySelector('#claude-check summary').textContent`);
ok(summary === 'Quick check: 3 things to fix', `the quick check finds the escaped number, the double space and the missing description (${summary})`);
ok(await js(`document.getElementById('claude-check') && (() => { const tabs = document.querySelector('#claude-tabs [aria-selected=true]').dataset.mode; return tabs === 'review'; })()`), 'it shows in the Review tab');
await js(`document.querySelector('#claude-check summary').click()`);
await shot('c16-quick-check');
await clickText('#claude-starters button', 'Review draft');
await waitFor(`document.getElementById('claude').classList.contains('busy')`, 'review sent');
await busyDone();
const reviewSent = JSON.stringify(
	readFileSync(FAKE_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => JSON.stringify(r.body?.messages?.at(-1) ?? '').includes('Review this draft.')).at(-1)?.body.messages.at(-1),
);
ok(reviewSent.includes('<quick_check>') && reviewSent.includes('escaped number'), 'its findings go to Claude so it does not repeat them');
await tab('Chat');
ok(await js(`document.getElementById('claude-check').hidden`), 'the Chat tab has no quick check');

// 21. The calmer header and starters (ASH-63).
ok(await js(`!document.getElementById('claude-actions') && !document.querySelector('.pane-head > #claude-new, .pane-head > #claude-history, .pane-head > #claude-find, .pane-head > #claude-compact')`), 'the chip row and the header buttons are gone');
ok(await js(`document.getElementById('claude-starters').hidden`), 'Chat has no starters, so no starter row');
await js(`document.getElementById('claude-more').click()`);
await sleep(150);
ok(await js(`!document.getElementById('claude-menu').hidden && document.activeElement?.id === 'claude-new' && document.getElementById('claude-more').getAttribute('aria-expanded') === 'true'`), 'the ⋯ menu opens with focus on New chat');
ok((await js(`[...document.querySelectorAll('#claude-menu [role=menuitem]')].filter(b => !b.hidden).map(b => b.textContent.split(' ')[0]).join()`)) === 'New,Past,Compact,Search', 'it holds New chat, Past chats, Compact and Search');
await shot('c18-menu');
await key('ArrowDown', 'ArrowDown', 0, 40);
ok(await js(`document.activeElement?.id === 'claude-history'`), 'arrow keys move through the menu');
await key('Escape', 'Escape', 0, 27);
await sleep(100);
ok(await js(`document.getElementById('claude-menu').hidden && document.activeElement?.id === 'claude-more'`), 'Esc closes it and returns focus to ⋯');
await js(`document.getElementById('claude-more').click()`);
await js(`document.getElementById('claude-find').click()`);
await sleep(150);
ok(await js(`document.getElementById('claude-menu').hidden && !document.getElementById('claude-search').hidden`), 'choosing Search closes the menu and opens search');
await js(`document.getElementById('claude-search-close').click()`);
ok((await js(`document.getElementById('claude-cost').getAttribute('role')`)) === 'meter' && (await js(`document.getElementById('claude-cost').title`)).includes('Chat tab: Claude Opus'), 'the meter is a meter, and its hover text names the model');
// Badges: Review has open cards; a reply that finishes in another tab gets a dot.
ok(await js(`Number(document.querySelector('#claude-tabs [data-mode=review]').dataset.count) > 0`), `a tab with open suggestions shows their count (${await js(`document.querySelector('#claude-tabs [data-mode=review]').dataset.count`)})`);
await js(`(() => { const i = document.getElementById('claude-input'); i.value = 'SLOW please'; document.getElementById('claude-form').requestSubmit(); })()`);
await waitFor(`document.getElementById('claude').classList.contains('busy')`, 'slow reply started');
await tab('Review');
await waitFor(`document.querySelector('#claude-tabs [data-mode=chat]').classList.contains('answering')`, 'Chat marked answering', 4000);
await waitFor(`document.querySelector('#claude-tabs [data-mode=chat]').classList.contains('unseen')`, 'Chat marked unseen', 15000);
ok(true, 'a reply that finishes in another tab marks that tab');
await shot('c19-badges');
ok(await js(`!document.getElementById('claude-starters').hidden && [...document.querySelectorAll('#claude-starters button')].map(b => b.textContent).join() === 'Review draft'`), 'a tab with a conversation shows only its own starters above the box');
await js(`document.querySelector('#claude-tabs [aria-selected=true]').focus()`);
await key('ArrowLeft', 'ArrowLeft', 0, 37);
await waitFor(`document.querySelector('#claude-tabs [aria-selected=true]')?.dataset.mode === 'draft'`, 'ArrowLeft', 3000);
await key('Home', 'Home', 0, 36);
await waitFor(`document.querySelector('#claude-tabs [aria-selected=true]')?.dataset.mode === 'chat'`, 'Home', 3000);
ok(await js(`document.activeElement?.dataset.mode === 'chat' && document.activeElement.tabIndex === 0`), 'arrow keys and Home move between tabs, and focus follows');
await sleep(500);
ok(await js(`!document.querySelector('#claude-tabs [data-mode=chat]').classList.contains('unseen')`), 'opening the tab clears its dot');

// 22. Compact cards, grouped per reply, review mode, and from the post to the card (ASH-64). At laptop size.
await page.send('Emulation.setDeviceMetricsOverride', { width: 1512, height: 750, deviceScaleFactor: 1, mobile: false });
const FIVE = ['The first sentence is far too long and it keeps on going.', 'Second, a sentence with a typo in it teh end.', 'A claim with no number behind it.', 'Very very repetitive words here.', 'The last paragraph ends here.'];
await api(`/post?slug=${SLUG}`, 'PUT', { data: { title: 'AI test post', description: 'Testing Claude' }, body: FIVE.join('\n\n') + '\n' });
await navigate(page, `${BASE}/write?post=ai-test-post`);
await sleep(2500);
if ((await js(`document.body.dataset.pane`)) !== 'claude') { await click('#seg-claude'); await sleep(800); }
await tab('Chat');
await js(`document.getElementById('claude-new').click()`);
await waitFor(`!document.querySelector('#claude-log .msg')`, 'a new chat');
await js(`(() => { const i = document.getElementById('claude-input'); i.value = 'FIVE CARDS please'; document.getElementById('claude-form').requestSubmit(); })()`);
await waitFor(`document.querySelectorAll('#claude-log .card.open').length === 5`, 'five cards');
await busyDone();
await sleep(400);
const cardOf = (i) => `[...document.querySelectorAll('#claude-log .card')].find(c => c.textContent.includes(${JSON.stringify(FIVE[i].slice(0, 20))}))`;
ok((await js(`document.querySelector('#claude-log .card-group .card-count')?.textContent`)) === '5 suggestions' && (await js(`[...document.querySelectorAll('#claude-log .card-group button')].map(b => b.textContent).join()`)) === 'Apply all 3 edits,Review one by one', 'a reply\'s cards get one header: "5 suggestions · Apply all 3 edits · Review one by one"');
ok(await js(`(() => { const g = document.querySelector('#claude-log .card-group'), c = [...document.querySelectorAll('#claude-log .card')]; return g.nextElementSibling === c[0]; })()`), 'the header sits before the first card');
const fit = await js(`(() => { const log = document.getElementById('claude-log'); const g = log.querySelector('.card-group').getBoundingClientRect(); const last = [...log.querySelectorAll('.card')].at(-1).getBoundingClientRect(); return { span: Math.round(last.bottom - g.top), room: log.clientHeight, tallest: Math.max(...[...log.querySelectorAll('.card')].map(c => Math.round(c.getBoundingClientRect().height))) }; })()`);
ok(fit.span <= fit.room, `the five cards and their header fit in the chat at laptop size (${fit.span} px of ${fit.room}; tallest card ${fit.tallest} px)`);
ok(await js(`(() => { const c = ${cardOf(0)}; const b = [...c.querySelectorAll('.card-foot button')]; return b.map(x => x.dataset.act).join() === 'apply,show,dismiss' && b[0].classList.contains('primary') && b[1].classList.contains('icon') && b[2].classList.contains('icon') && !!c.querySelector('.card-foot .why')?.textContent.includes('Get to the point'); })()`), 'an edit card: the diff, then one line with the reason, Apply, and Show and Dismiss as icons');
await js(`document.getElementById('claude-log').scrollTop = 1e6`);
await shot('c20-compact-cards');

// Review mode, by keys and by mouse.
await js(`[...document.querySelectorAll('#claude-log .card-group button')].find(b => b.dataset.act === 'review').click()`);
await sleep(400);
const pos = () => js(`document.getElementById('claude-review-pos').textContent`);
const focusText = () => js(`[...CSS.highlights.get('claude-focus') ?? []].map(r => r.toString()).join()`);
ok(!(await js(`document.getElementById('claude-review').hidden`)) && (await pos()) === 'Suggestion 1 of 5' && (await js(`${cardOf(0)}.classList.contains('current')`)), 'Review one by one opens the bar on the first card: "Suggestion 1 of 5"');
ok((await focusText()) === FIVE[0], 'and shows its passage in the post');
ok(await js(`document.activeElement?.id === 'claude-review' && document.getElementById('claude-starters').offsetParent === null`), 'the bar has the focus, and replaces the starters and the shortcut line');
await shot('c21-review-mode');
await key('j', 'KeyJ', 0, 74);
await sleep(300);
ok((await pos()) === 'Suggestion 2 of 5' && (await focusText()) === FIVE[1] && (await js(`${cardOf(1)}.classList.contains('current') && !${cardOf(0)}.classList.contains('current')`)), 'J moves to the next card and its passage');
await key('k', 'KeyK', 0, 75);
await sleep(200);
ok((await pos()) === 'Suggestion 1 of 5', 'K moves back');
await click('#claude-review-next');
await sleep(200);
await click('#claude-review-prev');
await sleep(200);
ok((await pos()) === 'Suggestion 1 of 5', '› and ‹ do the same with the mouse');
await js(`document.getElementById('claude-review').focus()`);
await key('a', 'KeyA', 0, 65);
await sleep(400);
ok((await editorText()).includes('The first sentence is short.') && (await js(`${cardOf(0)}?.classList.contains('applied')`)), 'A applies the current edit');
ok((await pos()) === 'Suggestion 2 of 5' && (await js(`document.activeElement?.id === 'claude-review'`)), 'and moves on to the next one, keeping the focus in the bar');
ok(await js(`(() => { const c = [...document.querySelectorAll('#claude-log .card.applied')].at(-1); return c.classList.contains('collapsed') && c.getBoundingClientRect().height < 40 && c.querySelector('.card-status').textContent === 'Applied' && !!c.querySelector('[data-act=undo]'); })()`), 'an applied card collapses to one line, with Undo');
await key('d', 'KeyD', 0, 68);
await sleep(400);
ok((await js(`${cardOf(1)}.classList.contains('dismissed')`)) && (await pos()) === 'Suggestion 3 of 5', 'D dismisses it and moves on');
ok(await js(`(() => { const c = ${cardOf(1)}; return c.getBoundingClientRect().height < 40 && [...c.querySelectorAll('.card-line .card-never')].map(b => b.textContent).join() === "Save for later,Don't suggest again"; })()`), 'a dismissed card is one line: its status, then Save for later and Don\'t suggest again');
ok((await js(`document.getElementById('claude-review-apply').textContent`)) === 'Done', 'on a note, the bar offers Done');
await click('#claude-review-apply');
await sleep(400);
ok((await js(`${cardOf(2)}.classList.contains('applied')`)) && (await pos()) === 'Suggestion 4 of 5', 'the bar\'s button handles the card with the mouse');
ok((await js(`document.querySelector('#claude-log .card-group .card-count').textContent`)) === '5 suggestions · 2 open', 'the header counts what is left');
await key('Escape', 'Escape', 0, 27);
await sleep(200);
ok(await js(`document.getElementById('claude-review').hidden && !document.querySelector('#claude-log .card.current') && !document.getElementById('claude').classList.contains('reviewing') && document.body.dataset.pane === 'claude'`), 'Esc leaves review mode, and the panel stays open');
// A collapsed card opens.
await js(`${cardOf(1)}.querySelector('.card-toggle').click()`);
await sleep(100);
ok(await js(`(() => { const c = ${cardOf(1)}; return c.classList.contains('expanded') && c.querySelector('.card-toggle').getAttribute('aria-expanded') === 'true' && c.querySelector('.card-body').offsetHeight > 0 && !!c.querySelector('.diff'); })()`), 'clicking a collapsed card opens it');

// From the post to the card: click a marked passage.
const clickPassage = async (text) => {
	const r = await js(`(() => { const r = [...CSS.highlights.get('claude-pending') ?? []].find(r => r.toString() === ${JSON.stringify(text)}); if (!r) return null; const b = r.getClientRects()[0]; return { x: b.x + Math.min(30, b.width / 2), y: b.y + b.height / 2 }; })()`);
	if (!r) return false;
	for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
	return true;
};
await js(`document.getElementById('claude-log').scrollTop = 0`);
await sleep(200);
ok(await clickPassage(FIVE[3]), 'the open edit\'s passage is marked in the post');
await sleep(500);
ok(await js(`(() => { const c = ${cardOf(3)}, log = document.getElementById('claude-log').getBoundingClientRect(), r = c.getBoundingClientRect(); return c.classList.contains('located') && r.top >= log.top - 1 && r.bottom <= log.bottom + 1; })()`), 'clicking it scrolls the chat to its card and highlights it');
await shot('c22-passage-to-card');
// In review mode, clicking a passage makes its card the current one.
await js(`[...document.querySelectorAll('#claude-log .card-group button')].find(b => b.dataset.act === 'review').click()`);
await sleep(300);
ok((await pos()) === 'Suggestion 1 of 2', 'review mode steps through only the open cards');
await key('j', 'KeyJ', 0, 74);
await sleep(300);
await clickPassage(FIVE[3]);
await sleep(400);
ok((await pos()) === 'Suggestion 1 of 2' && (await js(`${cardOf(3)}.classList.contains('current')`)), 'in review mode, clicking a passage makes its card the current one');
// Finishing the last one ends review mode.
await js(`document.getElementById('claude-review').focus()`);
await key('a', 'KeyA', 0, 65);
await sleep(400);
await key('a', 'KeyA', 0, 65);
await sleep(500);
ok((await editorText()).includes('Repetitive words here.') && (await editorText()).includes('A closing line that lands.'), 'A applies an edit and inserts text');
ok(await js(`document.getElementById('claude-review').hidden && !document.querySelector('#claude-log .card-group') && document.querySelectorAll('#claude-log .card.open').length === 0`), 'after the last card, review mode ends and the header goes');
await page.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });

// Put his profile back as it was.
if (profileBefore === null) rmSync(PROFILE, { force: true });
else writeFileSync(PROFILE, profileBefore);

console.log(`${fails} failed; page errors:`, JSON.stringify(errors));
await b.close();
// Clean up only what this test made.
await api(`/ai/thread?slug=${SLUG}`, 'DELETE');
rmSync(POST, { force: true });
process.exit(fails || errors.length ? 1 : 0);
