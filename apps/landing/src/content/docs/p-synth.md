---
title: P-Synth
description: An eight-voice, two-oscillator analog-style synth block for chords from a MIDI keyboard and layers behind your guitar or bass.
---

The **P-Synth** block is an eight-voice analog-style synth on the grid. Every voice has two oscillators, its own 24 dB filter and two envelopes, so chords speak and fade note by note. Play chords from a MIDI keyboard or your DAW, or let your guitar or bass add notes to it one at a time.

![The P-Synth block's console: note source, voices, two oscillators, mix, filter, envelopes, LFO and Poly Mod](../../assets/screenshots/feature-p-synth.webp)

:::note[Chords need MIDI]
The pitch tracker hears one note at a time, so a strummed chord does not play a chord on the synth. For chords, use a MIDI keyboard or a MIDI track. From a guitar, set a long **Release**: each note rings on under the next, up to eight at once. The **Guitar Halo** patch is set up this way.
:::

For bass lines and leads that follow your playing, the [Synth](/docs/synth) block has three oscillators, legato and key priority.

## Add it and open the console

Add a **P-Synth** block to the grid, select it, and press **Effect Details** in its inspector.

It opens on one screen, in three rows that read left to right like the signal.

| Section          | What it does                                                                                                                                                                            |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Note Source**  | **Play From** (MIDI, input pitch or both) and the MIDI **Channel**, then your **Instrument**, how **Pitch** is followed, and **Sensitivity**, with a readout of the note it hears.      |
| **Voices**       | **Octave**, **Tune**, **Glide**, **Velocity** and pitch **Bend** range. **Unison** puts all eight voices on the last note, spread by **Detune**.                                        |
| **Osc A, Osc B** | A **Range** (32' to 2'), **Saw**, **Tri** and **Pulse** buttons that add up, pulse **Width** and **Level**. **Sync to B** restarts A on every cycle of B; **Detune** moves B against A. |
| **Mix**          | **Noise**, and **Character**: drive, drift and small differences between voices.                                                                                                        |
| **Filter**       | A 24 dB low-pass in every voice: **Cutoff**, **Resonance**, how far the **Envelope** opens it, and how far it follows the **Keys**.                                                     |
| **Envelopes**    | Attack, decay, sustain and release, for the filter and for the volume.                                                                                                                  |
| **LFO**          | One triangle or square LFO for all voices, to pitch, pulse width and filter.                                                                                                            |
| **Poly Mod**     | Each voice's **Filter Env** and **Osc B**, to the pitch of oscillator A or to the filter.                                                                                               |
| **Output**       | **Blend** (dry instrument to synth), **Level**, bypass and meters.                                                                                                                      |

When a ninth note arrives, the synth reuses a voice that is already fading, or else the oldest one.

## Factory patches

- **Keys**: Warm Poly Brass, Electric Keys, Square Organ, Poly Pluck
- **Pads**: Pulse Strings, Slow Sweep Pad, Glass Bells
- **Lead & Bass**: Sync Lead, Unison Stack, Unison Bass
- **From Your Guitar**: Guitar Halo
- **Effects**: Vocal Growl

## Sounds to start from

- **Sync sweep**: turn on **Sync to B**, and **To Osc A** under **Poly Mod**, then raise **Filter Env**.
- **Bells**: set oscillator B to 2', turn on **To Osc A** under **Poly Mod**, and raise **Osc B** there.
- **String machine**: use **Pulse** on both oscillators, turn on the LFO's **To Width**, and keep **Rate** under 1 Hz.

## Play it from MIDI

Set it up as for the [Synth block](/docs/synth#play-it-from-midi). Velocity, pitch bend, the mod wheel (LFO depth), expression (CC 11) and sustain (CC 64) are all followed.

## Where the design comes from

The voice layout and modulation routing follow the [PRO-800 schematics](https://github.com/MusicTribeOpenSource/PRO800-Firmware-Packer) that Music Tribe published. They show the control board but not the circuit values of the voice board, so the oscillators and filter are OpenAxe's own. It is not an emulation of that instrument, and OpenAxe is not affiliated with its maker.
