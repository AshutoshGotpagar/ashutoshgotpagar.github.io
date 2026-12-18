# 0015: A To do section in the brief, for work agreed for later

- **Status:** Accepted
- **Date:** 2026-12-18
- **Issue:** ASH-61

## Context

A chat often ends with work that can't be done right away: "add a GIF of the switcher", "check that version on the laptop", or a card Ashutosh set aside with Dismiss. Nothing kept that work:

- Feedback answered in prose (decision 0014) scrolls away in the chat.
- A dismissed card is reported only to its own tab's conversation. Other tabs never see it, and after compaction or New chat at best a summary line remembers it.
- **Open questions** in the brief is for things nobody knows yet, not for work to do.

The things he wanted to do got lost between chats.

## Decision

- **To do is a section of the post's brief** (`TODO` in `src/writer/brief.ts`), between Open questions and Sources. Every tab reads it, Claude changes it with `update_brief`, and rewinding a message takes back what that part of the conversation added. Each post has its own To do.
- **Claude adds an item** when he agrees to something but puts it off, or when the work is his alone, such as recording a GIF, taking a screenshot or checking a fact on his machine. It doesn't add every point of its feedback, only what he took up. A tab that can change the brief removes an item when the post now does what the item asks. Tabs that can't (Review, Publish check) say so, so he can tick it off.
- **Save for later** on a dismissed card adds the card to To do as one line saying what to do and where (`todoItem` in `ai.ts`). It sits next to **Don't suggest again**. The card then reads "Dismissed · in To do".
- **The panel shows To do.** A **To do** button beside Brief carries a count. It opens a list with a tick box per item and a box to add one by hand. Ticking removes the item from the brief. It stays struck through while the list is open, so a slip can be unticked. In a narrow panel the button is a checklist icon with the count.
- **In the brief's text, To do items have boxes:** `- [ ] item`. Writing `[x]` ticks one off when the brief is saved.
- **Publish check lists what's left.** Its quick-check area shows "To do: n items left" with a Done button per item. Claude is told to start its answer with them, and that the post isn't ready until he has done or dropped them.
- Routes: `GET/POST /__writer/ai/todo` (list, or `{ add, remove }`), and `later: true` on `POST /ai/card`.

## Alternatives considered

- **A separate to-do pad next to the brief.** It would need everything the brief already has: a file per post, a tool for Claude, an editor, every tab reading it, and rewinds taking back what a dropped message added. It would also be one more place for Claude to keep in sync. As a section of the brief, To do gets all of that for free.
- **Using Open questions.** That section holds what's unknown. Mixing tasks into it would blur both, and nothing could be ticked off.
- **Claude adding every piece of feedback to To do.** The list would fill with points he never agreed to, and stop being worth reading.
- **Tracking these in Linear.** Linear is for work on the site and the writer (`~/Projects/CLAUDE.md`). To do holds per-post writing work, lives in `.writer/` (not in the repo), and goes away with the post's brief.

## Consequences

- Work agreed in one tab is visible in every tab and survives New chat and compaction.
- The tab row has one more button. Below 680px the model chip hides (each tab's tooltip still names its model), and below 520px To do becomes an icon. The assistant test checks that every tab still fits at laptop width.
- Old briefs get an empty To do section the next time they're saved.
