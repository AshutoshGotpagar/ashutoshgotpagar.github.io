# Ideas

These are rough ideas, not yet tasks. Add new ones at the top of a section, in the form `- YYYY-MM-DD: idea, with why it's interesting`. When an idea turns into work, add `→ ASH-n`. When one is dropped, add `✗ dropped: why`.

## Open

- 2026-12-19: **Tags or series** for posts, with their own pages on the site (from ASH-57 §5).
- 2026-12-19: **A calendar view** in /write of target and scheduled dates (from ASH-57 §5; scheduling is ASH-77).
- 2026-12-19: **A shared sources library** across posts, for material I'd reuse (a style reference, my setup notes as a PDF). Wait until I add the same file to two posts (decision 0017).
- 2026-12-19: **Claude panel replies, from ASH-58 but in no sub-issue:** syntax highlighting in code blocks (Copy shipped in ASH-65), and a comfortable line length for replies in a wide panel.
- 2026-12-19: **Status line on the API backend:** say "Writing a suggestion…" while a card's input streams, using the SDK's `inputJson` events. Only worth it if I switch to `WRITER_AI_BACKEND=api` (decision 0022).
- 2026-12-19: **Sources on the API backend:** send PDFs and images as document and image blocks when Claude asks for one. Only worth it if I switch to `WRITER_AI_BACKEND=api` (decision 0017).
- 2026-12-16: **Claude learns my edits:** keep a log of which suggestions I accept, reject or rewrite, and periodically propose updates to `docs/voice.md` from it (see decision 0007).
- 2026-12-16: **Write from the phone:** a way to draft away from the laptop, since /write only runs in `bun run dev`.

- 2026-12-16: **Interactive explainer posts** in the style of Sam Rose and Josh Comeau. The style-recalc demo in `~/Work/style-recalc-demo` already has the scenario, the traced numbers and an annotated video, so it could be the first one.
- 2026-12-16: A **`/now` page** saying what I'm focused on this month. Cheap to build and to keep current.
- 2026-12-16: A **TIL section**: short notes that keep the site active between long posts.
- 2026-12-16: A **lab or craft page** for small experiments and UI toys that aren't full projects.
- 2026-12-16: **Personality lists**, for example `/uses` (setup: Omarchy on a MacBook, Zed and so on) or `/bookshelf`.
- 2026-12-16: **Post idea:** running Omarchy (Hyprland) on a MacBook with Asahi Linux, covering what works, what I changed, and the external-monitor brightness dead end.
- 2026-12-16: **Post idea:** building the price tracker for Indian stores and OLX.
- 2026-12-16: **Post idea:** moving from VS Code to Zed. Write it at the end of the 14-day plan.
- 2026-12-16: **Cross-post** to dev.to or Hashnode with a canonical link back, to reach more readers (see decision 0001).
- 2026-12-16: **Redesign yearly** and keep an archive of past versions, as Lynn Fisher does.

## Became work

- 2026-12-19: Post management: statuses, archive, unpublish, history, backup → ASH-57 (ASH-75 to ASH-81); settings drawer and smaller items → ASH-82
- 2026-12-16: Projects showcase with a card per project → ASH-43
- 2026-12-16: Comments and analytics → ASH-46 (decision 0004)

## Dropped

- 2026-12-16: Newsletter. ✗ dropped for now: out of scope for the first version, so reconsider once there are regular readers.
- 2026-12-16: A CMS. ✗ dropped: Markdown files in git are simpler and fit the workflow (decision 0001).
