// File helpers for blog posts, shared by the /write page (dev only) and `bun run new`.
// Runs in Node/Bun only; never imported by site pages.
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseDocument } from 'yaml';
import { type PostStatus, STATUS_LABEL, isChoosable, postStatus } from '../lib/status';

export const BLOG_DIR = 'src/content/blog';
export const ASSETS_DIR = 'src/assets/blog';
/** Stubs of taken-down posts: slug → title and date (ASH-79, decision 0022). Committed; the site reads it. */
export const TAKEN_DOWN_FILE = 'src/data/taken-down.json';

const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;
const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.svg'];

export interface PostData {
	title: string;
	description: string;
	/** Publish date for published posts; creation date for drafts. */
	pubDate: string;
	/** Estimated publish date for drafts (YYYY-MM-DD), or '' when not set. */
	plannedDate: string;
	draft: boolean;
	/** Idea, Draft, Ready or Published, from `draft` and `status` (decision 0018). */
	status: PostStatus;
	/** Set aside in /write (decision 0019). Only unpublished posts can be archived. */
	archived: boolean;
	/** Live, but left out of the lists, RSS and the sitemap (ASH-79). Only published posts. */
	unlisted: boolean;
	/** Was taken down: its URL shows a taken-down page until it's published again or deleted (ASH-79). */
	takenDown: boolean;
}

export interface PostSummary extends PostData {
	slug: string;
	ext: string;
}

export function slugify(title: string): string {
	return title
		.toLowerCase()
		.normalize('NFKD')
		.replace(/[̀-ͯ]/g, '')
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-|-$/g, '');
}

export class HttpError extends Error {
	constructor(
		public status: number,
		message: string,
	) {
		super(message);
	}
}

export function assertSlug(slug: string | null | undefined): string {
	if (!slug || !SLUG_RE.test(slug)) throw new HttpError(400, `Invalid post slug: ${slug}`);
	return slug;
}

export function today(): string {
	return new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD, local time
}

