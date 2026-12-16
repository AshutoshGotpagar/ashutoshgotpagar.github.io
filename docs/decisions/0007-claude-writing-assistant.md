# 0007. Claude as an editor in the /write page, not a ghostwriter

- **Status:** Accepted. "How it runs" superseded by 0008: Claude Code login by default, the API as an option
- **Date:** 2026-12-16
- **Issue:** ASH-48

## Context

I wanted an AI assistant (Claude for now) in the writing page (0006). The posts are supposed to be mine: my experiences, my opinions, my voice. The usual failure of AI writing tools is that they quietly turn a post into generic AI prose, which readers notice and which defeats the point of a personal blog.

Where AI actually helps a developer who finds writing tedious:

1. **Blank page:** getting from a vague idea to something to write. Being interviewed about what I did works better than being handed a draft, because the material stays mine.
2. **Structure:** an outline from notes or answers.
3. **Revising:** tightening, simplifying and fixing grammar in a passage I already wrote.
4. **Reviewing:** an editor's read of the whole draft: what's unclear, missing, wrong or too long.
5. **Finishing:** titles, the one-line description, and a pre-publish check.

## Decision

Claude works as an **editor and thinking partner**. It proposes; I decide. Nothing in the post changes until I accept it.

Two surfaces, one per kind of job:

- **Inline, for a passage:** select text, then **Ask Claude** in the toolbar or **Ctrl+J**. Pick a preset or type an instruction. The rewrite streams into the post as a **word-level diff** with Accept, Reject and Retry. This uses Crepe's built-in AI feature, with our own provider.
  - Presets: Improve (keep my voice), Tighten, Simplify, Make it concrete, Fix grammar, Continue writing.
  - Generic "change tone" presets are left out on purpose.
- **Panel, for the whole post:** a **✦ Claude** tab next to Preview. It holds a conversation per post, and Claude always sees the current draft.
  - One-click jobs: Interview me, Outline, Review draft, Title & description, Ready to publish?
  - Claude proposes changes through tools, and each proposal shows as a card:
    - *suggested edit*: before and after, with Apply.
    - *note*: a margin comment for me to act on.
    - *text to insert*: with Insert.
    - *title or description options*: click one to use it.
  - Claude is told which cards I applied or dismissed.

**Voice:** every request includes `docs/voice.md`, which is mine to edit, and my three most recent published posts. The prompt forbids inventing facts and experiences: Claude asks, or leaves a `[TODO: …]` placeholder instead.

**Left out:** autocomplete and ghost text that writes as I type. It is the easiest way to lose my voice, and it's distracting.

### How it runs

- **Where:**
  - The Anthropic TypeScript SDK runs in the dev server (`src/writer/ai.ts`). Credentials never reach the browser.
  - Like the rest of the writer, it exists only in `bun run dev`.
- **Model and settings:**
  - Model: `claude-opus-5-5` with server-side refusal fallbacks (`fallbacks: "default"`).
  - Effort is `low` for inline rewrites (speed) and `medium` for the panel.
- **Caching:**
  - The system prompt and voice context are cached.
  - The conversation is append-only and uses automatic caching.
  - The post is sent again only when it has changed.
- **Storage:** conversations are kept in `.writer/ai/<slug>.json`, which git ignores.
- **Credentials:** `ant auth login` (a Claude Console account; API usage is billed there, separately from a claude.ai plan), or `ANTHROPIC_API_KEY` in `.env`.
- **The diff patch:** Milkdown's diff marks changes character by character, which made a rewritten sentence unreadable. A small patch (`patches/@milkdown%2Fprose@7.25.0.patch`) groups the changes into whole words with `prosemirror-changeset`'s `simplifyChanges`.
  - The patch is tied to that version. When Crepe is upgraded, check whether upstream has a word-level option, then re-create the patch or drop it.

## Why

- Inline diffs keep my eyes on the text and make every change reviewable. Cards do the same for whole-post feedback, without pasting rewritten paragraphs into a chat.
- The API runs from the dev server, so it fits the writer, needs no extra service, and keeps the key off the page.

## Alternatives considered

- **Chat only:** loses the in-place diff, and I'd have to copy text back and forth.
- **Using my Claude Code subscription through `claude -p`:** no separate bill, but slower to start, and harder to stream, structure and cache. It also isn't what the Claude Code CLI is meant for.
- **Crepe's bundled browser provider:** it would put an API key in the page.

## Revisit when

- I want suggestions to learn from what I accept and reject over time.
- I want to write away from the laptop.
