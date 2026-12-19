# 0018. Post statuses: a `status` key beside `draft`, not in place of it

- **Status:** Accepted
- **Date:** 2026-12-19
- **Issue:** ASH-75 (part of ASH-57)

## Context

A post was either a draft (`draft: true`) or published. ASH-57 asks for more stages: Idea, Draft, Ready, and later Scheduled and Archived. Several places already hide drafts by reading `draft`: `getPosts()`, RSS, the blog pages, the Claude panel's voice context (recent published posts) and Publish. Posts are plain Markdown files that I sometimes edit by hand (0006).

## Decision

- **Keep `draft` as the published switch.** `draft: false` means Published, whatever else is set.
- **Add an optional `status` key for unpublished posts:** `idea` or `ready`. No key means Draft, so Draft is never written.
- **Every unpublished status keeps `draft: true`**, so the site hides Idea and Ready posts with no new filters.
- **One helper works the status out:** `postStatus()` in `src/lib/status.ts`. It imports nothing, so the server, the browser and the site share it.
- **In /write:**
  - The list groups posts into Ideas, Drafts, Ready and Published, with a search box (title and slug) and a chip per status.
  - The top-bar badge is a menu that moves a post between Idea, Draft and Ready.
  - A published post's badge says Live and isn't a menu. The server refuses a status change on a published post (409). Taking a post down is ASH-79.
  - Publish removes `status`.
- **Later statuses get their own keys, as ASH-57 planned:** `scheduledAt` for Scheduled (ASH-77) and `archived: true` for Archived (ASH-78). They won't go in `status`, because each carries its own data or works across statuses.

## Why

- Existing posts keep working unchanged: an old draft is simply a Draft.
- Nothing that hides drafts today needs touching, so an Idea can't leak onto the site through a filter someone forgot.
- Front matter stays readable by hand: `status: ready` says what it means.

## Alternatives considered

- **Replace `draft` with one `status` enum (idea, draft, ready, published).** It's cleaner on paper, but every filter, the schema default and all existing posts would change, and a missed filter would publish unfinished posts.
- **Keep statuses only in `.writer/`, outside the post file.** That's invisible when editing by hand, and it would be lost if `.writer/` is lost.
- **Use a separate key per status (`idea: true`, `ready: true`).** That allows contradictions like both being true.

## Consequences

- Two keys decide the status. `postStatus()` is the only place that combines them, so always call it rather than reading `status` alone.
- A hand edit that sets `draft: false` publishes the post on the next deploy, even with `status: idea`. That's no different from before.
- Archive (ASH-78) can sit on top of any unpublished status, which a single enum couldn't.
