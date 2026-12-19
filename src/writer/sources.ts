// A post's sources (ASH-70, decision 0017): files, pasted text and saved web pages that the
// panel's Claude can read when a request needs them, instead of having them pasted into the
// chat, where they would be re-sent with every message.
//
// Each post has a folder, .writer/sources/<slug>/, holding only the files Claude may read, and
// a list beside it, .writer/sources/<slug>.json, with what the panel shows. Links are fetched
// here, by the dev server, never by Claude: the chat session can still open only the sites in
// WEB_SITES (decision 0010), and a saved page is read from disk until he presses Refresh.
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import TurndownService from 'turndown';
import { HttpError } from './posts';

export type SourceKind = 'file' | 'text' | 'link';

export interface Source {
	/** The file's name in the post's folder; also its id. */
	file: string;
	kind: SourceKind;
	/** What the panel shows; he can rename it. */
	name: string;
	/** Bytes on disk. */
	size: number;
	added: string;
	/** Links: the page, and when it was last fetched. */
	url?: string;
	fetched?: string;
	/** Files converted on the way in (docx or html), so the panel can say so. */
	from?: string;
}

/** Files Claude's Read tool opens as they are. */
const KEEP = new Set([
	'.pdf', '.png', '.jpg', '.jpeg', '.gif', '.webp',
	'.md', '.markdown', '.txt', '.csv', '.tsv', '.json', '.yaml', '.yml', '.toml', '.xml', '.svg', '.log', '.ini', '.conf',
	'.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.sh', '.bash', '.zsh', '.fish', '.lua', '.rs', '.go', '.c', '.h',
	'.cpp', '.hpp', '.java', '.kt', '.rb', '.php', '.css', '.scss', '.sql', '.diff', '.patch',
]);
/** Files converted to Markdown on upload, because Read can't open them. */
const CONVERT = new Set(['.docx', '.html', '.htm']);
const MAX_FILE = 20 * 1024 * 1024;
const MAX_PAGE = 10 * 1024 * 1024;
const FETCH_TIMEOUT = 20_000;
/** Less text than this from a page usually means it's built by JavaScript or behind a login. */
const THIN_PAGE = 300;

export class SourcesStore {
	private dir: string;
	/** Tests swap this for a fake. */
	fetchImpl: typeof fetch = fetch;

	constructor(root: string) {
		this.dir = path.join(root, '.writer', 'sources');
	}

	/** The folder Claude reads. It exists only while the post has sources. */
	folder(slug: string) {
		return path.join(this.dir, slug);
	}

	private listFile(slug: string) {
		return path.join(this.dir, `${slug}.json`);
	}

	async list(slug: string): Promise<Source[]> {
		try {
			const items: Source[] = JSON.parse(await readFile(this.listFile(slug), 'utf8'));
			// A file removed by hand drops out of the list.
			return items.filter((s) => existsSync(path.join(this.folder(slug), s.file)));
		} catch {
			return [];
		}
	}

	private async saveList(slug: string, items: Source[]) {
		await mkdir(this.dir, { recursive: true });
		await writeFile(this.listFile(slug), JSON.stringify(items, null, '\t'));
	}

	/** A file name in the post's folder that isn't taken, from a name he gave. */
	private async freeName(slug: string, name: string, ext: string, taken: Source[]) {
		const base = fileBase(name);
		for (let n = 1; ; n++) {
			const file = `${base}${n > 1 ? `-${n}` : ''}${ext}`;
			if (!taken.some((s) => s.file === file) && !existsSync(path.join(this.folder(slug), file))) return file;
		}
	}

	private async add(slug: string, item: Omit<Source, 'file' | 'size' | 'added'>, ext: string, content: string | Buffer, nameForFile = item.name) {
		const items = await this.list(slug);
		const file = await this.freeName(slug, nameForFile, ext, items);
		await mkdir(this.folder(slug), { recursive: true });
		await writeFile(path.join(this.folder(slug), file), content);
		const source: Source = { file, ...item, size: Buffer.byteLength(content), added: new Date().toISOString() };
		await this.saveList(slug, [...items, source]);
		return source;
	}

