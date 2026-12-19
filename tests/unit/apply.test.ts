// Unit tests for applying cards (src/writer/apply.ts) on a schema with the same node names
// and content rules as Milkdown's CommonMark preset. Run: bun test tests/unit
import { describe, expect, test } from 'bun:test';
import { Fragment, Schema, type Node as PMNode } from 'prosemirror-model';
import { EditorState } from 'prosemirror-state';
import { altText, findQuote, imageAlt, normQuote, plainText, replaceHit } from '../../src/writer/apply';

const schema = new Schema({
	nodes: {
		doc: { content: 'block+' },
		paragraph: { content: 'inline*', group: 'block' },
		heading: { content: 'inline*', group: 'block', attrs: { level: { default: 2 } } },
		blockquote: { content: 'block+', group: 'block' },
		bullet_list: { content: 'listItem+', group: 'block' },
		ordered_list: { content: 'listItem+', group: 'block' },
		list_item: { content: 'paragraph block*', group: 'listItem' },
		hardbreak: { inline: true, group: 'inline' },
		image: { inline: true, group: 'inline', atom: true, attrs: { src: { default: '' }, alt: { default: '' }, title: { default: '' } } },
		// Milkdown's image-block: an image on its own line, its size kept in the Markdown alt.
		'image-block': { group: 'block', atom: true, attrs: { src: { default: '' }, alt: { default: null }, caption: { default: '' }, ratio: { default: 1 } } },
		text: { group: 'inline' },
	},
	marks: { strong: {}, inlineCode: {} },
});

const n = schema.nodes;
const p = (t: string) => n.paragraph.create(null, t ? schema.text(t) : null);
const li = (...c: PMNode[]) => n.list_item.create(null, c);
const ul = (...items: (string | PMNode)[]) => n.bullet_list.create(null, items.map((i) => (typeof i === 'string' ? li(p(i)) : i)));
const ol = (...items: string[]) => n.ordered_list.create(null, items.map((i) => li(p(i))));
const doc = (...c: PMNode[]) => n.doc.create(null, c);

/** A compact outline of a document: one line per textblock, indented by list depth. */
function outline(d: PMNode) {
	const lines: string[] = [];
	// Lists nest: indent their children.
	const visit = (node: PMNode, indent: string) => {
		node.forEach((child) => {
			if (child.isTextblock) lines.push(indent + child.textContent);
			else if (child.type.name === 'bullet_list' || child.type.name === 'ordered_list') {
				let i = 0;
				child.forEach((item) => {
					const m = child.type.name === 'bullet_list' ? '- ' : `${++i}. `;
					item.forEach((c, _o, idx) => {
						if (c.isTextblock) lines.push(indent + (idx === 0 ? m : '  ') + c.textContent);
						else visit(item.copy(Fragment.from(c)), indent + '  ');
					});
				});
			} else visit(child, indent + '  ');
		});
	};
	visit(d, '');
	return lines.join('\n');
}

function apply(d: PMNode, quote: string, replacement: Fragment) {
	const state = EditorState.create({ schema, doc: d });
	const hit = findQuote(state.doc, quote);
	if (!hit) throw new Error(`quote not found: ${quote}`);
	const tr = state.tr;
	const res = replaceHit(tr, hit, replacement);
	if (!res) return null;
	return { doc: tr.doc, res };
}

// The post as it was before the bug: a bullet whose nested list holds the four points,
// with the conclusion after it.
const youtube = () =>
	doc(
		ul(
			'One idea while brainstorming: a picker on Super + Shift + Y.',
			li(
				p("I'm not fully keyboard-driven on Hyprland yet. What I cared about:"),
				ul(
					'Switching should be quick and easy.',
					'I should see which accounts are available.',
					"Each account's tab state should be kept.",
					'It should feel like part of YouTube itself. So the switcher went into YouTube\'s own header.',
				),
			),
			'The split: Hyprland makes the windows act like one.',
		),
	);

