# 0002. Astro with bun, hosted on Cloudflare Pages

- **Status:** Accepted. The hosting part is superseded by 0005 (GitHub Pages for launch).
- **Date:** 2026-12-16
- **Issue:** ASH-41, ASH-44

## Context

The site is mostly content (posts and project pages), plus a few interactive demos inside posts. It should be fast, free to host, and deploy when I push.

## Decision

- **Framework:** Astro, starting from its official blog template, with content collections for posts and projects.
- **Package manager:** bun.
- **Hosting:** Cloudflare Pages, which builds on every push to `main`.

## Why

- Astro is made for content sites. It ships no JavaScript by default, but any page can include interactive pieces written in React, Svelte or plain JavaScript. That suits interactive explainer posts (see `inspiration.md`).
- The blog template already includes RSS, a sitemap and code highlighting.
- bun is already installed through mise, and npm isn't.
- Cloudflare Pages is free with unlimited bandwidth. If the domain comes from Cloudflare Registrar, DNS needs no separate setup.

## Alternatives considered

- **Next.js:** more than a content site needs, and it pulls in more client-side JavaScript and complexity.
- **Hugo:** very fast, but uses Go templates, and interactive components are awkward.
- **Vercel or Netlify:** both are fine, but Cloudflare has more generous free limits and pairs with its registrar.

## Consequences

Interactive demos are written as Astro "islands", components that load their own JavaScript. If the site ever needs server features (auth, a database), Astro can add them through an adapter, or the site can be reconsidered then.