function isDate(value: unknown): value is string {
	return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/** Splits a post file into its YAML frontmatter and Markdown body. */
export function split(source: string): { yaml: string; body: string } {
	const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
	if (!match) return { yaml: '', body: source };
	return { yaml: match[1], body: match[2].replace(/^\r?\n/, '') };
}

function dateString(value: unknown, fallback = ''): string {
	if (value instanceof Date) return value.toISOString().slice(0, 10);
	if (typeof value === 'string' && value) {
		const d = new Date(value);
		return Number.isNaN(d.valueOf()) ? value : d.toLocaleDateString('en-CA');
	}
	return fallback;
}

export class Posts {
	constructor(private root: string) {}

	private blogDir() {
		return path.join(this.root, BLOG_DIR);
	}

	/** Absolute path of an existing post (.md or .mdx), or null. */
	file(slug: string): string | null {
		for (const ext of ['.md', '.mdx']) {
			const file = path.join(this.blogDir(), `${slug}${ext}`);
			if (existsSync(file)) return file;
		}
		return null;
	}

	assetsDir(slug: string): string {
		return path.join(this.root, ASSETS_DIR, slug);
	}

	async list(): Promise<PostSummary[]> {
		const files = (await fs.readdir(this.blogDir())).filter((f) => /\.mdx?$/.test(f));
		const takenDown = await this.takenDown();
		return Promise.all(
			files.map(async (f) => {
				const slug = f.replace(/\.mdx?$/, '');
				const { data, ext } = await this.read(slug, takenDown);
				return { slug, ext, ...data };
			}),
		);
	}

	/** Slugs with a taken-down page on the site. */
	async takenDown(): Promise<Set<string>> {
		const text = await fs.readFile(path.join(this.root, TAKEN_DOWN_FILE), 'utf8').catch(() => '{}');
		return new Set(Object.keys(JSON.parse(text || '{}')));
	}

	async read(slug: string, takenDown?: Set<string>): Promise<{ data: PostData; body: string; ext: string }> {
		const file = this.file(slug);
		if (!file) throw new HttpError(404, `No post named ${slug}`);
		const { yaml, body } = split(await fs.readFile(file, 'utf8'));
		const fm = (parseDocument(yaml).toJS() ?? {}) as Record<string, unknown>;
		return {
			data: {
				title: String(fm.title ?? ''),
				description: String(fm.description ?? ''),
				pubDate: dateString(fm.pubDate, today()),
				plannedDate: dateString(fm.plannedDate),
				draft: fm.draft === true,
				status: postStatus(fm),
				archived: fm.archived === true,
				unlisted: fm.draft !== true && fm.unlisted === true,
				takenDown: (takenDown ?? (await this.takenDown())).has(slug),
			},
			body,
			ext: path.extname(file),
		};
	}

	/**
	 * Updates frontmatter fields (keeping other keys and comments) and optionally the body.
	 * An empty plannedDate removes the key. `status` moves an unpublished post between Idea, Draft
	 * and Ready; a published post changes status only through Publish. Publishing (`draft: false`)
	 * drops `status`. `unlisted` applies to published posts only, and going back to a draft drops it.
	 */
	async write(slug: string, data: Partial<PostData>, body?: string): Promise<void> {
		const file = this.file(slug);
		if (!file) throw new HttpError(404, `No post named ${slug}`);
		const current = split(await fs.readFile(file, 'utf8'));
		const doc = parseDocument(current.yaml);
		if (data.status !== undefined) {
			if (!isChoosable(data.status)) throw new HttpError(400, `A post can't be set to "${data.status}" here.`);
			if (doc.get('draft') !== true) throw new HttpError(409, `"${slug}" is published, so it can't become ${STATUS_LABEL[data.status]}.`);
			if (data.status === 'draft') doc.delete('status');
			else doc.set('status', data.status);
		}
		if (data.archived !== undefined) {
			if (doc.get('draft') !== true) throw new HttpError(409, `"${slug}" is published, so it can't be archived.`);
			if (data.archived) doc.set('archived', true);
			else doc.delete('archived');
		}
		if (data.unlisted !== undefined) {
			if (doc.get('draft') === true) throw new HttpError(409, `"${slug}" isn't live, so it can't be unlisted.`);
			if (data.unlisted) doc.set('unlisted', true);
			else doc.delete('unlisted');
		}
		if (data.title !== undefined) doc.set('title', String(data.title));
		if (data.description !== undefined) doc.set('description', String(data.description));
		if (data.pubDate !== undefined && isDate(data.pubDate)) doc.set('pubDate', data.pubDate);
		if (data.plannedDate !== undefined) {
			if (isDate(data.plannedDate)) doc.set('plannedDate', data.plannedDate);
			else doc.delete('plannedDate');
		}
		if (data.draft !== undefined) {
			doc.set('draft', Boolean(data.draft));
			if (!data.draft) {
				doc.delete('status');
				doc.delete('archived');
			} else doc.delete('unlisted'); // back to a draft: when it's published again, it's listed

		}
		const text = `---\n${doc.toString()}---\n\n${(body ?? current.body).replace(/^\s+/, '')}`;
		await fs.writeFile(file, text.endsWith('\n') ? text : `${text}\n`);
	}

	/** Creates a Draft, or an Idea (`status: idea`) from + Idea in /write (ASH-76). */
	async create(title: string, description = '', plannedDate = '', status: 'draft' | 'idea' = 'draft'): Promise<string> {
		const slug = slugify(title);
		if (!slug) throw new HttpError(400, 'Give the post a title with at least one letter or number.');
		if (this.file(slug)) throw new HttpError(409, `A post named "${slug}" already exists.`);
		const lines = [
			'---',
			`title: ${JSON.stringify(title)}`,
			`description: ${JSON.stringify(description)}`,
			`pubDate: '${today()}'`,
			...(isDate(plannedDate) ? [`plannedDate: '${plannedDate}'`] : []),
			'draft: true',
			...(status === 'idea' ? ['status: idea'] : []),
			'---',
			'',
			'',
		];
		await fs.writeFile(path.join(this.blogDir(), `${slug}.md`), lines.join('\n'));
		return slug;
	}

	/** Marks a post as published today. */
	async markPublished(slug: string): Promise<void> {
		await this.write(slug, { draft: false, pubDate: today(), plannedDate: '' });
	}

	/** Saves an image for a post and returns its path relative to the post file. */
	async saveImage(slug: string, name: string, bytes: Buffer): Promise<string> {
		const ext = (path.extname(name).toLowerCase() || '.png').replace(/[^.a-z0-9]/g, '');
		if (!IMAGE_EXTS.includes(ext)) throw new HttpError(400, `Unsupported image type: ${ext}`);
		const base = slugify(path.basename(name, path.extname(name))) || 'image';
		const fileName = `${base}-${Date.now().toString(36)}${ext}`;
		const dir = this.assetsDir(slug);
		await fs.mkdir(dir, { recursive: true });
		await fs.writeFile(path.join(dir, fileName), bytes);
		return `../../assets/blog/${slug}/${fileName}`;
	}

	/** Resolves an image path as written in a post (relative to the post file) for the editor to display. */
	async readImage(src: string): Promise<{ bytes: Buffer; type: string }> {
		const file = path.resolve(this.blogDir(), src);
		const assetsRoot = path.join(this.root, 'src', 'assets') + path.sep;
		const ext = path.extname(file).toLowerCase();
		if (!file.startsWith(assetsRoot) || !IMAGE_EXTS.includes(ext)) throw new HttpError(400, 'Not an image in src/assets');
		const type = ext === '.svg' ? 'image/svg+xml' : `image/${ext === '.jpg' ? 'jpeg' : ext.slice(1)}`;
		return { bytes: await fs.readFile(file), type };
	}
}
