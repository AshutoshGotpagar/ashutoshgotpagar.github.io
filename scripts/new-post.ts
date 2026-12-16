// Create a new draft post from the terminal: bun run new "My post title" [YYYY-MM-DD target date]
// (The /write page in `bun run dev` does the same with a form.)
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpError, Posts } from '../src/writer/posts';

const args = process.argv.slice(2);
const plannedDate = /^\d{4}-\d{2}-\d{2}$/.test(args.at(-1) ?? '') ? args.pop()! : '';
const title = args.join(' ').trim();
if (!title) {
	console.error('Usage: bun run new "My post title" [YYYY-MM-DD target date]');
	process.exit(1);
}

try {
	const slug = await new Posts(join(dirname(fileURLToPath(import.meta.url)), '..')).create(title, '', plannedDate);
	console.log(`Created src/content/blog/${slug}.md`);
	console.log(`Write it at http://localhost:4321/write?post=${slug} (bun run dev).`);
} catch (err) {
	console.error(err instanceof HttpError ? err.message : err);
	process.exit(1);
}
