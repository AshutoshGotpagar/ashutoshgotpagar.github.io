# 0025. Version history: a snapshot of the replaced text every few minutes and before big cuts, the last 50 plus one a day and every published version, and Restore that keeps what it replaces

- **Status:** Accepted
- **Date:** 2026-12-19
- **Issue:** ASH-80 (part of ASH-57)

## Context

Autosave writes the post file about a second after every pause in typing, so a bad edit, an applied card or a careless select-all-and-type overwrites the only copy. Drafts aren't in git (0018, 0019), so git can't bring an older version back. ASH-80 asks for snapshots on save in `.writer/history/<slug>/` (the last 50, plus one per day), a History view that shows a version next to the current text, and Restore, which keeps the current text first.

## Decision

- **When:** `PUT /post` (every autosave, Ctrl+S, the save on leaving the page, applied cards) keeps a snapshot of the text the save replaces, when all of these hold:
  - the title, description or body changed (a status, date or archive change alone keeps nothing);
  - the replaced body isn't empty (a brand-new post has nothing worth going back to);
  - no snapshot was written in the last 5 minutes (`SNAPSHOT_EVERY`), so a long session leaves a version every few minutes, not one per pause, **or** the save cut a lot: the body shrank by 300 characters, or by a quarter of a body of 80 or more (`bigCut()`). A cut is kept at once as `<ms>.cut.md` ("Before a cut"), so select-all-and-delete or a big restructure never loses the minutes since the last version;
  - it differs from the newest snapshot.
- **What:** the whole post file as it was, front matter included, as `<ms>.md`, where `<ms>` is when that text was last saved (the post file's time before the save). The text set aside by a Restore is `<ms>.restore.md`, a cut `<ms>.cut.md`, and the text that went live `<ms>.publish.md`. Plain files, readable without the writer.
- **Publish** (and Push changes on a live post) keeps the text that went live as a `publish` version, labelled Published, even when the newest version has the same text. A failure here is logged and never fails the publish.
- **Retention:** after each snapshot, keep the newest 50 (`KEEP_RECENT`), plus the newest snapshot of every older local day, plus every published version. Older days are kept until the post is deleted. `toPrune()` in `src/writer/history.ts`.
- **Restore** (`POST /history/restore?slug=&id=`) first keeps the current file as a `.restore` snapshot, whatever the 5-minute rule says, then writes the version's title, description and body. Status, dates, `draft`, `archived` and `unlisted` stay as they are, so restoring an old draft of a live post doesn't unpublish it. Restoring the `.restore` snapshot undoes a restore. A version with the same text as now is refused, and so is any Restore while Claude is answering in the post (its cards quote the text as it is).
- **Routes:** `GET /history?slug=` (versions, newest first, with title and word count), `GET /history/version?slug=&id=` (one, with its text), `POST /history/restore?slug=&id=`.
- **The History view:** a History button beside the save status (just the clock icon in a narrow window) opens a dialog. On the left, the versions by time under day headings, newest selected, with Up, Down, Home and End to move; tags say "Before a cut", "Before a restore" or "Published", and versions that share a minute show seconds. In the middle, the selected version; on the right, the text now (unsaved edits are saved first). Lines that changed are marked, word by word where a line was edited in place (`src/writer/line-diff.ts`); a changed title or description is marked too. Headings show as headings, without their `#`s. A summary says how many places differ, or "Same as now", and **Restore this version** is off for a version with nothing to restore. After a restore the editor reloads the post and a toast says the replaced text is kept.
- **The trash:** `.writer/history/<slug>/` is in `postParts()` (0019), so it moves to the trash with its post and comes back on Restore.
- MDX posts open read-only, so they have no History button.

## Why

- Keeping the replaced text, not the new one, means the first edit of an existing post already protects what was there, and every snapshot is the end of a stretch of editing. The text now is the post file itself, so history never has to keep it.
- Naming a snapshot by when its text was saved makes the list read as "the post as it was at 14:05", which is what Restore gives back.
- A 5-minute floor turns autosave's one-write-per-pause into something a person can scan: 50 versions cover about four hours of steady writing, and the daily ones cover everything before.
- Restoring only the writing keeps Restore from touching publishing state, which has its own flows (0018, 0022) and commits.
- Keeping the replaced text before a restore makes Restore safe to click without a confirm.

## Alternatives considered

- **A snapshot on every save.** Fifty would be gone in a few minutes of typing, and the list would be noise.
- **Overwriting the newest snapshot while typing continues.** Fewer files, but a snapshot's text would keep changing under it, and the state from the start of the stretch would be lost.
- **Git, or a hidden git repo in `.writer/`.** Drafts must stay out of the public repo, and a second repo is more machinery than a folder of files.
- **A JSON index beside the snapshots.** The file names already carry the time and the kind; an index could drift from the files.
- **No big-cut rule.** With only the 5-minute floor, select-all-and-delete loses everything written since the last version, up to five minutes of it.
- **A snapshot on every cut but no time floor at all** (only cuts and Restore): steady writing that slowly replaces a paragraph would never be kept.
- **Restoring the whole file, front matter included.** An old version of a live post would come back as a draft, and status changes would happen behind the badge menu.
- **The History view in the Claude panel.** Comparing two versions side by side needs the width of a dialog.

## Consequences

- `.writer/history/` grows by at most 50 files per post plus one per day it was edited; each is a copy of the post.
- Tests that edit posts must remove `.writer/history/<slug>/` too; `makeFixture().remove()` does.
- Edits that bypass `PUT /post` (an editor outside /write, `git checkout`) keep no snapshot. The next save in /write keeps their result as the replaced text.
