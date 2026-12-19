# 0009. Let the writing assistant read my setup notes

- **Status:** Accepted. Amended by 0010: web search, and pages from listed sites. Amended by 0017: each post's own sources folder
- **Date:** 2026-12-16
- **Issue:** ASH-48
- **Amends:** 0008, which gave the panel no access to anything beyond the post

## Context

Many posts will be about things I've built or configured, starting with my Omarchy setup. The panel is more useful when it can check what I actually did, so it can suggest real details instead of `[TODO]` placeholders.

## Decision

Panel chats can **read** a fixed list of folders, `SOURCES` in `src/writer/claude-code.ts`:

| Folder | What's there |
|---|---|
| `~/Work/omarchy-setup` | README of every change and why, plus copies of the configs |
| `~/.config/hypr`, `~/.config/omarchy` | Live Hyprland and Omarchy config |
| Claude Code's memory folder for `~/Work` | Notes about my setup, plans and decisions |

- **Read-only.** Only the Read, Grep and Glob tools are available. There's no shell and no file editing.
- **Other paths are refused, never asked about.** `--permission-mode dontAsk` handles this. Tested: a request to read `~/.bashrc` was blocked.
- **Some files are never read, even in those folders:** `.env` files, keys, certificates, `.git`, and anything with "secret", "token" or "credentials" in its name.
- **The panel shows each file Claude read or searched**, and marks blocked attempts with "(blocked)".
- **Unchanged from 0008:**
  - No hooks, plugins, other MCP servers or CLAUDE.md.
  - Inline rewrites (Ctrl+J) still have no tools, so they stay fast.
- **Privacy in posts.** The prompt tells Claude the blog is public. It must never suggest private details (emails, keys, account names, hostnames, full home paths), and it should point them out if they're in a draft.

## Trade-offs

- Turns that read files are slower. In testing, a turn that read four files took about 24 seconds, partly because of a tool-name problem that has since been fixed. A turn with one search took about 9 seconds.
- File contents go to Claude with the request, just as they do in a normal Claude Code session.
- Each folder added to `SOURCES` means more of my laptop the panel can read. Add folders deliberately.
