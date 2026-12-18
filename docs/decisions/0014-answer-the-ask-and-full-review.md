# 0014: Answer the way he asked; a full review from every angle; Dismiss means "not now"

- **Status:** Accepted
- **Date:** 2026-12-18
- **Issue:** ASH-60

## Context

Three problems showed up while Ashutosh used the panel on his YouTube post:

- He asked Chat for feedback on the post's structure and got four cards with the feedback. He wanted the feedback only.
- He dismissed those cards, and dismissing put each one under Rejected in the brief. No tab would then suggest any of them again, even when he later wanted them.
- The Review tab looked mostly at wording. He wants a review from every angle a reader meets: the story, the information, the structure, the tone, how easy it is to follow and act on, and how it looks on the page, including where a GIF, a diagram or an interactive demo would help.

A real run also showed Claude writing its whole answer, calling `update_brief`, and then writing the same answer again, so the reply appeared twice.

## Decision

- **Answer the way he asked** (shared rule for every tab with cards, in `chatRules`). A question or a request for feedback gets an answer in the chat and no cards, ending with an offer to turn points into suggestions. Cards come when he asks for changes or takes up the offer, or when making them is the tab's job (Review, Publish check, Outline, Draft).
- **Dismiss means "not now".** A dismissed card is reported to that conversation as set aside, not ruled out. A dismissed card offers a quiet **Don't suggest again** link. Only that link adds the card to Rejected in the brief, which every tab respects. Items can be removed from Rejected by editing the brief.
- **Review covers six angles:** story, information, structure, tone, reader experience, and visuals and the page. It answers as a written review: a verdict, a short section per angle that says plainly when one is fine, then "Do first" with the top three changes. After that come at most about eight cards, including comments on the exact spot where a visual goes and what it should show. Review can now also insert text, for example a missing "Try it yourself" section with `[TODO: …]` where only he knows.
- **A page profile instead of a screenshot.** Review and Publish check get a `<page_profile>` worked out from the Markdown (`pageProfile` in `check.ts`, free and instant). It lists words and reading time, each section's words, images, code blocks and lists, the longest stretch of plain paragraphs, paragraphs over 110 words, visuals still marked TODO, and images without alt text.
- **What the site can show** is in every card tab's rules (`SITE_CAN`): images, screenshots and GIFs, code, tables, and interactive components in `.mdx` posts. That way suggestions are ones he can act on. Video files aren't supported.
- **No repeated answers.** `update_brief` and `update_profile` tell Claude that he has already seen its text, and to record notes before replying. On the server, text that starts a new paragraph after a tool call is held back while it repeats the previous paragraph, dropped if it is a full repeat, and kept from the point where it says something new.

## Alternatives considered

- **A screenshot of the rendered post for Review.** This would show the real look, including images. It needs a headless browser for each review, which is about 300 MB and competes with the one-test-browser rule, and image tokens for every screen of a long post. The page profile covers what the post controls, such as walls of text, missing visuals and section balance, at no cost. A screenshot can be added later if the profile misses things that matter.
- **Separate Dismiss and Reject buttons on every card.** That adds a fourth button to every card, for a choice that is rarely needed. A link that appears only after dismissing keeps cards as they were.
- **Only a prompt rule against repeating.** Claude doesn't follow such rules every time. The server guard makes the result certain.

## Consequences

- Chat answers feedback questions in prose. To get cards, say so ("suggest edits") or accept its offer.
- Reviews are longer, and take about a minute and a half on Opus at high effort. They are also more useful: the trial run on his YouTube post caught the missing ending, the empty "Try it yourself", the lack of code, and a claim that his notes contradict.
- Old Rejected entries from before this change stay in each post's brief until he removes them.
