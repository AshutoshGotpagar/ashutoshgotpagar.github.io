import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'bun:test';
import JSZip from 'jszip';
import { SourcesStore, fileBase, htmlToMarkdown } from '../../src/writer/sources';

const ARTICLE = `<!doctype html><html><head><title>Fixing the brightness keys</title></head><body>
<nav><a href="/">Home</a> <a href="/about">About</a> Sign up for the newsletter</nav>
<main><article><h1>Fixing the brightness keys</h1>
${'<p>The brightness keys on the external monitor did nothing, so I traced the problem through DDC and the display controller, step by step, until it was clear the hardware path was missing. </p>'.repeat(4)}
<pre><code class="language-sh">ddcutil detect</code></pre>
<p>See <a href="/notes">my notes</a>.</p></article></main>
<footer>© 2026 Footer text that should not be kept</footer></body></html>`;

/** A local web server for link tests: pages by path, and a count of requests. */
async function serve(pages: Record<string, { type: string; body: string | Buffer; status?: number }>) {
	const hits: string[] = [];
	const server: Server = createServer((req, res) => {
		hits.push(req.url ?? '');
		const page = pages[req.url ?? ''];
		if (!page) return res.writeHead(404).end('nope');
		res.writeHead(page.status ?? 200, { 'Content-Type': page.type }).end(page.body);
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const port = (server.address() as { port: number }).port;
	return { base: `http://127.0.0.1:${port}`, hits, close: () => new Promise((r) => server.close(r)) };
}

async function withStore(fn: (store: SourcesStore, root: string) => Promise<void>) {
	const root = await mkdtemp(path.join(tmpdir(), 'writer-sources-'));
	try {
		await fn(new SourcesStore(root), root);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

describe('sources (ASH-70)', () => {
	test('file names are safe and never match the never-read list', () => {
		expect(fileBase('My Notes: draft #2')).toBe('my-notes-draft-2');
		expect(fileBase('GitHub token setup')).toBe('github-setup');
		expect(fileBase('Secret')).toBe('source');
		expect(fileBase('../../etc/passwd')).toBe('etc-passwd');
	});

	test('pasted text is saved as Markdown, can be edited and renamed, and the file keeps its name', async () => {
		await withStore(async (store) => {
			const s = await store.addText('a-post', 'Interview notes', 'He said the fix took two evenings.');
			expect(s).toMatchObject({ kind: 'text', name: 'Interview notes', file: 'interview-notes.md' });
			expect(await readFile(path.join(store.folder('a-post'), s.file), 'utf8')).toBe('He said the fix took two evenings.');
			await store.update('a-post', s.file, { name: 'Call notes', text: 'Two evenings, not one.' });
			const [after] = await store.list('a-post');
			expect(after).toMatchObject({ name: 'Call notes', file: 'interview-notes.md', size: 22 });
			expect(await store.readText('a-post', s.file)).toBe('Two evenings, not one.');
			// Same name again: a new file, not an overwrite.
			expect((await store.addText('a-post', 'Interview notes', 'more')).file).toBe('interview-notes-2.md');
			// No name: the first line names it.
			expect((await store.addText('a-post', '', '# Error log\nsegfault')).name).toBe('Error log');
		});
	});

	test('files are kept, converted or refused', async () => {
		await withStore(async (store) => {
			expect((await store.addFile('p', 'spec.pdf', Buffer.from('%PDF-1.4 fake'))).file).toBe('spec.pdf');
			expect((await store.addFile('p', 'Screenshot 1.PNG', Buffer.from('png'))).file).toBe('screenshot-1.png');
			const html = await store.addFile('p', 'saved page.html', Buffer.from(ARTICLE));
			expect(html).toMatchObject({ file: 'saved-page.md', from: 'html' });
			const md = await readFile(path.join(store.folder('p'), html.file), 'utf8');
			expect(md).toContain('brightness keys');
			expect(md).not.toContain('Footer text');

			const zip = new JSZip();
			zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
			zip.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
			zip.file('word/document.xml', '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Minutes of the planning call</w:t></w:r></w:p></w:body></w:document>');
			const docx = await store.addFile('p', 'Minutes.docx', await zip.generateAsync({ type: 'nodebuffer' }));
			expect(docx).toMatchObject({ file: 'minutes.md', from: 'docx', name: 'Minutes.docx' });
			expect(await readFile(path.join(store.folder('p'), docx.file), 'utf8')).toContain('Minutes of the planning call');

			await expect(store.addFile('p', 'archive.zip', Buffer.from('PK'))).rejects.toThrow(/can't read \.zip/);
			await expect(store.addFile('p', 'empty.txt', Buffer.alloc(0))).rejects.toThrow(/empty/);
		});
	});

	test('a link is fetched once, saved as Markdown with its address, and only Refresh fetches it again', async () => {
		const site = await serve({ '/post': { type: 'text/html; charset=utf-8', body: ARTICLE } });
		try {
			await withStore(async (store) => {
				const { source, warning } = await store.addLink('p', `${site.base}/post`);
				expect(warning).toBeUndefined();
				expect(source).toMatchObject({ kind: 'link', name: 'Fixing the brightness keys', file: 'fixing-the-brightness-keys.md', url: `${site.base}/post` });
				const saved = await readFile(path.join(store.folder('p'), source.file), 'utf8');
				expect(saved).toStartWith(`---\nurl: ${site.base}/post\ntitle: "Fixing the brightness keys"\nfetched: `);
				expect(saved).toContain('```\nddcutil detect\n```');
				expect(saved).toContain(`[my notes](${site.base}/notes)`);
				expect(saved).not.toContain('newsletter');
				expect(saved).not.toContain('Footer text');
				expect(site.hits).toEqual(['/post']);

				// Listing it and building the prompt read the saved copy, not the page.
				await store.list('p');
				expect(await store.prompt('p')).toContain(`the page ${site.base}/post as saved on`);
				expect(site.hits.length).toBe(1);

				await expect(store.addLink('p', `${site.base}/post`)).rejects.toThrow(/already saved/);
				await store.refresh('p', source.file);
				expect(site.hits.length).toBe(2);
			});
		} finally {
			await site.close();
		}
	});

	test('links: PDFs are kept, thin pages warn, bad answers and other types are refused', async () => {
		const site = await serve({
			'/paper.pdf': { type: 'application/pdf', body: Buffer.from('%PDF-1.7 fake') },
			'/app': { type: 'text/html', body: '<html><head><title>App</title></head><body><div id="root"></div></body></html>' },
			'/gone': { type: 'text/html', body: 'gone', status: 410 },
			'/song.mp3': { type: 'audio/mpeg', body: Buffer.from('ID3') },
		});
		try {
			await withStore(async (store) => {
				const pdf = await store.addLink('p', `${site.base}/paper.pdf`);
				expect(pdf.source.file).toBe('paper.pdf');
				expect((await readFile(path.join(store.folder('p'), 'paper.pdf'))).toString()).toBe('%PDF-1.7 fake');
				expect((await store.addLink('p', `${site.base}/app`)).warning).toMatch(/almost no text/);
				await expect(store.addLink('p', `${site.base}/gone`)).rejects.toThrow(/410/);
				await expect(store.addLink('p', `${site.base}/song.mp3`)).rejects.toThrow(/audio\/mpeg/);
				await expect(store.addLink('p', 'file:///etc/passwd')).rejects.toThrow(/http and https/);
				await expect(store.addLink('p', 'not a link')).rejects.toThrow(/doesn't look like a link/);
			});
		} finally {
			await site.close();
		}
	});

	test('removing the last source, or clearing, leaves nothing behind', async () => {
		await withStore(async (store, root) => {
			const a = await store.addText('p', 'A', 'a');
			const b = await store.addText('p', 'B', 'b');
			await store.remove('p', a.file);
			expect((await store.list('p')).map((s) => s.file)).toEqual([b.file]);
			await store.remove('p', b.file);
			expect(existsSync(path.join(root, '.writer', 'sources', 'p'))).toBe(false);
			expect(existsSync(path.join(root, '.writer', 'sources', 'p.json'))).toBe(false);
			expect(await store.prompt('p')).toBe('');
			await store.addText('p', 'C', 'c');
			await store.clear('p');
			expect(await store.list('p')).toEqual([]);
		});
	});

	test('htmlToMarkdown without extraction keeps everything (Word files)', () => {
		const { markdown } = htmlToMarkdown('<html><body><h2>Short</h2><p>One line.</p></body></html>', undefined, false);
		expect(markdown).toBe('## Short\n\nOne line.');
	});
});

describe('what Claude gets (decision 0017)', () => {
	/** A backend that records each turn's prompt, options and system prompt. */
	function recorder(readsSources = true) {
		const turns: { prompt: string; opts: any; rules: string }[] = [];
		const backend = {
			name: 'test',
			readsSources,
			status: async () => ({ ready: true }),
			checkpoint: () => ({ fresh: true }),
			rewind: () => true,
			turn: async (_state: any, system: any, prompt: string, hooks: any, _signal: any, opts: any) => {
				turns.push({ prompt, opts, rules: system.rules });
				hooks.text('ok');
				return { cost: 0, context: 100 };
			},
		};
		return { backend, turns };
	}
	const post = { title: 'T', description: 'D', body: 'Body.' };
	const say = (ai: any, slug: string, mode: string, message: string) =>
		new Promise<void>((resolve, reject) => {
			ai.start(slug, mode, { message, post });
			const off = ai.subscribe(slug, mode, (e: any) => {
				if (e.t === 'done') resolve();
				if (e.t === 'error') reject(new Error(e.message));
			});
			if (!off) resolve();
		});

	test('the list goes with a message only when it changed, and the folder only to tabs that read sources', async () => {
		const { Assistant } = await import('../../src/writer/ai');
		await withStore(async (_store, root) => {
			const { backend, turns } = recorder();
			const ai = new Assistant(root, { list: async () => [] } as any, backend as any);
			// No sources yet: nothing about them, and no folder to read.
			await say(ai, 'p', 'chat', 'hello');
			expect(turns[0].prompt).not.toContain('<sources>');
			expect(turns[0].opts.sources).toBeUndefined();
			expect(turns[0].rules).toContain('He can attach sources to a post');

			const s = await ai.sources.addText('p', 'Call notes', 'Two evenings.');
			await say(ai, 'p', 'chat', 'use my notes');
			expect(turns[1].prompt).toContain(`<sources>\nWhat he attached to this post. Read one when his request needs it.\n- ${path.join(root, '.writer', 'sources', 'p', s.file)}: "Call notes", text he pasted (13 B)\n</sources>`);
			expect(turns[1].opts.sources).toBe(path.join(root, '.writer', 'sources', 'p'));
			expect(turns[1].prompt).not.toContain('Two evenings'); // the content waits for Read

			await say(ai, 'p', 'chat', 'again');
			expect(turns[2].prompt).toContain('<sources>(unchanged since my last message)</sources>');

			await ai.sources.remove('p', s.file);
			await say(ai, 'p', 'chat', 'gone?');
			expect(turns[3].prompt).toContain('<sources>(none now: he removed them)</sources>');
			expect(turns[3].opts.sources).toBeUndefined();
			await say(ai, 'p', 'chat', 'and now');
			expect(turns[4].prompt).not.toContain('<sources>');

			// Publish check doesn't read sources.
			await ai.sources.addText('p', 'More', 'x');
			await say(ai, 'p', 'publish', 'ready?');
			expect(turns[5].prompt).not.toContain('<sources>');
			expect(turns[5].opts.sources).toBeUndefined();
			expect(turns[5].rules).not.toContain('He can attach sources');

			// Clearing the post's chats removes its sources too.
			await ai.clear('p');
			expect(await ai.sources.list('p')).toEqual([]);
		});
	});

	test('a backend that can\'t open files gets neither the rules nor the list', async () => {
		const { Assistant } = await import('../../src/writer/ai');
		await withStore(async (_store, root) => {
			const { backend, turns } = recorder(false);
			const ai = new Assistant(root, { list: async () => [] } as any, backend as any);
			await ai.sources.addText('p', 'Notes', 'x');
			await say(ai, 'p', 'chat', 'hi');
			expect(turns[0].prompt).not.toContain('<sources>');
			expect(turns[0].rules).not.toContain('He can attach sources');
			expect(turns[0].opts.sources).toBeUndefined();
		});
	});
});
