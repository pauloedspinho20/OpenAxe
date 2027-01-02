---
title: Global Mixer
description: Balance your rig, the metronome, backing tracks and tabs, and send a click or cue to its own output.
---

The Global Mixer sets how loud your rig is against everything you play along with. It has a strip for each source and one **MASTER** for the lot. It's in the browser and the desktop app, not in the plugin, where your DAW does this job.

![The Global Mixer with RIG, METRONOME, PLAYER, TABS and MASTER strips](../../../assets/screenshots/doc-global-mixer.webp)

Open it with the mixer button in the header, or press <kbd>M</kbd>. On a phone it's in the tools menu, under **Quick Actions**.

## The strips

| Strip         | What it controls                                                                  |
| ------------- | --------------------------------------------------------------------------------- |
| **RIG**       | Your guitar, after the grid.                                                      |
| **METRONOME** | The click. **ON** / **OFF** starts and stops it.                                  |
| **PLAYER**    | Songs and backing tracks in [PLAYER](/docs/practice/player).                      |
| **TABS**      | [TABS](/docs/practice/tabs) playback: the score, or the recording paired with it. |
| **MASTER**    | Everything, on every output. **MUTE** silences it all at once.                    |

Each source has:

- **Pan**, left to right.
- **M** (mute) and **S** (solo). You can solo more than one strip at a time.
- A **fader** up to +3.5 dB, with a meter next to it. The meter splits into left and right when the source is stereo or panned.

**Reset** puts every strip back to its starting settings.

The metronome fader and the volume in the tempo menu (right-click the metronome) are the same control.

![The metronome menu with its tempo, tap, volume and time signature](../../../assets/screenshots/doc-metronome.webp)

:::note[Three levels, three jobs]
The **Preset** knob on the output rail is saved with each preset, so use it to match your presets to each other. The mixer stays the same when you change preset: use it to balance the rig with the click and the track. An output's own **Lvl**, in the Output dialog, sets what goes to that output.
:::

## Limiter

**LIMITER**, on the **MASTER** strip, keeps every output below -1 dB, peaks between the samples included. Turn it on if your rig and a loud backing track clip when they play together. It's off to start with.

Below -1 dB it changes nothing but the timing: everything plays about 1 ms later. If it works all the time, the sound gets flatter, so turn the faders down first.

It can't catch a [Send](/docs/rig/grid-and-cabling#send-and-return) that plays straight into your interface, or two outputs set to the same channel, because those are added after it.

## Send the click to its own output

With an interface that has more than two outputs, you can keep the metronome in your headphones and out of the main mix:

1. Click **OUTPUT** on the output rail and press **+ Add Output**.
2. Set **OUT 2** to the outputs your headphones use, for example **Stereo (Ch 3+4)**.
3. In the Global Mixer, choose **OUT 2** under **METRONOME**.

**PLAYER** and **TABS** can be moved the same way. The menu only shows once you have more than one output. Your rig goes where its cables go: see [More than one input or output](/docs/audio-setup#more-than-one-input-or-output).

If you remove an output, the strips that used it go back to **OUT 1**.

## YouTube and Spotify

These play in the service's own player, outside OpenAxe's audio engine:

- **YouTube** follows the **PLAYER** and **MASTER** faders, mute and solo. It has no meter or pan, can't be boosted above full volume, and always plays through your system's output.
- **Spotify** can't be controlled or metered from the mixer. Use its own volume.
