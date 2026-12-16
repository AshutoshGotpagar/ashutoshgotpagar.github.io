# 0006. Write posts in a local /write page with a WYSIWYG editor

- **Status:** Accepted
- **Date:** 2026-12-16
- **Issue:** ASH-47

## Context

Writing raw Markdown files gave no visual feedback and was irritating. I wanted a create-blog flow with:

- drafts
- estimated publish dates
- a list of pending posts
- a WYSIWYG editor
- a Publish button

Posts must stay Markdown files in the repo (0001), and the site stays static on GitHub Pages (0005).

## Decision

Build a writing page that exists only in the dev server (`bun run dev` → `/write`), as a small local Astro integration in `src/writer/`.

- **Editor:** Milkdown Crepe, a ProseMirror-based WYSIWYG editor that reads and writes Markdown.
- **File API:** Vite dev-server middleware for listing, reading, saving and creating posts, uploading images and publishing.
- **Target dates:** a new optional frontmatter field, `plannedDate`, drives the pending list. Publish removes it and sets `pubDate` to today.
- **Publish:** commits only that post and its images, then pushes `main`. GitHub Actions then deploys the site.
- **Preview:** an iframe of the real post page.

## Why

- Formatting shows as you type, and the preview shows exactly what readers will see.
- It needs no hosted service, accounts or OAuth. The live site gets no admin page and nothing to attack.
- Content stays plain Markdown in git, so nothing is locked in, and posts can still be edited by hand or by Claude.
- It's about 600 lines that Claude can maintain.

## Alternatives considered

- **Obsidian or Typora:** good editors, but they don't show the site's real styling, and publishing is still manual. Obsidian on ARM64 Linux is also uncertain.
- **Keystatic or TinaCMS:** full git-based CMSs. They need server routes or a cloud service, which is more setup than a static site needs right now.
- **Sveltia, Decap or Pages CMS:** allow editing from anywhere, including a phone, but need GitHub OAuth or a third-party app with repo access. Reconsider them if writing away from the laptop becomes a need.
- **CodeMirror with Markdown highlighting:** built first, then replaced, because it isn't WYSIWYG.

## Consequences

- Writing only happens on the laptop, with the dev server running.
- Crepe sometimes rewrites Markdown syntax on save, for example `_` becomes `*`, and a line starting with `#` gets escaped. Empty paragraphs are cleaned up. MDX posts open read-only.
- The integration aims the dev server's full reloads at the post's own page, so autosave doesn't reload the editor (see `scopeReloads()`). This depends on Astro sending `full-reload` with `path: '*'`, so check it after Astro or Vite upgrades.
