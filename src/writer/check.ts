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

// ---------- page profile ----------

const WORDS_PER_MINUTE = 230;
const countWords = (s: string) => (s.match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu) ?? []).length;

/**
 * Alt text in a Markdown alt, without the editor's image size (Milkdown's image-block keeps it
 * there): `1.00` alone is no alt text, `A barn|0.75` is "A barn".
 */
export function altText(markdownAlt: string) {
	if (/^\d+\.\d+$/.test(markdownAlt.trim())) return '';
	return markdownAlt.replace(/\|\d+\.\d{2}$/, '');
}

type Block = { kind: 'heading' | 'para' | 'list' | 'code' | 'image' | 'quote' | 'table' | 'other'; words: number; text: string; level?: number; lang?: string; alt?: string; src?: string };

/** The post as a sequence of blocks: enough to see its shape, not a Markdown parser. */
function blocks(body: string): Block[] {
	const out: Block[] = [];
	const lines = body.split('\n');
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const fence = line.match(/^\s*(`{3,}|~{3,})\s*([\w+-]*)/);
		if (fence) {
			let j = i + 1;
			while (j < lines.length && !lines[j].trimStart().startsWith(fence[1])) j++;
			out.push({ kind: 'code', words: 0, text: '', lang: fence[2] });
			i = j;
			continue;
		}
		if (!line.trim()) continue;
		const h = line.match(/^(#{1,6})\s+(.*)/);
		if (h) {
			out.push({ kind: 'heading', words: 0, text: h[2].trim(), level: h[1].length });
			continue;
		}
		const img = line.match(/^\s*!\[([^\]]*)\]\(([^)\s]+)/);
		if (img) {
			out.push({ kind: 'image', words: 0, text: line, alt: altText(img[1]), src: img[2] });
			continue;
		}
		// Gather the rest of the block: lines up to a blank line or a new kind of block.
		const kind: Block['kind'] = /^\s*([-*+]|\d+[.)])\s/.test(line) ? 'list' : /^\s*>/.test(line) ? 'quote' : /^\s*\|/.test(line) ? 'table' : 'para';
		const buf = [line];
		while (i + 1 < lines.length && lines[i + 1].trim() && !/^(#{1,6}\s|\s*(`{3,}|~{3,})|\s*!\[)/.test(lines[i + 1])) buf.push(lines[++i]);
		const text = buf.join('\n');
		out.push({ kind, words: countWords(text.replace(/`[^`]*`/g, 'x').replace(/\]\([^)]*\)/g, ']')), text });
	}
	return out;
}

/**
 * How the post will read on the page, worked out from its Markdown: length, sections, where long
 * stretches of plain text are, and what visuals and code it has. Given to the Review tab, which
 * can't see the rendered page.
 */
export function pageProfile(post: { title: string; description: string; body: string }): string {
	const bs = blocks(post.body);
	const words = bs.reduce((n, b) => n + b.words, 0);
	const minutes = Math.max(1, Math.round(words / WORDS_PER_MINUTE));
	const images = bs.filter((b) => b.kind === 'image');
	const gifs = images.filter((b) => /\.gif$/i.test(b.src ?? ''));
	const code = bs.filter((b) => b.kind === 'code');
	const placeholders = bs.filter((b) => b.kind !== 'code' && /\[TODO[^\]]*(screenshot|image|gif|video|diagram|photo|picture)/i.test(b.text));

	// Sections: the intro before the first heading, then each ## or ### heading.
	type Section = { title: string; level: number; words: number; images: number; code: number; lists: number };
	const sections: Section[] = [{ title: '(intro, before the first heading)', level: 2, words: 0, images: 0, code: 0, lists: 0 }];
	for (const b of bs) {
		if (b.kind === 'heading' && (b.level ?? 2) >= 2) sections.push({ title: b.text, level: b.level ?? 2, words: 0, images: 0, code: 0, lists: 0 });
		const s = sections[sections.length - 1];
		s.words += b.words;
		if (b.kind === 'image') s.images++;
		if (b.kind === 'code') s.code++;
		if (b.kind === 'list') s.lists++;
	}
	if (!sections[0].words && !sections[0].images && !sections[0].code) sections.shift();

	// The longest stretch of paragraphs with nothing to break them up (heading, list, image, code, quote, table).
	let run = 0;
	let runStart = '';
	let longest = { words: 0, start: '' };
	for (const b of bs) {
		if (b.kind === 'para') {
			if (!run) runStart = b.text;
			run += b.words;
			if (run > longest.words) longest = { words: run, start: runStart };
		} else run = 0;
	}
	const longParas = bs.filter((b) => b.kind === 'para' && b.words > 110);

	const lines = [
		`About ${words} words, ${minutes} min read. ${sections.length} section${sections.length === 1 ? '' : 's'}, ${images.length} image${images.length === 1 ? '' : 's'}${gifs.length ? ` (${gifs.length} GIF)` : ''}, ${code.length} code block${code.length === 1 ? '' : 's'}.`,
		'Sections (words · images · code blocks · lists):',
		...sections.map((s) => `${'  '.repeat(Math.max(0, s.level - 2))}- ${s.title}: ${s.words} · ${s.images} · ${s.code} · ${s.lists}`),
		`Longest stretch of plain paragraphs with nothing to break it up: ${longest.words} words${longest.start ? `, starting "${longest.start.replace(/\s+/g, ' ').slice(0, 60)}…"` : ''}.`,
	];
	if (longParas.length) lines.push(`Paragraphs over 110 words: ${longParas.length} (${longParas.map((b) => `"${b.text.replace(/\s+/g, ' ').slice(0, 40)}…" ${b.words}`).join('; ')}).`);
	if (placeholders.length) lines.push(`Visuals still marked TODO: ${placeholders.length}.`);
	const noAlt = images.filter((b) => !b.alt?.trim()).length;
	if (noAlt) lines.push(`Images without alt text: ${noAlt}.`);
	return lines.join('\n');
}
