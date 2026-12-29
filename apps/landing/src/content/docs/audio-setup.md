---
title: Audio setup
description: Choose your interface and input channel, set latency, and route the output, in the browser, the desktop app and the plugin.
---

Where each setting lives depends on how you run OpenAxe:

| Setting       | Browser                                 | Desktop app                       | Plugin                 |
| ------------- | --------------------------------------- | --------------------------------- | ---------------------- |
| Input device  | Start screen, **INPUT**                 | Start screen, **INPUT**           | Your DAW               |
| Output device | Start screen, **OUTPUT** (Chrome, Edge) | Start screen, **OUTPUT**          | Your DAW               |
| Latency       | Start screen: **Latency**               | **Settings → Audio → Buffer**     | Your DAW's buffer size |
| Sample rate   | Your system's                           | 48 kHz where the device allows it | Your DAW's             |

## Input

![The Input dialog for selecting audio interface channels or built-in DI audition samples](../../assets/screenshots/doc-input-dialog.webp)

Click **INPUT** on the input rail (left of the grid) to choose:

- **Device**: your audio interface.
- **IN 1**: the channel your guitar is plugged into. In the plugin this menu is called **Channel**.

| Channel              | What OpenAxe gets                                               |
| -------------------- | --------------------------------------------------------------- |
| **Ch 1**             | Input 1, as mono. The default.                                  |
| **Ch 2**             | Input 2, as mono.                                               |
| **Ch 1+2**           | Inputs 1 and 2 mixed to mono.                                   |
| **Stereo**           | Inputs 1 and 2 as a stereo pair, untouched.                     |
| **Ch 3**, **Ch 4**…  | That input, as mono. Shown when your interface has more inputs. |
| **Stereo (Ch 3+4)**… | That pair, as stereo.                                           |

A mono input is placed in the centre of the stereo rig. Up to 16 channels are supported. In the plugin you get **Ch 1**, **Ch 2**, **Ch 1+2** and **Stereo**; your DAW decides what reaches those.

Set the **Trim** knob on the input rail so your hardest playing stays out of the red on the meter.

:::note[Browsers and multichannel interfaces]
Safari only offers stereo, so **Ch 3** and above don't appear. Firefox usually offers 2 input channels. Chrome and Edge show all of your interface's inputs, as does the desktop app.
:::

## Output

![The Output dialog for routing the rig to audio interface output channels](../../assets/screenshots/doc-output-dialog.webp)

Click **OUTPUT** on the output rail (right of the grid) to choose the device and see the live spectrum of the rig. The **Preset** knob sets the rig's level and is saved with each preset. **MUTE** silences the rig; to silence the metronome and backing tracks too, use **MASTER** in the [Global Mixer](/docs/rig/global-mixer).

| Output                                | What plays                                         |
| ------------------------------------- | -------------------------------------------------- |
| **Stereo (Ch 1+2)**                   | The rig in stereo on outputs 1 and 2. The default. |
| **Ch 1 (Mono)**, **Ch 2 (Mono)**      | The rig mixed to mono on that output only.         |
| **Ch 1+2 (Mono)**                     | The rig mixed to mono on both outputs.             |
| **Stereo (Ch 3+4)**, **Ch 3 (Mono)**… | Further outputs, when your interface has them.     |

In Firefox and Safari the browser plays through your system's output device: change it in your operating system's sound settings.

## Record your own DI

A DI is your dry instrument signal, before the rig. Record one and loop it to adjust your tone with both hands free. This works in the browser and the desktop app; in the plugin, record on a track in your DAW.

1. Click **INPUT** and press **Record**. You keep hearing the rig while you play.
2. Press **Stop**. The recording is saved and selected under **DI Sample**, in **Your recordings**. It also stops, and saves, when you close the dialog or after 2 minutes.
3. Press **Play** to loop it through the rig. Your live input is muted until you press **Pause**.

