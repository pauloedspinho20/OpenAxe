---
title: Block details
description: The inspector, the full Details console, per-block presets, the EQ curve and the Mixer.
---

![The block inspector with knobs, input/output meters and bypass](../../../assets/screenshots/rig-inspector.webp)

Select a block on the grid to edit it in the **inspector**: its knobs, its **IN** and **OUT** meters, and a bypass button. Compressor and Gate also show how much they're turning down. On a phone, tap the block: the inspector opens from the bottom, with the meters after the last control.

Right-click any knob for [MIDI Learn](/docs/control/midi#map-a-knob-or-pedal-to-a-parameter) or [camera control](/docs/control/camera#map-a-movement-to-a-knob).

## The Details console

For the full layout, press **Effect Details** (or **Mixer Details**) in the inspector. The console has every control, including some that aren't in the inspector, grouped by what they do.

- **EQ**: a live spectrum with the EQ curve on top. Drag a handle to move a band, double-click to reset it, and scroll over it to change its width (Q). In **Graphic** mode, ten faders with **Flatten**.

![EQ Details console in Graphic mode with ten frequency-band faders and Flatten](../../../assets/screenshots/rig-eq-graphic.webp)

- **Reverb**: an **Expert** section with the algorithm's own settings.
- **Mixer**: a channel strip per input, with pan, phase, mute, solo and a fader, plus the output.
- **Synth**: the whole [synth console](/docs/synth).
- **Looper**: its controls and your [saved loops](/docs/looper#keep-a-loop), under **Looper Details**.

![The Mixer Details console with per-input channel strips, pan, phase, mute, solo and faders](../../../assets/screenshots/rig-mixer.webp)

Amp, pedal, outboard and cab blocks open **Model Details** instead, with their 4 [channels](/docs/amps-and-cabs#channels-a-to-d): see [Amps & cabs](/docs/amps-and-cabs#model-details).

## Block presets

![The per-block preset menu in the Details console for saving, renaming and resetting block settings](../../../assets/screenshots/rig-block-preset-menu.webp)

Every block with settings, except the Mixer and Send/Return, has its own preset menu at the top of its Details. Block presets are separate from rig presets: save a delay you like once and use it in any rig.

- Loading one on an amp or cab sets the knobs of the current [channel](/docs/amps-and-cabs#channels-a-to-d), not its model.
- **Save as** saves the block's settings as a new preset.
- **Save** updates the preset you loaded; **Revert** goes back to it.
- **Rename** and **Delete** manage your own.
- **Reset** puts every control back to its default.

Every [effect](/docs/effects) comes with factory presets, as starting points to adjust by ear, and the [Synth](/docs/synth#factory-patches) with 14 patches. Factory presets can't be changed: use **Save as** to keep your own version. On the desktop app and the plugin, your block presets are shared between the two.
