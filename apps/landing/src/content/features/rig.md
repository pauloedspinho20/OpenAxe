---
name: Rig
title: A modular guitar rig on a 4×10 grid
description: Place amps, cabs, effects, a synth and a looper anywhere on the grid, cable them in series or in parallel, and hear every change live.
view: rig
order: 1
screenshot: ../../assets/screenshots/workflow-grid.webp
screenshotAlt: The RIG view with blocks cabled across the grid, including a parallel path into the mixer
highlights:
  - title: Cable it your way
    text: Drop blocks on a 4×10 grid between fixed IN and OUT rails. One output can feed several cables, so parallel paths need no extra block.
  - title: Mix parallel paths
    text: The Mixer takes four inputs, each with level, pan, phase invert, mute and solo.
  - title: Sends and returns
    text: A Send reaches every Return on its bus without a cable. Point one at your interface's channels for a hardware effects loop, with a latency ping and dry alignment.
  - title: Loop it live
    text: Record a loop, stack layers on it and run it from your footswitches, free or in time with the song. Save the good ones.
  - title: Look inside a block, undo anything
    text: Each block's details show meters, bypass, and a live curve and spectrum view. Every edit to the grid has fifty steps of undo and redo.
  - title: Any channel, any interface
    text: Route inputs and outputs as left, right, stereo, summed, or any of up to 16 channels or channel pairs.
related: [amps-and-cabs, effects, control]
docs:
  - { label: Looper, href: /docs/looper }
  - { label: Your first sound, href: /docs/getting-started/first-sound }
  - { label: Audio setup, href: /docs/audio-setup }
---

The first block you place is wired from IN to OUT for you. Drop a block onto an
existing cable and it splices itself into the chain.

No guitar plugged in yet? Built-in DI loops of guitar and bass play through
the rig, so you can build a tone before you pick up the instrument.

Hardware send and return channels work in the web and desktop apps. In the
plugin, your DAW owns the audio routing.