	/** An uploaded file: kept as it is, or converted to Markdown when Read can't open it. */
	async addFile(slug: string, name: string, bytes: Buffer): Promise<Source> {
		const ext = path.extname(name).toLowerCase();
		const stem = path.basename(name, path.extname(name)) || 'file';
		if (!bytes.length) throw new HttpError(400, `${name} is empty.`);
		if (bytes.length > MAX_FILE) throw new HttpError(413, `${name} is over 20 MB.`);
		if (KEEP.has(ext)) return this.add(slug, { kind: 'file', name }, ext, bytes, stem);
		if (CONVERT.has(ext)) {
			const markdown = ext === '.docx' ? await docxToMarkdown(bytes) : htmlToMarkdown(bytes.toString('utf8')).markdown;
			if (!markdown.trim()) throw new HttpError(422, `Found no text in ${name}.`);
			return this.add(slug, { kind: 'file', name, from: ext.slice(1) }, '.md', `# ${stem}\n\n${markdown.trim()}\n`, stem);
		}
		throw new HttpError(415, `Claude can't read ${ext || 'files without an extension'}. Save it as PDF, Markdown or text, then add it.`);
	}

	/** Text he pasted, saved as Markdown under the name he gave. */
	async addText(slug: string, name: string, text: string): Promise<Source> {
		name = name.trim() || firstLine(text) || 'Pasted text';
		if (!text.trim()) throw new HttpError(400, 'Paste some text first.');
		return this.add(slug, { kind: 'text', name }, '.md', text);
	}

	/** A web page, fetched once and saved; Claude reads the saved copy. */
	async addLink(slug: string, url: string, name = ''): Promise<{ source: Source; warning?: string }> {
		const saved = (u: string) => {
			const existing = items.find((s) => s.kind === 'link' && s.url === u);
			if (existing) throw new HttpError(409, `That page is already saved as "${existing.name}". Use Refresh to fetch it again.`);
		};
		let items = await this.list(slug);
		saved(url.trim()); // before fetching: a saved page is never fetched again by adding it twice
		const page = await this.fetchPage(url);
		items = await this.list(slug);
		saved(page.url); // the same page reached through a redirect
		const source = await this.add(
			slug,
			{ kind: 'link', name: name.trim() || page.title || page.url, url: page.url, fetched: page.fetched },
			page.ext,
			page.content,
			page.title || new URL(page.url).hostname,
		);
		return { source, warning: page.warning };
	}

	/** Fetches a saved link again and replaces the saved copy. */
	async refresh(slug: string, file: string): Promise<{ source: Source; warning?: string }> {
		const items = await this.list(slug);
		const source = items.find((s) => s.file === file);
		if (!source?.url) throw new HttpError(404, 'No saved link by that name.');
		const page = await this.fetchPage(source.url);
		let target = source.file;
		// A page that became a PDF (or stopped being one) changes extension.
		if (path.extname(target) !== page.ext) {
			await rm(path.join(this.folder(slug), target), { force: true });
			target = await this.freeName(slug, path.basename(target, path.extname(target)), page.ext, items.filter((s) => s !== source));
		}
		await writeFile(path.join(this.folder(slug), target), page.content);
		Object.assign(source, { file: target, fetched: page.fetched, size: Buffer.byteLength(page.content) });
		await this.saveList(slug, items);
		return { source, warning: page.warning };
	}

	async readText(slug: string, file: string) {
		const source = (await this.list(slug)).find((s) => s.file === file);
		if (!source) throw new HttpError(404, 'No source by that name.');
		if (source.kind !== 'text') throw new HttpError(400, 'Only pasted text can be edited here.');
		return readFile(path.join(this.folder(slug), source.file), 'utf8');
	}

