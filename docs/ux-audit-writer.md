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
