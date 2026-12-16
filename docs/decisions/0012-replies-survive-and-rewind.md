# 0012. Replies run on their own, and messages can be edited by branching the session

- **Status:** Accepted
- **Date:** 2026-12-17
- **Issue:** ASH-51

## Context

In the Claude panel:

- **A reply was tied to the page's connection.** Opening another post or reloading the page closed it, and the server treated that as Stop, so the reply was lost.
- **There was no way to resend or change a message.** After a stop, the text had to be typed again.

## Decision

- **A reply runs on the server on its own.**
  - Its events are kept in memory while it runs. A page follows it, and a page that comes back re-attaches (`GET /ai/stream`) and gets everything so far, then the rest.
  - Only **Stop** (`POST /ai/stop`) ends a reply early. Closing the connection just stops watching.
- **Retry and Edit rewind the conversation to just before one of my messages, then send it again.** Retry is on the last message. Edit is on any message since the last compaction, and asks first if later messages would be removed.
  - **A snapshot before each message:** before every message, the backend's checkpoint is saved with it, together with the post hash, card feedback, carried summary and context size.
  - **Claude Code:** the checkpoint is the session and the last assistant message. The next turn runs `--resume <session> --resume-session-at <message> --fork-session`. The old branch stays in its own session file, and Claude never sees it again.
  - **API:** the checkpoint is the history length. The history is cut back to it, which keeps a valid prefix.
  - **No usable checkpoint** (chats from before this change, or the first message after a compaction): start a fresh session seeded with a recap of the conversation up to that point.
- **Calmer chat:**
  - The chat follows a streaming reply only while I'm at the bottom; otherwise "↓ New" appears.
  - A working line stays at the bottom until the reply is done.
  - Edit, Retry and Copy float over a message's corner on hover, taking no space. Retry stays visible after a stop or an error.

## Consequences

- **Messages from before a compaction can't be edited.** That history is a summary now.
- **Editing doesn't touch the post.** Cards already applied stay applied, and edits to the post are never undone.
- **A run lives in memory.** Restarting the dev server mid-reply loses that reply, as before. The conversation up to it is saved.
- **Each fork leaves the old branch behind as a session file.** Claude Code clears old sessions itself after a while.
- **Test cleanup must find test sessions by their content, never by time.** A test chat's saved state points only at its latest session. A time-based cleanup nearly deleted a real chat on 2026-12-17.
