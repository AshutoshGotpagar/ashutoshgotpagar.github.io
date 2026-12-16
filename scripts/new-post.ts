// Create a new draft post: bun run new "My post title"
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const title = process.argv.slice(2).join(' ').trim();
if (!title) {
	console.error('Usage: bun run new "My post title"');
	process.exit(1);
}

const slug = title
	.toLowerCase()
	.normalize('NFKD')
	.replace(/[̀-ͯ]/g, '')
	.replace(/[^a-z0-9]+/g, '-')
	.replace(/^-|-$/g, '');

const file = join(import.meta.dir, '..', 'src', 'content', 'blog', `${slug}.md`);
if (existsSync(file)) {
	console.error(`Already exists: ${file}`);
	process.exit(1);
}

const today = new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD in local time
const frontmatter = `---
title: ${JSON.stringify(title)}
description: ''
pubDate: '${today}'
draft: true
---

`;

writeFileSync(file, frontmatter);
console.log(`Created ${file}`);
console.log(`Preview at http://localhost:4321/blog/${slug}/ (bun run dev). Set draft: false to publish.`);
