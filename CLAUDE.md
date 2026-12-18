# Personal Site (my-site)

Ashutosh Gotpagar's portfolio and blog. It shows the projects Ashutosh builds and hosts his writing.

- **Linear project:** [Personal Site](https://linear.app/ashutosh-gotpagar/project/personal-site-7de751ec2c7f)
- **Repo:** `~/Projects/my-site`. GitHub: https://github.com/AshutoshGotpagar/ashutoshgotpagar.github.io (public)
- **Live:** https://ashutoshgotpagar.github.io. `.github/workflows/deploy.yml` deploys every push to `main`.
- **Stack:** Astro 7 (from the blog template), Markdown/MDX content collections, bun. Hosting: GitHub Pages (decision 0005).
- **Domain:** deferred. The site launches on the host's free subdomain (ASH-40, decision 0003).

## Commands

| Command | What it does |
|---|---|
| `bun run dev` | Dev server on :4321, with drafts visible. For a background server, `bunx astro dev --background`, then `astro dev stop`, `astro dev status` or `astro dev logs`. |
| `bun run new "Title" [YYYY-MM-DD]` | Creates a draft post, optionally with a target date |
| http://localhost:4321/write | The local writing page (dev only): post lists, WYSIWYG editor, autosave, preview, publish |
| `bun run build` | Production build into `dist/`, without drafts. It must pass with no warnings. |
| `bun run preview` | Serves `dist/` locally |

**Verify visible changes:** with the dev server running, use the browser tests in `tests/e2e/` (see its README): `node tests/e2e/screenshots.mjs` for screenshots to look at, and `node tests/e2e/layout.test.mjs` for the writer's layout. Never start `chromium` directly, and never run two browser tests at once: `/tmp` is RAM on this laptop, and that crashed the session once (`~/Projects/_system/docs/decisions/0004-memory-safe-testing.md`). For parallel work, use workers inside the one browser (`b.worker()`, decision 0005 there).

## Notes

- **Content:**
  - Blog posts go in `src/content/blog/`. The schema is in `src/content.config.ts`, and `draft: true` hides a post in production.
  - Always fetch posts through `getPosts()` in `src/lib/posts.ts`, which handles drafts and sorting. Never call `getCollection('blog')` directly.
  - Site name and links live in `src/consts.ts`. `site` in `astro.config.mjs` is the live URL; update it when the domain changes (ASH-40), because RSS and canonical URLs depend on it.
  - Projects go in `src/content/projects/` (ASH-43).
  - Text in Ashutosh's own voice (Home intro, About, posts) is drafted by Claude and marked with a "written by Claude" comment for Ashutosh to rewrite. Never present it as final.
- **Writer (`src/writer/`):**
  - `integration.ts` injects `/write` only for `astro dev` and serves a file API under `/__writer/*` through Vite middleware. `posts.ts` holds the file logic, shared with `scripts/new-post.ts`.
  - The editor is Milkdown Crepe. It saves Markdown; `cleanMarkdown()` strips the `<br />` that empty paragraphs produce. MDX posts open read-only.
  - Writer saves would normally make the dev server reload every tab, including `/write`. `scopeReloads()` aims those reloads at the post's own page instead, so the preview iframe reloads and the editor doesn't. Keep this in mind when upgrading Astro or Vite.
  - Publish refuses unless on `main`, sets `draft: false`, `pubDate: today` and removes `plannedDate`, then commits only the post and its `src/assets/blog/<slug>/` folder and pushes.
  - Claude assistant (ASH-48, decisions 0007 and 0008): `ai.ts` holds prompts, tools, voice context and the panel's conversation behind `/__writer/ai/*`. Two backends: `claude-code.ts` (default: `claude -p` on Ashutosh's Claude login, isolated from his Claude Code setup, with card tools from `cards-mcp.mjs`; panel chats may read the `SOURCES` folders, decision 0009) and `api-backend.ts` (`WRITER_AI_BACKEND=api`, Anthropic SDK). `assistant.ts` is the panel and the inline provider for Crepe's AI feature. Claude is an editor, not a ghostwriter: it proposes through tools (`suggest_edit`, `comment`, `insert_text`, `set_field`) shown as cards, and never changes the post itself. Keep conversation history append-only (Opus 5.5 rejects edited history). Long chats are compacted (ASH-50, decision 0011): after a turn past `WRITER_COMPACT_AT` tokens (default 50k), or on the panel's **Compact**, the Claude Code backend runs its own `/compact` with `COMPACT_FOCUS` (`--disable-slash-commands` is left off only for that call), and the API backend summarizes in-session, then sets `thread.carry` so the summary leads the next message. A `compacted` display item marks the spot. Turns return `{ cost, context }`, and the panel shows the context size. Replies run detached (ASH-51, decision 0012): `Assistant.start()` keeps a run's events in memory, `/ai/stream` re-attaches and `/ai/stop` is the only way to stop one. Each user item stores a `before` snapshot (backend checkpoint, postHash, reported, carry, context); `rewindTo` on `/ai/chat` rewinds to it, forking a Claude Code session with `--resume-session-at` + `--fork-session`, or cutting the API history. Without a checkpoint the next turn recaps into a fresh session. `docs/voice.md` and recent published posts are its voice context.
  - Agent tabs and the brief (ASH-54, decision 0013): `agents.ts` defines each tab's model, effort, tools, context and rules; threads are `.writer/ai/<slug>/<mode>.json` (a legacy `.writer/ai/<slug>.json` migrates to `chat.json` on first load), archives `.writer/ai/<slug>/archive/`. `brief.ts` stores `.writer/briefs/<slug>.md` and `.writer/profile.md`; Claude changes them through `update_brief` / `update_profile`, applied server-side, and rewinds take back notes from the dropped part. Every `/__writer/ai/*` thread route takes `&mode=`. `apply.ts` maps a card's quote across blocks and replaces, removes or restructures whole blocks (unit tests in `tests/unit/`, `bun run test:unit`). `check.ts` is the free quick check; its findings go to Claude as `<quick_check>`. `POST /ai/meter` reports what the next message sends. Decision 0014: card tabs answer questions and feedback in prose (cards only on request, or when cards are the tab's job); Review and Publish check get `<page_profile>` from `pageProfile()` in `check.ts`; `SITE_CAN` tells card tabs what a post can show; Dismiss only sets a card aside, and `reject: true` on `POST /ai/card` ("Don't suggest again") adds it to Rejected; the turn handler drops text Claude repeats after a tool call. Decision 0015: the brief's **To do** section (`TODO` in `brief.ts`) holds work agreed for later; Claude adds what he puts off, `later: true` on `POST /ai/card` ("Save for later") adds a dismissed card via `todoItem()`, `GET/POST /ai/todo` reads and ticks items off, the panel's To do button shows the count, `- [x]` in the brief text ticks one off, and Publish check lists what's left. Decision 0016 (ASH-63): the panel header has the context meter (`#claude-cost`, fills towards `compactAt` from `/ai/status`), To do, Brief and a ⋯ menu (`#claude-menu`: New chat, Past chats, Compact, Search, and the tab's model); the tab row holds only tabs, with open-card counts from `/ai/overview` and an `unseen` dot; each tab's starters show in its intro and, once it has a conversation, in `#claude-starters`. `tests/e2e/panel-screens.mjs` screenshots every panel state at the 4 sizes.
  - Saving (editor.ts): unsaved work goes out on `beforeunload`/`pagehide` with `fetch(..., { keepalive: true })` (64 KB limit; bigger asks before leaving), and on `visibilitychange`. Saves carry a `seq`; `PUT /post` ignores one older than the last it wrote. `docMarkdown()` returns the pre-stream document while a Ctrl+J reply streams. An unaccepted Ctrl+J review (diff plugin `newDoc` + `rejectedRanges`) is kept in `.writer/inline/<slug>.json` via `GET/PUT /ai/pending` and restored on open if the post still matches.
  - `patches/@milkdown%2Fprose@7.25.0.patch` makes Milkdown's diff word-level. Re-check it when upgrading Crepe.
  - Test the panel against the fake API with `tests/e2e/assistant.test.mjs` (README has the commands). Real calls on the Claude login count against his plan: keep them to a few smoke checks, and afterwards delete only your own test files: the test post, its `.writer/ai/<slug>/` folder, its brief, its kept Ctrl+J suggestion (`.writer/inline/<slug>.json`) and its session files (`DELETE /__writer/ai/thread?slug=` removes the folder and brief; `makeFixture().remove()` removes all of them). If a test may touch `.writer/profile.md`, restore it. Edits fork sessions, so a test chat can have several: find them by searching their content for your test's own text, never by modification time (Ashutosh's live chats are in the same folder), and delete them by literal path. Never delete `.writer/` or the sessions folder as a whole: they hold Ashutosh's live chats.
  - Write new browser checks in `tests/e2e/`, on top of `browser.mjs`, using a made-up post (`fixture.mjs`), never a real draft: the repo is public. Never click Publish on `main` in a test.
- **Performance:** ship no client-side JavaScript unless a page needs it, so the site stays fast.
- **Astro docs:** https://docs.astro.build. Read the routing, content collections, components and styling guides before changing those areas.

## Knowledge

@docs/README.md
