# 0026. Chat, Outline, Draft and Review stay on Opus after a test on a real draft

- **Status:** Accepted
- **Date:** 2026-12-20
- **Issue:** ASH-55

## Context

Decision 0013 gave each writer tab a model and effort as a starting point. Opus counts against the Claude plan more than Sonnet does. Four tabs run on Opus: Chat, Outline, Draft (medium effort) and Review (high). The question was whether Sonnet at the same effort would be as good on any of them. To save the plan, Interview, Publish check and Ctrl+J weren't tested; they already run on Sonnet at low effort.

Each of the four tabs ran once on Opus and once on Sonnet, on the same input: the first draft of "A month of Omarchy on my M1 MacBook Pro", taken from the assistant's first session on it. The brief was empty and the published post was left out of the voice samples, as it was when that draft was written. Chat and Draft got his own first messages on that post. Outline and Review got their starter messages.

| Tab | Opus | Sonnet | Better |
|---|---|---|---|
| Chat: check the name and link of the Try Omarchy app | 19 s. Right name and link, plus where else it's listed and what it needs | 15 s. Right name and link, nothing more | About even |
| Outline | 25 s. Three real changes, one alternative order, and an outline card as its rules ask | 22 s. No card, and its fourth change contradicts the outline it gives | Opus |
| Draft: rewrite "Customising by asking" with a build-up | 26 s. Used his setup notes for two more examples, caught "Nothing has broken" contradicting the post, and kept his prompt as a quote | 20 s. Invented a claim ("buying an app"), filler examples, and a broken inline code span | Opus |
| Review | 216 s, 12 cards. Drafted the earbuds TODO and the Caps Lock config from his notes, and checked claims against the web with links | 58 s, 8 cards. Mostly comments instead of drafts, and flagged a quote from omarchy.org as unverified when it's there | Opus |

## Decision

Keep the defaults from decision 0013: Chat, Outline and Draft on Opus at medium effort, and Review on Opus at high effort.

## Why

- Sonnet was worse on Outline, Draft and Review in ways he would have to fix by hand: an invented fact, a missing card, a true claim flagged as wrong.
- On Chat, Sonnet answered the lookup as well as Opus did. But Chat also takes rewrites, and the Draft test shows Sonnet is weaker at writing in his voice.
- Review on Sonnet is almost four times faster. Review runs once or twice per post, so the extra wait buys a lot more checked detail.

## Alternatives considered

- **Chat on Sonnet:** as good for quick questions, but not for rewrites, and the tab can't tell them apart. `WRITER_MODEL_CHAT=sonnet` in `.env` switches it if the plan runs short.
- **Lower effort on Opus** (Review at medium, for example): not tested, to save the plan. That's the next thing to try if Review's cost matters.

## Consequences

- The defaults in `src/writer/agents.ts` don't change (only its header comment points here), and the plan use stays where it was.
- This is one run per setting on one post. A clear miss on a later draft is a reason to test again, not to switch on a hunch.
- The full outputs are in `~/.cache/my-site/ash55-comparison.md` on his laptop. They aren't in the repo, because they quote a version of the post that was never published.
