---
title: The rig
description: How the RIG view is laid out, and how a sound is built from blocks on the grid.
---

RIG is where your sound lives. Your guitar comes in on the left, runs through the blocks you place on the grid, and leaves on the right.

![The RIG view: preset and scene bar, input rail, signal grid, inspector and output rail](../../../assets/screenshots/hero-rig.webp)

| Part                    | What it does                                                                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| **Preset bar** (top)    | **PRESETS**, the current preset with **REVERT** and **SAVE**, and its eight scenes. See [Presets & scenes](/docs/presets-and-scenes). |
| **Input rail** (left)   | Your input level and the [tuner](/docs/control/tuner).                                                                                |
| **Grid** (middle)       | Four rows by ten columns of blocks, joined by cables. See [Grid & cabling](/docs/rig/grid-and-cabling).                               |
| **Inspector**           | The knobs, meters and presets of the selected block. See [Block details](/docs/rig/block-details).                                    |
| **Output rail** (right) | The preset's level (**Preset**) and **MUTE**.                                                                                         |

On a phone, the grid turns on its side so the signal runs top to bottom. The input rail sits above it and the output rail below, each with a horizontal level meter. Tap a block to open its inspector as a sheet from the bottom; the grid stays in view above it.

![The RIG view in a phone browser, with the signal running from top to bottom](../../../assets/screenshots/device-iphone-rig.webp)

## Blocks

![The block palette shelf grouped by Neural Amp Modeler, Core, Synthesizers, and Effects](../../../assets/screenshots/rig-palette.webp)

The block shelf groups what you can place:

- **Neural Amp Modeler**: **Pedal**, **Amp**, **Amp/Cab**, **Cab** and **Outboard**. These load captures of real gear: `.nam` models, and impulse responses for cabs. See [Amps & cabs](/docs/amps-and-cabs).
- **Core**: **Mixer**, **Send**, **Return**, **EQ** and [**Looper**](/docs/looper).
- **Synthesizers**: [**Synth**](/docs/synth), [**P-Synth**](/docs/p-synth) and [**FM Synth**](/docs/fm-synth).
- **Effects**: **Delay**, **Reverb**, **Gate**, **Comp**, **M-Comp**, **Chorus**, **Flanger**, **Phaser**, **Tremolo**, **Filter**, **Pitch** and **Rotary**. See [Effects](/docs/effects).

## A first rig

1. Drag an **Amp** onto the grid. OpenAxe wires it between IN and OUT for you, and opens the TONE3000 catalog to pick a model.
2. Add a **Cab** to its right, unless the capture already includes one (an **Amp/Cab**). It splices into the cable.
3. Put a **Gate** or **Comp** before the amp, and **Delay** and **Reverb** after the cab.
4. Press **SAVE** to keep it in the current preset.

<kbd>Ctrl</kbd>+<kbd>Z</kbd> undoes the last 50 changes to the rig (<kbd>⌘</kbd>+<kbd>Z</kbd> on a Mac). A whole knob turn counts as one change.

## Stereo and mono

![The output rail with stereo L/R meters, preset level, mute and output selector](../../../assets/screenshots/rig-rails.webp)

By default your input comes in mono and the output is stereo. Neural Amp Modeler blocks are mono: anything stereo that reaches an amp is folded to mono. Put stereo effects (chorus, ping-pong delay, reverb) after the amp to keep them wide. Cabs keep stereo.

## Related

- [Global Mixer](/docs/rig/global-mixer): balance the rig with the metronome, backing tracks and tabs.
- [More than one input or output](/docs/audio-setup#more-than-one-input-or-output)
