import { describe, expect, test } from 'bun:test';
import { compare, diff } from '../../src/writer/line-diff';

describe('line-diff (ASH-80 History view)', () => {
	test('diff finds the shortest edit', () => {
		const steps = diff('abcdef'.split(''), 'abxdefg'.split(''));
		expect(steps.map((s) => s.op).join(' ')).toBe('same same ins del same same same ins');
		expect(diff([], [])).toEqual([]);
		expect(diff(['a'], []).map((s) => s.op)).toEqual(['del']);
	});

	test('identical texts have no changes', () => {
		const c = compare('One.\n\nTwo.\n', 'One.\n\nTwo.\n');
		expect(c.changes).toBe(0);
		expect(c.old.every((r) => r.kind === 'same') && c.new.length === c.old.length).toBe(true);
	});

	test('a word changed inside a paragraph marks only that word', () => {
		const c = compare('The shelf took three weekends.\n\nThe end.', 'The shelf took four long weekends.\n\nThe end.');
		expect(c.changes).toBe(1);
		expect(c.old[0]).toMatchObject({ kind: 'chg' });
		expect(c.old[0].parts!.filter((p) => p.changed).map((p) => p.text)).toEqual(['three']);
		expect(c.new[0].parts!.filter((p) => p.changed).map((p) => p.text)).toEqual(['four long']);
		expect(c.new[0].parts!.map((p) => p.text).join('')).toBe('The shelf took four long weekends.');
		expect(c.old.slice(1).every((r) => r.kind === 'same')).toBe(true);
	});

	test('words added at the end of a line are marked without the space before them', () => {
		const c = compare('It took one weekend.', 'It took one weekend. Then two more.');
		expect(c.new[0].parts).toEqual([
			{ text: 'It took one weekend. ', changed: false },
			{ text: 'Then two more.', changed: true },
		]);
	});

	test('added and removed paragraphs', () => {
		const c = compare('Intro.\n\nOld paragraph.\n\nEnd.', 'Intro.\n\nEnd.\n\nA new ending entirely.');
		expect(c.changes).toBe(2);
		expect(c.old.filter((r) => r.kind === 'del').map((r) => r.text)).toContain('Old paragraph.');
		expect(c.new.filter((r) => r.kind === 'ins').map((r) => r.text)).toContain('A new ending entirely.');
	});

	test('a line rewritten completely is removed and added, not marked word by word', () => {
		const c = compare('Alpha beta.', 'Gamma delta.');
		expect(c.old.map((r) => r.kind)).toEqual(['del']);
		expect(c.new.map((r) => r.kind)).toEqual(['ins']);
	});
});
