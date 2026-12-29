---
title: Your first sound
description: From an empty rig to an amp you can hear, in a few clicks. Works the same in the browser, the desktop app and the plugin.
---

You'll need OpenAxe running: in the [browser](/docs/getting-started/browser), the [desktop app](/docs/getting-started/desktop) or the [plugin](/docs/getting-started/plugin).

## 1. Power on

![The Power On start screen for launching the audio engine](../../../assets/screenshots/doc-power-gate.webp)

In the browser and the desktop app, a start screen shows your **Input** and **Output**. Pick your audio interface and press **POWER ON** or <kbd>Enter</kbd> (<kbd>Shift</kbd>+<kbd>Enter</kbd> starts muted). (The plugin starts by itself.)

## 2. Choose a starting point

![The Get Started dialog for choosing the starter rig, an empty grid, or importing a backup](../../../assets/screenshots/doc-factory-setup.webp)

The first time, OpenAxe asks how you want to start:

- **Starter rig** downloads 11 free amp and pedal captures from [TONE3000](https://www.tone3000.com) and sets up 3 presets with 14 scenes: **Clean & Crunch**, **Heavy** and **Chime**. It's the quickest way to a real amp sound, and needs a free TONE3000 account (**Connect TONE3000 to download**).
- **Start empty** gives you a blank grid. No account needed.
- **Import session** restores a backup you exported before.

Under **More options**, **Use effects-only starters** loads presets built from OpenAxe's own effects. They work offline but have no amp in them.

## 3. Check your input

![The Input dialog for selecting audio interface channels or built-in DI audition samples](../../../assets/screenshots/doc-input-dialog.webp)

The input rail is on the left of the grid. Play a note and watch its meter move.

- If it doesn't move, click **INPUT** and pick your interface and **Channel**. A guitar plugged into input 1 is **Ch 1**.
- Turn the **Trim** knob so loud playing stays out of the red.
- No interface handy? In the same dialog, choose a **DI Sample** and press **Play** to hear the rig with a recorded guitar or bass. You can also [record your own](/docs/audio-setup#record-your-own-di).

## 4. Add an amp

![An Amp block selected in the inspector showing model loader, input/output levels and tone stack](../../../assets/screenshots/doc-amp-inspector.webp)

If you started empty, drag an **Amp** block from the block shelf onto the grid, or click an empty **+** cell and pick one. The first block you place is wired from **IN** to **OUT** automatically.

The amp's screen says **NO MODEL LOADED**. Either:

- click the screen to browse TONE3000 for amp captures, or
- click **UPLOAD NAM** to load a `.nam` file you have, or drag one from your computer onto the screen.

An **Amp/Cab** capture includes the speaker cabinet. A plain **Amp** capture sounds harsh on its own: add a **Cab** block after it and load an impulse response (**UPLOAD IR**, a `.wav` file).

## 5. Set the level

The output rail is on the right. Turn up **Preset**, and check **MUTE** isn't lit. If you chose **Start muted**, press **MUTE** to hear the rig.

That's it: you should hear your amp.

## Where next

- Click **?** in the app for a guided tour of whatever view you're in. The welcome tour starts by itself the first time.
- Save what you made as a preset with **SAVE**. Keys **1** to **8** switch its [scenes](/docs/presets-and-scenes).
- [Audio setup](/docs/audio-setup) if the sound is late, crackly or missing.
- The [feature pages](/features) for everything else OpenAxe does.
