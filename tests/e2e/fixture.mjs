// A made-up post and chat for the layout tests and screenshots: long enough to scroll,
// with cards of every kind. Never use a real draft as a fixture: this repo is public.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const SLUG = 'e2e-layout-fixture';
export const TITLE = 'Layout fixture (safe to delete)';
export const FIRST_PARAGRAPH = 'Last spring I built a bookshelf for the hallway. It took three weekends instead of one.';

const ROOT = new URL('../..', import.meta.url).pathname;
const POST = join(ROOT, 'src/content/blog', `${SLUG}.md`);
const CHAT = join(ROOT, '.writer/ai', `${SLUG}.json`);

const para = (topic, n) =>
	Array.from({ length: n }, (_, i) =>
		`${topic} step ${i + 1} looked simple on paper. In practice it meant measuring twice, cutting once, and then measuring a third time because the wall was not straight. The fix was patience more than tools.`,
	).join('\n\n');

const body = `${FIRST_PARAGRAPH}

The plan fit on one page. The wood did not care about the plan.

## Choosing the wood

${para('Choosing', 4)}

## Cutting and sanding

${para('Cutting', 5)}

## Putting it on the wall

${para('Mounting', 5)}

## What I'd do differently

${para('Next time', 3)}
`;

const card = (id, tool, input, status = 'open') => ({ kind: 'card', id: `fixture_${id}`, tool, input, status });

const chat = {
	backend: 'fixture',
	state: {},
	postHash: '',
	cost: 0,
	reported: {},
	display: [
		{ kind: 'user', text: 'Review my draft about the bookshelf.' },
		{ kind: 'note', text: 'Searched the web for “french cleat shelf mounting”' },
		card(1, 'suggest_edit', {
			quote: 'The plan fit on one page. The wood did not care about the plan.',
			replacement: 'The plan fit on one page. The wood ignored it.',
			reason: 'Shorter, and the joke lands faster.',
		}, 'applied'),
		card(2, 'comment', {
			quote: FIRST_PARAGRAPH,
			note: 'Say what slowed you down in the first line: readers stay for the surprise, not the timeline.',
		}),
		card(3, 'comment', {
			quote: 'The fix was patience more than tools.',
			note: 'Give one concrete example of a fix. Which cut went wrong, and what did you change?',
		}),
		{
			kind: 'assistant',
			text: 'Overall it reads well. Three things would make it better:\n\n- **Open with the surprise.** Three weekends instead of one is the hook.\n- **One real mistake.** Each section says it was hard; show it once, in detail.\n- **Photos.** A before and after would do more than a paragraph.\n\nWhat was the hardest single cut?',
		},
		{ kind: 'user', text: 'Suggest titles.' },
		card(4, 'set_field', { field: 'title', options: ['Three weekends for one bookshelf', 'The wall was not straight', 'A bookshelf, slowly'] }),
		{ kind: 'assistant', text: 'Pick one, or tell me the tone you want and I will try again.' },
	],
};

export function setupFixture() {
	writeFileSync(POST, `---\ntitle: '${TITLE}'\ndescription: ''\npubDate: 2026-01-01\ndraft: true\n---\n\n${body}`);
	mkdirSync(join(ROOT, '.writer/ai'), { recursive: true });
	writeFileSync(CHAT, JSON.stringify(chat, null, '\t'));
}

/** Delete only the fixture's own files. */
export function removeFixture() {
	rmSync(POST, { force: true });
	rmSync(CHAT, { force: true });
}
