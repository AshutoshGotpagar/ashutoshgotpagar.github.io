# 0004. giscus for comments, Cloudflare Web Analytics

- **Status:** Proposed
- **Date:** 2026-12-16
- **Issue:** ASH-46

## Context

I'd like readers to be able to reply to posts, and I'd like to know roughly what gets read. I don't want to run a database, pay for a service, or show a cookie banner.

## Decision

Use **giscus** for comments, which stores them in GitHub Discussions on the site's repo, and **Cloudflare Web Analytics** for page views.

## Why

- Both are free and need no backend.
- giscus suits a developer audience, since readers sign in with GitHub, and I can moderate comments in GitHub.
- Cloudflare Web Analytics sets no cookies and needs no banner. It's already part of the hosting from 0002.

## Alternatives considered

- **Disqus:** adds tracking and ads, and is heavy.
- **Plausible or Umami:** good, but Plausible costs money and Umami needs hosting. Reconsider them if Cloudflare's numbers aren't enough.
- **Google Analytics:** needs a cookie banner and is more than this site needs.

## Consequences

Commenting requires a GitHub account, which is fine for this audience. This decision moves to Accepted when ASH-46 ships.
