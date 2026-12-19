# 0013. Agents in tabs, sharing a brief instead of a conversation

- **Status:** Accepted. Tab models checked on a real draft in 0026
- **Date:** 2026-12-17
- **Issue:** ASH-54

## Context

The Claude panel had one long conversation per post.

- **Every turn carried everything.** Interviewing, outlining, drafting and reviewing all happened in the same conversation, so a review re-read the whole interview.
- **One set of instructions and one model for every job.** A quick interview question ran on the same model and effort as a careful review.
- **No way to start over** without deleting the conversation.
- **Cards could only swap text inside one paragraph.** A card couldn't remove a bullet or turn bullets into a numbered list. Applying one that tried inserted its Markdown as raw text: that is how "How I use YouTube on Omarchy/Hyprland" got `- 1\.` and a conclusion stuck onto point 4.

## Decision

- **Cards change structure** (`src/writer/apply.ts`). A quote may span blocks. An empty replacement removes the passage, with no empty bullet left behind. A replacement made of whole blocks replaces whole blocks, so a list can become a numbered list followed by a paragraph. Applied cards can be undone, and several open edits can be applied at once. The YouTube case is a unit test.
- **One agent per job, each in its own tab** (`src/writer/agents.ts`). Each has its own conversation, instructions, tools, context, model and effort:

  | Tab | Model | Effort | Tools | Reads |
  |---|---|---|---|---|
  | Chat | Opus | medium | all, plus brief and profile | brief, profile, post, notes folders, web |
  | Interview | Sonnet | low | brief, profile | brief, profile, title |
  | Outline | Opus | medium | insert, comment, brief | brief, post |
  | Draft | Opus | medium | insert, suggest, brief | brief, profile, post, notes folders, web |
  | Review | Opus | high | suggest, comment, title | brief, post, notes folders, web |
  | Publish check | Sonnet | low | comment, title, suggest | brief, post |
  | Ctrl+J rewrite | Sonnet | low | none | the selection |

  These are starting points; `WRITER_MODEL_<TAB>` and `WRITER_EFFORT_<TAB>` in `.env` change them. A chip like **Interview me** switches to its tab and sends the same message the tab's own button would, so clicking and typing behave the same.
- **The brief is what tabs share, not conversations** (`src/writer/brief.ts`). Each post has `.writer/briefs/<slug>.md` with Facts, Angle, Decisions, Open questions, Sources and Rejected. A shared `.writer/profile.md` holds facts about Ashutosh and his setup for every post. Claude updates both through `update_brief` and `update_profile`, and each change appears in the chat as a "Noted in the brief" line. He can edit both in the panel. Dismissing a card adds it to Rejected, so it isn't suggested again (changed by decision 0014: only **Don't suggest again** does). Editing or retrying a message takes back what that part of the conversation noted. The brief, profile and post are sent again only when they change.
- **New chat archives** instead of deleting. Past chats can be viewed (read-only), reopened or deleted, which asks first.
- **Free checks before paid ones** (`src/writer/check.ts`). The quick check finds mechanical problems instantly (escaped list markers, empty items, double spaces, empty or broken links, heading jumps, placeholders, a missing description). It shows in Review and Publish check, and its findings go to Claude in `<quick_check>` so a review spends its tokens on substance.
- **Storage:** each tab's conversation is `.writer/ai/<slug>/<tab>.json`. A chat from before this change, `.writer/ai/<slug>.json`, becomes that post's Chat tab the first time it loads, unchanged.

## Consequences

- **Less re-reading.** A review starts from the brief and the post, not from the interview that produced them.
- **A tab only knows its own conversation and the brief.** Anything that matters across tabs has to reach the brief. Claude is told to note it there; Ashutosh can add it by hand.
- **Interview runs on Sonnet.** Checked on the Claude login on 2026-12-17: one turn took 3.6 s and called `update_brief` once. The other settings haven't been compared on a real draft yet; do that before treating them as final.
- **Opus and Sonnet count against the Claude plan differently.** Check the plan's limits if a tab's default changes.
- **Undo is exact only while the post hasn't changed around the edit.** Otherwise it finds the inserted text and puts the original back, and a removal can't be undone that way: Ctrl+Z in the post still can.
