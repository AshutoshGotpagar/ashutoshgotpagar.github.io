# Project knowledge

This folder records why the project is the way it is, so that settled questions don't get reopened. Tasks don't belong here; they live in Linear.

| File | What goes in it |
|---|---|
| `decisions/` | One file per decision: what was chosen, why, and what was rejected. Never edit an old decision to change it. Write a new one that supersedes it. |
| `ideas.md` | Rough ideas that aren't tasks yet. When one becomes work, link its Linear issue. When one is dropped, say why. |
| `inspiration.md` | Examples worth learning from, each with what to borrow from it. |

**Before reopening a question:** search `decisions/` first. If the decision already exists, either follow it or write a new decision that supersedes it, and explain what changed.

## Decisions

| # | Decision | Status |
|---|---|---|
| [0001](decisions/0001-own-site-not-a-blogging-platform.md) | Build and host my own site, not a blogging platform | Accepted |
| [0002](decisions/0002-astro-bun-cloudflare-pages.md) | Astro with bun, hosted on Cloudflare Pages | Accepted. Hosting superseded by 0005 |
| [0003](decisions/0003-domain.md) | Domain name: gotpagar.dev or .com | Deferred: launch on the host's subdomain first (ASH-40) |
| [0004](decisions/0004-comments-and-analytics.md) | giscus for comments, Cloudflare Web Analytics | Proposed (ASH-46) |
| [0005](decisions/0005-launch-host.md) | Launch on GitHub Pages at ashutoshgotpagar.github.io | Accepted |
| [0006](decisions/0006-local-writer-page.md) | Write posts in a local /write page with a WYSIWYG editor | Accepted |
| [0007](decisions/0007-claude-writing-assistant.md) | Claude as an editor in /write, not a ghostwriter | Accepted. Backend superseded by 0008 |
| [0008](decisions/0008-assistant-on-claude-login.md) | Run the writing assistant on my Claude Code login | Accepted. Amended by 0009 |
| [0009](decisions/0009-assistant-reads-my-notes.md) | Let the writing assistant read my setup notes | Accepted. Amended by 0010 and 0017 |
| [0010](decisions/0010-assistant-web-search.md) | Let the writing assistant search the web | Accepted |
| [0011](decisions/0011-compact-long-chats.md) | Compact long chats the way Claude Code does, and show the context size | Accepted |
| [0012](decisions/0012-replies-survive-and-rewind.md) | Replies run on their own, and messages can be edited by branching the session | Accepted |
| [0013](decisions/0013-agent-tabs-and-brief.md) | Agents in tabs, sharing a brief instead of a conversation | Accepted. Tab models checked in 0026 |
| [0014](decisions/0014-answer-the-ask-and-full-review.md) | Answer the way he asked; a full review from every angle; Dismiss means "not now" | Accepted |
| [0015](decisions/0015-to-do-in-the-brief.md) | A To do section in the brief, for work agreed for later | Accepted. Placement of To do amended by 0016; ticked items kept in Done (ASH-72) |
| [0016](decisions/0016-panel-header-menu.md) | The panel header holds what's shared; one menu for the rest; starters belong to their tab | Accepted |
| [0017](decisions/0017-sources-for-a-post.md) | Sources for a post: files, pasted text and saved pages that Claude reads when needed | Accepted |
| [0018](decisions/0018-post-statuses.md) | Post statuses: a `status` key beside `draft`, not in place of it | Accepted |
| [0019](decisions/0019-archive-and-trash.md) | Archive is a flag; Delete moves a post and everything that belongs to it to a 30-day trash | Accepted |
| [0020](decisions/0020-compact-cards-and-review-mode.md) | Compact cards that collapse when handled; review mode steps through one reply | Accepted |
| [0021](decisions/0021-settled-title.md) | A title or description he picks or keeps is settled, and every tab knows | Accepted |
| [0022](decisions/0022-unpublish.md) | Unpublish asks each time: Take down leaves a committed stub, Unlist is a flag, Delete goes to the trash | Accepted |
| [0023](decisions/0023-delete-forever-only-in-trash.md) | Permanent delete lives only in the trash | Accepted |
| [0024](decisions/0024-quieter-messages.md) | A turn's activity and notes are one line each; errors sit in the chat; the chat redraws only what changed | Accepted |
| [0025](decisions/0025-version-history.md) | Version history: a snapshot of the replaced text every few minutes and before big cuts, the last 50 plus one a day and every published version, and Restore that keeps what it replaces | Accepted |
| [0026](decisions/0026-tab-models-checked.md) | Chat, Outline, Draft and Review stay on Opus after a test on a real draft | Accepted |
