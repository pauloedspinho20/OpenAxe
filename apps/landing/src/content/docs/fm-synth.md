---
title: FM Synth
description: A sixteen-voice, six-operator FM synth block that loads DX7 patches, plays from MIDI or your guitar, and can use your guitar as part of the sound.
---

The **FM Synth** block makes electric pianos, bells, basses, brass and glassy pads by letting six simple tones, called operators, bend one another. It plays up to sixteen notes, loads DX7 `.syx` files, and can put your guitar or bass inside the sound.

![The FM Synth block's Play tab: note source, voices, the algorithm with its six operators, tone, filter, LFO and output](../../assets/screenshots/feature-fm-synth.webp)

## Add it and open the console

Add an **FM Synth** block to the grid, select it, and press **Effect Details** in its inspector. The console has two tabs: **Play** for performing and **Edit** for building a sound.

:::note[Chords need MIDI]
The pitch tracker follows one note at a time from your guitar or bass. For chords, use a MIDI keyboard or a MIDI track. Set it up as for the [Synth block](/docs/synth#play-it-from-midi).
:::

## The Play tab

| Section         | What it does                                                                                                                                                                                                                                                                                                                     |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Note Source** | **Play From** (MIDI, input pitch or both) and the MIDI **Channel**, then your **Instrument**, how **Pitch** is followed, and **Sensitivity**.                                                                                                                                                                                    |
| **Voices**      | **Transpose**, **Fine Tune**, **Glide**, **Velocity** and pitch **Bend** range. **Unison** puts four voices on every note, spread by **Detune**, and leaves room for four notes.                                                                                                                                                 |
| **Operators**   | The algorithm, which fills up as you play, and a level for each operator. Select an operator to edit it.                                                                                                                                                                                                                         |
| **Tone**        | **Brightness** turns every modulator up or down. **Feedback** adds grit. **Character** goes from clean to the coarse converters of an 80s instrument. **Attack**, **Decay** and **Release** stretch or shorten the whole patch. **Input Mod** puts your instrument into the sound, at the **Carriers** or at the **Modulators**. |
| **Filter**      | An optional 24 dB low-pass in every voice, with its own envelope.                                                                                                                                                                                                                                                                |
| **LFO**         | Six shapes, to pitch and to the operators that listen to it. **Tempo** locks it to the song, or to your DAW in the plugin.                                                                                                                                                                                                       |
| **Output**      | **Spread** (stereo width), **Blend** (dry instrument to synth), **Level**, bypass and meters.                                                                                                                                                                                                                                    |

## The Edit tab

![The FM Synth block's Edit tab: the algorithm, the pitch envelope, and one operator with its envelope and keyboard curve](../../assets/screenshots/fm-synth-edit.webp)

- **Algorithm**: how the operators connect. Square operators are heard. Round ones change the tone of the operator they lead to. Step through them, or press **All 32** to choose by shape.
- **Operator**: its wave, its pitch as a multiple of the note or as a fixed frequency, its level, and how it answers to touch. **Solo** plays it alone while you edit and is never saved. **Copy** and **Paste** work across operators and blocks.
- **Envelope**: drag a point up or down for its level, and sideways for how long it takes to get there. Or type the numbers. The dashed line is where you let go of the note.
- **Level along the keyboard**: makes an operator louder or quieter on either side of a break point. Turning modulators down at the top keeps high notes round.
- **Pitch Envelope**: moves the pitch of all the operators. 50 is in tune.

## Import DX7 patches

Press **Import**, or drop a file on the console. It reads `.syx` files with single voices or banks of 32.

1. The first voice plays at once. Choose others from the list, or use **Previous** and **Next**.
2. **Save** keeps the voice as a block preset. **Save all** keeps the whole bank, listed under the file's name.
3. Press **Done** to go back to your presets.

Importing leaves **Play From**, **Blend** and **Level** as you set them, and one **Undo** brings back what you had before. If a file is damaged, it loads with a warning. OpenAxe doesn't come with DX7 banks and can't export them.

## Factory patches

- **Keys**: Glass Tines, Velvet Tines, Picked Clav, Quill Keys, Chapel Organ
- **Bells & Mallets**: Tower Bell, Rosewood Bars, Motor Vibes, Thumb Keys
- **Bass**: Studio Bass, Rubber Bass, Eighth Growl
- **Brass & Winds**: Bright Brass, Breath Flute
- **Pads & Strings**: Frosted Pad, Silk Strings, Filtered Bloom
- **Leads & Rhythm**: Sixteenth Gate
- **Guitar & Bass**: Guitar Chime, Electric Shadow, String Driven, Swell Choir, Sub Octave, Bass Grinder

The Guitar & Bass patches listen to your instrument only. To play one from a keyboard, change **Play From**.

## Sounds to start from

- **Bell**: set a modulator to an uneven multiple, such as Coarse 3 and Fine 17, and give both operators a slow decay.
- **Electric piano**: put a modulator at Coarse 14 with a fast decay and high **Velocity**, so only hard notes ring.
- **Guitar in the sound**: on the Play tab set **Play From** to input pitch, then raise **Input Mod** while you play.

OpenAxe is not affiliated with Yamaha. DX7 is named only to say which files the block can read.