describe('findQuote', () => {
	test('strips Markdown and list markers on every line', () => {
		expect(normQuote('- **One** thing\n2. [two](x) things')).toBe('One thing two things');
	});
	test('matches across list items', () => {
		const d = youtube();
		const hit = findQuote(d, 'Switching should be quick and easy.\nI should see which accounts are available.');
		expect(hit).not.toBeNull();
		expect(d.textBetween(hit!.from, hit!.to, '|')).toBe('Switching should be quick and easy.|I should see which accounts are available.');
	});
	test('keeps code and unpaired underscores (ASH-69)', () => {
		// The editor holds a code span as plain text with an inline code mark.
		const code = schema.text('chrome-youtube.com__-<Profile>', [schema.marks.inlineCode.create()]);
		const d = doc(
			ul(li(n.paragraph.create(null, [schema.text('Each account is its own app window, with class '), code, schema.text('.')]))),
			p('Keep snake__case and __init__ as they are.'),
		);
		for (const q of [
			'Each account is its own app window, with class chrome-youtube.com__-<Profile>.',
			'- Each account is its own app window, with class `chrome-youtube.com__-<Profile>`.',
			'with class `chrome-youtube.com__-<Profile>`',
			'Keep snake__case and __init__ as they are.',
		]) {
			expect(findQuote(d, q)).not.toBeNull();
		}
		expect(normQuote('a `x__y` and __bold__ and **b** and ~~s~~')).toBe('a x__y and bold and b and s');
		expect(normQuote('``a `b` c``')).toBe('a `b` c');
	});
	test('drops backslash escapes the Markdown file has (ASH-69)', () => {
		const d = doc(p('1. Switching should be quick and easy.'), p('[TODO: cut this down] and a*b'));
		expect(findQuote(d, '1\\. Switching should be quick')).not.toBeNull();
		expect(findQuote(d, '\\[TODO: cut this down\\] and a\\*b')).not.toBeNull();
		// Inside code a backslash is literal.
		expect(normQuote('`a\\.b`')).toBe('a\\.b');
	});
	test('a quote that spaces inline code or punctuation differently is still found (ASH-84)', () => {
		// The post wrote `` Ctrl + ` ``: Markdown drops the padding, so the text is "Ctrl + `, then".
		// Claude's quote kept the padding: "Ctrl + ` , then". The blockquote after it is another block.
		const code = schema.text('Ctrl + `', [schema.marks.inlineCode.create()]);
		const d = doc(
			n.paragraph.create(null, [schema.text('I press '), code, schema.text(', then type what I want:')]),
			n.blockquote.create(null, [p('make the dock hide itself')]),
			p('It worked the first time.'),
		);
		const quote = 'I press Ctrl + ` , then type what I want:\nmake the dock hide itself\nIt worked the first time.';
		const hit = findQuote(d, quote);
		expect(hit).not.toBeNull();
		expect(d.textBetween(hit!.from, hit!.to, '|')).toBe('I press Ctrl + `, then type what I want:|make the dock hide itself|It worked the first time.');
		// Spacing around punctuation and code edges, either way round.
		expect(findQuote(d, 'I press Ctrl+`, then')).not.toBeNull();
		expect(findQuote(d, 'It worked the first time .')).not.toBeNull();
		// An exact match still wins over a looser one elsewhere.
		const twice = doc(p('a b c'), p('abc'));
		expect(twice.textBetween(findQuote(twice, 'abc')!.from, findQuote(twice, 'abc')!.to)).toBe('abc');
		// Ignoring spaces doesn't make unrelated text match.
		expect(findQuote(d, 'I press Ctrl + ` , then type what I need')).toBeNull();
	});
	test('falls back to the quote as written when the post has the syntax literally', () => {
		expect(findQuote(doc(p('Use ** for bold, like **this**.')), 'Use ** for bold, like **this**.')).not.toBeNull();
	});
	test('ignores case as a fallback, and fails cleanly', () => {
		expect(findQuote(youtube(), 'switching SHOULD be quick')).not.toBeNull();
		expect(findQuote(youtube(), 'not in the post')).toBeNull();
	});
});

