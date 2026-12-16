# 0008. Run the writing assistant on my Claude Code login

- **Status:** Accepted. Amended by 0009: panel chats can read my setup notes
- **Date:** 2026-12-16
- **Issue:** ASH-48
- **Supersedes:** the "How it runs" part of 0007 (the Claude API by default)

## Context

0007 ran the assistant on the Claude API. That bills each call to a Claude Console account, separately from my Claude subscription. I'd rather use the Claude login I already have.

## Decision

By default the dev server runs **Claude Code in headless mode** (`claude -p`) with my Claude login, so usage counts against my Claude plan (`src/writer/claude-code.ts`):

- **Inline rewrites:** a one-off run with no tools and effort `low`. It takes about 2–3 seconds.
- **Panel:** a Claude Code session per post, resumed with `--resume <session id>`, with effort `medium`. The id is stored in `.writer/ai/<slug>.json`.
  - The four card tools come from a tiny MCP server, `src/writer/cards-mcp.mjs`, which only acknowledges each call.
  - The dev server reads the tool calls from Claude Code's `stream-json` output and turns them into cards.
- **Model:** the `opus` alias, so it follows my plan's latest Opus.
- **Isolation from my normal Claude Code setup:**
  - no built-in tools (`--tools ""`)
  - no user or project settings, so none of my hooks or plugins (`--setting-sources ""`)
  - only the writer's MCP server (`--strict-mcp-config`)
  - no skills or slash commands
  - a working folder outside any repo (`~/.cache/my-site-writer`), so no CLAUDE.md is loaded
  - The writer's sessions are stored apart from my coding sessions, under `~/.claude/projects/-home-ashutoshgotpagar--cache-my-site-writer`.
- **Keeping the API option:** `WRITER_AI_BACKEND=api` in `.env` switches back to the Claude API backend from 0007 (`src/writer/api-backend.ts`).
- **Shared code:** prompts, tools, voice context and the panel's conversation live in `src/writer/ai.ts` and are shared by both backends.

## Why

- No separate bill or account: the panel says "Uses your Claude plan".
- Measured: an inline rewrite takes about 2 seconds, a full review with seven cards about 12 seconds, and a resumed follow-up about 2.5 seconds. That's fast enough.

## Trade-offs

- **Plan limits:** usage counts toward my Claude plan's usage limits. If I hit them, the assistant stops until the limit resets. If extra usage is turned on for my account, usage past the limit may be billed.
- **Login expiry:** when the Claude Code login expires, the panel asks me to run `claude auth login`.
- **Less control:** compared with the API, there's less control over caching and server-side refusal fallbacks.
- **CLI changes:** it depends on Claude Code CLI flags (`-p`, `--output-format stream-json`, `--include-partial-messages`, `--resume`, `--setting-sources`, `--strict-mcp-config`). Re-test after big Claude Code updates.
