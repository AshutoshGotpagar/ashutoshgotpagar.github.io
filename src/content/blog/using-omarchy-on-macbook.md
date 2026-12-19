---
title: "A month of Omarchy on my M1 MacBook Pro"
description: "My laptop, my rules: a month of Omarchy on Apple Silicon, from the
  install to what I still miss."
pubDate: '2026-12-19'
draft: false
---

A while ago I started building a dynamic island app for macOS. I wanted my own UI on my own laptop, with quick access to the custom tools I use in my workflow. Somewhere in the middle of that project I realised the laptop was mine, but the rules were Apple's.

A month ago I installed [Omarchy](https://omarchy.org), Arch Linux with Hyprland already set up, on my MacBook Pro (14-inch, M1 Pro, 16 GB). I haven't booted into macOS since.

## Why I left macOS

Building that app is what pushed me, but it wasn't the only reason.

**Running my own code was a chore.** Even a local-only app had to go through the full process: build it, install it, then grant it permissions in Settings, for several different cases. Unless the app was properly signed, macOS often asked again after every new build. I had no plans to publish it. I just wanted to run my own code on my own machine.

**The useful APIs were off limits.** Simple things, like showing what's playing in another app and how far along it is, are only possible through Apple's private APIs. They have no documentation, can change at any time, and since macOS 15.4 Apple blocks other apps from using the one for media.

**I never warmed up to macOS.** Not even after 6 years. The good apps are expensive and free alternatives are limited. The UX also felt disjointed to me. Before the Mac I used Windows all my life, and there every action had both a keyboard way and a mouse way. On macOS some things are mouse-only and others are keyboard-only.

**I wanted tiling.** I was getting into keyboard-driven workflows, with Hyprland as the inspiration. For about 4 months I tried to get close to it on macOS with AeroSpace and SketchyBar. I could get by, but it never felt smooth.

Going back to Windows wasn't an option either, with ads in the Start menu and Copilot pushed everywhere.

## Why Omarchy

I wanted to switch earlier, but on Apple Silicon the only real option was [Asahi Linux](https://asahilinux.org), and the cost of switching felt too high. Its main distro, Fedora Asahi Remix, comes with KDE Plasma, so getting to Hyprland meant building the whole setup myself: config, bar, launcher, lock screen, keybindings.

Then in November 2026 [Omarchy 4.5](https://omarchy.org/news/2026/11/omarchy-4-5) added Apple Silicon support, built on Asahi's work. Omarchy ships all of that, already set up. For now it supports M1, M2 and M3 Macs. M4 and newer aren't there yet.

It had everything I wanted: a proper installer, a good look, fast bug fixes, AI built in, a plugin system and theming.

## Installing it

I tried Omarchy first with [Try Omarchy](https://tryomarchy.com), a free app that runs it in a VM on Apple Silicon. If you're curious, that's a good way to play with it before committing.

I kept macOS as a dual boot. I haven't needed it, but it's nice to have a way back if something doesn't work on Linux.

It didn't go smoothly at first. The installer couldn't shrink the macOS partition. According to the [Asahi FAQ](https://asahilinux.org/docs/project/faq/), this usually means the APFS file system was already damaged, not that the installer broke it. The fix was to boot macOS in safe mode and run First Aid on Macintosh HD in Disk Utility. Running First Aid successfully took me two tries.

After that it was easy. The installer partitioned the drive and the rest ran by itself.

[Omarchy's site](https://omarchy.org) says an install takes "less than two minutes" on most computers, but that's the PC installer. On my MacBook it took more than 30 minutes and a couple of reboots. Still, a proper installer is much better than partitioning drives by hand.

## Keeping my macOS muscle memory

I spent my first few days adjusting the UX. After 6 years of macOS my hands knew the Cmd key and four-finger swipes between desktops. My OS had changed, but I was still on a MacBook keyboard, plus an external keyboard with a Cmd key. I had no intention of relearning everything.

I tried moving some shortcuts to Cmd and leaving others on Ctrl. I never found a balance. In the end I moved Super to Caps Lock, so the window manager lives there and Cmd can behave like it does on macOS.

Some things I liked straight away. The preconfigured shortcuts for the terminal, browser, YouTube and scratchpad. And how fast apps open and close. On macOS I had a habit of quitting apps completely with `Cmd + Q`. Probably not how you're meant to use a Mac, and it meant waiting every time I opened them again. On Omarchy that wait is gone.

## Customising by asking

On macOS, changing how the system behaved meant fighting it: permission prompts, private APIs, or a paid app that might do it for me. On Omarchy almost everything is a plain text file. Hyprland's config is Lua, a keybinding or a gesture is a few lines, and Omarchy's own tools are scripts I can open and read.

That also means I don't have to learn all of it before I can change it. Omarchy asks you to set up an AI agent on first boot, and that agent can read and edit those files. So most of my changes came from asking. I press `` Super + ` ``, which opens a terminal, and ask for what I want in plain words:

> I want 4 finger swipe to change my workspace like macOS

![Claude Code in the drop-down terminal. I ask "I want 4 finger swipe to change my workspace like macOS". It loads its Omarchy skill, reads in its memory that 3- and 4-finger swipes were set up in November, sees that input.lua now only has the 3-finger one, and goes looking for when the 4-finger line went missing.](../../assets/blog/using-omarchy-on-macbook/asking-for-four-finger-swipe.png)

A minute later, four fingers moved me between workspaces again.

Many of the things I "fixed" were not bugs. They were preferences. On macOS I could not change them. Here I just asked. Nothing has broken so far.

It works for real problems too. Earbuds were one. In-ear detection was random: sometimes taking an earbud out paused the music, sometimes putting it back in started playing something else. So I described the problem to the AI, the same way. It found the cause: Omarchy maps the Pause key to the play/pause toggle, so when a second Pause arrived, it started playback again. The fix was to rebind Pause so it only pauses. Now taking an earbud out pauses whatever is playing, and putting it back resumes it.

## What I miss

**Battery drain in sleep.** This is the biggest issue. With the lid closed, the battery drains almost completely in 24 hours, and the laptop stays a bit warm. It's a [known problem](https://github.com/omacom/linux-aurora/issues/290) with Linux on Apple Silicon: on the same model, someone measured about 2 W of drain with the lid closed. I haven't travelled with it yet. When I do, I'll probably boot into macOS and put it to sleep there.

**Touch ID.** There's no driver, so the sensor sits on the keyboard doing nothing. I miss using it for passkeys. For the lock screen I use face unlock with the camera instead. It works, but it's less secure: a photo shouldn't get past it, but a video might.

**Brightness keys for my external monitor.** On macOS I used BetterDisplay for this and got used to it. Linux on Apple Silicon can't change an external monitor's brightness yet, so I use the monitor's buttons. I miss it, but it was only a nice-to-have.

**Arc.** I really like that Arc gives you multiple spaces with different profiles in one browser. Arc is not available on Linux. Zen is the closest alternative I could find. Its UX is not as good, but it works for now.

There are a few things I cannot judge yet. MacBook trackpads are really good, but I mostly use a mouse and keyboard, so I haven't missed anything there. Gaming isn't a priority for me. Steam runs, and I got Metro Exodus working. But on Apple Silicon, x86 games run through emulation, and it needed a few fixes first.

## Should you switch?

If your work depends on apps Linux doesn't have, like Photoshop, stay on macOS, or dual boot if you want to try Omarchy.

The battery drain in sleep is real and annoying. Plan for it.

Plan for some upkeep too. Omarchy updates often. Any plugin I add or config I change can break with an update, and fixing it is on me.

But if you want your OS to fit you, Omarchy is the most customisation I've found on Apple Silicon. Custom themes, open source plugins, and the freedom to change most of the system, if not 100% of it. The quick access I wanted from that dynamic island app ended up in the bar: plugins put my earbuds and my monitor layout right there. After 6 years of Apple's rules, that's what I wanted: my laptop, my rules.

![The earbuds widget in Omarchy's bar with its panel open: CMF Buds Pro 2, both earbuds at 100% and the case at 60%, noise control set to High, and switches for low latency and wear detection.](../../assets/blog/using-omarchy-on-macbook/earbuds-panel.png)

One thing I've built with that freedom: [a YouTube account switcher that lives in YouTube's own header](/blog/how-i-use-youtube-on-omarchy-hyprland/).