	/** Renames it in the panel and, for pasted text, replaces the text. The file keeps its name. */
	async update(slug: string, file: string, change: { name?: string; text?: string }): Promise<Source> {
		const items = await this.list(slug);
		const source = items.find((s) => s.file === file);
		if (!source) throw new HttpError(404, 'No source by that name.');
		if (change.name !== undefined) {
			if (!change.name.trim()) throw new HttpError(400, 'A source needs a name.');
			source.name = change.name.trim();
		}
		if (change.text !== undefined) {
			if (source.kind !== 'text') throw new HttpError(400, 'Only pasted text can be edited.');
			if (!change.text.trim()) throw new HttpError(400, 'The text is empty. Remove the source instead.');
			await writeFile(path.join(this.folder(slug), source.file), change.text);
			source.size = (await stat(path.join(this.folder(slug), source.file))).size;
		}
		await this.saveList(slug, items);
		return source;
	}

	async remove(slug: string, file: string) {
		const items = await this.list(slug);
		const source = items.find((s) => s.file === file);
		if (!source) throw new HttpError(404, 'No source by that name.');
		await rm(path.join(this.folder(slug), source.file), { force: true });
		const rest = items.filter((s) => s !== source);
		if (rest.length) await this.saveList(slug, rest);
		else await this.clear(slug);
	}

	/** Deletes every source of a post (with its conversations, when the tests clean up). */
	async clear(slug: string) {
		await rm(this.folder(slug), { recursive: true, force: true });
		await rm(this.listFile(slug), { force: true });
	}

	/** The list Claude sees with each message: where each source is and what it is. Empty when there are none. */
	async prompt(slug: string) {
		const items = await this.list(slug);
		if (!items.length) return '';
		const dir = this.folder(slug);
		const lines = items.map((s) => `- ${path.join(dir, s.file)}: ${describe(s)}`);
		return lines.join('\n');
	}

	private async fetchPage(raw: string) {
		let url: URL;
		try {
			url = new URL(raw.trim());
		} catch {
			throw new HttpError(400, "That doesn't look like a link. Paste the whole address, starting with https://.");
		}
		if (!['http:', 'https:'].includes(url.protocol)) throw new HttpError(400, 'Only http and https links can be saved.');
		let res: Response;
		try {
			res = await this.fetchImpl(url, {
				redirect: 'follow',
				signal: AbortSignal.timeout(FETCH_TIMEOUT),
				headers: { 'User-Agent': 'Mozilla/5.0 (compatible; local-writer)', Accept: 'text/html,application/xhtml+xml,text/plain,text/markdown,application/pdf;q=0.9,*/*;q=0.5' },
			});
		} catch (err: any) {
			throw new HttpError(502, `Couldn't open the page: ${err?.name === 'TimeoutError' ? 'it took too long to answer' : (err?.cause?.code ?? err?.message ?? err)}.`);
		}
		if (!res.ok) throw new HttpError(502, `The site answered ${res.status} ${res.statusText}.`.replace(/ \./, '.'));
		const bytes = Buffer.from(await res.arrayBuffer());
		if (bytes.length > MAX_PAGE) throw new HttpError(413, 'That page is over 10 MB.');
		const final = res.url || url.href;
		const type = (res.headers.get('content-type') ?? '').toLowerCase();
		const fetched = new Date().toISOString();
		if (type.includes('application/pdf') || bytes.subarray(0, 5).toString() === '%PDF-') {
			const title = decodeURIComponent(path.basename(new URL(final).pathname, '.pdf')) || new URL(final).hostname;
			return { url: final, title, fetched, ext: '.pdf', content: bytes, warning: undefined as string | undefined };
		}
		let title = '';
		let markdown = '';
		if (type.includes('html') || /^\s*<(!doctype|html)/i.test(bytes.subarray(0, 200).toString())) {
			({ title, markdown } = htmlToMarkdown(bytes.toString('utf8'), final));
		} else if (type.startsWith('text/') || type.includes('json') || type.includes('xml') || type.includes('markdown') || !type) {
			markdown = bytes.toString('utf8');
		} else {
			throw new HttpError(415, `That link is a ${type.split(';')[0]} file, which Claude can't read. Download it and add it as a file if it's a PDF, image or text.`);
		}
		title = title.trim() || firstLine(markdown) || new URL(final).hostname;
		const warning =
			markdown.replace(/\s+/g, ' ').trim().length < THIN_PAGE
				? 'Saved, but the page had almost no text. It may need JavaScript or a login; open it in the browser and paste the text instead.'
				: undefined;
		const content = `---\nurl: ${final}\ntitle: ${JSON.stringify(title)}\nfetched: ${fetched}\n---\n\n# ${title}\n\n${markdown.trim()}\n`;
		return { url: final, title, fetched, ext: '.md', content: content as string | Buffer, warning };
	}
}

