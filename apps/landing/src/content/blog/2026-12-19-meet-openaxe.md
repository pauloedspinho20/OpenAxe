---
title: Meet OpenAxe
description: A free, open-source guitar and bass rig that runs Neural Amp Modeler captures in your browser, on your desktop and in your DAW. Here's what it does.
date: 2026-12-19
tags: [announcement, rig]
cover: ../../assets/screenshots/hero-rig.webp
coverAlt: The OpenAxe rig, with amp, cab and effect blocks wired across the grid
---

OpenAxe is a guitar and bass rig you can open in a browser tab. It plays [Neural Amp Modeler](https://github.com/sdatkinson/NeuralAmpModelerCore) captures of real amps and pedals, loads cabinet impulse responses, and adds effects, on a grid you wire yourself. It's free and open source under the GPLv3. There are no accounts, no subscriptions and no telemetry.

## One engine, three ways to play

The same C++ audio engine runs everywhere OpenAxe does:

- **In the browser**, as WebAssembly. Open [the app](https://openaxe.pages.dev) and play. Built-in guitar loops let you try it before you plug anything in.
- **As a desktop app** for macOS, Windows and Linux, talking to your audio interface directly.
- **As a plugin** (VST3, CLAP and AU) inside your DAW. The plugin is in beta.

Because it's one engine, a rig sounds the same in all three. The desktop app and the plugin even share one data folder, so a preset you save in one shows up in the other.

## Build a rig on a grid

The RIG view is a grid. Drop in amps, cabs and effects, and cable them left to right: in series, or split into parallel paths that mix back together. The built-in effects run from compressor and noise gate to delays, reverbs and a rotary speaker. Save the result as a preset, put presets into scenes, and switch them from a MIDI footswitch.

Captures can be your own `.nam` files, or ones you browse from the TONE3000 community library inside the app.

## More than a rig

The rig is one of OpenAxe's views. The others are about playing:

- **THEORY** teaches scales, chords, progressions and ear training.
- **TABS** opens Guitar Pro, MusicXML, MIDI and AlphaTex files and plays them through your rig.
- **PLAYER** plays backing tracks at any speed or pitch, with A-B loops and set lists.
- **VISUALS** turns your playing into audio-reactive scenes you can record.
- **CAPTURE** trains a capture of your own gear. That one gets [its own post](/blog/train-your-own-nam-capture).

## Your data stays yours

Everything stays on your device. The web app keeps your rigs and captures in the browser's own storage; the desktop app and the plugin keep them in a local folder. There's no backend and nothing to sign up for. Apart from checking for new versions, the one outside service OpenAxe talks to is TONE3000, and only when you sign in to browse it.

## Get started

[Open the app](https://openaxe.pages.dev) to play now, or [download](/download) the desktop app or plugin. The [user guide](/docs/getting-started) takes you from nothing to your first sound. If something breaks, [tell us on GitHub](https://github.com/pauloedspinho20/OpenAxe/issues): OpenAxe is built in the open, and the [developer guide](/docs/dev) shows how to help.
