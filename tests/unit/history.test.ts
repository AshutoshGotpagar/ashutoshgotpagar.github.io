import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { History, KEEP_RECENT, SNAPSHOT_EVERY, bigCut, toPrune } from '../../src/writer/history';
import { BLOG_DIR, Posts } from '../../src/writer/posts';
import { Trash } from '../../src/writer/trash';

const HOUR = 3_600_000;
const post = (title: string, body: string, extra = '') =>
	`---\ntitle: '${title}'\ndescription: 'A made-up post'\npubDate: 2026-01-01\n${extra}draft: true\n---\n\n${body}\n`;

describe('History (ASH-80, decision 0025)', () => {
	let root: string;
	let posts: Posts;
	let history: History;
	const file = (slug: string) => path.join(root, BLOG_DIR, `${slug}.md`);
	const dir = (slug: string) => path.join(root, '.writer/history', slug);
	const names = async (slug: string) => (await readdir(dir(slug)).catch(() => [] as string[])).sort();
	/** A save the way PUT /post does it. */
	const save = async (slug: string, body: string, data = {}, now = Date.now()) => {
		const before = await history.before(slug);
		await posts.write(slug, data, body);
		return history.saved(slug, before, now);
	};
	/** Makes every snapshot look as if it was taken long ago, so the next save may take one. */
	const age = async (slug: string) => {
		for (const n of await names(slug)) await utimes(path.join(dir(slug), n), new Date(0), new Date(0));
	};

	beforeEach(async () => {
		root = await mkdtemp(path.join(tmpdir(), 'history-test-'));
		await mkdir(path.join(root, BLOG_DIR), { recursive: true });
		posts = new Posts(root);
		history = new History(root, posts);
		await writeFile(file('shelf'), post('Shelf', 'The first version of a made-up post.'));
	});
	afterEach(() => rm(root, { recursive: true, force: true }));

	test('a save keeps the text it replaced, named by when that text was saved', async () => {
		await utimes(file('shelf'), new Date('2026-03-04T10:00:00Z'), new Date('2026-03-04T10:00:00Z'));
		const v = await save('shelf', 'The second version.');
		expect(v).toMatchObject({ id: String(Date.parse('2026-03-04T10:00:00Z')), kind: 'save', title: 'Shelf', words: 7 });
		expect(await readFile(path.join(dir('shelf'), `${v!.id}.md`), 'utf8')).toBe(post('Shelf', 'The first version of a made-up post.'));
		expect(await history.list('shelf')).toEqual([v!]);
		expect((await history.read('shelf', v!.id)).body.trim()).toBe('The first version of a made-up post.');
	});

	test('at most one snapshot every few minutes while typing', async () => {
		await save('shelf', 'Two.');
		await save('shelf', 'Three.');
		await save('shelf', 'Four.');
		expect((await names('shelf')).length).toBe(1);
		// Later on, the next save keeps what was there: the text at the end of the last stretch.
		expect(await save('shelf', 'Five.', {}, Date.now() + SNAPSHOT_EVERY + 1000)).not.toBe(null);
		const [newest] = await history.list('shelf');
		expect((await history.read('shelf', newest.id)).body.trim()).toBe('Four.');
	});

	test('no snapshot for front matter only, an empty new post, or the same text again', async () => {
		expect(await save('shelf', 'The first version of a made-up post.', { status: 'ready' })).toBe(null);
		expect(await save('shelf', 'The first version of a made-up post.', { plannedDate: '2026-05-01' })).toBe(null);
		await writeFile(file('blank'), post('Blank', ''));
		expect(await save('blank', 'Now it has words.')).toBe(null);
		expect(existsSync(dir('blank'))).toBe(false);
		// The text it would keep is the newest snapshot already.
		await save('shelf', 'Changed.');
		await age('shelf');
		await writeFile(file('shelf'), post('Shelf', 'The first version of a made-up post.'));
		expect(await save('shelf', 'Changed again.')).toBe(null);
	});

	test('a title or description change is a change too', async () => {
		expect(await save('shelf', 'The first version of a made-up post.', { title: 'A new title' })).not.toBe(null);
	});

	test('the cap: the newest 50, plus the newest of each older day', async () => {
		await mkdir(dir('shelf'), { recursive: true });
		const start = new Date(2026, 0, 10, 23, 0).valueOf(); // local time, so the days are clear
		const times = Array.from({ length: 70 }, (_, i) => start - i * 4 * HOUR); // 6 a day, over about 12 days
		for (const t of times) {
			await writeFile(path.join(dir('shelf'), `${t}.md`), post('Shelf', `Version at ${t}.`));
			await utimes(path.join(dir('shelf'), `${t}.md`), new Date(0), new Date(0));
		}
		await save('shelf', 'A new version.');
		const kept = (await history.list('shelf')).map((v) => Date.parse(v.at));
		const all = [Date.now(), ...times].sort((a, b) => b - a);
		const day = (t: number) => new Date(t).toLocaleDateString('en-CA');
		const older = kept.slice(KEEP_RECENT);
		expect(kept.slice(0, KEEP_RECENT).length).toBe(KEEP_RECENT);
		expect(kept.length).toBeLessThan(all.length);
		// Past the newest 50, one per day, and it's the newest of its day.
		expect(new Set(older.map(day)).size).toBe(older.length);
		for (const t of older) expect(all.find((x) => day(x) === day(t))).toBe(t);
		// Every day still has a version.
		expect(new Set(kept.map(day))).toEqual(new Set(all.map(day)));
	});

	test('toPrune keeps the newest few and the newest of each day', () => {
		const at = (d: number, h: number) => ({ ms: new Date(2026, 1, d, h).valueOf() });
		const list = [at(5, 20), at(5, 10), at(4, 22), at(4, 9), at(4, 8), at(2, 12), at(2, 11)];
		expect(toPrune(list, 2)).toEqual([at(4, 9), at(4, 8), at(2, 11)]);
		expect(toPrune(list, 100)).toEqual([]);
	});

	test('Restore keeps the text now first, then brings the version back; status and dates stay', async () => {
		await writeFile(file('shelf'), post('Shelf', 'Old words.', "plannedDate: '2026-06-01'\nstatus: ready\n"));
		const old = (await save('shelf', 'New words.', { title: 'Renamed' }))!;
		const { restored, kept } = await history.restore('shelf', old.id);
		expect(restored.id).toBe(old.id);
		expect(kept).toMatchObject({ kind: 'restore', title: 'Renamed' });
		expect(kept!.id.endsWith('.restore')).toBe(true);
		const { data, body } = await posts.read('shelf');
		expect(body.trim()).toBe('Old words.');
		expect(data).toMatchObject({ title: 'Shelf', status: 'ready', plannedDate: '2026-06-01', draft: true });
		expect((await history.read('shelf', kept!.id)).body.trim()).toBe('New words.');
		// And the restore can be undone the same way.
		await history.restore('shelf', kept!.id);
		expect((await posts.read('shelf')).body.trim()).toBe('New words.');
		expect((await posts.read('shelf')).data.title).toBe('Renamed');
	});

	test('Restore refuses the same text, bad ids and missing versions', async () => {
		const v = (await save('shelf', 'Second.'))!;
		await history.restore('shelf', v.id);
		await expect(history.restore('shelf', v.id)).rejects.toThrow(/same as the text now/);
		await expect(history.restore('shelf', '../../etc')).rejects.toThrow(/Invalid/);
		await expect(history.read('shelf', '123')).rejects.toThrow(/no longer kept/);
		await expect(history.restore('nope', v.id)).rejects.toThrow(/No post/);
		expect(() => history.dir('../x')).toThrow(/Invalid/);
	});

	test('a save that cuts a lot keeps the text before it at once, even mid-stretch', async () => {
		const long = 'A sentence long enough to be worth keeping when it goes. '.repeat(12).trim();
		await save('shelf', long); // keeps the first version
		await save('shelf', `${long} And a little more.`); // within the stretch: nothing
		expect((await names('shelf')).length).toBe(1);
		const cut = await save('shelf', 'Only this is left.');
		expect(cut).toMatchObject({ kind: 'cut' });
		expect(cut!.id.endsWith('.cut')).toBe(true);
		expect((await history.read('shelf', cut!.id)).body.trim()).toBe(`${long} And a little more.`);
		// Typing on after the cut, still within the stretch, keeps nothing more.
		expect(await save('shelf', 'Only this is left, and growing.')).toBe(null);
	});

	test('bigCut: 300 characters, or a quarter of a body of 80 or more', () => {
		expect(bigCut('x'.repeat(1000), 'x'.repeat(699))).toBe(true);
		expect(bigCut('x'.repeat(1000), 'x'.repeat(800))).toBe(false);
		expect(bigCut('x'.repeat(100), 'x'.repeat(74))).toBe(true);
		expect(bigCut('x'.repeat(60), '')).toBe(false); // too short to matter
		expect(bigCut('short', 'a much longer text than before')).toBe(false);
	});

	test('Publish keeps the text that went live, even when the newest version has it too', async () => {
		const first = (await save('shelf', 'Ready to go.'))!;
		await writeFile(path.join(dir('shelf'), `${first.id}.md`), post('Shelf', 'Ready to go.')); // the newest version is the text now
		const pub = await history.published('shelf');
		expect(pub).toMatchObject({ kind: 'publish', title: 'Shelf' });
		expect(pub!.id.endsWith('.publish')).toBe(true);
		// Publishing the same text again adds nothing.
		expect(await history.published('shelf')).toBe(null);
		expect((await history.list('shelf')).map((v) => v.kind)).toEqual(['publish', 'save']);
	});

	test('published versions are never pruned', () => {
		const at = (d: number, h: number, kind?: 'publish') => ({ ms: new Date(2026, 1, d, h).valueOf(), kind });
		const list = [at(5, 20), at(5, 10), at(5, 9, 'publish'), at(5, 8), at(4, 7, 'publish')];
		expect(toPrune(list, 1)).toEqual([at(5, 10), at(5, 8)]);
	});

	test('history goes to the trash with its post and comes back on Restore (decision 0019)', async () => {
		await save('shelf', 'Second.');
		const before = await names('shelf');
		const trash = new Trash(root, posts);
		const item = await trash.delete('shelf');
		expect(existsSync(dir('shelf'))).toBe(false);
		expect(existsSync(path.join(root, '.writer/trash', item.id, 'history'))).toBe(true);
		await trash.restore(item.id);
		expect(await names('shelf')).toEqual(before);
	});
});
