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
2. **Astro's dev toolbar floats over the content.** The dark pill at the bottom covers text in the editor and in the preview, and sits where Claude's Accept and Reject bar appears.
3. **Too much chrome on short screens.** About 212px of a 750px window goes on chrome before any text: the title block, plus a toolbar that wraps to two rows when the editor is narrower than about 900px.

## P1: confusing or risky

4. **Two sets of controls for the side panel.** The header has "✦ Claude" and "Preview" buttons, and the panel has its own Preview and Claude tabs. The header's "Preview" button *hides* the panel when the preview is showing. Neither control shows which panel is open.
5. **No way to focus on writing.** The post list and the side panel always take about 45% of the laptop screen.
6. **The editor doesn't look like the post.** The editor uses Georgia (serif). The site uses Atkinson Hyperlegible (sans) with a different type scale, so the preview is needed just to see what the post looks like.
7. **A bright white UI on a dark desktop.** The system prefers dark mode, and the writer ignores it.
8. **Publish and New chat use the browser's native `confirm()` box.** It doesn't match the app, the Publish text is dense, and deleting a chat gets the same styling as a harmless choice.
9. **The empty state is blank.** With no post open there's one grey sentence in the middle, beside an empty preview panel.

## P2: polish

10. **The Claude composer blends into the conversation.** There's no edge between the log and the input. The long placeholder wraps at narrow widths. The text box only grows by dragging.
11. **"View ↗" is an underlined link among buttons.**
12. **Keyboard focus is invisible** on the title and description fields, and only faint on buttons.
13. **Toasts appear at the bottom centre,** on top of Claude's Accept and Reject bar.
14. **With the panel hidden, the toolbar's grey band is only 820px wide** and floats in the middle of the editor.
15. **Two template posts are still listed as drafts:** "Markdown Style Guide" and "Using MDX". This is content, not UI. Delete them, or keep them as references.

## Fix plan

Each item gets fixed in order, then checked with screenshots at all four sizes and in both colour schemes.

## Found while testing

- **The slash menu runs off the bottom of a short window.** With the cursor low on a 750 px-tall screen, the `/` menu opens downwards and its bottom edge is 33 px below the window. It should open upwards, or get shorter. The layout test only checks its top edge for now.
- **Long titles are cut off at narrow widths.** At 1000 px with the panel open, the title field clips "Layout fixture 4 (safe to delete)" instead of wrapping. It should wrap onto a second line, like the heading it stands for.
