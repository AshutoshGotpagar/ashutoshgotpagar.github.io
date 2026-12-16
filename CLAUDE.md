# Personal Site (my-site)

Ashutosh Gotpagar's portfolio and blog. It shows the projects Ashutosh builds and hosts their writing.

- **Linear project:** [Personal Site](https://linear.app/ashutosh-gotpagar/project/personal-site-7de751ec2c7f)
- **Repo:** `~/Projects/my-site`. GitHub: none yet (ASH-44).
- **Stack:** Astro (blog template), Markdown/MDX content collections, bun. Hosting: Cloudflare Pages.
- **Domain:** not chosen yet (ASH-40).

## Commands

Fill these in when scaffolding (ASH-41).

- Dev: `bun run dev`
- Build: `bun run build`
- Preview: `bun run preview`

## Notes

- **Scaffolding:** this folder already holds `CLAUDE.md`, `.gitignore` and `.git`. Scaffold the template into a temporary folder and copy it in, so `create astro` doesn't stop on a non-empty folder.
- **Content:**
  - Blog posts go in `src/content/blog/`.
  - Projects go in `src/content/projects/` (ASH-43).
  - Text in Ashutosh's own voice (About, posts) is drafted by Claude and marked for Ashutosh to rewrite. Never publish it as final.
- **Performance:** ship no client-side JavaScript unless a page needs it, so the site stays fast.

## Knowledge

@docs/README.md
