import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { postStatus } from '../../src/lib/status';
import { BLOG_DIR, Posts } from '../../src/writer/posts';

describe('postStatus (decision 0018)', () => {
	test('is worked out from draft and status', () => {
		expect(postStatus({ draft: false })).toBe('published');
		expect(postStatus({})).toBe('published'); // the schema's default
		expect(postStatus({ draft: true })).toBe('draft');
		expect(postStatus({ draft: true, status: 'idea' })).toBe('idea');
		expect(postStatus({ draft: true, status: 'ready' })).toBe('ready');
		expect(postStatus({ draft: true, status: 'nonsense' })).toBe('draft');
		expect(postStatus({ draft: false, status: 'ready' })).toBe('published'); // draft: false wins
	});
});

describe('Posts: statuses', () => {
	let root: string;
	let posts: Posts;
	const file = (slug: string) => path.join(root, BLOG_DIR, `${slug}.md`);
	const post = (slug: string, fm: string) => writeFile(file(slug), `---\ntitle: '${slug}'\ndescription: ''\npubDate: 2026-01-01\n${fm}\n---\n\nBody of ${slug}.\n`);

	beforeEach(async () => {
		root = await mkdtemp(path.join(tmpdir(), 'posts-test-'));
		await mkdir(path.join(root, BLOG_DIR), { recursive: true });
		posts = new Posts(root);
	});
	afterEach(() => rm(root, { recursive: true, force: true }));

	test('existing posts get a status without being edited', async () => {
		await post('old-draft', 'draft: true');
		await post('live', 'draft: false');
		const before = await readFile(file('old-draft'), 'utf8');
		const list = Object.fromEntries((await posts.list()).map((p) => [p.slug, p.status]));
		expect(list).toEqual({ 'old-draft': 'draft', live: 'published' });
		expect(await readFile(file('old-draft'), 'utf8')).toBe(before);
	});

	test('a draft moves to Idea, Ready and back to Draft; only status changes', async () => {
		await post('p', "draft: true\nplannedDate: '2027-01-05'");
		await posts.write('p', { status: 'ready' });
		let text = await readFile(file('p'), 'utf8');
		expect(text).toContain('status: ready');
		expect(text).toContain('draft: true');
		expect(text).toContain("plannedDate: '2027-01-05'");
		expect(text).toContain('Body of p.');
		expect((await posts.read('p')).data.status).toBe('ready');

		await posts.write('p', { status: 'idea' });
		expect((await posts.read('p')).data.status).toBe('idea');

		await posts.write('p', { status: 'draft' });
		text = await readFile(file('p'), 'utf8');
		expect(text).not.toContain('status:');
		expect((await posts.read('p')).data.status).toBe('draft');
	});

	test('a published post refuses a status change, and unknown statuses are refused', async () => {
		await post('live', 'draft: false');
		await post('d', 'draft: true');
		await expect(posts.write('live', { status: 'ready' })).rejects.toThrow(/published/);
		await expect(posts.write('d', { status: 'published' as never })).rejects.toThrow(/can't be set/);
		await expect(posts.write('d', { status: 'archived' as never })).rejects.toThrow(/can't be set/);
	});

	test('publishing drops status', async () => {
		await post('r', 'draft: true\nstatus: ready');
		await posts.markPublished('r');
		const text = await readFile(file('r'), 'utf8');
		expect(text).toContain('draft: false');
		expect(text).not.toContain('status:');
		expect((await posts.read('r')).data.status).toBe('published');
	});

	test('a new post is a Draft', async () => {
		const slug = await posts.create('Brand new');
		expect((await posts.read(slug)).data.status).toBe('draft');
	});

	test('+ Idea creates an Idea with its line as the description (ASH-76)', async () => {
		const slug = await posts.create('Someday post', 'Why it matters', '', 'idea');
		const { data } = await posts.read(slug);
		expect(data.status).toBe('idea');
		expect(data.draft).toBe(true);
		expect(data.description).toBe('Why it matters');
		await posts.write(slug, { status: 'draft' });
		expect((await posts.read(slug)).data.status).toBe('draft');
	});
});
