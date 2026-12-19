# Browser tests for the writer

Headless-Chromium tests for `/write`. They need nothing beyond `node` and the system Chromium.

| Script | What it checks | Claude usage |
|---|---|---|
| `layout.test.mjs` | 30 layout and interaction checks at laptop and half-screen widths: panels, drawer, focus mode, autosave, Ctrl+J, slash menu, dialogs | none |
| `screenshots.mjs [light\|dark\|both] [size]` | 56 screenshots: laptop, monitor, third and half widths, light and dark, to look at by eye. Runs 4 workers in parallel: 22 s, against 84 s with one | none |
| `panel-screens.mjs [light\|dark\|both] [size]` | 12 states of the Claude panel at each size, light and dark (96 screenshots): empty tab, chat, review, streaming, error, brief, To do, past chats, search, Publish check. Flags overflow and a scrolling tab row. Against `fake-anthropic.mjs` | none |
| `reload.test.mjs` | Reloading right after an edit keeps it: an applied card, an accepted Ctrl+J rewrite, an unaccepted Ctrl+J suggestion, and never a half-streamed reply. Against `fake-anthropic.mjs` | none |
| `sources.test.mjs` | 30 checks of the Sources sheet: pasted text, edit, rename, a link fetched once and refreshed (from a page this script serves), the file picker, dropping files on the panel, a refused .zip, remove; plus `p13-sources` screenshots at the four sizes, light and dark. Needs a dev server started after ASH-70 | none |
| `panel-fixes.test.mjs` | 21 checks: a card quoting an image's alt text (an image block's size, such as `1.00`) is found and applies, keeping the image (ASH-73); ticked To do items are still listed after a reload, untick, and Clear done (ASH-72); Keep mine and picking an option on a title card record it under Decisions, and a plain Dismiss doesn't (ASH-85) | none |
| `statuses.test.mjs` | 29 checks of post statuses (ASH-75): the list groups by status, search and the chips filter it, the badge menu moves a post between Idea, Draft and Ready and writes the front matter, and a published post refuses; plus `status-*` screenshots, light and dark | none |
| `ideas.test.mjs` | 24 checks of the ideas inbox (ASH-76): + Idea by keyboard, listed under Ideas with its line and not opened, Cancel, the idea bar, Start writing, Start with an interview (opens the Interview tab and sends its starter); plus `idea-*` screenshots | none: the page's `/ai/status` and `/ai/chat` requests are stubbed |
| `archive.test.mjs` | 29 checks of archive and the trash (ASH-78): Archive, Restore from the bar and the menu, Delete… (Cancel and confirm), everything that belongs to the post moving to `.writer/trash/` and back with Restore (including a kept Ctrl+J suggestion, shown again), and published posts refused; plus `archive-*` screenshots | none |
| `history.test.mjs` | 40 checks of version history (ASH-80): editing keeps the replaced text in `.writer/history/<slug>/` at most once every few minutes, select-all-and-delete keeps a "Before a cut" version at once, the History view lists versions and marks what changed next to the text now (headings without their #s), Restore brings one back after keeping the current text (and undoing it works), the cap of 50 plus one per day holds on 70 seeded versions, and the history moves to the trash and back with its post; plus `history-*` screenshots, light and dark, laptop and half width | none |
| `messages.test.mjs` | 27 checks of quieter messages (ASH-65) on a made-up 100-message chat: a turn's reads and brief notes collapse to one line each (older, unflagged chats too), Copy on code, times on hover, finishing a reply keeps the chat's elements, the status line ("Writing…", and "Reading README.md…" from a stubbed stream), an API error in the chat with a working Retry, and a request that fails before it's saved. Against `fake-anthropic.mjs`; screenshots `m01`–`m03` | none |
| `assistant.test.mjs` | 147 checks of the Claude panel and inline rewrite, including tabs, the brief, To do, and compact cards with review mode at laptop size (ASH-64), against `fake-anthropic.mjs` | none (it refuses to run against the real backend) |

Screenshots go to `~/.cache/headless-tests/out/<project>/`. Each script exits non-zero if a check fails.

## Running

The layout test and screenshots use the dev server you already have running (`bun run dev` on :4321). Set `E2E_BASE` to use another one.

```bash
node tests/e2e/layout.test.mjs
node tests/e2e/screenshots.mjs            # everything, light and dark
node tests/e2e/screenshots.mjs dark half  # one combination
```

They create made-up posts and chats (`fixture.mjs`, one per worker) and delete them at the end. Never use a real draft as a fixture: this repo is public.

### Assistant test

This test needs a dev server that talks to the fake API, not to your Claude login. Start both in capped scopes on spare ports, run the test, then stop them:

```bash
systemd-run --user --scope --unit=my-site-fake-api -p MemoryMax=256M -- node tests/e2e/fake-anthropic.mjs 4499 ~/.cache/headless-tests/fake.jsonl &
WRITER_AI_BACKEND=api ANTHROPIC_BASE_URL=http://127.0.0.1:4499 ANTHROPIC_API_KEY=test-key \
  systemd-run --user --scope --unit=my-site-dev-test -p MemoryMax=2G -p MemorySwapMax=512M -- ./node_modules/.bin/astro dev --port 4400 &
E2E_BASE=http://localhost:4400 node tests/e2e/assistant.test.mjs
E2E_BASE=http://localhost:4400 node tests/e2e/reload.test.mjs
systemctl --user stop my-site-dev-test.scope my-site-fake-api.scope
```

Astro allows one dev server per project folder, so run this from a second checkout (a git worktree), or stop your own server first.

`assistant.test.mjs` and `messages.test.mjs` check what was sent to Claude by reading the fake API's log, `~/.cache/headless-tests/fake.jsonl` by default (the fake API's default too). If you start the fake API with another log or port, set `FAKE_LOG` and `FAKE_API` (default `http://127.0.0.1:4499`) to match. Before the first check, `fake-log.mjs` sends the fake API a probe and stops the test if it doesn't land in that log: reading an old run's log made five checks fail on a correct app (ASH-83).

