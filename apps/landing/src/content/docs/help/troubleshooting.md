---
title: Troubleshooting
description: The common problems, and how to fix them, in the browser, the desktop app and the plugin.
---

## No sound

Work through these in order:

1. **Is the engine on?** In the browser and the desktop app, press **POWER ON** on the start screen. The browser needs this click every time the page loads.
2. **Is it muted?** Check the **MUTE** button on the output rail, and that **Preset** is turned up. In the browser and the desktop app, open the [Global Mixer](/docs/rig/global-mixer) (<kbd>M</kbd>) too: a mute, a solo on another strip or a low fader there silences the rig. If **Power on muted** is set in **Settings → General**, the app always starts muted.
3. **Is your input arriving?** Play and watch the input rail's meter. If it doesn't move, click **INPUT** and check the **Device** and **Channel**. A guitar in input 2 needs **Ch 2**.
4. **Did the browser get the microphone?** If you see **Mic access denied**, allow the microphone in the site settings (the icon left of the address bar) and reload.
5. **Did OpenAxe mute your input to stop feedback?** With a built-in mic and speakers, the live input is muted on purpose. Use headphones or an interface, or press **Unmute anyway**.
6. **Is the tuner open?** The full-size tuner mutes the output while it's open.
7. **Does your amp have a model?** An amp block that says **NO MODEL LOADED** makes no amp sound until you load one. See [Your first sound](/docs/getting-started/first-sound).
8. **Is the output going where you're listening?** Click **OUTPUT** and check the device and channels. If you use more than one output, check that the rig is cabled to the one you hear. In Firefox and Safari, change the output in your system's sound settings.

If the app says **Couldn't load the audio engine — check your connection and press Power On again**, the web app couldn't download its engine: check your connection and try again.

On the desktop app, **No audio interface found** on the start screen means no device is available: plug one in. If a device disappears while you play, OpenAxe switches to silence and reconnects by itself when it's back.

## Crackles, clicks or dropouts

Your computer isn't keeping up with the buffer size.

- **Raise the latency.** Browser: choose **Balanced** or **Safe** on the start screen. Desktop: **Settings → Audio → Buffer**, then **Restart Audio Engine**. Plugin: raise the buffer size in your DAW.
- **Lighten the rig.** Amp models use the most processing. Use fewer at once, or lower **Settings → Sound → Neural Amp Modeler Quality**.
- **Close other heavy apps and browser tabs,** especially ones playing video.
- On a laptop, **plug in the power**: battery-saving modes slow the processor.

## The sound is late

That's latency. Use the desktop app or the plugin for the lowest latency, with an audio interface rather than built-in sound, and the smallest buffer that doesn't crackle. See [Latency](/docs/audio-setup#latency).

## Only Ch 1 and Ch 2 show up

Your browser is limiting the inputs. Safari only offers stereo, and Firefox usually offers 2 channels. Use Chrome or Edge, or the desktop app, to reach every input on a multichannel interface.

## macOS won't open the app

The beta isn't notarized. Go to **System Settings → Privacy & Security** and click **Open Anyway** next to the message about OpenAxe. The full steps are in [Install the desktop app](/docs/getting-started/desktop#macos).

## Windows won't run the app

- **SmartScreen** ("Windows protected your PC"): click **More info**, then **Run anyway**.
- **Nothing opens**: install the [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/), which the app needs to draw its window.
- Keep the extracted files together: `OpenAxe.exe` needs the `ui` folder beside it.

## The plugin doesn't show up in my DAW

- **Check the folder.** The bundles must be in the plugin folders listed in [Install the plugin](/docs/getting-started/plugin#install), not inside a subfolder of the zip.
- **Rescan.** Most DAWs only look for new plugins when you ask them to, in their plugin settings.
- **macOS: remove the quarantine** with the `xattr` command in [the macOS steps](/docs/getting-started/plugin#macos). A blocked plugin often just doesn't appear.
- **Logic Pro** lists OpenAxe under **AU MIDI-controlled Effects**, not under audio effects.
- **Linux**: there's no plugin in the current releases yet.

## MIDI does nothing

- **Safari** has no MIDI support. Use Chrome, Edge or Firefox, or the desktop app.
- In the **plugin**, MIDI must be sent to OpenAxe's track. See [Load it in your DAW](/docs/getting-started/plugin#load-it-in-your-daw).

## Printing or downloading from TABS or THEORY doesn't work

Printing opens a new window. If your browser blocks pop-ups, allow them for the site. In the desktop app, printing and downloading the THEORY sheet aren't available yet: open the web app in a browser to print.

## Capture training fails or stops

Training uses WebGPU when your browser has it. If the GPU stops responding or training goes wrong, OpenAxe falls back to training on the CPU, which is slower but steady. The status light shows which one is running.

## Still stuck?

[Report a bug](/docs/help/report-a-bug), or ask in [GitHub Discussions](https://github.com/pauloedspinho20/OpenAxe/discussions).