describe('replaceHit', () => {
	test('regression: bullets become a numbered list plus a paragraph (the YouTube post)', () => {
		const out = apply(
			youtube(),
			"Switching should be quick and easy. I should see which accounts are available. Each account's tab state should be kept. It should feel like part of YouTube itself. So the switcher went into YouTube's own header.",
			Fragment.from([
				ol(
					'Switching should be quick and easy.',
					'I should see which accounts are available.',
					"Each account's tab state should be kept.",
					'It should feel like part of YouTube itself.',
				),
				p("So the switcher went into YouTube's own header."),
			]),
		);
		expect(out).not.toBeNull();
		expect(outline(out!.doc)).toBe(
			[
				'- One idea while brainstorming: a picker on Super + Shift + Y.',
				"- I'm not fully keyboard-driven on Hyprland yet. What I cared about:",
				'  1. Switching should be quick and easy.',
				'  2. I should see which accounts are available.',
				"  3. Each account's tab state should be kept.",
				'  4. It should feel like part of YouTube itself.',
				"  So the switcher went into YouTube's own header.",
				'- The split: Hyprland makes the windows act like one.',
			].join('\n'),
		);
		expect(out!.doc.textContent).not.toContain('1.');
	});

	test('removing a whole bullet leaves no empty bullet', () => {
		const out = apply(youtube(), 'I should see which accounts are available.', Fragment.empty)!;
		expect(outline(out.doc)).not.toContain('I should see');
		expect(outline(out.doc).split('\n').filter((l) => /^\s*- \s*$/.test(l))).toHaveLength(0);
		out.doc.check();
	});

	test('removing every item of a list removes the list', () => {
		const d = doc(p('Intro.'), ul('a one', 'b two'), p('Outro.'));
		const out = apply(d, 'a one b two', Fragment.empty)!;
		expect(outline(out.doc)).toBe('Intro.\nOutro.');
	});

	test('removing a whole paragraph removes it; part of one removes only that text', () => {
		const d = doc(p('Keep this.'), p('Drop this one.'), p('Keep that.'));
		expect(outline(apply(d, 'Drop this one.', Fragment.empty)!.doc)).toBe('Keep this.\nKeep that.');
		expect(outline(apply(d, ' this one', Fragment.empty)!.doc)).toBe('Keep this.\nDrop.\nKeep that.');
	});

	test('a one-paragraph replacement inside a block swaps only the quoted text', () => {
		const d = doc(p('The quick brown fox.'));
		const out = apply(d, 'quick brown', Fragment.from(p('slow red')))!;
		expect(outline(out.doc)).toBe('The slow red fox.');
		expect(out.doc.textBetween(out.res.from, out.res.to)).toBe('slow red');
	});

	test('two paragraphs merge into one', () => {
		const d = doc(p('First half.'), p('Second half.'), p('Other.'));
		expect(outline(apply(d, 'First half. Second half.', Fragment.from(p('Both halves.')))!.doc)).toBe('Both halves.\nOther.');
	});

	test('one bullet split into two bullets stays in the same list', () => {
		const d = doc(ul('a', 'b and c', 'd'));
		expect(outline(apply(d, 'b and c', Fragment.from(ul('b', 'c')))!.doc)).toBe('- a\n- b\n- c\n- d');
	});

	test('a whole bullet list becomes a numbered list', () => {
		const d = doc(p('Steps:'), ul('one', 'two'));
		expect(outline(apply(d, 'one two', Fragment.from(ol('one', 'two')))!.doc)).toBe('Steps:\n1. one\n2. two');
	});

	test('two paragraphs over part of a paragraph split it, as a paste would', () => {
		const d = doc(p('Start. Middle. End.'));
		const out = apply(d, 'Middle.', Fragment.from([p('New one.'), p('New two.')]))!;
		expect(outline(out.doc)).toBe('Start. New one.\nNew two. End.');
	});

	test('undo: the original content goes back where the new content landed', () => {
		const d = youtube();
		const out = apply(d, "Each account's tab state should be kept.", Fragment.from(p('Tabs survive switching.')))!;
		const state = EditorState.create({ schema, doc: out.doc });
		const tr = state.tr;
		const back = replaceHit(tr, { from: out.res.from, to: out.res.to }, out.res.original)!;
		expect(back).not.toBeNull();
		expect(tr.doc.eq(d)).toBe(true);
	});

	test('undo of a block replacement restores the bullets', () => {
		const d = doc(p('Steps:'), ul('one', 'two'), p('After.'));
		const out = apply(d, 'one two', Fragment.from(ol('one', 'two')))!;
		const tr = EditorState.create({ schema, doc: out.doc }).tr;
		replaceHit(tr, findQuote(tr.doc, 'one two')!, out.res.original);
		expect(tr.doc.eq(d)).toBe(true);
	});
});

