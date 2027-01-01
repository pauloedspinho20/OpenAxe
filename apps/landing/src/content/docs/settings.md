---
title: Settings
description: Every tab of the Settings dialog, and what each setting does.
---

![The Settings dialog on the Audio tab showing device routing and engine diagnostics](../../assets/screenshots/doc-settings-audio.webp)

Open **Settings** from the gear button in the header (on a phone, from **Tools**). Press **?** in the dialog for a guided tour, and <kbd>Esc</kbd> to close it. It reopens on the tab you used last.

| Tab                   | What's in it                                               |
| --------------------- | ---------------------------------------------------------- |
| [Audio](#audio)       | Input, output, buffer size and diagnostics                 |
| [Sound](#sound)       | Amp model quality and the sound used to play tabs          |
| [MIDI](#midi)         | MIDI access, your devices and an activity monitor          |
| [Camera](#camera)     | Camera tracking, mappings and gestures (not in the plugin) |
| [General](#general)   | Unsaved-changes warning, theme, startup and updates        |
| [Tone3000](#tone3000) | Your TONE3000 account and library import                   |
| [Storage](#storage)   | Backup, restore, cache and deleting your data              |

## Audio

- **Audio Input**: **Device** and **Channel**. In the plugin, only **Channel**: which channels of the DAW track reach the rig.
- **Audio Output**: **Device** and **Channel**. Not every browser can choose an output device.
- **Buffer Size / Latency** (desktop app): **Low latency (smallest buffer)**, **Balanced** or **Safe (largest buffer, most stable)**. Press **Restart Audio Engine** to apply it. In the browser, latency is chosen on the start screen instead.
- **Diagnostics**: engine state, sample rate, latency, and how many amps and cabs are loaded.

The channel choices are explained in [Audio setup](/docs/audio-setup).

## Sound

![Settings → Sound tab with Neural Amp Modeler quality, the 2x oversampling and Match new blocks switches and the Tab MIDI SoundFont selector](../../assets/screenshots/doc-settings-sound.webp)

- **Neural Amp Modeler Quality**: from 1% to 100% (the default). Lowering it saves processing on models captured as "slimmable", such as most TONE3000 A2 captures; other models aren't affected. It applies straight away to every loaded model.
- **2x oversampling** (off by default): runs every capture at twice its sample rate. High notes through a high-gain capture can pick up harsh overtones that are out of tune, called aliasing, and this removes most of them. It doubles the CPU each capture uses and adds 0.5 ms of latency, and audio pauses for a moment when you switch it. In the plugin each instance has its own, saved with your project.
- **Match new blocks** (off by default): every amp, pedal, outboard or space block you add starts with [Match](/docs/amps-and-cabs) on, so captures play about equally loud. Blocks already on the grid and saved presets keep their own setting.
- **Tab MIDI Sound Engine** (not in the plugin): the sound TABS plays notation with. **Built-in (Sonivox)** is the default; **HD SoundFont** uses an SF2 or SF3 bank. Download GeneralUser GS, MuseScore General or FluidR3 Mono from the **SoundFont Library**, or **Import .sf2 / .sf3** of your own.

## MIDI

![Settings → MIDI tab showing hardware device cards and the live Activity Monitor](../../assets/screenshots/doc-settings-midi.webp)

- **Hardware MIDI Access**: **Enable MIDI Access**, then **Open MIDI Mappings…** for MIDI Learn, and **All Notes Off** for stuck synth notes.
- **MIDI Input Devices**: one card per controller, with **Enable**, **Label**, **Channel** and **Routing**. **Forget** removes a disconnected one.
- **Activity Monitor**: the last 100 messages received, with **Pause** and **Clear**.

See [MIDI control](/docs/control/midi).

## Camera

![Settings → Camera panel with tracking preview, framing hints, RIG control and gesture mappings](../../assets/screenshots/doc-settings-camera.webp)

The camera preview and framing hints, **Learn my range**, quality, what happens when tracking is lost, live movement meters, **RIG control** (arming, gesture preset switching, synth expression, ready-made mappings), **THEORY & posture**, and **Send gestures as MIDI**. Not in the plugin.

See [Camera control](/docs/control/camera).

## General

![Settings → General tab with finish, unsaved-changes guard, updates and guided tours](../../assets/screenshots/doc-settings-general.webp)

- **Warn about unsaved changes** (on by default): switching or loading a preset asks first when the current one has unsaved changes. Off, changes are discarded without asking; **SAVE** still lights up.
- **Appearance → Finish**: **Carbon (dark)** or **Aluminum (light)**. The same as the **Theme** switch in the header.
- **Power on muted** (not in the plugin): **POWER ON** starts with the output muted; press **MUTE** on the output rail to hear the rig.
- **Updates**: **Check for updates** (on by default) asks the download site for the latest version number when the app starts and once a day. Nothing about you or your rig is sent. **Check now** asks right away.
- **Reset guided tours**: the welcome walkthrough runs again.

## Tone3000

![Settings → Tone3000 tab with the account connection, the catalog of every model type and the AI Rig Builder](../../assets/screenshots/doc-settings-tone3000.webp)

- **Tone3000 Account**: **Connect Tone3000** or **Disconnect**. Connect once to search the catalog and download models; models you've already downloaded load without it.
- **Catalog**: **Browse All Models** opens the TONE3000 catalog on every type of model at once, with your library, favorites and own models. **Type** narrows it to one. **Simple tone variant names** lists a tone's files without the words all their names share.
- **Factory Pack**: **Download Factory Pack** fetches the starter rig's captures.
- **AI Rig Builder → Search for captures automatically**: lets the [AI rig builder](/docs/presets-and-scenes#captures-for-an-ai-rig) look in your own TONE3000 lists, then search the catalog, by itself for the captures a rig needs. Only the names of the gear are sent. Off until you turn it on here or in the builder.
- **Import Account Tones**: bring your TONE3000 models into your library: **All**, **Downloaded**, **Favorited** or **My models**.

See [TONE3000](/docs/amps-and-cabs/tone3000).

## Storage

![Settings → Storage panel for model/IR cache management and full backup export/import](../../assets/screenshots/doc-settings-storage.webp)

- **Model/IR Cache**: how many files are stored, and **Clear Cache** to delete downloaded model and IR files (your library and presets stay).
- **User Data**: **Export** a backup, **Import** one (it replaces everything), or **Delete** everything.

See [Your data](/docs/your-data).
