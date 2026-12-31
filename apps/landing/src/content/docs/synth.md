---
title: Synth
description: A three-oscillator monophonic synth block you play from your guitar or bass, from a MIDI keyboard, or both.
---

The **Synth** block is a monophonic analog-style synth on the grid: three oscillators, a mixer, a 24 dB ladder filter and two envelopes. It follows the pitch of whatever you play into it, so your guitar or bass can play synth bass, leads and pads. It can also be played from a MIDI keyboard. For chords, see the [P-Synth](/docs/p-synth) block.

![The Synth block's console: note source, voice, oscillators, ladder filter, contours, modulation and output](../../assets/screenshots/feature-synth.webp)

## Add it and open the console

Add a **Synth** block to the grid like any other block, select it, and press **Effect Details** in its inspector to open the whole console.

The console fits one screen, in three rows that read left to right like the signal:

| Section           | What it does                                                                                                                                                                                             |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Note Source**   | What plays the synth (**Play From**) and the MIDI **Channel**, your **Instrument**, how **Pitch** is followed, and **Sensitivity**. Shows the note it hears, cents, Hz, confidence and a **Gate** light. |
| **Voice**         | **Octave**, key **Priority**, **Trigger** (legato or every note), **Glide**, **Velocity** and pitch **Bend** range.                                                                                      |
| **Osc 1, 2, 3**   | Each has a **Range** (Lo, 32' to 2'), a **Wave** (triangle, shark, saw, square, wide and narrow pulse) and a **Level**. Oscillator 3 can be a low-frequency oscillator.                                  |
| **Noise & Input** | **Noise** (white or pink), **Input** (your dry instrument, through the filter) and **Character** (drive and drift).                                                                                      |
| **Filter**        | The 24 dB ladder: **Cutoff**, **Emphasis** (resonance), **Contour** amount and how far it follows the **Keys**.                                                                                          |
| **Contours**      | Attack, decay and sustain for the filter and for the volume, and a **Release** switch.                                                                                                                   |
| **Modulation**    | Oscillator 3 or noise to pitch and filter, with **Amount** and **LFO Rate**. **Osc 3 Keys** off holds oscillator 3 at one pitch.                                                                         |
| **Output**        | **Volume follows** (the contour or your playing), **Blend** (dry instrument to synth), **Level**, bypass and meters.                                                                                     |

## Choose what plays it

**Play From** decides:

- **Input pitch** (the default): your guitar or bass.
- **MIDI**: a MIDI keyboard or your DAW only. The pitch tracker is off.
- **MIDI + pitch**: both.

## Get clean tracking from a guitar or bass

The synth plays one note at a time, from the pitch it detects. Technique makes a big difference:

1. **Put it early.** Place the Synth right after **IN**, or after a gentle compressor or noise gate, before drive, amps and modulation. Distortion and chorus confuse pitch detection.
2. **Use the neck pickup,** and roll the tone back a little.
3. **Play single notes and mute the other strings.** A chord has no single pitch: the synth holds the last clean note.
4. **Match the Instrument:** **Guitar**, **7-string / baritone** or **Bass**. Each is tuned to its range.
5. **Set Sensitivity** while watching the readout: raise it if soft notes drop out, lower it if fret noise lights the **Gate**.
6. **Pick a Pitch mode:** **Snap to notes** for keyboard-like lines, **Follow bends** to snap at the start and then follow bends and vibrato, **Free** for fretless glides.

:::note[Bass and timing]
Low notes take longer to recognise: a detector has to hear about one full wave, which is 24 ms for a bass low E. Blend in some dry bass with **Blend** (try the **Sub Octave Blend** patch), or some **Input** under **Noise & Input**, so your attack is heard straight away.
:::

### Chords through the filter

To run full chords through the ladder filter, turn all three oscillators and the noise down, turn **Input** up, set **Play From** to **MIDI** and **Volume follows** to **Your playing**. Your guitar then goes straight through the filter with no tracking. The **Ladder Auto-Wah (EXT)** and **Ladder LFO Wah (EXT)** patches are set up this way.

## Factory patches

![The Synth console preset dropdown showing the 14 built-in factory patches](../../assets/screenshots/synth-factory-patches.webp)

Fourteen patches come with the block, in its block preset menu:

- **Bass**: Synth Bass (Oct −1), Sub Octave Blend, Taurus Pedal Bass
- **Lead & Brass**: Fat 3-Osc Lead, Warm Synth Brass, Fifths Power Stack
- **Pads & Swells**: Filter-Sweep Pad, Bowed Drone (Osc 3 Free)
- **Guitar filter**: Ladder Auto-Wah (EXT), Ladder LFO Wah (EXT)
- **MIDI keys**: Classic Pluck Keys, 70s Prog Solo, Acid Squelch, Noise & LFO Mod FX

Save your own with the block's preset menu: see [Presets & scenes](/docs/presets-and-scenes).

## Play it from MIDI

- **Browser and desktop app**: connect a keyboard and turn on MIDI (see [MIDI control](/docs/control/midi)). Set the device's **Routing** to **Synth only** if it should play notes without triggering mappings.
- **Plugin**: send MIDI from your DAW to OpenAxe's track. See [Load it in your DAW](/docs/getting-started/plugin#load-it-in-your-daw).

Velocity, pitch bend (up to 12 semitones, set by **Bend**), the mod wheel, expression (CC 11) and sustain (CC 64) are all followed. If a note hangs, press **All Notes Off** in **Settings → MIDI**.

The camera can play expression too: see [Camera control](/docs/control/camera#gestures).
