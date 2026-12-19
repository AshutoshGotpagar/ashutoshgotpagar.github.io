import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { BLOG_DIR, Posts } from '../../src/writer/posts';
import { TRASH_DAYS, Trash } from '../../src/writer/trash';

describe('Trash (ASH-78, decision 0019)', () => {
	let root: string;
	let posts: Posts;
	let trash: Trash;
	const p = (...parts: string[]) => path.join(root, ...parts);
	// A post with one of everything that belongs to it.
	const files = (slug: string) => ({
		[p(BLOG_DIR, `${slug}.md`)]: `---\ntitle: '${slug}'\ndescription: ''\npubDate: 2026-01-01\ndraft: true\nstatus: ready\narchived: true\n---\n\nBody.\n`,
		[p('src/assets/blog', slug, 'photo.png')]: 'png bytes',
		[p('.writer/ai', slug, 'chat.json')]: '{"display":[]}',
		[p('.writer/ai', slug, 'archive', 'old.json')]: '{"old":true}',
		[p('.writer/ai', `${slug}.json`)]: '{"legacy":true}',
		[p('.writer/briefs', `${slug}.md`)]: '## Facts\n- one\n',
		[p('.writer/sources', slug, 'notes.md')]: 'notes',
		[p('.writer/sources', `${slug}.json`)]: '[]',
		[p('.writer/inline', `${slug}.json`)]: '{"base":"a","suggested":"b"}',
		[p('.writer/history', slug, '1767225600000.md')]: '---\ntitle: an older version\n---\n\nOld.\n',
	});
	const write = async (all: Record<string, string>) => {
		for (const [f, text] of Object.entries(all)) {
			await mkdir(path.dirname(f), { recursive: true });
			await writeFile(f, text);
		}
	};

	beforeEach(async () => {
		root = await mkdtemp(path.join(tmpdir(), 'trash-test-'));
		await mkdir(p(BLOG_DIR), { recursive: true });
		posts = new Posts(root);
		trash = new Trash(root, posts);
	});
	afterEach(() => rm(root, { recursive: true, force: true }));

	test('delete moves the post and everything that belongs to it; restore puts it all back', async () => {
		const all = files('doomed');
		await write(all);
		await write({ [p('.writer/briefs', 'other.md')]: 'keep', [p('.writer/ai', 'other', 'chat.json')]: 'keep' });
		const item = await trash.delete('doomed', true);
		expect(item).toMatchObject({ slug: 'doomed', title: 'doomed', status: 'ready', archived: true, ext: '.md', tracked: true });
		expect(new Date(item.expiresAt).valueOf() - new Date(item.deletedAt).valueOf()).toBe(TRASH_DAYS * 86_400_000);
		for (const f of Object.keys(all)) expect(existsSync(f)).toBe(false);
		expect(existsSync(p('.writer/briefs', 'other.md')) && existsSync(p('.writer/ai', 'other', 'chat.json'))).toBe(true);
		expect((await readdir(p('.writer/trash', item.id))).sort()).toEqual(['ai', 'ai-legacy.json', 'assets', 'brief.md', 'history', 'inline.json', 'meta.json', 'post.md', 'sources', 'sources.json']);
		expect((await trash.list()).map((i) => i.id)).toEqual([item.id]);

		await trash.restore(item.id);
		for (const [f, text] of Object.entries(all)) expect(await readFile(f, 'utf8')).toBe(text);
		expect(existsSync(p('.writer/trash', item.id))).toBe(false);
		expect(await trash.list()).toEqual([]);
	});

	test('a post with nothing else deletes and restores too', async () => {
		await write({ [p(BLOG_DIR, 'bare.mdx')]: "---\ntitle: 'Bare'\ndescription: ''\npubDate: 2026-01-01\ndraft: true\n---\n\nx\n" });
		const item = await trash.delete('bare');
		expect(item.ext).toBe('.mdx');
		expect(item.tracked).toBe(false);
		await trash.restore(item.id);
		expect(posts.file('bare')).toBe(p(BLOG_DIR, 'bare.mdx'));
	});

	test('published posts are refused, and so are missing ones', async () => {
		await write({ [p(BLOG_DIR, 'live.md')]: "---\ntitle: 'Live'\ndescription: ''\npubDate: 2026-01-01\ndraft: false\n---\n\nx\n" });
		await expect(trash.delete('live')).rejects.toThrow(/published/);
		expect(existsSync(p(BLOG_DIR, 'live.md'))).toBe(true);
		await expect(trash.delete('nope')).rejects.toThrow(/No post/);
	});

	test('restore refuses when the name is taken again', async () => {
		await write(files('twin'));
		const item = await trash.delete('twin');
		await write({ [p(BLOG_DIR, 'twin.md')]: "---\ntitle: 'New twin'\ndescription: ''\npubDate: 2026-01-01\ndraft: true\n---\n\nnew\n" });
		await expect(trash.restore(item.id)).rejects.toThrow(/exists again/);
		expect(await readFile(p(BLOG_DIR, 'twin.md'), 'utf8')).toContain('New twin');
		expect((await trash.list()).length).toBe(1);
	});

	test('restore refuses rather than overwrite a newer brief or chat', async () => {
		await write(files('clash'));
		const item = await trash.delete('clash');
		await write({ [p('.writer/briefs', 'clash.md')]: 'newer brief' });
		await expect(trash.restore(item.id)).rejects.toThrow(/overwrite/);
		expect(posts.file('clash')).toBe(null);
		expect(await readFile(p('.writer/briefs', 'clash.md'), 'utf8')).toBe('newer brief');
	});

	test('purge clears items older than 30 days only', async () => {
		await write(files('fresh'));
		const fresh = await trash.delete('fresh');
		const oldId = `old--${Date.now() - (TRASH_DAYS + 1) * 86_400_000}`;
		await write({ [p('.writer/trash', oldId, 'meta.json')]: JSON.stringify({ id: oldId, slug: 'old', deletedAt: '2000-01-01T00:00:00.000Z' }) });
		expect((await trash.list()).map((i) => i.id)).toEqual([fresh.id]); // listing purges first
		expect(existsSync(p('.writer/trash', oldId))).toBe(false);
		expect(await trash.purge(Date.now() + (TRASH_DAYS + 1) * 86_400_000)).toBe(1);
		expect(existsSync(p('.writer/trash', fresh.id))).toBe(false);
	});

	test('bad ids are refused', async () => {
		await expect(trash.restore('../../etc')).rejects.toThrow(/Invalid/);
		await expect(trash.forget('../../etc')).rejects.toThrow(/Invalid/);
		await expect(trash.forget('..')).rejects.toThrow(/Invalid/);
	});

	test('Delete forever removes one item and nothing else (ASH-86)', async () => {
		await write(files('one'));
		await write(files('two'));
		const one = await trash.delete('one');
		const two = await trash.delete('two');
		await write({ [p('.writer/briefs', 'other.md')]: 'keep' });
		expect((await trash.forget(one.id)).slug).toBe('one');
		expect(existsSync(p('.writer/trash', one.id))).toBe(false);
		expect((await trash.list()).map((i) => i.id)).toEqual([two.id]);
		expect(existsSync(p('.writer/briefs', 'other.md'))).toBe(true);
		await expect(trash.forget(one.id)).rejects.toThrow(/no longer in the trash/);
	});

	test('Empty trash removes every item and keeps the folder (ASH-86)', async () => {
		await write(files('a'));
		await write(files('b'));
		await trash.delete('a');
		await trash.delete('b');
		await write({ [p('.writer/trash', 'README.txt')]: 'not an item' });
		expect(await trash.empty()).toBe(2);
		expect(await trash.list()).toEqual([]);
		expect(existsSync(p('.writer/trash'))).toBe(true);
		expect(existsSync(p('.writer/trash', 'README.txt'))).toBe(true); // only items it made
		expect(await trash.empty()).toBe(0);
	});
});

