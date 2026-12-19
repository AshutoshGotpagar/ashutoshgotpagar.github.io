// Applying Claude's cards to the post: finding a quoted passage, and replacing or removing
// it in a way that keeps the document's structure valid. Pure ProseMirror, no editor, so it
// can be tested on its own (apply.test.ts).
//
// A quote can cover part of a paragraph, a whole paragraph, or several blocks (paragraphs,
// list items, a whole list). The replacement is Markdown, parsed by the caller:
//   - empty: the quoted text is removed, and so is any block it fully covers (no empty
//     bullet is left behind);
//   - one paragraph, inside one block: the quoted text is swapped in place, keeping the rest
//     of the block;
//   - blocks over whole blocks: the covered blocks are replaced, moving up the tree (a list
//     item, then its list) until the new blocks fit there, so bullets can become a numbered
//     list, or a list plus a paragraph;
//   - blocks over part of a block: inserted the way a paste would be, splitting the block.
import { Fragment, Slice, type Node as PMNode, type ResolvedPos } from '@milkdown/kit/prose/model';
import type { Transaction } from '@milkdown/kit/prose/state';
import { altText } from './check';

export { altText };

export interface Hit {
	from: number;
	to: number;
}

const normChar = (c: string) => (/[‘’]/.test(c) ? "'" : /[“”]/.test(c) ? '"' : /\s/.test(c) ? ' ' : c);

