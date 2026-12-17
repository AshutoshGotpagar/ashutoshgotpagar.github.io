/**
 * The quick check: mechanical problems in a post, found instantly and for free, so a Claude review
 * can spend its tokens on substance. Works on the Markdown the editor saves.
 */

export interface Issue {
	/** Stable id for the kind of problem. */
	kind: 'escaped-marker' | 'empty-item' | 'double-space' | 'empty-link' | 'broken-link' | 'heading-skip' | 'h1-in-body' | 'todo' | 'no-description' | 'no-title';
	message: string;
	/** 1-based line in the body; 0 for the title or description. */
	line: number;
	/** Text from that line to find it in the editor (Show). */
	quote?: string;
}

/** Strips Markdown so a quote can be found in the editor's text. */
const plain = (s: string) =>
	s
		.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
		.replace(/^#+\s+/, '')
		.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/[*_`~]/g, '')
		.replace(/\\(.)/g, '$1')
		.trim();

/**
 * `posts`: slugs of the site's posts, to check links to /blog/<slug>/. Without it, those links
 * aren't checked.
 */
export function checkPost(post: { title: string; description: string; body: string }, posts?: string[]): Issue[] {
	const issues: Issue[] = [];
	if (!post.title.trim()) issues.push({ kind: 'no-title', line: 0, message: 'The post has no title.' });
	if (!post.description.trim())
		issues.push({ kind: 'no-description', line: 0, message: 'No description. It shows under the title in lists, feeds and search results.' });

	let fence: string | null = null;
	let lastLevel = 1; // the title is the H1
	const lines = post.body.split('\n');
	lines.forEach((raw, i) => {
		const line = i + 1;
		const f = /^\s*(```|~~~)/.exec(raw);
		if (f) {
			if (!fence) fence = f[1];
			else if (f[1] === fence) fence = null;
			return;
		}
		if (fence) return;
		// Inline code and its contents are left alone.
		const text = raw.replace(/`[^`]*`/g, (m) => 'x'.repeat(m.length));
		const quote = plain(raw) || undefined;

		if (/^\s*[-*+]\s+\d+\\[.)]\s/.test(text))
			issues.push({ kind: 'escaped-marker', line, quote, message: 'A bullet that starts with an escaped number ("- 1\\."). Make it a numbered list item instead.' });
		if (/^\s*(?:[-*+]|\d+[.)])\s*$/.test(text)) issues.push({ kind: 'empty-item', line, message: 'An empty list item.' });
		if (/\S {2,}\S/.test(text.trimStart())) issues.push({ kind: 'double-space', line, quote, message: 'Two or more spaces between words.' });

		for (const m of text.matchAll(/(!?)\[([^\]]*)\]\(\s*([^)\s]*)[^)]*\)/g)) {
			const [, image, label, href] = m;
			if (!href) issues.push({ kind: 'empty-link', line, quote, message: `${image ? 'An image' : `The link "${label}"`} has no address.` });
			else if (posts && !image) {
				const s = /^\/blog\/([^/#?]+)\/?(?:[#?].*)?$/.exec(href)?.[1];
				if (s && !posts.includes(s)) issues.push({ kind: 'broken-link', line, quote, message: `The link "${label}" points to /blog/${s}/, which isn't a post.` });
			}
		}

		const h = /^(#{1,6})\s+\S/.exec(text);
		if (h) {
			const level = h[1].length;
			if (level === 1) issues.push({ kind: 'h1-in-body', line, quote, message: 'A top-level heading (#) in the body. The title is already the page heading; use ## here.' });
			else if (level > lastLevel + 1)
				issues.push({ kind: 'heading-skip', line, quote, message: `The heading jumps from level ${lastLevel} to ${level}. Use ${'#'.repeat(lastLevel + 1)} here.` });
			lastLevel = level;
		}

		if (/\[TODO\b/i.test(text)) issues.push({ kind: 'todo', line, quote, message: 'A [TODO] placeholder is still in the post.' });
	});
	return issues;
}

/** One line per issue, for telling Claude what the quick check already found. */
export const describeIssues = (issues: Issue[]) => issues.map((i) => `- ${i.line ? `line ${i.line}: ` : ''}${i.message}`).join('\n');
