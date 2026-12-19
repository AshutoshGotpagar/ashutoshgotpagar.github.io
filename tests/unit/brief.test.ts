import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'bun:test';
import { Assistant, todoItem } from '../../src/writer/ai';
import { BRIEF_SECTIONS, CLAUDE_BRIEF_SECTIONS, DONE, NotesStore, TODO, formatNotes, parseNotes } from '../../src/writer/brief';

describe('To do in the brief (decision 0015)', () => {
	test('is a section Claude can change, between Open questions and Sources', () => {
		expect(BRIEF_SECTIONS.indexOf(TODO)).toBe(BRIEF_SECTIONS.indexOf('Open questions') + 1);
		expect(CLAUDE_BRIEF_SECTIONS).toContain(TODO);
	});

	test('the editable text shows tick boxes; the prompt does not', () => {
		const notes = parseNotes('## To do\n- Add a GIF of the switcher\n', BRIEF_SECTIONS);
		expect(formatNotes('Brief', notes)).toContain('- [ ] Add a GIF of the switcher');
		expect(formatNotes('Brief', notes, true)).toContain('\n- Add a GIF of the switcher');
		expect(formatNotes('Brief', notes, true)).not.toContain('[ ]');
	});

	test('round-trips through the text he edits, and [x] moves an item to Done (ASH-72)', () => {
		const notes = parseNotes('## To do\n- Add a GIF\n- Check the version\n', BRIEF_SECTIONS);
		const text = formatNotes('Brief', notes).replace('- [ ] Check the version', '- [x] Check the version');
		const ticked = parseNotes(text, BRIEF_SECTIONS);
		expect(ticked.get(TODO)).toEqual(['Add a GIF']);
		expect(ticked.get(DONE)).toEqual(['Check the version']);
		expect(parseNotes(formatNotes('Brief', notes), BRIEF_SECTIONS).get(TODO)).toEqual(['Add a GIF', 'Check the version']);
		// Done keeps its ticks through a save, and [ ] there moves an item back.
		const saved = formatNotes('Brief', ticked);
		expect(saved).toContain('## Done');
		expect(saved).toContain('- [x] Check the version');
		expect(parseNotes(saved, BRIEF_SECTIONS).get(DONE)).toEqual(['Check the version']);
		const back = parseNotes(saved.replace('- [x] Check the version', '- [ ] Check the version'), BRIEF_SECTIONS);
		expect(back.get(TODO)).toEqual(['Add a GIF', 'Check the version']);
		expect(back.get(DONE)).toEqual([]);
	});

	test('Claude reads Done but does not maintain it', () => {
		expect(CLAUDE_BRIEF_SECTIONS).not.toContain(DONE);
		expect(BRIEF_SECTIONS.indexOf(DONE)).toBe(BRIEF_SECTIONS.indexOf(TODO) + 1);
	});

	test('[x] only ticks off To do items; elsewhere the box is just removed', () => {
		const notes = parseNotes('## Facts\n- [x] Uses Omarchy\n', BRIEF_SECTIONS);
		expect(notes.get('Facts')).toEqual(['Uses Omarchy']);
	});
});

describe('NotesStore', () => {
	test('changes made at the same time all land (ASH-72)', async () => {
		const root = await mkdtemp(path.join(tmpdir(), 'brief-test-'));
		try {
			const store = new NotesStore(root);
			const items = Array.from({ length: 20 }, (_, i) => `Item ${i}`);
			await Promise.all(items.map((i) => store.change('brief', 'race', TODO, [i], [])));
			expect((await store.brief('race')).get(TODO)).toEqual(items);
			// A tick (To do → Done) and Claude adding a fact at the same moment.
			await Promise.all([store.change('brief', 'race', TODO, [], ['Item 3']), store.change('brief', 'race', DONE, ['Item 3'], []), store.change('brief', 'race', 'Facts', ['Uses Omarchy'], [])]);
			const brief = await store.brief('race');
			expect(brief.get(TODO)).not.toContain('Item 3');
			expect(brief.get(DONE)).toEqual(['Item 3']);
			expect(brief.get('Facts')).toEqual(['Uses Omarchy']);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});
});

describe('Save for later', () => {
	test('turns each kind of card into one To do line', () => {
		expect(todoItem('comment', { quote: 'Then I tried a userscript.', note: 'A GIF of the switcher would show this.' })).toBe(
			'A GIF of the switcher would show this. (at "Then I tried a userscript.")',
		);
		expect(todoItem('suggest_edit', { quote: 'very very', replacement: 'very', reason: 'Repeated word' })).toBe('Change "very very" to "very": Repeated word');
		expect(todoItem('suggest_edit', { quote: 'An aside.', replacement: '', reason: 'Off topic' })).toBe('Remove "An aside.": Off topic');
		expect(todoItem('insert_text', { after: '', markdown: '## Try it yourself\n\nSteps.' })).toBe('Add: ## Try it yourself Steps. (at the end)');
		expect(todoItem('set_field', { field: 'title', options: ['A', 'B'] })).toBe('Pick a new title: A / B');
	});

	test('a dismissed card saved for later lands in To do, once', async () => {
		const root = await mkdtemp(path.join(tmpdir(), 'brief-test-'));
		try {
			const ai = new Assistant(root, {} as any, { name: 'test' } as any);
			const slug = 'todo-test';
			const thread = {
				display: [{ kind: 'card', id: 'c1', tool: 'comment', input: { quote: 'The switcher', note: 'Record a GIF here.' }, status: 'open' }],
			};
			// A thread on disk, as the panel would have left it.
			await (ai as any).save(slug, 'chat', { ...(await (ai as any).thread(slug, 'chat')), ...thread });
			await ai.setCard(slug, 'chat', 'c1', 'dismissed', { later: true });
			await ai.setCard(slug, 'chat', 'c1', 'dismissed', { later: true });
			expect(await ai.todo(slug)).toEqual(['Record a GIF here. (at "The switcher")']);
			const saved = (await (ai as any).thread(slug, 'chat')).display[0];
			expect(saved.later).toBe(true);
			// Ticking it off in the panel moves it to Done, where a reload still finds it (ASH-72).
			const item = 'Record a GIF here. (at "The switcher")';
			expect(await ai.changeTodo(slug, { tick: [item] })).toEqual({ items: [], done: [item] });
			expect(await ai.todoList(slug)).toEqual({ items: [], done: [item] });
			expect((await new NotesStore(root).brief(slug)).get('Rejected')).toEqual([]);
			// Unticking moves it back; Clear done forgets ticked items.
			expect(await ai.changeTodo(slug, { untick: [item] })).toEqual({ items: [item], done: [] });
			await ai.changeTodo(slug, { tick: [item], add: ['Another'] });
			expect(await ai.changeTodo(slug, { clearDone: true })).toEqual({ items: ['Another'], done: [] });
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});
});
