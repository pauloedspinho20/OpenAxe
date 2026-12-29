---
title: Your data
description: Everything you make in OpenAxe stays on your computer. Here's where it lives, how to back it up and how to move it.
---

![Settings → Storage panel for model/IR cache management and full backup export/import](../../assets/screenshots/doc-settings-storage.webp)

OpenAxe has no accounts and no server. Your presets, scenes, MIDI mappings, models and impulse responses are stored on your own computer, and the app sends nothing about you anywhere. The only online service it talks to is [TONE3000](https://www.tone3000.com), and only if you connect it, to browse and download captures — or, when you explicitly click **Find matching tones** in **Search by Audio**, to upload the selected audio clip so Tone2Vec can find similar NAM A2 models. The [AI rig builder](/docs/presets-and-scenes#captures-for-an-ai-rig) can also read your own TONE3000 lists and search the catalog by itself for the gear in a rig, but only after you say yes. It sends the names of the gear, such as "Boss Metal Zone".

## Where it's stored

### In the browser

Everything is kept in that browser's site storage for `openaxe.pages.dev`: presets, scenes, MIDI mappings, set lists, your model library, saved loops and DI recordings, and the downloaded models, impulse responses and media files themselves.

This means:

- **Each browser has its own data.** Chrome and Firefox on the same computer don't share it.
- **Clearing site data deletes it.** "Clear browsing data", private windows and some cleanup tools remove it. [Back up](#back-up-and-restore) before you clear anything.
- Private or incognito windows start empty and forget everything when closed.

### Desktop app and plugin

The desktop app and the plugin share one data folder:

| System  | Folder                                                 |
| ------- | ------------------------------------------------------ |
| macOS   | `~/Library/Application Support/OpenAxe`                |
| Windows | `%APPDATA%\OpenAxe`                                    |
| Linux   | `~/.local/share/OpenAxe` (or `$XDG_DATA_HOME/OpenAxe`) |

So a preset saved in the desktop app is there when you open the plugin, and the other way round. Small preferences, such as your audio devices, latency and theme, are kept separately by each.

The files in that folder are stored under coded names. Use **Export** below rather than copying them by hand.

### Your TONE3000 sign-in

If you connect TONE3000, OpenAxe keeps a sign-in token so you stay connected:

- **Browser**: in the browser's storage for the site.
- **macOS**: in your Keychain.
- **Windows**: in Credential Manager.
- **Linux**: in a file only your user can read, under `~/.local/share/openaxe/secrets`.

## Back up and restore

Open **Settings → Storage → User Data**.

- **Export** saves everything to one file, `openaxe-backup-<date>.json`: presets with their scenes, the preset list, MIDI mappings, your TONE3000 library, the downloaded models and impulse responses, and your preferences. Media files (backing tracks, tabs), saved loops, DI recordings and your TONE3000 sign-in aren't included. [Export the loops](/docs/looper#keep-a-loop) you want to keep.
- **Import** loads a backup and **replaces everything** currently in the app, after you confirm with **Yes, Import & Replace Everything**. The app reloads when it's done.

Use this to move to another browser or computer, or between the web app and the desktop app.

:::caution[Not in the backup yet]
Block presets and set lists aren't included in the backup file yet. Note down any you rely on before moving or clearing data.
:::

### Single presets

To share or keep one preset, open the **Preset Manager** and use **Export**. You get a `<name>.json` file that **Import** loads on any OpenAxe.

### Captures

A model you train in CAPTURE can be **Saved to Library** (kept with your other models), **Loaded into Rig**, or saved as a file with **Download .nam**.

### Older versions

Version 0.24 changed what a preset is and starts fresh. Presets, backups and preset files from older versions can't be opened in it. See [Coming from an older version](/docs/presets-and-scenes#coming-from-an-older-version).

## Free up space or start over

In **Settings → Storage**:

- **Model/IR Cache → Clear Cache** deletes the downloaded model and IR files. Your library list and presets stay; files download again when you load them.
- **Local AI Model Cache → Clear AI Cache** deletes any quantized WebGPU AI model weights downloaded for the AI Rig Builder. Your descriptions are read on your own GPU and never leave your computer. To find missing captures, the builder reads your own TONE3000 lists and sends TONE3000 only the names of the gear: when you click **Search**, or by itself if you turned on **Settings → Tone3000 → Search for captures automatically**.
- **User Data → Delete** permanently deletes every preset, scene, MIDI mapping, library entry and cached file in this browser or app. Turn on **Also sign out of Tone3000** to remove the sign-in too. This can't be undone: export a backup first.

## Coming from NAM Web Studio

OpenAxe used to be called NAM Web Studio. The first time you open a current version, it copies your NAM Web Studio data across: presets, scenes and settings in the browser, and the TONE3000 sign-in on desktop. It checks the copy before removing the old data. If anything goes wrong, it keeps using the old data, so nothing is lost.
