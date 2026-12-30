---
title: Play in the browser
description: The web app runs entirely on your computer. Open it, allow the microphone, and power on.
---

![The RIG view running in the browser](../../../assets/screenshots/hero-rig.webp)

The web app is at **[openaxe.pages.dev](https://openaxe.pages.dev)**. There's nothing to install and no account. The audio engine runs inside your browser, so your playing never leaves your computer.

## What you need

- A recent version of **Chrome, Edge, Firefox or Safari** (16.4 or later). Chromium browsers (Chrome, Edge, Brave, Arc) support the most: MIDI controllers and multichannel interfaces.
- A way to get your guitar in: an **audio interface** is best. The built-in microphone works for trying things out, with headphones on.
- An internet connection, the first time the app loads its audio engine.

:::caution[Headphones with a built-in mic]
If you use your computer's built-in microphone and speakers, the speakers feed back into the mic. OpenAxe notices this and mutes the live input. Use headphones or an audio interface, or press **Start muted** and unmute from the **MUTE** button on the output rail when you're ready.
:::

## Start the app

1. Open [openaxe.pages.dev](https://openaxe.pages.dev). A start screen appears.
2. Pick your **Input** and, in Chrome or Edge, your **Output**. You can change both later.
3. Leave **Latency** on **Low latency** unless you hear crackles. **Balanced** and **Safe** use more buffering, which is steadier but adds delay.
4. Press **POWER ON**.
5. Your browser asks for permission to use the microphone. Allow it: that's how OpenAxe hears your guitar. Device names only show up after you allow it.

The start screen comes back each time you load the page. Browsers don't let a page play sound until you click something.

If you denied the microphone by mistake, the app says **Mic access denied — check browser permissions to enable audio input.** Allow it in your browser's site settings (the icon left of the address bar) and reload.

## On a phone or tablet

The web app also runs in the browser on phones and tablets, with nothing to install. Open [openaxe.pages.dev](https://openaxe.pages.dev) and press **POWER ON** as you would on a computer.

![OpenAxe in the browser on a phone, with the preset and scene buttons above the grid](../../../assets/screenshots/device-iphone-rig.webp)

- **Hold a phone upright.** The views are laid out for that; sideways there is too little height. A tablet works both ways.
- On a phone, the six views are along the bottom and the grid runs top to bottom. Tap an empty **+** cell to place a block, tap a block to edit it, or hold one to move it. See [Grid & cabling](/docs/rig/grid-and-cabling).
- Use headphones or an audio interface, so the speaker doesn't feed back into the microphone.

There is also an early Android app on the [download page](/download?os=android), installed from a file rather than the Play Store. There is no iPhone or iPad app yet; it is on the [roadmap](/roadmap).

## What differs between browsers

| Feature                  | Chrome, Edge (Chromium) | Firefox                     | Safari                      |
| ------------------------ | ----------------------- | --------------------------- | --------------------------- |
| Audio and effects        | Yes                     | Yes                         | Yes                         |
| Choose the output device | Yes                     | No (uses the system output) | No (uses the system output) |
| MIDI controllers         | Yes                     | Yes                         | No                          |
| Inputs above Ch 1 and 2  | Yes                     | Usually only 2 channels     | Stereo only                 |

**Visuals** and **Capture** training use WebGPU where your browser has it, and fall back to WebGL2 and the CPU where it doesn't. Each says which one it's using. Without WebGPU they still work, just more slowly.

## Next

- [Your first sound](/docs/getting-started/first-sound)
- [Audio setup](/docs/audio-setup): input channels, output and latency
- Your settings and presets are stored in this browser. See [Your data](/docs/your-data) to back them up.
