# 0001. Build and host my own site, not a blogging platform

- **Status:** Accepted
- **Date:** 2026-12-16
- **Issue:** none

## Context

I want one place to show what I build and to share my thoughts. I'm a developer, so I can build the site myself, but I need to be able to post without friction.

## Decision

Build the site as my own code, on my own domain, with posts as Markdown files in the repo.

## Why

- I own the content and the URLs, so no platform can change the rules or put the site behind a paywall.
- The site is itself a portfolio piece and shows what I can do.
- Writing a post is just adding a file and pushing, which fits the git and Claude workflow.
- It costs only the domain, about $10–15 a year.

## Alternatives considered

- **Hashnode or dev.to:** quickest to start and comes with an audience, but I'd have less control, and the platform's look would replace mine. I can still cross-post there later, with a canonical link back to my site.
- **Medium or Substack:** partly paywalled, weak support for code, and little control.

## Consequences

I maintain the site myself. Keeping the stack simple (0002) makes that cheap. The main risk is spending time redesigning instead of writing, so: publish something ugly first.
