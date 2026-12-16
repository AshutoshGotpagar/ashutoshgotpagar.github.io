# my-site

My portfolio and blog, built with [Astro](https://astro.build) and bun.

## Writing a post

```bash
bun run dev                    # start the site at http://localhost:4321
bun run new "My post title"    # creates src/content/blog/my-post-title.md as a draft
```

1. Write the post in Markdown in the new file. The page reloads as you save.
2. Fill in `description`. It shows in the post list and in link previews.
3. When the post is ready, set `draft: false`, commit and push to `main`. GitHub Actions deploys it to https://ashutoshgotpagar.github.io in a minute or two.

**Drafts:** they show in `bun run dev` with a "draft" badge, but are left out of the built site and the RSS feed. There are two reference drafts:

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
```

**Images:** put them in `src/assets/` or next to the post, and link them with a relative path: `![alt](../../assets/diagram.png)`. Astro optimizes them at build time.

**Interactive posts:** use `.mdx` instead of `.md` to import and embed components.

## Commands

| Command | What it does |
|---|---|
| `bun run dev` | Starts the dev server, with drafts visible |
| `bun run new "Title"` | Creates a new draft post |
| `bun run build` | Builds the production site into `dist/`, without drafts |
| `bun run preview` | Serves the production build locally |

## Where things are

| Path | What it holds |
|---|---|
| `src/consts.ts` | Site name, description, social links |
| `src/content/blog/` | Posts |
| `src/pages/` | Home, About, the blog list, RSS |
| `src/layouts/` | Page and post layouts |
| `docs/` | Decisions, ideas and inspiration (see `docs/README.md`) |
