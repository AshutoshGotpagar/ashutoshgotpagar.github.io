# 0021. A title or description he picks or keeps is settled, and every tab knows

- **Status:** Accepted
- **Date:** 2026-12-19
- **Issue:** ASH-85

## Context

The Review tab and Publish check kept offering title options after the title was settled.

- Picking an option on a title card was reported only to the tab it came from. Other tabs, a new chat, and a chat after compaction never heard of it. Review has no `update_brief`, so it couldn't record the choice itself.
- Dismissing a card means "not now" (0014), so Publish check offered titles again right after he dismissed them in Review.
- The rules gave no point where a title is done. Review looks "from every angle", and Publish check offered options "when they could be better". A working title can always be polished.

## Decision

- **Picking an option** on a title or description card records it under **Decisions** in the brief: `Title: "…" (he picked it; settled)`. The app writes it, not Claude. A new choice for the same field replaces the old item.
- **A title or description card has Keep mine in place of Dismiss.** It keeps what's in the field, records `Title: "…" (he kept his own over the options offered; settled)`, and the card says **Kept yours**. It has no Save for later or Don't suggest again. When the field is empty there is nothing to keep, so the card shows a plain Dismiss, which still means "not now".
- The tab the card came from is told in `<card_feedback>` that the field is settled.
- **The rules** (`set_field` in `TOOL_LINES`, and Publish check's job): offer options when he asks, or when the field is empty or doesn't say what the post is about, not to polish one that works. A field settled under Decisions gets no options, on a card or in the chat, unless he asks or the post's subject has changed. A title he has since changed by hand is settled too.
- To reopen it, he asks ("suggest titles") or removes the item from the brief.

## Why

- The brief is how tabs share what's agreed (0013), so a settled title belongs there, under Decisions.
- For a title card, turning down every option means "I'm keeping mine", not "not now". Naming the button Keep mine makes that explicit, and leaves Dismiss meaning "not now" on every other card.
- Asking for titles still works. The rule only stops unprompted offers.

## Alternatives considered

- **Put the dismissed options under Rejected.** That rules out those exact options only, so Claude would come up with new ones.
- **Only change the prompt** ("don't re-suggest titles"). Other tabs still wouldn't know the title was chosen, and a compacted chat would forget.
- **Watch the title field and treat any hand edit as settled.** A working title typed on day one isn't a decision. The rule covers a title changed after a decision instead.
- **Give Review `update_brief`.** Review's job is the review; recording the choice is the app's job, and it covers every tab at once.

## Consequences

- Choices made before this change aren't in any brief. A post's title counts as settled only once he picks or keeps one, or he adds the item himself.
- The Decisions section now has items written by the app as well as by Claude. Claude may remove one that stops being true, as with any Decisions item.
