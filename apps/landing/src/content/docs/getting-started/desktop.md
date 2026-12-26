---
title: Install the desktop app
description: The desktop app runs OpenAxe in its own window, with your audio interface opened directly for the lowest latency. It's free, and in beta.
---

The desktop app is the same app as the web version, with the audio engine running natively instead of in a browser. That gives you a real buffer-size setting and lower latency.

![The desktop app on a laptop, showing the RIG view](../../../assets/screenshots/device-mac-rig.webp)

Get it from the **[download page](/download)**: pick your operating system and **Desktop app**.

:::note[Beta builds are unsigned]
The beta isn't signed or notarized yet, so macOS and Windows warn you the first time you open it. The steps below get past that. Each release lists SHA-256 checksums if you want to check your download (`shasum -a 256 <file>` on macOS and Linux, `certutil -hashfile <file> SHA256` on Windows).
:::

## macOS

You need a Mac with **Apple silicon** (M1 or later) running **macOS 12 or later**. Intel Macs aren't supported by the current builds; use the [web app](/docs/getting-started/browser) there.

1. Download the `.dmg` file and open it.
2. Drag the app into **Applications**.
3. Open the app from Applications. macOS says it can't verify the developer. Close that warning.
4. Open **System Settings → Privacy & Security**, scroll to the message about OpenAxe, and click **Open Anyway**. Confirm with your password.
5. macOS asks to let OpenAxe use the microphone. Allow it: that's how it hears your audio interface.

Later launches open normally.

:::tip[If Open Anyway doesn't appear]
In Terminal, remove the download quarantine from the app, then open it again: `xattr -dr com.apple.quarantine /Applications/OpenAxe.app` (use the app's name as it appears in Applications).
:::

## Windows

You need **64-bit Windows** with the **Microsoft Edge WebView2 Runtime**, which comes with Windows 11 and current Windows 10. If the app doesn't open or shows nothing, [install WebView2](https://developer.microsoft.com/microsoft-edge/webview2/) from Microsoft.

1. Download the `.zip` file and extract it to a folder you'll keep, for example `C:\Users\<you>\OpenAxe`. Keep the files together: the app needs the `ui` folder next to it.
2. Open `OpenAxe.exe`.
3. If Windows SmartScreen says it protected your PC, click **More info**, then **Run anyway**.

There's no installer yet. To remove the app, delete the folder.

## Linux

The current builds are a `.deb` package for Ubuntu, Debian and their derivatives (built on Ubuntu 24.04).

1. Download the `.deb` file.
2. Install it with its dependencies (WebKitGTK 4.1, ALSA and PulseAudio libraries):

   ```sh
   sudo apt install ./openaxe-desktop-*.deb
   ```

3. Launch **OpenAxe** from your app menu, or run `openaxe` from a terminal.

OpenAxe opens your devices through ALSA, PulseAudio (including PipeWire's PulseAudio service) or JACK.

## Updates

The app checks the download site for a newer version when it starts and once a day. When there is one, it shows **New version available** with a **Download** link; install the new version the same way as the first. It sends nothing about you or your rig.

You can turn this off, or check right away, in **Settings → General → Updates**.

## Next

- [Your first sound](/docs/getting-started/first-sound)
- [Audio setup](/docs/audio-setup): set your interface and buffer size
