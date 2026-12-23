---
title: Install the plugin
description: Load OpenAxe in your DAW as a VST3, CLAP or AU plugin, with the same rig, presets and models as the app.
---

The plugin puts the OpenAxe rig in your DAW, with the same interface as the app. It's in **beta**.

| System  | Formats                                                                                                                            |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| macOS   | VST3, CLAP, AU                                                                                                                     |
| Windows | VST3, CLAP                                                                                                                         |
| Linux   | Not in the current releases. Use the [desktop app](/docs/getting-started/desktop) or the [web app](/docs/getting-started/browser). |

The plugin has the **RIG**, **VISUALS** and **CAPTURE** views (Capture imports a WAV pair; it can't re-amp through your DAW). THEORY, TABS, PLAYER and the [Global Mixer](/docs/rig/global-mixer) are in the app only, and the plugin has one input and one output. Your DAW owns the audio devices, sample rate and buffer size, so the plugin has no settings for them.

## Install

Get the plugin from the **[download page](/download)**: pick your operating system and **Plugin**. It's a `.zip` with the plugin bundles inside.

### macOS

1. Extract the `.zip`.
2. Copy each bundle into its folder in your user Library:

   | Bundle                   | Folder                                |
   | ------------------------ | ------------------------------------- |
   | `OpenAxe.vst3`           | `~/Library/Audio/Plug-Ins/VST3`       |
   | `OpenAxe.clap`           | `~/Library/Audio/Plug-Ins/CLAP`       |
   | `OpenAxe.component` (AU) | `~/Library/Audio/Plug-Ins/Components` |

   In Finder, **Go → Go to Folder…** and paste the path. Create the folder if it doesn't exist.

3. The bundles aren't notarized, so macOS may block them. Remove the download quarantine in Terminal:

   ```sh
   xattr -dr com.apple.quarantine ~/Library/Audio/Plug-Ins/VST3/OpenAxe.vst3 ~/Library/Audio/Plug-Ins/CLAP/OpenAxe.clap ~/Library/Audio/Plug-Ins/Components/OpenAxe.component
   ```

4. Rescan plugins in your DAW.

### Windows

1. Extract the `.zip`.
2. Copy `OpenAxe.vst3` to `C:\Program Files\Common Files\VST3` and `OpenAxe.clap` to `C:\Program Files\Common Files\CLAP`. Windows asks for administrator permission.
3. Rescan plugins in your DAW.

## Load it in your DAW

OpenAxe is an **audio effect** (an amp), not an instrument. Put it on the track your guitar or bass is recorded on, and turn on input monitoring to play through it.

To play the synth, or to control OpenAxe and its [Looper](/docs/looper) from a MIDI keyboard or controller, send MIDI to the plugin. Each DAW does this differently:

- **REAPER**: insert OpenAxe on the guitar track. Arm a MIDI input on that track, or drag a **Route** from a MIDI track to it.
- **Ableton Live**: put OpenAxe on the audio track. On a MIDI track, set **MIDI To** to that audio track, then **OpenAxe**.
- **Logic Pro**: the AU is a MIDI-controlled effect. Create a **Software Instrument** track and load it from the instrument slot under **AU MIDI-controlled Effects → OpenAxe**. Choose your guitar track in the plugin header's **Side Chain** menu to feed it audio.

Factory presets appear in your DAW's preset menu, and your DAW can automate OpenAxe's master level and mute.

## Presets and scenes in the plugin

Your DAW project stores the whole rig with its 8 [scenes](/docs/presets-and-scenes) and the [channels](/docs/amps-and-cabs#channels-a-to-d) of its amps and cabs, and reopens on the scene that was active.

To change scene from the timeline or a footswitch, send the plugin MIDI and [map it](/docs/control/midi#map-a-footswitch-to-a-scene-or-preset). Scenes change with the plugin's window closed too, and so do the channels they use. There is no separate MIDI or automation control for channels. Presets need the window open, and take a moment because another rig loads.

## Your data in the plugin

The plugin and the desktop app share one data folder, so presets, scenes and models you make in one are in the other. Update both at the same time: an older one can't open presets saved by a newer one. Small preferences, like the theme, are kept separately by each. See [Your data](/docs/your-data).

## Next

- [Your first sound](/docs/getting-started/first-sound)
- [Troubleshooting](/docs/help/troubleshooting) if the plugin doesn't show up or doesn't load
