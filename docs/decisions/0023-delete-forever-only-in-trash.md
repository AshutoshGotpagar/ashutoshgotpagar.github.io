# 0023. Permanent delete lives only in the trash

- **Status:** Accepted
- **Date:** 2026-12-19
- **Issue:** ASH-86 (part of ASH-57). Adds to 0019.

## Context

Deleted posts stayed in the trash for 30 days (0019), with no way to clear them sooner. I asked for a permanent delete, either on unpublished posts or inside the trash.

## Decision

- Each trash item gets **Delete forever**, and the trash gets **Empty trash**. Both ask first, with a red button, and say it can't be undone.
- Posts themselves get no permanent delete. Delete… still moves a post to the trash, so it's always one step away from undo.
- Routes: `DELETE /trash?id=` (one item) and `DELETE /trash?all=1` (every item). A bare `DELETE /trash` is refused, so a missing `id` can't empty the trash.
- `Trash.empty()` removes only folders named like trash items, and leaves the trash folder itself.

## Why

- Deleting for good means two separate choices, made in two places. One mis-click can never lose a post together with its chats and brief.
- Emptying everything has to be asked for explicitly. It never happens because a parameter was left out.

## Alternatives considered

- **"Delete permanently" in a post's badge menu,** next to Delete…. It's faster, but a post's menu would then have two delete items that are easy to mix up.
- **A shorter trash period.** It doesn't help when I want something gone today, and it gives less time to undo for everything else.

## Consequences

- Clearing one post takes two steps: Delete…, then Delete forever in the trash.
- Browser tests must never empty the real trash, because it holds my own deleted posts. `tests/e2e/trash.test.mjs` fakes Empty trash in the page.
