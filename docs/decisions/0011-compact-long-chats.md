# 0011. Compact long chats the way Claude Code does, and show the context size

- **Status:** Accepted
- **Date:** 2026-12-16
- **Issue:** ASH-50

## Context

Every message in the Claude panel re-reads the whole conversation. That includes files Claude read, search results, old copies of the post and all earlier replies. In my first real chat (13 turns on the Omarchy post), the context grew from 6k tokens on the first call to 73k by the last:

- **Tool results kept in the history:** about 21.6k tokens. Reading one README whole, twice, was 11k; web search results were 8.8k.
- **Six full copies of the post:** about 4.5k tokens.
- **The rest:** replies, drafts and Claude's reasoning.

**Where it went:**
- One research turn (9 searches and 3 page opens) was about 43% of the session.
- After a break, when the prompt cache had expired, the next message wrote all of it into the cache again.

Valid at that point:
- **Caching already worked:** 96% of input was cache reads.
- **The fixed part was small:** 6k tokens.
- **Adaptive thinking already scaled with the question:** "ok." cost 273 output tokens, while a review cost 6.4k.

## Decision

- **Compact like Claude Code.** After a turn whose context passes 50k tokens, and whenever I press **Compact**, the conversation is summarized and continues from the summary.
  - **Claude Code backend:** runs Claude Code's own `/compact` on the session, with instructions for writing a post (`COMPACT_FOCUS` in `ai.ts`).
  - **API backend:** asks for the summary inside the conversation, so it reads from the prompt cache, then starts the history over with the summary in front of the next message.
  - **When:** right after the reply, while the cache is warm.
  - **In the panel:** a "Conversation compacted · 73k → 9k tokens" divider. Clicking it shows the summary. Everything above it stays visible.
  - `WRITER_COMPACT_AT` in `.env` changes the threshold.
- **Show the context size** ("Context 41k") in the panel header. On the API backend it also shows the cost.
- **Read files by section.** Claude Greps for the part it needs and reads just those lines. There is no limit on searches or reads: limits would slow Claude down and make me ask it to carry on.
- **Keep one effort setting for every message.** Opus 5.5's adaptive thinking already decides how much to think, and the chips send messages through the same path as typing, so a chip and the same words typed behave the same.

## Consequences

- **After compacting, Claude has the summary, not the raw material.** It has to read a file again to quote it exactly. The summary keeps findings, with paths and links, and everything I told it.
- **A compaction takes a reply's worth of time.** The panel stays busy until it's done.
- **The "after" size is an estimate:** the measured system prompt and tools plus Claude Code's count for the summary. The header shows the real figure after the next message.
- **The size is computed when a compaction happens.** For a session started before this change, the fixed part is assumed to be about 6.5k.
