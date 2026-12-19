# 0022. Unpublish asks each time: Take down leaves a committed stub, Unlist is a flag, Delete goes to the trash

- **Status:** Accepted
- **Date:** 2026-12-19
- **Issue:** ASH-79 (part of ASH-57)

## Context

A live post couldn't be taken off the site from /write. ASH-57 left the old URL's behaviour open (a 404, a "taken down" page, or still reachable but unlisted), and I chose to be asked each time. Later the same day I added a third choice, Delete, so a live post can leave the site completely.

The repo is public, and drafts are kept out of git (0018, 0019). So taking a post down can't leave its body in git, yet its URL must still build a page.

## Decision

- **Unpublish…** is in the live post's badge menu. It opens a dialog with three choices. Take down is the default.
- **Take down:**
  - Git stops tracking the post file and its `src/assets/blog/<slug>/` folder (`git rm --cached`). Both stay on disk, and the post becomes a draft (`draft: true`).
  - A stub goes into `src/data/taken-down.json`: slug → title and date. This file is committed. The site builds a short "This post was taken down" page for each slug in it.
  - In `bun run dev`, the local draft has the URL, so the preview shows the draft.
  - Publishing the post again, or deleting the draft, removes its stub. Deleting it commits and pushes, so it needs `main`.
- **Unlist:**
  - `unlisted: true` in the front matter, committed with the post as it is now.
  - `getPosts()` leaves it out of the home page, the blog list and RSS, and `getPostPages()` still builds its page. `hiddenPages()` leaves it out of the sitemap.
  - **List again** removes the key. Taking a post down drops it as well.
- **Delete:** the post file and its images leave git. The local copy becomes a draft and goes to the trash with everything in `postParts()` (0019). Restoring it gives back a draft, not a live post.
- Unlisted and taken-down pages carry `<meta name="robots" content="noindex">`.
- **Commits:**
  - The code is in `src/writer/live.ts`, together with Publish. Everything refuses unless the repo is on `main`.
  - Take down and Delete stage exactly what they change and commit without a pathspec, so they refuse while anything else is staged.
  - If the push fails, the commit stays and the result says so; the next Publish pushes it. Publish itself still reports a failed push as an error.

## Why

- A stub of only the title is the least that makes the URL work, and nothing private gets committed. The body was public while the post was live, and stays in git history either way.
- One JSON file keeps the stubs out of the blog collection, so no filter can mistake a stub for a post.
- A front matter flag for Unlist matches how Archive works (0019): you can see it in the file, and it's easy to undo.
- Delete reuses the trash, so even a live post gets 30 days to change your mind.

## Alternatives considered

- **Take down as a 404.** A reader following an old link wouldn't know whether the post moved or was removed.
- **A stub Markdown file in `src/content/blog/` (with a `takenDown` flag).** Every list, RSS and the sitemap would need one more filter, and the stub would sit in the same place as the local draft, under the same name.
- **Committing the taken-down post as `draft: true`.** That keeps updating a private draft in the public repo.
- **Delete without the trash.** One mis-click would lose the post along with its chats and brief.

## Consequences

- A taken-down post's draft is an untracked file, like any other draft. If it's lost locally, only git history has it.
- `src/data/taken-down.json` must always exist, because the site imports it.
- If a post is unlisted or taken down by editing files by hand, `hiddenPages()` notices it at the next build, but nothing commits it for you.
