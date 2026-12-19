import { describe, expect, test } from 'bun:test';
import { checkPost, pageProfile } from '../../src/writer/check';

const post = (body: string, extra: Partial<{ title: string; description: string }> = {}) => ({ title: 'T', description: 'D', body, ...extra });
const kinds = (body: string, posts?: string[]) => checkPost(post(body), posts).map((i) => `${i.kind}@${i.line}`);

describe('quick check', () => {
	test('a clean post has no issues', () => {
		expect(kinds('Intro.\n\n## One\n\n- a\n- b\n\n1. x\n2. y\n\n### Sub\n\n[home](/)')).toEqual([]);
	});

	test('the YouTube bug: bullets with escaped numbers', () => {
		const body = 'Text.\n\n- 1\\. Switching should be quick.\n- 2\\. I should see accounts.\n';
		const issues = checkPost(post(body));
		expect(issues.map((i) => `${i.kind}@${i.line}`)).toEqual(['escaped-marker@3', 'escaped-marker@4']);
		expect(issues[0].quote).toBe('1. Switching should be quick.');
	});

	test('empty items, double spaces, empty links, TODOs', () => {
		expect(kinds('- a\n- \n\nOne  two.\n\nSee [this]().\n\n[TODO: add numbers]')).toEqual(['empty-item@2', 'double-space@4', 'empty-link@6', 'todo@8']);
	});

	test('indentation and trailing spaces are not double spaces', () => {
		expect(kinds('- a\n    - nested item\n\nLine with a break  \nnext')).toEqual([]);
	});

	test('headings: a skipped level and an H1 in the body', () => {
		expect(kinds('## A\n\n#### B\n\n# C')).toEqual(['heading-skip@3', 'h1-in-body@5']);
	});

	test('links to posts that do not exist', () => {
		const body = '[a](/blog/hello-world/) [b](/blog/nope/) [c](/blog/hello-world/#x) [d](https://x.dev)';
		expect(kinds(body, ['hello-world'])).toEqual(['broken-link@1']);
		expect(kinds(body)).toEqual([]);
	});

	test('code is left alone', () => {
		expect(kinds('```sh\n- 1\\. not a list  here\n# comment\n```\n\nUse `a  b` here.')).toEqual([]);
	});

	test('missing title and description', () => {
		expect(checkPost(post('x', { title: ' ', description: '' })).map((i) => i.kind)).toEqual(['no-title', 'no-description']);
	});
});

describe('pageProfile', () => {
	const body = [
		'Intro line one about the problem.',
		'',
		'## Why',
		'',
		`${'word '.repeat(120).trim()}.`,
		'',
		`${'more '.repeat(60).trim()}.`,
		'',
		'## How it works',
		'',
		'- a step',
		'- another step',
		'',
		'```lua',
		'local x = 1',
		'```',
		'',
		'![](../../assets/blog/x/switch.gif)',
		'',
		'[TODO: screenshot of the switcher]',
	].join('\n');
	const p = pageProfile(post(body));

	test('counts words, sections, images and code', () => {
		expect(p).toContain('1 image (1 GIF), 1 code block');
		expect(p).toContain('- (intro, before the first heading): 6 · 0 · 0 · 0');
		expect(p).toContain('- How it works:');
	});

	test('finds the longest stretch of plain text and long paragraphs', () => {
		expect(p).toContain('nothing to break it up: 180 words');
		expect(p).toContain('Paragraphs over 110 words: 1');
	});

	test('flags visuals still marked TODO and images without alt text', () => {
		expect(p).toContain('Visuals still marked TODO: 1.');
		expect(p).toContain('Images without alt text: 1.');
	});

	test("an image block's size alone is not alt text (ASH-73)", () => {
		expect(pageProfile(post('Intro.\n\n![1.00](a.gif)\n\n![A barn|0.75](b.png)\n'))).toContain('Images without alt text: 1.');
	});

	test('ignores what is inside code blocks', () => {
		expect(pageProfile(post('```md\n## Not a heading\n![](x.png)\n```'))).toContain('0 images, 1 code block');
	});
});
