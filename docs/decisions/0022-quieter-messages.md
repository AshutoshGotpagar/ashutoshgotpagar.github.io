# 0022: A turn's activity and notes are one line each; errors sit in the chat; the chat redraws only what changed

- **Status:** Accepted
- **Date:** 2026-12-19
- **Issue:** ASH-65 (part of ASH-58)

## Context

The panel audit (ASH-62, `docs/ux-audit-writer.md`, findings 6, 7 and 8) found that each file Claude read and each search was its own line, so a review started 130 px down. Brief notes were a dashed box per section. An error was a grey activity-style line with the raw API text, with Retry only in the message's hover actions, and a failed request was only a toast. While Claude worked, the status said only "Claude is still working…". Every finished reply also redrew the whole chat with `renderAll()`, so a long chat rebuilt hundreds of elements each time.

## Decision

- **Activity collapses per turn.** All of a turn's reads and searches become one line where the first one was: the line itself when there's one, "Looked at 4 sources ▸" when there are more, opening to the list. Brief and profile notes do the same: "Noted 3 things in the brief ▸", opening to the sections and buttons that open the brief.
- **Saved notes say what they are.** The server stores `activity: true` on reads and `error: true` on a failed turn. Older chats have neither, so the panel treats an unflagged note starting with Read, Searched, Listed or Opened as activity.
- **A status line says what Claude is doing.** The Claude Code backend sends a `status` event when a read starts ("Reading README.md…", "Searching your notes…", "Searching the web…"). The panel shows "Writing…" while text streams and "Writing suggestions…" after a card. Status events are not saved.
- **Errors are a block in the chat with Retry.** API errors read "Claude couldn't answer (error 400)." with the raw text behind Details. When a request fails before the server saves the message, the panel keeps an error at the end of the chat ("Couldn't send “…”") whose Retry sends it again. The toast stays only for when the panel isn't open.
- **The chat redraws only what changed.** `renderAll()` builds a list of blocks, each with a signature (its items as JSON, without `before`, plus its position flags). A block whose signature matches what's on screen keeps its element. Items reloaded from the server that look the same are swapped for the ones on screen (`adopt()`), so their elements and click handlers carry on. Streaming events go through `renderAll()` too, while the reply being written is updated in place.
- **Replies:** code blocks get a Copy button, and messages store `at`, shown in the hover bar.

## Why

- **One line per turn** fits the audit's numbers: the answer starts right after the question, and the reads are one click away.
- **Flags rather than new item kinds** keep old chats, `recap()` and rewinds working unchanged.
- **Signatures, not a framework:** the panel is plain DOM code. A keyed redraw is about 80 lines, and it keeps every existing `renderAll()` caller as it is. In the test, finishing a reply in a 100-message chat keeps 102 of 103 elements. The one rebuilt is the previous last message, which loses its Retry.

## Alternatives considered

- **One line per run of consecutive reads:** a turn that writes between reads would show several lines, and "a turn that reads 4 files shows one line" would not hold.
- **Appending a finished reply without reloading the thread:** the server's copy is the truth (Edit, Retry, card states, the stored `before`). Reloading it and keeping matching elements gives the same speed without two sources of truth.
- **Virtualizing the chat (rendering only what's on screen):** this needs measuring, scroll anchoring and search over hidden text. It isn't needed while redraws only touch what changed.

## Consequences

- Anything that changes a block's element in place must keep `shown` in step, as `rerenderCard()` does. Otherwise the next redraw rebuilds it, which is correct but slower.
- The API backend sends no status events. It has no tools that read, and cards show their own status line.
