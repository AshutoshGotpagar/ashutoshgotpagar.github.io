# 0005. Launch on GitHub Pages at ashutoshgotpagar.github.io

- **Status:** Accepted on 2026-12-16. It replaces the hosting part of 0002.
- **Date:** 2026-12-16
- **Issue:** ASH-44

## Context

The domain is deferred (0003). The goal is to get a basic site live quickly, on whatever free address the host gives. Decision 0002 chose Cloudflare Pages, but that needs a new Cloudflare account and a manual step to connect the repo. GitHub is already set up and signed in (`gh`).

## Decision

Host on GitHub Pages from a public repo named `AshutoshGotpagar/ashutoshgotpagar.github.io`. A GitHub Actions workflow (the official `withastro/action`) builds and deploys on every push to `main`. The site lives at `https://ashutoshgotpagar.github.io`.

## Why

- No new accounts. Claude can do the whole setup with `gh`.
- A `<user>.github.io` repo serves from the root path, so Astro needs no `base` setting, and links stay the same when a custom domain is added later.
- Free, with HTTPS. A custom domain can be added later through a `CNAME` file and DNS.
- A public repo is fine for a personal site. giscus (0004) needs a public repo anyway.

## Alternatives considered

- **Cloudflare Pages (0002):** better long term, with per-branch preview URLs (system idea #2) and Cloudflare's analytics. It needs a Cloudflare account and a dashboard step first. Moving there later is easy, because the site is static `dist/`.
- **Netlify or Vercel:** also need a new account. No advantage here.

## Consequences

- No per-branch preview URLs. That is acceptable until system decision 0003's trigger for preview pull requests happens. At that point, move to Cloudflare Pages.
- Analytics in 0004 would need something other than Cloudflare Web Analytics, or wait for the move.
