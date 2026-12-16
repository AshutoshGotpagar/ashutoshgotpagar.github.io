# Personal Site (my-site)

Ashutosh Gotpagar's portfolio and blog. It shows the projects Ashutosh builds and hosts their writing.

- **Linear project:** [Personal Site](https://linear.app/ashutosh-gotpagar/project/personal-site-7de751ec2c7f)
- **Repo:** `~/Projects/my-site`. GitHub: none yet (ASH-44).
- **Stack:** Astro 7 (from the blog template), Markdown/MDX content collections, bun. Hosting: see `docs/decisions` (0002, 0005).
- **Domain:** deferred. The site launches on the host's free subdomain (ASH-40, decision 0003).

## Commands

| Command | What it does |
|---|---|
| `bun run dev` | Dev server on :4321, with drafts visible. For a background server, `bunx astro dev --background`, then `astro dev stop`, `astro dev status` or `astro dev logs`. |
| `bun run new "Title"` | Creates a draft post in `src/content/blog/` |
| `bun run build` | Production build into `dist/`, without drafts. It must pass with no warnings. |
| `bun run preview` | Serves `dist/` locally |

**Verify visible changes:** run the site, then screenshot it at 1280 px and 390 px wide with `chromium --headless=new --screenshot=… --window-size=W,H <url>`, and look at the result.

## Notes

- **Content:**
  - Blog posts go in `src/content/blog/`. The schema is in `src/content.config.ts`, and `draft: true` hides a post in production.
  - Always fetch posts through `getPosts()` in `src/lib/posts.ts`, which handles drafts and sorting. Never call `getCollection('blog')` directly.
  - Site name and links live in `src/consts.ts`. `astro.config.mjs` still has `site: 'https://example.com'`, which must be set to the real URL when the site is deployed (ASH-44), because RSS and canonical URLs depend on it.
  - Projects go in `src/content/projects/` (ASH-43).
  - Text in Ashutosh's own voice (Home intro, About, posts) is drafted by Claude and marked with a "written by Claude" comment for Ashutosh to rewrite. Never present it as final.
- **Performance:** ship no client-side JavaScript unless a page needs it, so the site stays fast.
- **Astro docs:** https://docs.astro.build. Read the routing, content collections, components and styling guides before changing those areas.

## Knowledge

@docs/README.md
