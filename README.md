# my-site

My portfolio and blog, built with [Astro](https://astro.build) and bun.

## Writing a post

Run `bun run dev` and open **http://localhost:4321/write**. This page only exists on your machine; it is never part of the live site.

| Area | What it does |
|---|---|
| Pending list | Your drafts, ordered by target publish date. Overdue drafts show in red, and ones due within 3 days in amber. The **☰** button hides it; in windows narrower than about 1180 px it opens as a drawer over the editor. |
| Published list | Live posts, newest first. |
| **+ New post** | Asks for a title, an optional description and an optional target date, then creates a draft. |
| Editor | A WYSIWYG editor that saves to Markdown. Format with the toolbar or Markdown shortcuts (`## `, `- `, `**bold**`), type `/` for a block menu, and paste or drop images straight in. |
| Autosave | Saves about a second after you stop typing. **Ctrl+S** saves immediately. In the title and description, **Enter** moves on to the next field. |
| Side panel | **Preview \| ✦ Claude** in the top bar switches the right-hand panel, and clicking the open one (or **×**) closes it. Preview is the real post page, reloaded after each save. In windows narrower than about 900 px the panel opens over the editor instead. |
| Focus mode | **Ctrl+.** hides the list and the panel; press it again to bring them back. |
| Colour scheme | Follows your system's light or dark setting. |
| **✦ Claude** | An editor that sees the whole post, with a tab for each job: **Chat**, **Interview**, **Outline**, **Draft**, **Review** and **Publish check**. The chips under the chat (**Interview me**, **Review draft**…) open their tab and start it. Suggestions arrive as cards you **Apply**, **Remove**, **Insert** or **Dismiss**; nothing changes until you do, and applied cards have **Undo**. |
| Ask Claude inline | Select text and press **Ctrl+J** (or **Ask Claude** in the toolbar), then pick Improve, Tighten, Simplify, Make it concrete, Fix grammar or Continue writing, or type an instruction. The rewrite appears as a diff to accept or reject. |
| **Publish** | Sets today as the publish date, then commits only this post and its images and pushes to `main`. It's live in a minute or two. On an already-published post, the button is **Push changes**. |

Publishing only works while the repo is on the `main` branch.

**Claude:** it runs on your Claude Code login (`claude -p`), so it counts against your Claude plan and needs no API key. If the panel says it isn't connected, run `claude auth login`. To use the pay-per-use Claude API instead, put `WRITER_AI_BACKEND=api` and `ANTHROPIC_API_KEY=…` in `.env`. Edit `docs/voice.md` so its suggestions sound like you: Claude reads it, plus your three latest published posts, on every request. In the panel, Claude can also read (never change) your Omarchy setup notes and config, so it can check what you built and suggest real details. It can also search the web and open pages on documentation sites (`WEB_SITES`). Each file, search and page is shown in the chat. The folders are listed in `SOURCES` in `src/writer/claude-code.ts`. Conversations are saved after every reply in `.writer/ai/` (git ignores it), so they survive restarts and reboots: start `bun run dev`, open the post, and carry on. If Claude Code has cleared the underlying session, the conversation is replayed into a new one automatically.

**Context and compaction:** every message re-reads the whole conversation, including files Claude read and pages it searched. The panel header shows how much ("Context 41k"). When a reply takes the context past 50k tokens, the conversation is compacted right away, the way Claude Code does it: Claude summarizes it and carries on from the summary. A "Conversation compacted" divider marks the spot, and clicking it shows the summary. **Compact** in the panel header does it on request. Set `WRITER_COMPACT_AT` in `.env` to change the threshold.

**Tabs and the brief:** each tab is its own conversation with its own model and effort (shown next to **Brief**; set them with `WRITER_MODEL_<TAB>` and `WRITER_EFFORT_<TAB>` in `.env`). Tabs share the **brief** instead of each other's conversations: notes on the post (facts, angle, decisions, open questions, sources, rejected suggestions) that Claude keeps as you talk, with a "Noted in the brief" line for each change. **Brief** opens it, and **About you** holds facts about you that every post uses. Both are plain Markdown you can edit, in `.writer/briefs/` and `.writer/profile.md`. **New chat** starts a tab over and keeps the old conversation in **Past chats**, where you can view, reopen or delete it.

**Feedback or suggestions:** ask a question or for feedback and Claude answers in the chat, then offers to turn points into suggestions. Ask for changes (or say yes) and you get cards. **Review** reads the whole post from every angle: story, information, structure, tone, how easy it is to follow, and visuals and the page (where a screenshot, GIF, diagram or demo would help, and where the text needs a break). It ends with "Do first", then cards for the changes worth making. **Dismiss** sets a card aside for now; **Don't suggest again**, on a dismissed card, adds it to Rejected in the brief so no tab suggests it again.

**While you write:** passages with a pending suggestion are underlined in the post, and pointing at a card highlights its passage. A card whose passage you've changed says **Outdated**. Review and Publish check show a **Quick check** of mechanical problems (escaped list markers, empty items, double spaces, broken links, heading jumps, placeholders, a missing description), found instantly and for free; Claude is told about them so it doesn't repeat them. Hover over the context figure to see what your next message sends. **Ctrl+F** searches the chat, and **↑** in an empty box edits your last message. **Show** on a card scrolls the passage to the middle of the post; in a narrow window the panel steps aside, and **✦ Back to Claude** returns to the chat.

**Reloading is safe:** unsaved changes are sent as the page closes, and an Apply, Undo or accepted Ctrl+J rewrite is saved at once. A Ctrl+J suggestion you haven't accepted or rejected yet comes back after a reload, or when you reopen the post (Retry is off for it). The half-written text of a Ctrl+J reply that is still streaming is never saved.

**Replies, Retry and Edit:** a reply keeps running if you open another post or reload the page; come back and it carries on streaming. Only **Stop** stops it. Hover over a message for **Edit**, **Retry** (your last message) and **Copy**. Editing any message since the last compaction removes everything after it and sends the new version, and Claude forgets the old branch. Cards you already applied stay in the post. While a reply streams, the chat only follows along if you're at the bottom; otherwise **↓ New** takes you there. See decisions 0007 to 0013.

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