/** Inline Markdown outside code spans: unwrap links, images and paired emphasis; drop backslash escapes. */
function stripProse(s: string) {
	return s
		.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/\*\*(?=\S)(.*?\S)\*\*/g, '$1')
		// __ is emphasis only at word edges, so snake__case and class names like a.com__-b stay.
		.replace(/(^|[^\p{L}\p{N}_])__(?=\S)(.*?\S)__(?![\p{L}\p{N}_])/gu, '$1$2')
		.replace(/~~(?=\S)(.*?\S)~~/g, '$1')
		.replace(/\\([!-/:-@[-`{-~])/g, '$1');
}

/**
 * One line of inline Markdown as the text a reader sees. Code spans keep their content as
 * written (underscores, <tags>, backslashes); only unpaired markers outside them stay.
 */
export function stripInline(line: string) {
	let out = '';
	let last = 0;
	for (const m of line.matchAll(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g)) {
		out += stripProse(line.slice(last, m.index));
		const code = m[2];
		out += /^ [\s\S]* $/.test(code) && code.trim() ? code.slice(1, -1) : code; // CommonMark trims one space each side
		last = m.index! + m[0].length;
	}
	return out + stripProse(line.slice(last));
}

const normSpace = (s: string) => s.split('').map(normChar).join('').replace(/ +/g, ' ').trim();

/** Quotes come from Claude as plain text; drop Markdown syntax it may have kept anyway, line by line. */
export function normQuote(q: string) {
	return normSpace(
		q
			.split('\n')
			.map((line) => stripInline(line.replace(/^\s*(>\s*)*(#+|[-*+]|\d+[.)])\s+/, '')))
			.join(' '),
	);
}

/**
 * Finds a quote in the post, within one block or across several in document order (blocks
 * are joined by a space). Tries the quote with Markdown stripped, then as written (for a post
 * that shows the syntax literally); exact case first, then ignoring case.
 */
export function findQuote(doc: PMNode, quote: string): Hit | null {
	const needles = [...new Set([normQuote(quote), normSpace(quote.split('\n').join(' '))])].filter(Boolean);
	if (!needles.length) return null;
	let text = '';
	const map: number[] = [];
	const push = (c: string, pos: number) => {
		if (c === ' ' && (text === '' || text.endsWith(' '))) return;
		text += c;
		map.push(pos);
	};
	// An image is one node: its alt text, as the Markdown file has it, is searchable, and a
	// match in it covers the whole image (every character maps to the image's position).
	const pushImage = (node: PMNode, pos: number) => {
		const alt = imageAlt(node);
		if (!alt) return push('￼', pos);
		for (const c of alt) push(normChar(c), pos);
	};
	doc.descendants((node, pos) => {
		if (isImage(node) && node.isBlock) {
			if (text) push(' ', pos);
			pushImage(node, pos);
			return false;
		}
		if (!node.isTextblock) return true;
		if (text) push(' ', pos); // between blocks
		node.forEach((child, offset) => {
			const start = pos + 1 + offset;
			if (child.isText) for (let i = 0; i < child.text!.length; i++) push(normChar(child.text![i]), start + i);
			else if (isImage(child)) pushImage(child, start);
			else push(child.type.name.includes('break') ? ' ' : '￼', start);
		});
		return false;
	});
	const lower = text.toLowerCase();
	for (const needle of needles) {
		for (const [hay, find] of [
			[text, needle],
			[lower, needle.toLowerCase()],
		]) {
			const at = hay.indexOf(find);
			if (at >= 0) return { from: map[at], to: map[at + find.length - 1] + 1 };
		}
	}
	// Last, ignore spaces: a quote can space things differently from what the reader sees, such
	// as keeping the padding of a double-backtick code span ("Ctrl + ` , then") (ASH-84).
	let bare = '';
	const bareMap: number[] = [];
	for (let i = 0; i < text.length; i++) {
		if (text[i] === ' ') continue;
		bare += text[i];
		bareMap.push(map[i]);
	}
	const bareLower = bare.toLowerCase();
	for (const needle of needles) {
		const find = needle.replace(/ /g, '');
		if (!find) continue;
		for (const [hay, f] of [
			[bare, find],
			[bareLower, find.toLowerCase()],
		]) {
			const at = hay.indexOf(f);
			if (at >= 0) return { from: bareMap[at], to: bareMap[at + f.length - 1] + 1 };
		}
	}
	return null;
}

// Images: an inline `image`, or the editor's `image-block` (an image on its own line), which keeps
// its display size in the Markdown alt: `![1.00](src)` is no alt text at size 1, `![A barn|0.75](src)`
// is alt text "A barn" at 0.75 (Milkdown's image-block/alt.ts).
const isImage = (n: PMNode) => n.type.name === 'image' || n.type.name === 'image-block';

const sizeOf = (ratio: unknown) => {
	const r = Number(ratio);
	return Number.isFinite(r) && r > 0 ? r.toFixed(2) : '1.00';
};

/** An image's alt as the Markdown file has it: what Claude reads and quotes. */
export function imageAlt(node: PMNode) {
	const alt = node.attrs.alt == null ? null : String(node.attrs.alt);
	if (node.type.name !== 'image-block') return alt ?? '';
	const size = sizeOf(node.attrs.ratio);
	if (alt === null) return size;
	return size === '1.00' ? alt : `${alt}|${size}`;
}


/** Plain text of a range, blocks separated by newlines: what a card inserted, to find it again. Images count as their alt. */
export function plainText(doc: PMNode, from: number, to: number) {
	return doc.textBetween(from, to, '\n', (leaf) => (isImage(leaf) ? imageAlt(leaf) : ' '));
}

/** The image node a hit covers exactly, if that's all it covers. */
function imageAt(doc: PMNode, hit: Hit) {
	const node = doc.nodeAt(hit.from);
	return node && isImage(node) && hit.to === hit.from + node.nodeSize ? node : null;
}

/** The first image in a fragment. */
function firstImage(frag: Fragment) {
	let found: PMNode | null = null;
	frag.descendants((n) => {
		if (!found && isImage(n)) found = n;
		return !found;
	});
	return found as PMNode | null;
}

/**
 * New attributes for an image a card replaces: from the image in the replacement (its alt and
 * src), or from plain text (the alt only). The image keeps its type, and its size unless the
 * replacement sets one.
 */
function imageAttrs(image: PMNode, content: Fragment): Record<string, unknown> | null {
	const block = image.type.name === 'image-block';
	const next = firstImage(content);
	if (next) {
		let alt: string | null = next.attrs.alt == null ? null : String(next.attrs.alt);
		if (block && next.type.name !== 'image-block' && alt !== null) alt = altText(alt) || null;
		if (!block && alt === null) alt = '';
		const attrs: Record<string, unknown> = { ...image.attrs, src: next.attrs.src || image.attrs.src, alt };
		if (block && next.type.name === 'image-block') {
			if (Number(next.attrs.ratio) !== 1) attrs.ratio = next.attrs.ratio;
			if (next.attrs.caption) attrs.caption = next.attrs.caption;
		}
		return attrs;
	}
	const alt = content.textBetween(0, content.size, ' ', ' ').replace(/\s+/g, ' ').trim();
	return alt ? { ...image.attrs, alt } : null;
}

/** True when nothing but whitespace lies between the hit and the edges of its first and last textblocks. */
function coversWholeBlocks(doc: PMNode, $from: ResolvedPos, $to: ResolvedPos) {
	const before = doc.textBetween($from.start(), $from.pos, '', '').trim();
	const after = doc.textBetween($to.pos, $to.end(), '', '').trim();
	return before === '' && after === '';
}

const isList = (n: PMNode) => n.type.name === 'bullet_list' || n.type.name === 'ordered_list';

/** How deep the first (or last) textblock sits in a fragment: the open depth for a paste. */
function textDepth(frag: Fragment, side: 'first' | 'last') {
	let depth = 0;
	let node = side === 'first' ? frag.firstChild : frag.lastChild;
	while (node) {
		depth++;
		if (node.isTextblock) return depth;
		node = side === 'first' ? node.firstChild : node.lastChild;
	}
	return 0;
}

/**
 * Where whole blocks can be replaced by `content`: starts at the blocks the hit covers and
 * moves up one level at a time, but only past a level the hit covers completely, so nothing
 * outside the quote is replaced.
 */
function planBlocks(doc: PMNode, hit: Hit, content: Fragment): { from: number; to: number; content: Fragment } | null {
	const $from = doc.resolve(hit.from);
	const $to = doc.resolve(hit.to);
	const range = $from.blockRange($to);
	if (!range) return null;
	let depth = range.depth;
	let start = range.startIndex;
	let end = range.endIndex;
	for (;;) {
		const parent = $from.node(depth);
		const full = start === 0 && end === parent.childCount;
		const oneList = content.childCount === 1 && isList(content.firstChild!);
		// A list over a whole list of another type replaces that list (bullets become numbers).
		const changesType = oneList && isList(parent) && content.firstChild!.type !== parent.type;
		if (!(changesType && full && depth > 0)) {
			const candidates = oneList && isList(parent) ? [content.firstChild!.content, content] : [content];
			for (const c of candidates) {
				if (parent.canReplace(start, end, c)) {
					return { from: $from.posAtIndex(start, depth), to: $from.posAtIndex(end, depth), content: c };
				}
			}
		}
		if (!full || depth === 0) return null;
		start = $from.index(depth - 1);
		end = start + 1;
		depth--;
	}
}

export interface Applied {
	/** Where the new content now is. */
	from: number;
	to: number;
	/** What was there before, for undo. */
	original: Fragment;
}

/**
 * Replaces the hit with `content` (parsed Markdown, or inline nodes) in `tr`. Returns where
 * the new content landed and what it replaced, or null when it can't be placed there.
 */
export function replaceHit(tr: Transaction, hit: Hit, content: Fragment): Applied | null {
	const doc = tr.doc;
	const $from = doc.resolve(hit.from);
	const $to = doc.resolve(hit.to);
	const whole = coversWholeBlocks(doc, $from, $to);
	const steps = tr.steps.length;
	const done = (from: number, to: number): Applied | null => {
		if (tr.steps.length === steps) return null;
		const map = tr.mapping.slice(steps);
		return { from: map.map(from, -1), to: map.map(to, 1), original: doc.slice(from, to).content };
	};
	try {
		// A quote of an image's alt: change the image's alt (and src, if the replacement is an image), keep the image.
		const image = imageAt(doc, hit);
		const attrs = image && content.size ? imageAttrs(image, content) : null;
		if (attrs) {
			tr.setNodeMarkup(hit.from, undefined, attrs);
			return done(hit.from, hit.to);
		}
		// Remove.
		if (content.size === 0) {
			if (whole) {
				const range = $from.blockRange($to)!;
				const from = $from.posAtIndex(range.startIndex, range.depth);
				const to = $from.posAtIndex(range.endIndex, range.depth);
				tr.deleteRange(from, to);
				return done(from, to);
			}
			// Take one neighbouring space with the text, so no double space or " ." is left.
			let { from, to } = hit;
			const charAt = (pos: number) => (pos >= $from.start() && pos < $from.end() ? doc.textBetween(pos, pos + 1, '', '') : '');
			const before = charAt(from - 1);
			const after = $from.sameParent($to) ? charAt(to) : '';
			if (before === ' ' && (after === '' || after === ' ' || /[.,;:!?)]/.test(after))) from--;
			else if (after === ' ' && (before === '' || /[(]/.test(before))) to++;
			tr.delete(from, to);
			return done(from, to);
		}
		// Inline content, or one paragraph, within one textblock: swap the text in place.
		const inline = content.firstChild!.isInline
			? content
			: content.childCount === 1 && content.firstChild!.type.name === 'paragraph'
				? content.firstChild!.content
				: null;
		if (inline && $from.sameParent($to)) {
			tr.replaceWith(hit.from, hit.to, inline);
			return done(hit.from, hit.to);
		}
		if (content.firstChild!.isInline) return null;
		// Blocks over whole blocks.
		if (whole) {
			const plan = planBlocks(doc, hit, content);
			if (plan) {
				tr.replaceWith(plan.from, plan.to, plan.content);
				return done(plan.from, plan.to);
			}
		}
		// Blocks over part of a block (or nothing fitted): insert as a paste would.
		tr.replaceRange(hit.from, hit.to, new Slice(content, textDepth(content, 'first'), textDepth(content, 'last')));
		return done(hit.from, hit.to);
	} catch {
		return null;
	}
}
