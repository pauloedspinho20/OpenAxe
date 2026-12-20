---
title: Presets & scenes
description: Save your rig as presets, arrange them in scenes of eight slots, and switch between them live.
---

A **preset** is your whole rig: blocks, cables and every setting. A **scene** is a set of eight preset slots you switch between, for one song or one set. There are 64 scenes.

![The scene bar with eight preset slots](../../assets/screenshots/workflow-presets.webp)

## Switch

![The scene bar with eight preset slots, scene selector, and SAVE/PRESETS controls](../../assets/screenshots/rig-scene-bar.webp)

<video src="/media/scenes-switch.webm" autoplay muted loop controls playsinline style="width: 100%; border-radius: 8px;"></video>

- Click a slot, **1** to **8**, on the scene bar, or press the keys <kbd>1</kbd> to <kbd>8</kbd>.
- **SCENES** opens the list of scenes, where you can name them and **Jump** to one.
- From a footswitch: [map slots and scenes with MIDI](/docs/control/midi#map-a-footswitch-to-a-preset-or-scene), or switch with a [hand gesture](/docs/control/camera#gestures).

Switching crossfades between the two rigs, and the old rig's delay and reverb tails keep ringing for up to half a second under the new one.

Selecting an empty slot clears the grid.

## Save

**SAVE** lights up when the rig differs from the loaded preset. Press it to update the preset, or, on an empty slot, to save the rig as a new preset in that slot.

If you switch with unsaved changes, OpenAxe asks first: **CANCEL**, **DISCARD** or **SAVE & SWITCH**. Turn this off in **Settings → General → Warn about unsaved changes**. Switching with the number keys doesn't ask.

Each slot's menu has **PICK** (choose a saved preset for it), **Rename** and **Clear**.

## The presets library

**PRESETS** opens all your presets: a bank of 512 slots. Here you can:

- **Save Current** the rig as a new preset.
- **Load**, **Save** (replace with the current rig), **Rename**, **Delete** and ★ favourite a preset.
- **Export** a preset as a `.json` file, and **Import** one.

Loading a preset also puts it in the scene slot you're on. Presets that aren't in the bank are listed under **Unplaced**; **Place** puts one in the first free bank slot.

## What a preset includes

A preset stores which model or IR each block uses, not the files themselves. On another computer, OpenAxe warns when a preset's models aren't downloaded there; load them again from the [catalog](/docs/amps-and-cabs/tone3000) or your files. The [backup](/docs/your-data#back-up-and-restore) carries everything.

## Starting points

On first launch, **GET STARTED** offers a starter rig of TONE3000 captures, an empty rig, or importing a backup. The first scene, **Default**, also comes with eight effects-only starters (Clean, Crunch, Lead, Chorus, Ambient, Slapback, Hall and Bypass) that work offline.

## Set lists

To play songs in order with a tone per song, use [set lists](/docs/practice/player#set-lists) in PLAYER and TABS, with [ToneLink](/docs/practice/player#tonelink) switching the scene.

## Playing live

Before a gig:

- **Download your captures ahead of time.** A preset stores which `.nam` or IR it uses, not the file itself — make sure every capture in your set is in your local library (and test offline).
- **Map your footswitch once.** [MIDI mappings](/docs/control/midi) belong to the app, not to individual presets, so your switches do the same job across every song and travel in your [backup](/docs/your-data#back-up-and-restore).
- **Tune silently.** Opening the full-size [tuner](/docs/control/tuner) mutes the output until you close it.
- **Keep latency low.** On the desktop app, pick the smallest buffer in [Audio setup](/docs/audio-setup#latency) that runs without crackles.
