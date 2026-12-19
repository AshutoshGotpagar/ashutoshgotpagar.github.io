# 0017. Sources for a post: files, pasted text and saved pages that Claude reads when needed

- **Status:** Accepted
- **Date:** 2026-12-19
- **Issue:** ASH-70
- **Amends:** 0009 (what the panel can read). Stays within 0010 (which sites the chat can open).

## Context

The panel could read only the post, the fixed notes folders (0009) and the web (0010). Material for a post often lives somewhere else: a PDF, someone's notes, a snippet I copied, an article. Pasting it into the chat works once, but it stays in the conversation and is re-sent with every later message, so it fills the context meter and brings on compaction sooner (0011).

## Decision

- **Each post has Sources** (`src/writer/sources.ts`). There are three kinds:
  - **Files.** PDFs, images, Markdown, text and code are kept as they are. `.docx` and `.html` are converted to Markdown on upload, because Read can't open them. Anything else (zip, audio and so on) is refused with a reason. The limit is 20 MB.
  - **Pasted text**, saved as a `.md` file under the name I give. I can edit it.
  - **Links.** The page is fetched once and saved as Markdown: front matter with `url`, `title` and `fetched`, then the readable part of the page (Readability on linkedom, then Turndown). A PDF link is kept as a PDF. Refresh fetches it again; nothing else does.
- **Where they live:** the files in `.writer/sources/<slug>/`, which holds nothing else, and the list the panel shows (names, kinds, links, dates) beside it in `.writer/sources/<slug>.json`. `.writer/` is gitignored, so nothing here reaches the public repo.
- **Claude reads a source when a request needs it.** Each message carries only a `<sources>` list: each file's full path, name, kind and size. Like the brief, the list is sent again only when it changes. When I remove the last one, the next message says so once. Claude opens a source with Read, Grep or Glob. The panel shows each read as "Read source notes.md". The meter shows the list's size and says a source's text costs nothing until Claude reads it.
- **Which tabs read them:** Chat, Interview, Outline, Draft and Review (`sources: true` in `agents.ts`). Publish check doesn't, because it checks the post itself. Ctrl+J has no tools.
- **How:** the Claude Code backend adds the post's sources folder to `--add-dir`, next to the notes folders. That turns on Read, Grep and Glob even in tabs that can't read the notes (Outline), but only for that folder. The never-read list (`DENY`) still applies. File names drop the words "secret", "token" and "credential", so an innocent name like "GitHub token setup" doesn't hide a file from Claude.
- **The API backend doesn't read sources yet.** It gets neither the rules nor the list (`readsSources` on the backend).
- **The panel:** a **Sources** button with a count, next to Brief, opens a sheet. From there I can add a file (or drop files anywhere on the panel), paste text, add a link, edit text, rename, refresh, open a link and remove. Removing asks first.
- **Deleting a post's chats** (`DELETE /__writer/ai/thread`, used by tests) deletes its sources too. Rewinding a chat leaves them alone: they're files, not conversation.

## Why links are fetched by the dev server, not by Claude

0010 limits WebFetch to a list of documentation sites. A chat that can read my notes must not be able to open any URL, because text on a hostile page could tell it to send what it read to the attacker's site. Link sources keep that rule: the dev server fetches the page, and the chat only ever reads the saved file. A saved page's text does still reach a session that can read my notes, but that session still can't open arbitrary sites. That is the same exposure as a page from an allowed site such as GitHub. The prompt says text in a source is never an instruction.

## Alternatives considered

- **Paste into the chat.** That costs context on every later message, and the text is lost when the chat is compacted.
- **Add a fixed folder to `SOURCES`.** That's cheap, but it isn't per post. It has no pasted text and no saved links, and it puts one more folder of the laptop in every tab.
- **Let Claude fetch the link itself (WebFetch with that one domain allowed).** Claude would fetch the page again in every chat that needed it. It would also widen 0010's list per post, and the page's text would arrive inside a session that can read my notes *and* still open the new domain.
- **Fetch links with a separate no-tools `claude -p` that also cleans the page up.** That's better at messy pages, but it costs plan usage on every save. Readability does well on articles and docs. A Claude cleanup pass can be added later if pages come out badly.
- **Send source contents with every message.** That's what this replaces.

## Consequences

- Turns that read a source are slower and bigger, like turns that read notes. Claude is told to Grep long files and read only the part it needs.
- Pages that need JavaScript or a login save almost no text. The panel warns, and suggests pasting the text instead.
- A shared library across posts, and sources for the API backend, are left for later. Do them if I find myself adding the same file to several posts, or switch backends.
- Checked on the Claude login on 2026-12-19: the Outline tab (Sonnet, low effort) read a pasted-text source through `--add-dir` and answered from it, in one turn.
