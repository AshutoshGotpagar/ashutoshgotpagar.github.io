// A fake Anthropic API for testing the writer's Claude features without credentials.
// Speaks the real /v1/messages SSE stream format and logs every request it gets.
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname } from 'node:path';
import { FAKE_LOG_DEFAULT } from './fake-log.mjs';

const PORT = Number(process.argv[2] ?? 4499);
// The tests read FAKE_LOG_DEFAULT unless FAKE_LOG says otherwise, and check that it's this file.
const LOG = process.argv[3] ?? FAKE_LOG_DEFAULT;
mkdirSync(dirname(LOG), { recursive: true });
writeFileSync(LOG, '');
let n = 0;

const sse = (res, type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function stream(res, blocks, stopReason, inputTokens = 1200, wordDelay = 15) {
	res.writeHead(200, { 'Content-Type': 'text/event-stream' });
	sse(res, 'message_start', {
		message: { id: `msg_${++n}`, type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null,
			usage: { input_tokens: inputTokens, output_tokens: 1, cache_creation_input_tokens: 900, cache_read_input_tokens: 0 } },
	});
	let i = 0;
	for (const b of blocks) {
		if (b.type === 'text') {
			sse(res, 'content_block_start', { index: i, content_block: { type: 'text', text: '' } });
			for (const word of b.text.match(/\S+\s*/g)) {
				sse(res, 'content_block_delta', { index: i, delta: { type: 'text_delta', text: word } });
				if (res.destroyed) return; // the client stopped the reply
				await sleep(wordDelay);
			}
		} else {
			sse(res, 'content_block_start', { index: i, content_block: { type: 'tool_use', id: `toolu_${n}_${i}`, name: b.name, input: {} } });
			const json = JSON.stringify(b.input);
			for (let k = 0; k < json.length; k += 20) {
				sse(res, 'content_block_delta', { index: i, delta: { type: 'input_json_delta', partial_json: json.slice(k, k + 20) } });
			}
		}
		sse(res, 'content_block_stop', { index: i++ });
	}
	sse(res, 'message_delta', { delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 150 } });
	sse(res, 'message_stop', {});
	res.end();
}

const text = (t) => ({ type: 'text', text: t });
const tool = (name, input) => ({ type: 'tool_use', name, input });

