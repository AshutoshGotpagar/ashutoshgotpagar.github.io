---
title: "How I use YouTube on Omarchy (Hyprland)"
description: "How I keep separate YouTube feeds for web dev, fitness and travel
  on Omarchy, and switch between them instantly."
pubDate: '2026-12-19'
draft: false
---

My YouTube home page is a mess. A football highlight, then a video on a new CSS property, then the latest from my favorite stand-up comedian. All in one grid, all fighting for the same click.

I open YouTube with an intention and leave twenty minutes later, having done none of it. The feed isn't broken. It's doing what it's built to do. It just doesn't know which version of me showed up today.

So I split YouTube across four Google accounts: a scratchpad, plus one each for web dev, fitness and travel. This post is about how I made switching between them feel like nothing: one YouTube web app on Omarchy, a row of avatars in the header, and Hyprland doing the work underneath.

## Why I needed more than one account

A few curious searches and YouTube forgets what I actually watch. "Not interested" prunes the feed, but it can't give me a feed for one context, like only web dev.

So I use separate Google accounts. My original account already had every interest mixed in, so it became the scratchpad, for new searches and random rabbit holes. It's also my default account. The others have a job: web dev and software engineering, fitness and food, travel and music. In those I prune hard. Anything that doesn't belong gets a dislike, and the random stuff goes to the scratchpad.

## Switching between them

YouTube's own account menu can switch between them, but it takes a couple of clicks and a full page reload. Arc did this better. Each space had its own Google login, so every account stayed logged in, and the tab was exactly as I left it.

Arc isn't available on Linux, so I lost that when I moved to [Omarchy](https://omarchy.org). I planned to rebuild it in Zen, but ended up building on Omarchy's web apps instead.

Omarchy treats web apps as first-class and ships a YouTube web app, but out of the box that's one Chromium window with one login.

What I wanted: switching that's instant and keeps my place. Every account stays loaded, no reload, no animation.

## The idea

My first thought was a Chromium extension that switches accounts. But switching accounts inside the same tab means the old tab doesn't survive: switching back is a full page reload. So the only way was one Chromium window per account, each in its own Chromium profile, and Hyprland managing them. Omarchy's web app is just a Chromium window, so this fits.

The problem: that's N separate windows. I want it to feel like one app.

What I cared about:

1. Switching should be quick and easy.
2. I should see which accounts are available.
3. Each account's tab state should be kept.
4. It should feel like part of the YouTube app itself.

If it feels like Hyprland juggling several YouTube windows, the immersion is gone.

So the work is split: Hyprland makes the windows act like one, and a small extension puts the switcher in YouTube's own header.

My first try was to stack every account window in a Hyprland group and hide the group's tab bar. It didn't work: hidden group members get no frame callbacks, so Chromium never redrew them at a new size.

What worked instead: one visible window, the rest waiting on a hidden workspace at the same size. More on that below.

## What it looks like

![Clicking avatars in YouTube's header to switch between accounts, each with its own home feed](../../assets/blog/how-i-use-youtube-on-omarchy-hyprland/youtube-account-switcher-mxu0lbdy.gif)

- A row of avatars next to the YouTube logo, inside YouTube's own header. Click one to switch.
- The current account has a ring. Accounts not opened yet are faded.
- The video you leave is paused.
- `+` adds an account: it opens Google sign-in in a new Chromium profile, and the account joins the row by itself.
- It behaves like one app: one window to tile, and closing it closes every account. `Super + Shift + Y` focuses YouTube or opens it.

## How it works

Each account is its own Chromium profile, with its own YouTube web app window. The launcher always opens the main account, the scratchpad.

Hyprland does the switching. Only one account's window is visible, tiled like any other window. The others wait on a hidden workspace, already loaded and kept at exactly the same size. Switching swaps a waiting window into the visible spot. It's already loaded, so nothing reloads, and it's already the right size, so the page doesn't have to resize. Animations are off for the swap, so it's instant.

![The tiled workspace shows another app and the visible YouTube window for the main account. The hidden workspace special:youtube-accounts holds the other opened accounts, already loaded and the same size. An arrow between them marks the swap.](../../assets/blog/how-i-use-youtube-on-omarchy-hyprland/switching-diagram.svg)

A small Chromium extension draws the avatar row in YouTube's header and reads which account is signed in. When I click an avatar, it asks a small helper script to show that account, and the helper tells Hyprland to swap the windows.

The last piece is making every window behave the same, because that's what makes it feel like one app:

- **Extensions:** SponsorBlock, Unhook and uBlock Origin Lite are force-installed in every profile through a Chromium policy, so a new account has them from the start.
- **YouTube settings:** theme, language and Restricted Mode stay in sync across every account, live. Change one in any profile and the rest follow without a reload. If I switch any account to dark theme, every other account switches too.
- **Extension settings:** these are copied from the main account just before another account opens. The catch: changes only reach the other accounts after a Chromium restart.

The full config and code are in [the repo](https://github.com/AshutoshGotpagar/omarchy-extras), with the details I've left out here.

## What it costs

Every account is a full Chromium profile with its own window, so each one you open has its own cost. These are my numbers on an M1 Pro, with four accounts (the main one plus three extra) and SponsorBlock, Unhook and uBlock Origin Lite in every profile:

- **RAM:** about 230 MB for each extra account I've opened. With all three extra accounts open, that's about 700 MB on top of the main one.
- **CPU:** each waiting account uses about 4% of one core. That's YouTube's own page scripts still running, not the rendering: turning off `render_unfocused` for a waiting window didn't change it. With all three waiting, it's about 12% of one core, around 1.5% of the whole 8-core machine.
- **Disk:** each profile has its own cache and extension data. My main profile is 316 MB, and the three extra ones are 407 MB together.
- **First switch:** 2–3 s, while Chromium starts the profile and YouTube loads. After that, switching is instant.

Accounts load only the first time I switch to them. Nothing is preloaded, so an account I haven't opened costs nothing. An opened account's memory comes back when I close YouTube: that closes every account's window, and Chromium unloads each account within a few seconds, even if it keeps running for my other web apps.

## Try it yourself

**What you'll need:** Omarchy 4.5 or later, for Hyprland's Lua config (I run it on an M1 Pro with Asahi Linux), and Chromium, which Omarchy's web apps already use.

Everything is in [omarchy-extras](https://github.com/AshutoshGotpagar/omarchy-extras):

```bash
git clone https://github.com/AshutoshGotpagar/omarchy-extras
cd omarchy-extras
./install.sh
```

The installer adds the switcher to your `hyprland.lua`, after backing it up once. Then reload Hyprland and quit Chromium fully before opening YouTube again.

The repo doesn't install the Chromium policy that force-installs extensions in every profile. `youtube-accounts/chromium-policy.md` explains how to set up your own.

## Was it worth it

Yes. It works the way I pictured it. Switching is instant, so there's no friction, and because the avatars sit in YouTube's own header, it doesn't feel bolted on.

When I open the web dev account now, the feed is web dev. The scratchpad still gets the random stuff, but I know that's where it lives.

The feed doesn't have to guess which version of me showed up anymore. I tell it by picking the avatar.
