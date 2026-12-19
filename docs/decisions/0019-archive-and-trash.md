# 0019. Archive is a flag; Delete moves a post and everything that belongs to it to a 30-day trash

- **Status:** Accepted
- **Date:** 2026-12-19
- **Issue:** ASH-78 (part of ASH-57)

## Context

ASH-57 asks for a way to set drafts aside without losing them, and a way to delete them that can be undone. A post is more than its Markdown file. It also has its images in `src/assets/blog/<slug>/` and its Claude chats, brief, sources and kept Ctrl+J suggestion under `.writer/`. The repo is public, so unpublished posts never go into git. A few drafts from the blog template are in git, though.

## Decision

- **Archive** is `archived: true` in the front matter. It sits on top of Idea, Draft or Ready, as 0018 planned, and the status stays.
  - Archived posts leave their status group for an **Archived** group at the bottom of the list. It's collapsed, with a chip, and opens when a search matches inside it.
  - The badge says Archived. Its menu offers Restore and Delete…, and the post shows a bar with Restore.
  - Only unpublished posts can be archived. Publish drops the key. Taking a live post down is ASH-79.
- **Delete** applies to any unpublished post: Idea, Draft or Ready, archived or not. It asks first.
  - The post moves to `.writer/trash/<slug>--<ms>/`, together with its images, chat folder (and an old-style chat file), brief, sources and kept Ctrl+J suggestion. The folder also gets a `meta.json` with the title, status and the date it goes for good.
  - `postParts()` in `src/writer/trash.ts` is the one list of what belongs to a post.
  - Deleting is refused while Claude is answering in that post, and for published posts.
- **The trash** keeps items for 30 days. They're cleared when the dev server starts and whenever the trash is listed.
  - The **Trash** button at the bottom of the post list opens a dialog with **Restore** for each item.
  - Restore moves everything back, then opens the post. It refuses if the name is taken again, or if a newer brief or chat would be overwritten.
- **Drafts tracked in git** can be deleted too. The toast says git will show the file as deleted until it's restored or the deletion is committed.

## Why

- A flag keeps archiving reversible and visible in the file, and it doesn't fight with the status.
- Moving whole folders is all-or-nothing and easy to reason about. Restore puts back exactly what was there, so a deleted post comes back with its conversations and brief.
- The trash lives in `.writer/`, which is gitignored, so deleting never commits anything and nothing reaches the public repo.

## Alternatives considered

- **`status: archived`.** An archived post would lose its stage, so it couldn't go back to Ready, for example.
- **Delete straight away, behind a confirm.** That's one slip from losing a draft and its interview notes.
- **Move only the Markdown file.** The chats, brief and sources would be orphaned, and a post of the same name created later would pick them up.
- **The system trash (`gio trash`).** Restore needs paths and metadata the system trash doesn't keep per post, and it depends on the desktop.

## Consequences

- Anything new that is stored per post must be added to `postParts()`, or it will be left behind on delete.
- Claude Code session files stay where they are. They are keyed by session, not by post, so they need no moving.
- Version history (ASH-80), when it lands in `.writer/history/<slug>/`, belongs in `postParts()` too.
