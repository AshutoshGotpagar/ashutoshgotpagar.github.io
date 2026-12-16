# my-site

My portfolio and blog, built with [Astro](https://astro.build) and bun.

## Writing a post

Run `bun run dev` and open **http://localhost:4321/write**. This page only exists on your machine; it is never part of the live site.

| Area | What it does |
|---|---|
| Pending list | Your drafts, ordered by target publish date. Overdue drafts show in red, and ones due within 3 days in amber. |
| Published list | Live posts, newest first. |
| **+ New post** | Asks for a title, an optional description and an optional target date, then creates a draft. |
| Editor | A WYSIWYG editor that saves to Markdown. Format with the toolbar or Markdown shortcuts (`## `, `- `, `**bold**`), type `/` for a block menu, and paste or drop images straight in. |
| Autosave | Saves about a second after you stop typing. **Ctrl+S** saves immediately. |
| Preview | The real post page, reloaded after each save. **Preview** toggles it. |
| **Publish** | Sets today as the publish date, then commits only this post and its images and pushes to `main`. It's live in a minute or two. On an already-published post, the button is **Push changes**. |

Publishing only works while the repo is on the `main` branch.

From the terminal, `bun run new "My post title" 2026-12-31` creates a draft with a target date.

**By hand:** posts are Markdown files in `src/content/blog/`. You can edit them in any editor, and the writer picks up the changes.

**Drafts:** they show in `bun run dev` with a "draft" badge, but are left out of the built site and the RSS feed. There are two reference drafts. The MDX one opens read-only in the writer, because components can't be edited visually:

- `markdown-style-guide.md`: every Markdown element, styled.
- `using-mdx.mdx`: how to use components inside a post.

**Frontmatter:**

```yaml
title: 'Post title'
description: 'One line shown in lists and link previews'
pubDate: '2026-12-16'
updatedDate: '2026-12-20'         # optional
heroImage: '../../assets/x.jpg'   # optional, also used as the social preview image
draft: true                       # optional, defaults to false
plannedDate: '2026-12-31'         # optional, target publish date for a draft (removed on publish)
```

**Images:** the writer saves pasted images to `src/assets/blog/<post>/`. By hand, put them in `src/assets/` and link them with a relative path: `![alt](../../assets/diagram.png)`. Astro optimizes them at build time.

**Interactive posts:** use `.mdx` instead of `.md` to import and embed components.

## Commands

| Command | What it does |
|---|---|
| `bun run dev` | Starts the dev server, with drafts visible |
| `bun run new "Title" [date]` | Creates a new draft post, optionally with a target date |
| `bun run build` | Builds the production site into `dist/`, without drafts |
| `bun run preview` | Serves the production build locally |

## Where things are

| Path | What it holds |
|---|---|
| `src/consts.ts` | Site name, description, social links |
| `src/content/blog/` | Posts |
| `src/writer/` | The local /write page: editor, file API, publish |
| `src/pages/` | Home, About, the blog list, RSS |
| `src/layouts/` | Page and post layouts |
| `docs/` | Decisions, ideas and inspiration (see `docs/README.md`) |