**Rename** and **Delete** appear while a recording is selected. With two or more inputs, **Tuner / DI Target** chooses the one to record. Recordings are mono and are taken before **Trim**, so Trim still works when you play them back. They stay on this device and aren't part of an exported backup.

## More than one input or output

In the browser and the desktop app, one rig can use up to four inputs and four outputs. Use this to run two instruments at once, or to send a click or a second amp to its own output.

1. Click **INPUT** and press **+ Add Input**, or click **OUTPUT** and press **+ Add Output**.
2. Choose the interface channel for the new port. You can also give it a label.
3. On the grid, the rail now shows a numbered jack for each port. Drag a cable from **IN 2** to its own amp, or from a block to **OUT 2**. A new port makes no sound until you cable it.

Each input has its own **Trim** and mute, and each output its own level (**Lvl**) and mute. The trim for **IN 1** is the knob on the input rail.

Some effects add a delay, such as the 40 ms of a pitch shifter. The outputs that have a cable and a channel on your interface wait for the slowest one, so a wet and a dry output play in time. If you play along to an output that has to wait, such as a dry monitor, turn on its **Lowest latency**: it plays as early as it can, and no other output waits for it.

- **Tuner / DI Target** chooses which input the [tuner](/docs/control/tuner) listens to and which one the DI samples play into. It appears once you have two inputs.
- **Unavailable on current device** means your interface, or your browser, doesn't offer that channel.
- **Shared physical channel (summed)** means two outputs play through the same channel, mixed together.

The metronome, PLAYER and TABS can go to any output from the [Global Mixer](/docs/rig/global-mixer#send-the-click-to-its-own-output). The plugin has one input and one output.

## Latency

Latency is the delay between hitting a string and hearing it. Lower feels tighter, but asks more of your computer: go too low and you hear crackles and dropouts.

**Browser.** Pick **Low latency**, **Balanced** or **Safe** on the start screen. Start with **Low latency** and move up if it crackles.

**Desktop app.** Open **Settings → Audio → Buffer Size / Latency** and choose a **Buffer**:

| Buffer                                 | Frames | At 48 kHz         |
| -------------------------------------- | ------ | ----------------- |
| **Low latency (smallest buffer)**      | 128    | 2.7 ms per buffer |
| **Balanced**                           | 256    | 5.3 ms            |
| **Safe (largest buffer, most stable)** | 512    | 10.7 ms           |

Then press **Restart Audio Engine**: the change takes effect after a restart.

**Plugin.** Set the buffer size in your DAW's audio settings. If a rig adds a delay of its own, such as a pitch shifter's 40 ms, the plugin tells your DAW, which lines the track up with the others when it plays back or exports. In the plugin the delay stays while the block is switched off, so nothing moves in the mix; remove the block to play without it.

### See your latency

**Settings → Audio → Diagnostics** shows the engine state, sample rate and latency: the browser's base and output latency, or on the desktop app the buffer size and round-trip latency. The **LAT** readout in the Settings header shows it at a glance.

## Monitoring safely

- **Built-in mic and speakers feed back.** OpenAxe mutes the live input when it detects this combination. Use headphones or an interface, or press **Unmute anyway** if you know it's safe.
- **Start muted.** **Settings → General → Power on muted** makes **POWER ON** start silent; press **MUTE** on the output rail when you're ready. This mutes the rig, not the metronome or backing tracks.
- **The tuner mutes the output** while the full-size tuner is open.

## CPU use

![The header performance readout showing live CPU load and memory use](../../assets/screenshots/doc-header-perf.webp)

Neural amp models are the heaviest part of a rig. If your computer struggles even with a larger buffer, lower **Settings → Sound → Neural Amp Modeler Quality**, or use fewer amp blocks at once.

## Related

- [No sound or crackles](/docs/help/troubleshooting#no-sound)
- [Your first sound](/docs/getting-started/first-sound)
