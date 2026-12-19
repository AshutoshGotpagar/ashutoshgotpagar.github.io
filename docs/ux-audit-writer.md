# UX audit: the /write page

- **Date:** 2026-12-16
- **Issue:** ASH-49
- **Screens:** the real ones.
  - MacBook: 1512×982 at 2×. The Zen window gives the page about 1512×750.
  - BenQ: 1920×1080 at 1.25×, so 1536×864 (about 1536×790 for the page).
  - Hyprland tiling also gives the browser two-thirds (~1000px) and half (~750px) widths.
- **Method:** screenshots of every state at each size (empty, editing with preview, editing with Claude, scrolled, new-post dialog), plus a check for elements running off the screen.

The screens are wide but short. Vertical space is the scarcest thing, and in a tiling window manager the window is often narrower than the screen.

## P0: broken

1. **Narrow windows break the layout.** The columns need at least 1120px. At two-thirds width the right panel is cut off. At half width the whole page shifts and the post list disappears.
    - **Status:** Fixed: below about 1180 px the list becomes a drawer, and below about 900 px the panel opens over the editor. No overflow at any of the four sizes.
2. **Astro's dev toolbar floats over the content.** The dark pill at the bottom covers text in the editor and in the preview, and sits where Claude's Accept and Reject bar appears.
    - **Status:** Fixed: turned off in `astro.config.mjs`.
3. **Too much chrome on short screens.** About 212px of a 750px window goes on chrome before any text: the title block, plus a toolbar that wraps to two rows when the editor is narrower than about 900px.
    - **Status:** Fixed: one 48 px app bar and a one-row toolbar. Text now starts at y = 208 at every size, instead of after 212 px of chrome plus a wrapped toolbar.

## P1: confusing or risky

4. **Two sets of controls for the side panel.** The header has "✦ Claude" and "Preview" buttons, and the panel has its own Preview and Claude tabs. The header's "Preview" button *hides* the panel when the preview is showing. Neither control shows which panel is open.
    - **Status:** Fixed: one **Preview | Claude** switch in the app bar that shows which panel is open; clicking the open one, or **×**, closes it.
5. **No way to focus on writing.** The post list and the side panel always take about 45% of the laptop screen.
    - **Status:** Fixed: **Ctrl+.** focus mode, and **☰** hides the list.
6. **The editor doesn't look like the post.** The editor uses Georgia (serif). The site uses Atkinson Hyperlegible (sans) with a different type scale, so the preview is needed just to see what the post looks like.
    - **Status:** Fixed: Atkinson Hyperlegible and the site's heading scale in the editor.
7. **A bright white UI on a dark desktop.** The system prefers dark mode, and the writer ignores it.
    - **Status:** Fixed: a dark theme that follows the system setting.
8. **Publish and New chat use the browser's native `confirm()` box.** It doesn't match the app, the Publish text is dense, and deleting a chat gets the same styling as a harmless choice.
    - **Status:** Fixed: in-app dialogs. Deleting a chat uses a red button.
9. **The empty state is blank.** With no post open there's one grey sentence in the middle, beside an empty preview panel.
    - **Status:** Fixed: a heading, **New post**, the next four drafts and the keyboard shortcuts.

## P2: polish

10. **The Claude composer blends into the conversation.** There's no edge between the log and the input. The long placeholder wraps at narrow widths. The text box only grows by dragging.
    - **Status:** Fixed: a top border, a short placeholder, and a box that grows as you type.
11. **"View ↗" is an underlined link among buttons.**
    - **Status:** Fixed: an **Open ↗** button.
12. **Keyboard focus is invisible** on the title and description fields, and only faint on buttons.
    - **Status:** Fixed: rings on buttons, and on the title and description after Tab (not after a click).
13. **Toasts appear at the bottom centre,** on top of Claude's Accept and Reject bar.
    - **Status:** Fixed: bottom left, clear of Claude's Accept and Reject bar.
14. **With the panel hidden, the toolbar's grey band is only 820px wide** and floats in the middle of the editor.
    - **Status:** Fixed: the toolbar is a compact pill lined up with the text.
15. **Two template posts are still listed as drafts:** "Markdown Style Guide" and "Using MDX". This is content, not UI. Delete them, or keep them as references.
    - **Status:** Open: Ashutosh's call.

## How it was checked

`tests/e2e/layout.test.mjs` (37 checks) and `tests/e2e/screenshots.mjs` (56 screenshots: four sizes, light and dark), reviewed by eye.

## Found while testing

- **The slash menu runs off the bottom of a short window.** With the cursor low on a 750 px-tall screen, the `/` menu opened downwards and its bottom edge was 33 px below the window.
    - **Status:** Fixed. The list is shorter on short screens, so floating-ui's `flip()` can place it above or below the cursor. The layout test now checks the whole menu is on screen.
- **Long titles are cut off at narrow widths.** At 1000 px with the panel open, the title field clipped "Layout fixture 4 (safe to delete)" instead of wrapping.
    - **Status:** Fixed. The title and description are textareas that wrap and grow but stay one line of text: Enter moves on, and pasted line breaks become spaces.

---

# UX audit: the Claude panel

- **Date:** 2026-12-19
- **Issue:** ASH-62, for the ASH-58 redesign
- **Screens:** the same four sizes as above (laptop 1512×750, monitor 1536×790, third 1000×750, half 746×750), in light and dark. At laptop size the panel is about 540 px wide; at third size, about 360 px.
- **Method:** `tests/e2e/panel-screens.mjs` takes 12 states at each size against the fake API. The states are: an empty tab, a chat, a review from top to end, streaming, an error, the brief, To do, past chats, search, and Publish check. It also flags anything running off the screen and a tab row that scrolls. That makes 96 screenshots, reviewed by eye.

