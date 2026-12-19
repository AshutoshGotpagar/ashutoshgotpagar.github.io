// Publish and Unpublish (ASH-79, decision 0022) against a throwaway git repo with a bare "remote"
// beside it. Nothing here touches this project's repo or GitHub.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { LiveSite, TAKEN_DOWN_FILE, readTakenDown } from '../../src/writer/live';
import { BLOG_DIR, Posts } from '../../src/writer/posts';
import { Trash } from '../../src/writer/trash';

describe('LiveSite: publish and unpublish', () => {
	let base: string;
	let root: string;
	let remote: string;
	let posts: Posts;
	let trash: Trash;
	let live: LiveSite;
	const p = (...parts: string[]) => path.join(root, ...parts);
	const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
	/** What the remote's main has: its files, and a file's text. */
	const remoteFiles = () => execFileSync('git', ['ls-tree', '-r', '--name-only', 'main'], { cwd: remote, encoding: 'utf8' }).trim().split('\n');
	const remoteText = (file: string) => execFileSync('git', ['show', `main:${file}`], { cwd: remote, encoding: 'utf8' });
	const lastMessage = () => execFileSync('git', ['log', '-1', '--format=%s', 'main'], { cwd: remote, encoding: 'utf8' }).trim();
	const post = (title: string, fm = 'draft: false') => `---\ntitle: '${title}'\ndescription: ''\npubDate: 2026-01-01\n${fm}\n---\n\nThe body of ${title}.\n`;
	const write = async (file: string, text: string) => {
		await mkdir(path.dirname(file), { recursive: true });
		await writeFile(file, text);
	};

	beforeEach(async () => {
		base = await mkdtemp(path.join(tmpdir(), 'live-test-'));
		root = path.join(base, 'site');
		remote = path.join(base, 'remote.git');
		execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote]);
		await mkdir(root);
		git('init', '-q', '-b', 'main');
		git('config', 'user.name', 'Test');
		git('config', 'user.email', 'test@example.invalid');
		git('config', 'commit.gpgsign', 'false');
		git('config', 'core.hooksPath', '/dev/null');
		await write(p(BLOG_DIR, 'live.md'), post('Live one'));
		await write(p('src/assets/blog/live/photo.png'), 'png bytes');
		await write(p(BLOG_DIR, 'other.md'), post('Other'));
		await write(p(TAKEN_DOWN_FILE), '{}\n');
		git('add', '-A');
		git('commit', '-q', '-m', 'Start');
		git('remote', 'add', 'origin', remote);
		git('push', '-q', '-u', 'origin', 'main');
		posts = new Posts(root);
		trash = new Trash(root, posts);
		live = new LiveSite(root, posts, trash);
	});
	afterEach(() => rm(base, { recursive: true, force: true }));

	test('Take down: the post and its images leave git, a stub goes up, the draft stays local', async () => {
		await writeFile(p(BLOG_DIR, 'other.md'), post('Other, edited')); // unrelated work in progress
		const result = await live.unpublish('live', 'takedown');
		expect(result.ok).toBe(true);
		expect(remoteFiles()).not.toContain(`${BLOG_DIR}/live.md`);
		expect(remoteFiles()).not.toContain('src/assets/blog/live/photo.png');
		const stubs = JSON.parse(remoteText(TAKEN_DOWN_FILE));
		expect(Object.keys(stubs)).toEqual(['live']);
		expect(stubs.live.title).toBe('Live one');
		expect(stubs.live.takenDownAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		expect(lastMessage()).toBe('Take down post: Live one');
		expect(remoteText(`${BLOG_DIR}/other.md`)).toContain("'Other'"); // the unrelated edit wasn't committed
		// Locally: an untracked draft with its body, and its images.
		const local = await readFile(p(BLOG_DIR, 'live.md'), 'utf8');
		expect(local).toContain('draft: true');
		expect(local).toContain('The body of Live one.');
		expect(existsSync(p('src/assets/blog/live/photo.png'))).toBe(true);
		expect(git('status', '--porcelain', '--', `${BLOG_DIR}/live.md`)).toBe('?? src/content/blog/live.md');
		expect((await posts.read('live')).data).toMatchObject({ status: 'draft', takenDown: true });
	});

	test('publishing a taken-down post brings it back and removes the stub', async () => {
		await live.unpublish('live', 'takedown');
		await live.publish('live');
		expect(remoteFiles()).toContain(`${BLOG_DIR}/live.md`);
		expect(remoteFiles()).toContain('src/assets/blog/live/photo.png');
		expect(JSON.parse(remoteText(TAKEN_DOWN_FILE))).toEqual({});
		expect((await posts.read('live')).data).toMatchObject({ status: 'published', takenDown: false });
	});

	test('deleting a taken-down draft removes its stub from the site, then trashes it', async () => {
		await live.unpublish('live', 'takedown');
		const item = await live.deleteDraft('live', false);
		expect(item.slug).toBe('live');
		expect(item.log).toContain('Removed its taken-down page.');
		expect(JSON.parse(remoteText(TAKEN_DOWN_FILE))).toEqual({});
		expect(lastMessage()).toBe('Remove taken-down page: Live one');
		expect(posts.file('live')).toBe(null);
		expect((await trash.list()).map((i) => i.slug)).toEqual(['live']);
	});

	test('deleting an ordinary draft commits nothing', async () => {
		await write(p(BLOG_DIR, 'private.md'), post('Private', 'draft: true'));
		const before = git('rev-parse', 'HEAD');
		const item = await live.deleteDraft('private', false);
		expect(item.log).toBeUndefined();
		expect(git('rev-parse', 'HEAD')).toBe(before);
	});

	test('Unlist and List again change only the front matter, committed and pushed', async () => {
		await live.unpublish('live', 'unlist');
		expect(remoteText(`${BLOG_DIR}/live.md`)).toMatch(/^unlisted: true$/m);
		expect(lastMessage()).toBe('Unlist post: Live one');
		expect((await posts.read('live')).data).toMatchObject({ status: 'published', unlisted: true });
		await live.setUnlisted('live', false);
		expect(remoteText(`${BLOG_DIR}/live.md`)).not.toContain('unlisted');
		expect(lastMessage()).toBe('List again post: Live one');
	});

	test('taking down an unlisted post drops unlisted from the local draft', async () => {
		await live.unpublish('live', 'unlist');
		await live.unpublish('live', 'takedown');
		expect(await readFile(p(BLOG_DIR, 'live.md'), 'utf8')).not.toContain('unlisted');
	});

	test('Delete: the post and its images leave the site, and the local copy goes to the trash as a draft', async () => {
		const result = await live.unpublish('live', 'delete');
		expect(remoteFiles()).not.toContain(`${BLOG_DIR}/live.md`);
		expect(remoteFiles()).not.toContain('src/assets/blog/live/photo.png');
		expect(JSON.parse(remoteText(TAKEN_DOWN_FILE))).toEqual({});
		expect(lastMessage()).toBe('Delete post: Live one');
		expect(result.item).toMatchObject({ slug: 'live', status: 'draft', tracked: false });
		expect(existsSync(p(BLOG_DIR, 'live.md'))).toBe(false);
		await trash.restore(result.item!.id);
		expect((await posts.read('live')).data.status).toBe('draft');
		expect(existsSync(p('src/assets/blog/live/photo.png'))).toBe(true);
	});

	test('refuses off main, with other changes staged, and for drafts', async () => {
		await write(p(BLOG_DIR, 'other.md'), post('Other, staged'));
		git('add', '--', `${BLOG_DIR}/other.md`);
		await expect(live.unpublish('live', 'takedown')).rejects.toThrow(/staged/);
		await expect(live.unpublish('live', 'delete')).rejects.toThrow(/staged/);
		git('reset', '-q');
		await write(p(BLOG_DIR, 'private.md'), post('Private', 'draft: true'));
		await expect(live.unpublish('private', 'takedown')).rejects.toThrow(/isn't live/);
		await expect(live.unpublish('private', 'unlist')).rejects.toThrow(/isn't live/);
		git('switch', '-q', '-c', 'feature');
		await expect(live.unpublish('live', 'takedown')).rejects.toThrow(/Switch to main/);
		await expect(live.publish('live')).rejects.toThrow(/Switch to main/);
		expect(lastMessage()).toBe('Start');
		expect(await readTakenDown(root)).toEqual({});
	});

	test('a failed push still leaves the change committed, and says so', async () => {
		git('remote', 'set-url', 'origin', path.join(base, 'missing.git'));
		const result = await live.unpublish('live', 'takedown');
		expect(result.log.join('\n')).toMatch(/push failed/);
		expect(git('log', '-1', '--format=%s')).toBe('Take down post: Live one');
		await expect(live.publish('other')).rejects.toThrow(/push failed/); // Publish reports it as an error
	});
});
