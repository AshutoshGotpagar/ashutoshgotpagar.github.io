# 0016: The panel header holds what's shared; one menu for the rest; starters belong to their tab

- **Status:** Accepted
- **Date:** 2026-12-19
- **Issue:** ASH-63 (part of ASH-58)

## Context

The panel audit (ASH-62, `docs/ux-audit-writer.md`) found three problems:

- **The header was a row of text buttons.** Compact, New chat, Past chats, search and close sat beside a "Context 31k · ≈ $0.42" figure.
- **A six-chip row repeated the tabs.** It sat under every tab, wrapping to two or three rows.
- **The tab row ran out of room.** It held six tabs, the model chip, To do and Brief. At third width it scrolled once To do had a count. Count badges on the tabs made it scroll at every size.

## Decision

- **The header holds what belongs to the whole post:**
  - the title;
  - the context meter;
  - **To do** and **Brief** (shared by every tab, so they don't belong in the tab row);
  - a **⋯ menu**;
  - close.
- **The tab row holds only the tabs.**
- **The ⋯ menu** holds New chat, Past chats, Compact (once there's a conversation) and Search (Ctrl+F still works). Its first line names the tab's model and effort, which replaces the model chip. It works from the keyboard: arrow keys move, Esc closes and returns focus to ⋯, and Tab leaves.
- **The context meter** is a small bar that fills towards the compaction point (`compactAt`, now in `/ai/status`). It turns amber at 80%. Its label is the size, plus the cost on the API. Hovering or focusing it shows the breakdown, the cost and the model.
- **Starters belong to their tab.** The chip row is gone. An empty tab shows its starters in its intro. Once it has a conversation, one quiet row shows the same starters above the box. Chat has none. To start another job, open its tab.
- **Tab badges:**
  - Each tab shows a count of its open cards (`open` in `/ai/overview`).
  - A tab whose reply finished while another tab was open gets a dot, or a filled count, until it's opened. The panel checks every 2.5 s while another tab is answering.
- **The tabs follow the tablist pattern:** a roving tabindex, the arrow keys, Home and End.

## Alternatives considered

- **Keep To do and Brief in the tab row, and shorten labels or squeeze padding.** That was tried. With count badges the row still scrolled at laptop and monitor sizes, and short labels like "Publish" read worse than moving two buttons.
- **Keep the chips for jumping to another tab's job.** Each chip only switched tabs and sent that tab's starter. The tabs already name the jobs, and the chips cost two or three rows under every conversation.
- **Count only cards that still match the post.** That's accurate in the open tab but needs the post's text on the server for the others. "Outdated" cards still need a decision (Dismiss), so they count.

## Consequences

- The fixed parts below the conversation went from 162 to 133 px in Review, and from 244 to 183 px in Publish check, on a 750 px window.
- No overflow at the four sizes, in light or dark (`tests/e2e/panel-screens.mjs`).
- New chat, Past chats and Compact take two clicks instead of one.
