import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';
import { STORED } from './lib/status';

const blog = defineCollection({
	// Load Markdown and MDX files in the `src/content/blog/` directory.
	loader: glob({ base: './src/content/blog', pattern: '**/*.{md,mdx}' }),
	// Type-check frontmatter using a schema
	schema: ({ image }) =>
		z.object({
			title: z.string(),
			description: z.string(),
			// Transform string to Date object
			pubDate: z.coerce.date(),
			updatedDate: z.coerce.date().optional(),
			heroImage: z.optional(image()),
			// Drafts show up in `bun run dev` but are left out of the built site and RSS.
			draft: z.boolean().default(false),
			// Estimated publish date for a draft. Used by the /write page; removed on publish.
			plannedDate: z.coerce.date().optional(),
			// Where an unpublished post is: an idea, or ready to publish. No key means a draft being
			// written. Both keep `draft: true` (decision 0018, src/lib/status.ts).
			status: z.enum(STORED).optional(),
			// Archived posts are set aside in /write: listed only under Archived, still unpublished (decision 0019).
			archived: z.boolean().optional(),
			// Live, but left out of the blog list, the home page, RSS and the sitemap. Its URL still
			// works (ASH-79, decision 0022).
			unlisted: z.boolean().optional(),
		}),
});

export const collections = { blog };
