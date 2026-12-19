// Pages that are built but left out of the sitemap (ASH-79, decision 0022): unlisted posts and
// taken-down posts. Read by astro.config.mjs when a build starts, so it uses Node and reads the
// files directly rather than through the content collection.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Full URLs, as the sitemap integration sees them: `<site>/blog/<slug>/`. */
export function hiddenPages(root: URL, site: string): Set<string> {
	const dir = fileURLToPath(new URL('src/content/blog/', root));
	const slugs: string[] = [];
	for (const name of existsSync(dir) ? readdirSync(dir) : []) {
		if (!/\.mdx?$/.test(name)) continue;
		const frontMatter = readFileSync(`${dir}${name}`, 'utf8').match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? '';
		if (/^unlisted:\s*true\s*$/m.test(frontMatter)) slugs.push(name.replace(/\.mdx?$/, ''));
	}
	const list = fileURLToPath(new URL('src/data/taken-down.json', root));
	if (existsSync(list)) slugs.push(...Object.keys(JSON.parse(readFileSync(list, 'utf8') || '{}')));
	return new Set(slugs.map((slug) => `${site.replace(/\/$/, '')}/blog/${slug}/`));
}