createServer(async (req, res) => {
	const url = new URL(req.url, 'http://x');
	const chunks = [];
	for await (const c of req) chunks.push(c);
	const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
	appendFileSync(LOG, JSON.stringify({ method: req.method, path: url.pathname + url.search, headers: { beta: req.headers['anthropic-beta'], keys: Object.keys(req.headers).join(','), auth: !!(req.headers['x-api-key'] || req.headers.authorization) }, body }) + '\n');

	if (url.pathname === '/v1/models') {
		res.writeHead(200, { 'Content-Type': 'application/json' });
		return res.end(JSON.stringify({ data: [{ id: 'claude-opus-5-5', type: 'model', display_name: 'Claude Opus 5.5', created_at: '2026-01-01T00:00:00Z' }], has_more: false, first_id: 'claude-opus-5-5', last_id: 'claude-opus-5-5' }));
	}
	if (!url.pathname.startsWith('/v1/messages')) {
		res.writeHead(404);
		return res.end();
	}

	const last = body.messages.at(-1);
	const lastText = typeof last.content === 'string' ? last.content : last.content.map((c) => c.text ?? '').join('\n');
	const afterTools = Array.isArray(last.content) && last.content.some((c) => c.type === 'tool_result');

	if (!body.tools) {
		// Inline rewrite: return a replacement for the selection.
		const sel = lastText.match(/<selection>\n([\s\S]*?)\n<\/selection>/)?.[1];
		// "SLOW" streams word by word over about 6 seconds, for reloading mid-reply.
		if (lastText.includes('SLOW')) return stream(res, [text(`A slow reply: ${Array.from({ length: 40 }, (_, k) => `word${k + 1}`).join(' ')} END.`)], 'end_turn', undefined, 150);
		return stream(res, [text(sel ? 'It was easier than I expected.' : 'A brand new sentence from Claude.')], 'end_turn');
	}
	// An API error the SDK doesn't retry, for screenshots of the error state.
	if (lastText.includes('FAIL PLEASE')) {
		res.writeHead(400, { 'Content-Type': 'application/json' });
		return res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Fake error for the screenshots.' } }));
	}
	// Context grows with the conversation, like the real API; "LONG CONTEXT" pretends it's huge.
	const input = lastText.includes('LONG CONTEXT') ? 60_000 : 1000 + Math.round(JSON.stringify(body.messages).length / 4);
	// A slow reply, for stopping it, leaving the post or reloading while it streams.
	if (lastText.includes('SLOW')) {
		const words = Array.from({ length: 40 }, (_, k) => `word${k + 1}`).join(' ');
		return stream(res, [text(`A slow reply: ${words} END.`)], 'end_turn', input, 150);
	}
	if (lastText.includes('<compact_request>')) {
		return stream(res, [text('He moved his site to Astro over a weekend; the build takes 2 seconds. He applied the tightened opening and the title "Moving my site to Astro in a weekend". Open question: what the old build took.')], 'end_turn', input);
	}
	// Claude writing its whole answer again after a tool call, then one new sentence.
	const ECHO = 'Here is my feedback on the structure. The opening works, the ending is missing, and the setup steps need their own section so a reader can follow them.';
	if (lastText.includes('ECHO')) return stream(res, [text(ECHO), tool('update_brief', { section: 'Angle', add: ['E2E: a personal account, not a pitch.'], remove: [] })], 'tool_use', input);
	if (afterTools && body.messages.some((m) => JSON.stringify(m.content).includes('ECHO please'))) return stream(res, [text(`${ECHO} One more thing: add a GIF.`)], 'end_turn', input);
	// He puts something off: it goes under To do in the brief.
	if (lastText.includes('LATER please')) return stream(res, [tool('update_brief', { section: 'To do', add: ['E2E: record a GIF of the switcher'], remove: [] })], 'tool_use', input);
	if (afterTools) return stream(res, [text('Overall: a solid start. Tighten the opening and back up the numbers.')], 'end_turn', input);
	if (lastText.includes('Review this draft')) {
		return stream(res, [
			text('Two things stand out.'),
			tool('suggest_edit', { quote: 'It was honestly really quite a lot easier than I expected it to be.', replacement: 'It was **easier** than I expected.', reason: 'Cuts four filler words.' }),
			tool('comment', { quote: 'The build takes 2 seconds.', note: 'Compared to what? Say what the old build took.' }),
		], 'tool_use');
	}
	// Five cards in one reply, for compact cards, the group header and review mode (ASH-64).
	if (lastText.includes('FIVE CARDS')) {
		return stream(res, [
			text('Five things to look at.'),
			tool('suggest_edit', { quote: 'The first sentence is far too long and it keeps on going.', replacement: 'The first sentence is short.', reason: 'Get to the point.' }),
			tool('suggest_edit', { quote: 'Second, a sentence with a typo in it teh end.', replacement: 'Second, a sentence with a typo in it, the end.', reason: 'Typo.' }),
			tool('comment', { quote: 'A claim with no number behind it.', note: 'How much faster? Give the number.' }),
			tool('suggest_edit', { quote: 'Very very repetitive words here.', replacement: 'Repetitive words here.', reason: 'One "very" is enough, and none is better.' }),
			tool('insert_text', { after: 'The last paragraph ends here.', markdown: 'A closing line that lands.' }),
		], 'tool_use', input);
	}
	// The Interview tab: notes in the brief and the profile, then a question.
	if (lastText.includes('Interview me')) {
		return stream(res, [
			text('Got it.'),
			tool('update_brief', { section: 'Facts', add: ['He moved the site in one weekend.'], remove: [] }),
			tool('update_profile', { section: 'Setup', add: ['E2E: writes on a test laptop'], remove: [] }),
		], 'tool_use', input);
	}
	// Every tab reads the brief: say what it holds about the weekend.
	if (lastText.includes('BRIEF CHECK')) {
		const brief = lastText.match(/<brief>([\s\S]*?)<\/brief>/)?.[1] ?? '';
		return stream(res, [text(brief.includes('one weekend') ? 'Brief says: one weekend.' : 'Brief is silent.')], 'end_turn', input);
	}
	// Structural cards: bullets into a numbered list plus a paragraph, a removal, and an inline edit.
	if (lastText.includes('STRUCTURE')) {
		return stream(res, [
			tool('suggest_edit', {
				quote: "Switching should be quick and easy.\nI should see which accounts are available.\nIt should feel like part of YouTube itself. So the switcher went into YouTube's own header.",
				replacement: "1. Switching should be quick and easy.\n2. I should see which accounts are available.\n3. It should feel like part of YouTube itself.\n\nSo the switcher went into YouTube's own header.",
				reason: 'A numbered list, and the conclusion on its own line.',
			}),
			tool('suggest_edit', { quote: 'Remove me please.', replacement: '', reason: 'Repeats the point above.' }),
			tool('suggest_edit', { quote: 'Intro paragraph that rambles a bit.', replacement: 'A short intro.', reason: 'Tighter.' }),
		], 'tool_use', input);
	}
	if (lastText.includes('Suggest titles')) {
		return stream(res, [
			tool('set_field', { field: 'title', options: ['Moving my site to Astro in a weekend', 'Astro, two seconds at a time'] }),
		], 'tool_use');
	}
	if (lastText.includes('Suggest an outline')) {
		return stream(res, [
			tool('insert_text', { after: 'The build takes 2 seconds.', markdown: '## Why I moved\n\nNotes: what annoyed me about the old setup.\n\n## What broke' }),
		], 'tool_use');
	}
	const feedback = lastText.includes('<card_feedback>') ? ' I see you applied my edit.' : '';
	const unchanged = lastText.includes('(unchanged since my last message)') ? ' (post unchanged)' : '';
	const summary = lastText.includes('<conversation_summary>') ? ' I have the summary.' : '';
	return stream(res, [text(`Here is a **reply** with a list:${feedback}${unchanged}${summary}\n\n- one\n- two`)], 'end_turn', input);
}).listen(PORT, () => console.log(`fake Anthropic API on :${PORT}`));
