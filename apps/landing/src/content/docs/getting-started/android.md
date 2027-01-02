---
title: Install the Android app
description: Install the early Android app from a file, connect your guitar over USB, and know what it can't do yet.
---

The Android app runs the same audio engine as the desktop app, with the phone layout of the web app. It's free, and it's an **early version**: expect rough edges, and use the [web app](/docs/getting-started/browser#on-a-phone-or-tablet) if something doesn't work.

![The phone layout, with the preset and scene buttons above the grid](../../../assets/screenshots/device-iphone-rig.webp)

## What you need

- A phone or tablet with **Android 10 or later**, and a 64-bit ARM processor.
- A way to get your guitar in. A class-compliant **USB audio interface** is best, with a USB-C or OTG adapter if it needs one.
- **Wired headphones** or the interface's output. Bluetooth headphones add too much delay to play through.

## Install

The app isn't in the Play Store, so you install it from a file.

1. On the phone, open the **[download page](/download?os=android)** and download the `.apk` file.
2. Open the file. The first time, Android asks you to allow your browser to install unknown apps. Allow it, then go back.
3. Tap **Install**, then open **OpenAxe**.
4. Press **POWER ON**. Android asks to let OpenAxe record audio: allow it, because that's how it hears your guitar. On Android 13 and later it also asks to show notifications.

## Connect your guitar

Plug in the interface before you power on, then choose it as **Input** and **Output** on the start screen or in **Settings → Audio**. Your phone's microphone and speaker work too, but the speaker feeds back into the microphone, so use headphones.

If you hear crackles, raise the **Buffer** in **Settings → Audio**. See [Audio setup](/docs/audio-setup#latency).

MIDI controllers work over USB. Bluetooth MIDI controllers work once they're connected to the phone. Map them in [MIDI CONTROL](/docs/control/midi).

## With the screen off

While the rig is on, OpenAxe keeps the screen awake. If you switch to another app or turn the screen off, the sound goes on. A notification shows that the audio engine is active: press **Stop** there to turn it off.

The back button closes an open dialog. With none open, it puts the app in the background without stopping it.

## What doesn't work yet

- **Saving files out of the app**, such as a [backup](/docs/your-data#back-up-and-restore), a preset, a tab or a trained capture. Importing files works.
- **[Camera control](/docs/control/camera)**.

:::caution[You can't back up yet]
Your presets and models are stored in the app. Uninstalling it, or clearing its storage in Android's settings, deletes them for good.
:::

## Updates

When there's a newer version, the start screen shows a **Download** link. Install the new file over the old one: your presets and models stay.

## Next

- [Your first sound](/docs/getting-started/first-sound)
- [Grid & cabling](/docs/rig/grid-and-cabling), with the touch gestures
- [Report a bug](/docs/help/report-a-bug)