## Memory rules

This laptop's `/tmp` is RAM, and on 2026-12-16 eight parallel test browsers filled it until the session was killed (`~/Projects/_system/docs/decisions/0004-memory-safe-testing.md`). `browser.mjs` prevents that:

- **One test browser per machine.** The lock in `~/.cache/headless-tests/` is shared by every project that copies this file. A second `launch()` fails while one is running, whichever project started it. Run the scripts one after another.
- **Parallel work uses workers, not more browsers.** `b.worker()` opens an isolated browser context (its own `localStorage`, cookies and cache) with its own page, inside the one browser. At most 4. Measured with `/write` open: another browser costs about 315 MB, a worker about 170 MB. Plain tabs cost 120 MB but share `localStorage`, which breaks the layout tests, so don't use them. Give each worker its own fixture (`makeFixture(n)`).
- **Capped.** Chromium runs in its own systemd scope with a 1.5 GB memory cap (the 4-worker screenshot pass peaks at about 1.15 GB) and a 10-minute limit. If it goes over, only the browser is killed. `E2E_MEMORY_MAX` and `E2E_MAX_SECONDS` change the limits.
- **Light.** It runs the real binary, not Omarchy's wrapper, with no extensions (the system policy would install about 430 MB into each new profile), no GPU process and no D-Bus. Without D-Bus, Chromium can't move itself out of the capped scope.
- **On disk, and cleaned up.** The profile and Chromium's temp files go in `~/.cache/headless-tests/p/<pid>` (kept short: Chromium's socket path must fit in 107 characters) and are deleted when the test ends, however it ends. Anything a killed run leaves behind is swept up at the next start.
- **The assistant test stays sequential.** The fake API plays back one scripted conversation in order.
- **Checks first.** It won't start with less than 1.5 GB of memory available, or with `/tmp` more than 70% full.

Always import `launch` from `browser.mjs`. Never spawn `chromium` yourself.
