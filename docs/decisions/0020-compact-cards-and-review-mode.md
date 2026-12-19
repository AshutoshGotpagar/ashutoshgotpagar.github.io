# 0020: Compact cards that collapse when handled; review mode steps through one reply

- **Status:** Accepted
- **Date:** 2026-12-19
- **Issue:** ASH-64 (part of ASH-58)

## Context

The panel audit (ASH-62, `docs/ux-audit-writer.md`, findings 4, 5 and 12) found that a review with five cards took more than two screens. Each card had a label row, the quote or diff, a reason, and three full-size buttons, 135 to 185 px. A dismissed card still took about 100 px. "Apply all" sat in the middle of the cards, and there was no way to step through suggestions or to get from a passage in the post back to its card.

## Decision

- **An open card is the change, then one line.** The line holds the kind of card where the change doesn't show it ("Note", "Remove", "Insert after …"), the reason in small text, and the actions. The main action is a small text button (Apply, Remove, Done, Insert). Show, Dismiss and Copy are always-visible icon buttons whose label is visually hidden text. A note's quote is clamped to two lines, and inserted text to about 9 lines.
- **An applied or dismissed card is one line:** its status, a one-line summary, and what can still be done with it (Undo, Save for later, Don't suggest again). Clicking the line opens the whole card again.
- **A reply with two or more cards gets a header before its first card:** "5 suggestions · 2 open", Apply all (when two or more edits still fit) and Review one by one. It goes away once every card in the reply is handled.
- **Review mode steps through the open cards of one reply,** in order. A bar above the message box says "Suggestion 2 of 5", with ‹ › and Apply and Dismiss buttons. The current card is outlined and scrolled into view, and its passage is lit and scrolled to in the post, without moving the cursor or the focus. Keys: J and K (next and previous), A (apply), D (dismiss) and Esc (stop). They work anywhere except while typing in a field or in the post. After A or D, the bar moves to the next card still open, and after the last one it closes.
- **Clicking a marked passage in the post** (the panel open, no text selected) scrolls the chat to its card and flashes it. In review mode, that card becomes the current one.
- Every card button carries `data-act` (`apply`, `show`, `dismiss`, `copy`, `undo`, `later`, `never`; `apply-all` and `review` in the header), so code and tests don't depend on labels.

## Why

- **Five open cards and their header now take 464 of the 596 px of chat at laptop size**, against more than two screens before. The tallest card is 99 px.
- **Icons that are always visible** can be found by keyboard, touch and a first-time look. Icons that appear on hover (one of ASH-58's ideas) hide the actions from all three.
- **One reply at a time** keeps "Suggestion 2 of 5" true to what he just asked for. A queue across the whole tab would mix old and new reviews, which may no longer apply.
- **Not taking the focus** while showing a passage keeps J, K, A and D working, and keeps his cursor where he left it in the post.

## Alternatives considered

- **Show and Dismiss on hover only:** hides them from keyboard and touch, and makes the card's height change under the pointer.
- **Review every open card in the tab:** older replies' cards are often outdated, and the count stops meaning "this review".
- **Keep handled cards at full size but faded:** that's what took the space before (finding 4).
- **Keys always on, even in the post:** J, K, A and D are letters he types. Esc in the post belongs to the editor's own menus.

## Consequences

- Clicking in a marked passage to edit it also scrolls the chat to its card. That is what was asked for, but if it feels jumpy, limit it to a click without moving the cursor, or to a modifier.
- A handled card's details are one click away. Search in the chat still finds text in collapsed cards, because their content stays in the DOM.
