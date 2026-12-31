---
title: Presets & scenes
description: Save your rig as a preset, give it eight scenes with their own settings, and switch between them live without a gap.
---

A **preset** is your whole rig: blocks, cables, models and 8 scenes. A **scene** is one sound of that rig. All 8 scenes share the blocks and cables, and each has its own bypasses, effect settings, name and level, and picks one of 4 [channels](/docs/amps-and-cabs#channels-a-to-d) on every amp and cab. There is room for 512 presets.

Use scenes for the sounds of one song, such as clean, crunch and solo. Use another preset when you need a different layout, or more than 4 amps in one block.

## Switch

![The preset bar with the preset's name, REVERT and SAVE, and its eight scenes on the right](../../assets/screenshots/rig-scene-bar.webp)

<video src="/media/scenes-switch.webm" autoplay muted loop controls playsinline style="width: 100%; border-radius: 8px;"></video>

- **Scenes**: click **1** to **8** on the right of the preset bar, or press the keys <kbd>1</kbd> to <kbd>8</kbd>.
- **Presets**: click the arrows, or open **PRESETS** for the full list.
- **Hands-free**: [map scenes and presets to a footswitch](/docs/control/midi#map-a-footswitch-to-a-scene-or-preset), or switch with a [hand gesture](/docs/control/camera#gestures).

Changing scene has no gap: the rig keeps running, and delays and reverbs ring on. Changing preset builds another rig, so OpenAxe crossfades between the two, and the old delay and reverb tails ring for up to half a second.

## Set up a scene

What you change belongs to the scene you're on, except on blocks that load a model or an IR:

| Block                                                  | Bypass     | Knobs                                                                               |
| ------------------------------------------------------ | ---------- | ----------------------------------------------------------------------------------- |
| **Effects**, **Mixer**, **Synth**                      | This scene | This scene                                                                          |
| **Amp**, **Amp/Cab**, **Pedal**, **Outboard**, **Cab** | This scene | The [channel](/docs/amps-and-cabs#channels-a-to-d), and so every scene that uses it |

So to give a scene its own amp sound, first pick another channel, then turn the knobs or load a model.

**Edit**, or a right-click on a scene, opens its menu:

- **Name and level** also sets the scene's output level, for example to lift a solo.
- **Copy scene** and **Paste scene** copy every setting to another scene of the preset.
- **Revert scene** goes back to its last saved version.
- **Swap with** exchanges the scene you're on and the one you right-clicked.

To give several scenes the same settings for one block, right-click the block and choose **Copy settings to scenes**. On an amp or cab it's **Use channel A in scenes**, which puts those scenes on the same channel.

Adding, moving or removing a block changes all 8 scenes. A new block is on in all of them. When you add a second amp or cab, a message offers **Bypass in other scenes**, so each scene can use its own. You only need a second amp to play two at once: for one at a time, use channels. Settings that all scenes share, such as the preset's level and the link of a [Send and Return](/docs/rig/grid-and-cabling), are marked **All scenes**.

## Save

**SAVE** lights up when something differs from the saved preset, and stores all 8 scenes. **REVERT** goes back to the last save. Changing scene keeps your edits, so there is nothing to save first.

If you load another preset with unsaved changes, OpenAxe asks first: **CANCEL**, **DISCARD** or **SAVE & SWITCH**. Turn this off in **Settings → General → Warn about unsaved changes**. MIDI and gestures don't ask.

## The preset list

![The presets dialog with a saved rig preset](../../assets/screenshots/workflow-presets.webp)

**PRESETS** opens the list of 512 places. Here you can:

- **New Preset** starts with an empty grid in the first free place. Add blocks, then press **SAVE** in the preset bar to name and keep it.
- **Save Current** asks for a name, then saves the rig as a new preset in the first free place.
- **Load**, **Save** (replace with the current rig), **Rename**, **Delete** and ★ favourite a preset.
- The loaded preset's name is green, and its button reads **Loaded**.
- Add **Tags**, and find presets by name or tag.
- **Move** a preset to another place, or swap it with the one that is there. MIDI calls presets by their place.
- **Export** a preset as a `.json` file, and **Import** one.

Presets without a place are listed under **Unplaced**; **Place** puts one in the first free place.

## What a preset includes

A preset stores which models and IRs each block uses, up to 4 for each amp or cab, not the files themselves. On another computer, OpenAxe warns when a preset's models aren't downloaded there; load them again from the [catalog](/docs/amps-and-cabs/tone3000) or your files. The [backup](/docs/your-data#back-up-and-restore) carries everything.

## Starting points

On first launch, **GET STARTED** offers a starter rig of TONE3000 captures (3 presets with 14 scenes), an empty rig, or importing a backup. Under **More options** there are two effects-only presets, **Effects Rig** and **Tone Shaper**, that work offline.

## Build a rig with local AI

Click **AI RIG** in the preset bar (or **AI BUILDER** inside **PRESETS**) to generate a multi-scene preset from a text description — for example, _"Peavey 5150 with a tubescreamer for scene 1, and a delay and reverb for scene 2"_.

![The AI rig builder with a bass rig split into three paths, and the captures for its overdrive pedal at the side](../../assets/screenshots/doc-ai-rig-builder.webp)

1. **Describe** the rig in your own words, or start from one of the examples, then click **Generate rig**. The first time, the AI model downloads to your device.
2. **Review** the result. It's drawn with the same blocks and cables as the grid. Choose a scene to see which blocks are on and which paths are muted.
3. **Click a block** to change it: the capture of an amp, pedal or cab, the block preset of an effect, or the level and pan of each path at the Mixer. A block marked **!** still needs a [capture](#captures-for-an-ai-rig).
4. **Ask for changes** in the box below the rig, for example _"make the metal path quieter"_, and click **Refine**. Changes you made by hand to presets, captures and levels are kept as the starting point. A capture you chose is replaced only if you ask for other gear on that channel.
5. **Apply to rig** to play it without saving, or **Save preset** to keep it.

- **Free & local:** Runs directly on your GPU via WebGPU using an open-source local model — no API key or account needed.
- **Parallel paths:** Ask for a split and the rig gets up to 4 paths into a Mixer — for example, _"bass rig with a gate split into 3 paths: clean with EQ and compressor, a Darkglass preamp into an Ampeg amp, and a Metal Zone"_. Each scene can use only some of the paths; the others are muted at the Mixer.
- **A different amp per scene:** Name an amp for each scene, for example _"Peavey 5150 for scene 1 and a Marshall JCM 900 for scene 2"_, and they share one block, each on its own channel. To do it by hand, choose the scene, click the amp, pedal or cab, pick a channel from **A** to **D**, then click **Use** on a capture. An empty channel starts as a copy of the current one.
- **Same request, same rig:** With the downloaded AI model, the same description gives the same rig on the same device, unless you add captures of the gear it names. Your browser's built-in AI can still vary. To get something else, change the words or use **Refine**.
- **Checked against your request:** If the first rig leaves out an amp, effect or scene you named, the builder tries once more, and lists anything still missing above the rig.
- **Start over** goes back to your description. The rig stays until you generate a new one.
- **Storage control:** Reclaim cached AI model space anytime under **Settings → Storage → Local AI Model Cache**.

### Captures for an AI rig

The builder uses what you already have before it searches for more. For each amp, pedal and cab it looks in this order, and stops at the first match:

1. The captures on this device: downloaded, imported or made in CAPTURE.
2. The starter rig.
3. Your own [TONE3000](/docs/amps-and-cabs/tone3000) lists: downloads, favorites and uploads.
4. The TONE3000 catalog.

A capture on this device goes on its block right away. The others have to be downloaded, for which you need a TONE3000 account:

- **Search automatically:** The first time a rig needs captures, the builder asks if it can look in your TONE3000 lists and search the catalog by itself. It sends only the names of the gear, never your description. Change your answer in **Settings → Tone3000 → AI Rig Builder**. If you say no, click **Search** on a block.
- **Get captures** downloads the best match for every block that needs one. It first shows each capture with its creator and license. If one fails, the others still download, and you can try that one again from its block.
- **Use** puts one capture on the selected block. The list shows matches in the order above, and each says where it comes from. **Search** always searches the catalog too, for when you want something else.
- **Files:** When a capture has several files, the builder takes an Architecture 2 file in standard size if there is one. Choose another under **File**.
- **Browse TONE3000** opens the full catalog on the same search. Click **USE** on a capture to put it on the block and return to your rig.

You can apply or save a rig with captures missing. Those blocks stay empty until you choose one.

## Set lists

To play songs in order with a tone per song, use [set lists](/docs/practice/player#set-lists) in PLAYER and TABS, with [ToneLink](/docs/practice/player#tonelink) switching presets and scenes.

## Playing live

Before a gig:

- **Download your captures ahead of time.** A preset stores which `.nam` or IR it uses, not the file itself — make sure every capture in your set is in your local library (and test offline).
- **Map your footswitch once.** [MIDI mappings](/docs/control/midi) belong to the app, not to individual presets, so your switches do the same job across every song and travel in your [backup](/docs/your-data#back-up-and-restore).
- **Tune silently.** Opening the full-size [tuner](/docs/control/tuner) mutes the output until you close it.
- **Keep latency low.** On the desktop app, pick the smallest buffer in [Audio setup](/docs/audio-setup#latency) that runs without crackles.

## Coming from an older version

Before version 0.24, a scene was a list of 8 preset slots, and every slot loaded a whole preset. Now the 8 scenes are inside the preset, and version 0.24 starts fresh:

- **Presets, scenes and MIDI mappings from older versions aren't carried over.** You start with the starter presets.
- **Backups and preset files from older versions don't import.** OpenAxe tells you so and changes nothing.
- **Your captures, IRs and media stay** in your library.

Backups from the new version don't open in older ones, so update the desktop app and the plugin together.

:::caution[Check your footswitches]
Map your switches again before you play live. A switch for slots 1 to 8 now chooses scenes 1 to 8 of the current preset. To change preset, map one to **Next Preset** or to a preset's number.
:::