function describe(s: Source) {
	const size = s.size < 1024 ? `${s.size} B` : s.size < 1024 * 1024 ? `${Math.round(s.size / 1024)} KB` : `${(s.size / 1024 / 1024).toFixed(1)} MB`;
	const name = JSON.stringify(s.name);
	if (s.kind === 'text') return `${name}, text he pasted (${size})`;
	if (s.kind === 'link') return `${name}, the page ${s.url} as saved on ${s.fetched?.slice(0, 10)} (${size})`;
	return `${name}, a file he added${s.from ? `, converted from ${s.from} to Markdown` : ''} (${size})`;
}

function firstLine(text: string) {
	const line = text.split('\n').find((l) => l.trim()) ?? '';
	return line.replace(/^#+\s*/, '').trim().slice(0, 80);
}

/**
 * A safe file name from what he called it. Words that the panel's never-read list matches
 * (secret, token, credentials) are dropped, so an innocent name doesn't hide the file from Claude.
 */
export function fileBase(name: string) {
	const base = name
		.toLowerCase()
		.normalize('NFKD')
		.replace(/[̀-ͯ]/g, '')
		.replace(/secret|token|credential/g, '')
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 60)
		.replace(/-+$/, '');
	return base || 'source';
}

/**
 * HTML as Markdown. With `extract` (web pages, saved .html files) only the readable part of the
 * page is kept, without navigation, sidebars and footers; without it (Word files) all of it.
 */
export function htmlToMarkdown(html: string, url = 'https://example.invalid/', extract = true): { title: string; markdown: string } {
	const { document } = parseHTML(html);
	// Readability resolves links against the page's address.
	try {
		Object.defineProperty(document, 'documentURI', { value: url });
		Object.defineProperty(document, 'baseURI', { value: url });
	} catch {}
	const fallbackTitle = document.querySelector('title')?.textContent ?? '';
	let article: { title?: string | null; content?: string | null } | null = null;
	if (extract) {
		try {
			article = new Readability(document as unknown as Document, { charThreshold: 200 }).parse();
		} catch {
			article = null;
		}
	}
	const td = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' });
	td.remove(['script', 'style', 'noscript', 'iframe', 'form', 'button'] as any);
	const content = article?.content ?? parseHTML(html).document.body?.innerHTML ?? '';
	return { title: (article?.title || fallbackTitle).trim(), markdown: td.turndown(content).replace(/\n{3,}/g, '\n\n') };
}

async function docxToMarkdown(bytes: Buffer) {
	const mammoth = (await import('mammoth')).default;
	try {
		const { value } = await mammoth.convertToHtml({ buffer: bytes });
		return htmlToMarkdown(`<html><body>${value}</body></html>`, undefined, false).markdown;
	} catch {
		throw new HttpError(422, "Couldn't read that Word file. Save it as PDF and add that instead.");
	}
}
