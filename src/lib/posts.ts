import { type CollectionEntry, getCollection } from 'astro:content';
import takenDownList from '../data/taken-down.json';

export type Post = CollectionEntry<'blog'>;

/** A taken-down post's stub: what its URL still shows (ASH-79, decision 0022). */
export interface TakenDown {
	slug: string;
	title: string;
	takenDownAt: string;
}

/** Every post that gets a page: drafts while developing (`bun run dev`), and unlisted posts. */
async function allPosts(): Promise<Post[]> {
	const posts = await getCollection('blog', ({ data }) => import.meta.env.DEV || !data.draft);
	return posts.sort((a, b) => b.data.pubDate.valueOf() - a.data.pubDate.valueOf());
}

/**
 * Blog posts for lists and RSS, newest first. Drafts are included while developing so you can
 * preview them, and left out of production builds. Unlisted posts are always left out.
 */
export async function getPosts(): Promise<Post[]> {
	return (await allPosts()).filter((post) => !post.data.unlisted);
}

/** Posts that get a page at /blog/<slug>/: the listed ones and the unlisted ones. */
export async function getPostPages(): Promise<Post[]> {
	return allPosts();
}

/**
 * Taken-down posts whose URL shows a short "taken down" page. While developing, a taken-down
 * post's draft has the URL instead, so the writer's preview shows the draft.
 */
export async function getTakenDown(): Promise<TakenDown[]> {
	const pages = new Set((await allPosts()).map((post) => post.id));
	return Object.entries(takenDownList as Record<string, Omit<TakenDown, 'slug'>>)
		.filter(([slug]) => !pages.has(slug))
		.map(([slug, t]) => ({ slug, ...t }));
}