The panel works in every state. The problem is weight. Fixed parts (header, tabs, chips, quick check, composer, shortcut line) take a third of a 750 px window. Each item in the conversation (an activity line, a card, a brief note) gets a full-size block of its own.

Each finding names the sub-issue of ASH-58 that fixes it.

## P0: broken

1. **At third width the tab row scrolls.** Once To do has items, its count no longer fits beside the tabs. "Publish check" is cut to "Publis", and the header's context figure is cut to "Context 31k…". This came with ASH-61's count. Before ASH-61 the row only just fitted.
    - **Status:** Fixed in ASH-63. To do and Brief moved up to the header, so the tab row holds only the tabs. `panel-screens.mjs` finds no overflow at any size, and the assistant test checks that the tabs fit.

## P1: confusing or slow

2. **The starters are shown twice, and they repeat the tabs.** An empty tab shows its own starter buttons (for example Publish check's "Ready to publish?" and "Title & description"). The six-chip row under the conversation shows the same buttons again. Every tab has that chip row, and it wraps to two rows at laptop size and three at third size.
    - **Status:** Fixed in ASH-63. An empty tab shows its starters in its intro. Once the tab has a conversation, one quiet row shows the tab's own starters (none for Chat).
3. **The space below the conversation grows with each feature.** In a Review tab, quick check, chips, composer and shortcut line take 162 px of 750 (22%). In Publish check, with To do open, they take 244 px (33%). At third width with To do, they take 285 px. The conversation gets what's left.
    - **Fix:** ASH-63 cut it to 133 px in Review and 183 px in Publish check. Still open: ASH-66 (a shortcut line you can dismiss), and the To do list in Publish check, which should collapse once it's been read.
4. **A review with five cards is more than two screens long.** Each card has a label row, a quoted or diffed block, a reason and three full-size buttons, 135 to 185 px each. A dismissed card still takes about 100 px.
    - **Status:** Fixed in ASH-64 (decision 0020). Open cards are 75 to 120 px; applied and dismissed cards are one line of about 30 px. Five cards and their header take 464 of 596 px at laptop size.
5. **"Apply all 2 edits" sits in the middle of the cards,** after the edits and before the notes. It reads like part of the third card. Nothing says how many suggestions there are in all, and there's no way to step through them.
    - **Status:** Fixed in ASH-64. A header before the reply's first card ("5 suggestions · Apply all 3 edits · Review one by one"), review mode with J, K, A, D and Esc, and clicking a marked passage finds its card.
6. **Activity pushes the answer down.** Four "· Read …" and "· Searched …" lines take 130 px before the review's first word. Brief notes are separate dashed boxes, one per section.
    - **Status:** Fixed in ASH-65 (decision 0022). Each turn's reads are one line ("Looked at 4 sources ▸"), and its brief notes are another ("Noted 2 things in the brief ▸"); both open to the list.
7. **An error looks like activity.** It's a grey "·" line with the raw API text, for example "Claude API error 400: 400 Fake error… (path: /v1/messages, type: invalid_request_error)". Retry is only in the message's hover actions.
    - **Status:** Fixed in ASH-65. An error block in the chat ("Claude couldn't answer (error 400)."), the API's text behind Details, and Retry. A request that fails before it's saved shows there too, instead of only as a toast.
8. **While streaming, the status says only "Claude is still working…",** whatever Claude is doing.
    - **Status:** Fixed in ASH-65. "Reading README.md…", "Searching your notes…", "Searching the web…", "Writing…", "Writing suggestions…".
9. **The brief and past chats cover the whole panel,** tabs included. The brief is raw Markdown in a monospace textarea, with `_hint_` lines in underscores. To do items appear there as `- [ ]` lines too.
    - **Fix:** ASH-67. A side sheet that leaves the chat visible, with the brief shown as sections.

## P2: polish

10. **The header is a row of text buttons:** Compact, New chat, Past chats, search and close, beside the context figure. Below 520 px the text buttons become icons, but the row is still full.
    - **Status:** Fixed in ASH-63. The header has the title, a context meter (a bar towards the compaction point), To do, Brief, a ⋯ menu (New chat, Past chats, Compact, Search) and close.
11. **The model chip is hidden at laptop size** since ASH-61 (below 680 px of panel). The model now shows only in each tab's tooltip.
    - **Status:** Fixed in ASH-63. The model is in the ⋯ menu's first line and in the meter's hover text.
12. **A dismissed card's header is spread across the card.** "Note", "Dismissed", "Save for later" and "Don't suggest again" are spaced out by `justify-content: space-between`, so they read as four separate things.
    - **Status:** Fixed in ASH-64. The collapsed one-line card puts the status and its two links together.
13. **A message's Edit, Retry and Copy actions overlap the reply above** when they appear, at every size.
    - **Fix:** ASH-65.
14. **Tabs have no badges.** Only a dot marks a tab with a conversation, and nothing marks a reply that finished in another tab.
    - **Status:** Fixed in ASH-63. A count of open suggestions sits after each tab's name. A tab whose reply finished while you were elsewhere gets a dot, or a filled count, until you open it. The tabs also follow the tablist keys (arrows, Home, End).

## What works and should stay

- **Search:** clear, with a count and arrows, and matches highlighted in cards as well as in messages.
- **Diffs in suggested edits:** removed words struck through in red and new words in green read at a glance, in light and dark.
- **The To do panel** (ASH-61): a short list with tick boxes and an Add field.
- **No overflow** at monitor, laptop or half size in any state.
