// A post's status, worked out from its front matter (decision 0018). Shared by the /write page
// (server and browser) and the site, so it imports nothing.
//
//   draft: false            → published
//   draft: true             → draft
//   draft: true, status: X  → X (idea or ready)
//
// Idea and Ready keep `draft: true`, so everything that hides drafts from the site hides them too.

export const STATUSES = ['idea', 'draft', 'ready', 'published'] as const;
export type PostStatus = (typeof STATUSES)[number];

/** The statuses that can be chosen in /write. Published comes only from Publish. */
export const CHOOSABLE = ['idea', 'draft', 'ready'] as const;
export type ChoosableStatus = (typeof CHOOSABLE)[number];

/** Values of the `status` front matter key. Draft is the default, so it is never written. */
export const STORED = ['idea', 'ready'] as const;

export const STATUS_LABEL: Record<PostStatus, string> = { idea: 'Idea', draft: 'Draft', ready: 'Ready', published: 'Published' };
export const STATUS_GROUP: Record<PostStatus, string> = { idea: 'Ideas', draft: 'Drafts', ready: 'Ready', published: 'Published' };

export function isChoosable(value: unknown): value is ChoosableStatus {
	return (CHOOSABLE as readonly unknown[]).includes(value);
}

export function postStatus(fm: { draft?: unknown; status?: unknown }): PostStatus {
	if (fm.draft !== true) return 'published';
	return fm.status === 'idea' || fm.status === 'ready' ? fm.status : 'draft';
}