describe('Posts: archived', () => {
	let root: string;
	let posts: Posts;
	beforeEach(async () => {
		root = await mkdtemp(path.join(tmpdir(), 'archive-test-'));
		await mkdir(path.join(root, BLOG_DIR), { recursive: true });
		posts = new Posts(root);
	});
	afterEach(() => rm(root, { recursive: true, force: true }));

	test('archive and restore change only the archived key; status stays', async () => {
		const slug = await posts.create('Set aside', '', '', 'idea');
		await posts.write(slug, { archived: true });
		expect((await posts.read(slug)).data).toMatchObject({ archived: true, status: 'idea' });
		await posts.write(slug, { archived: false });
		const text = await readFile(path.join(root, BLOG_DIR, `${slug}.md`), 'utf8');
		expect(text).not.toContain('archived');
		expect((await posts.read(slug)).data).toMatchObject({ archived: false, status: 'idea' });
	});

	test('a published post refuses archive, and publishing drops archived', async () => {
		await writeFile(path.join(root, BLOG_DIR, 'live.md'), "---\ntitle: 'Live'\ndescription: ''\npubDate: 2026-01-01\ndraft: false\n---\n\nx\n");
		await expect(posts.write('live', { archived: true })).rejects.toThrow(/published/);
		const slug = await posts.create('Going out');
		await posts.write(slug, { archived: true });
		await posts.markPublished(slug);
		expect((await posts.read(slug)).data).toMatchObject({ archived: false, status: 'published' });
	});
});