describe('image alt text (ASH-73)', () => {
	const block = (alt: string | null, ratio = 1) => n['image-block'].create({ src: 'switcher.gif', alt, ratio });
	// The YouTube post: an image block with no alt text at size 1, written ![1.00](switcher.gif).
	const post = (img = block(null)) => doc(p('Before.'), img, p('After.'));
	const imageIn = (d: PMNode) => {
		let found: PMNode | null = null;
		d.descendants((x) => {
			if (x.type.name.startsWith('image')) found = x;
		});
		return found as PMNode | null;
	};

	test("an image block's Markdown alt holds its size", () => {
		expect(imageAlt(block(null))).toBe('1.00');
		expect(imageAlt(block('A barn'))).toBe('A barn');
		expect(imageAlt(block('A barn', 0.75))).toBe('A barn|0.75');
		expect(altText('1.00')).toBe('');
		expect(altText('A barn|0.75')).toBe('A barn');
		expect(altText('A barn')).toBe('A barn');
	});

	test('a quote of the alt as Markdown has it finds the whole image block', () => {
		const d = post();
		const hit = findQuote(d, '1.00')!;
		expect(hit).not.toBeNull();
		expect(d.nodeAt(hit.from)?.type.name).toBe('image-block');
		expect(hit.to).toBe(hit.from + d.nodeAt(hit.from)!.nodeSize);
		expect(findQuote(post(block('A barn', 0.75)), 'A barn')).not.toBeNull();
	});

	test('image Markdown as the replacement sets the alt text and keeps the size (what the card sent)', () => {
		const out = apply(post(block(null, 0.5)), '0.50', Fragment.from(block('Clicking avatars to switch accounts')))!;
		const img = imageIn(out.doc)!;
		expect(img.type.name).toBe('image-block');
		expect(img.attrs.alt).toBe('Clicking avatars to switch accounts');
		expect(img.attrs.ratio).toBe(0.5);
		expect(img.attrs.src).toBe('switcher.gif');
		expect(outline(out.doc)).toBe('Before.\nAfter.');
	});

	test('an inline image in the replacement works too, without carrying a size into the alt', () => {
		const inline = n.paragraph.create(null, [n.image.create({ src: 'switcher.gif', alt: 'Clicking avatars|1.00' })]);
		const img = imageIn(apply(post(), '1.00', Fragment.from(inline))!.doc)!;
		expect(img.type.name).toBe('image-block');
		expect(img.attrs.alt).toBe('Clicking avatars');
	});

	test('plain text as the replacement changes only the alt text', () => {
		const img = imageIn(apply(post(), '1.00', Fragment.from(p('Clicking avatars to switch accounts')))!.doc)!;
		expect(img.attrs.alt).toBe('Clicking avatars to switch accounts');
		expect(img.attrs.src).toBe('switcher.gif');
	});

	test('inline images are found by their alt text as well', () => {
		const d = doc(n.paragraph.create(null, [schema.text('See '), n.image.create({ src: 'x.png', alt: 'the menu' }), schema.text(' here.')]));
		const img = imageIn(apply(d, 'the menu', Fragment.from(p('The account menu')))!.doc)!;
		expect(img.type.name).toBe('image');
		expect(img.attrs.alt).toBe('The account menu');
	});

	test('undo finds the image again by its new alt and restores it', () => {
		const d = post();
		const out = apply(d, '1.00', Fragment.from(p('New alt')))!;
		expect(plainText(out.doc, out.res.from, out.res.to)).toBe('New alt');
		const tr = EditorState.create({ schema, doc: out.doc }).tr;
		replaceHit(tr, findQuote(tr.doc, 'New alt')!, out.res.original);
		expect(tr.doc.eq(d)).toBe(true);
	});

	test('text around an image is still found, and quotes still run across blocks', () => {
		expect(findQuote(post(), 'Before.')).not.toBeNull();
		expect(findQuote(post(), 'After.')).not.toBeNull();
		expect(findQuote(doc(p('One.'), p('Two.')), 'One.\nTwo.')).not.toBeNull();
	});
});
