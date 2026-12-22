---
title: Presets & scenes
description: Save your rig as a preset, give it eight scenes with their own settings, and switch between them live without a gap.
---

A **preset** is your whole rig: blocks, cables, models and 8 scenes. A **scene** is one sound of that rig. All 8 scenes share the blocks and cables, and each has its own bypasses, effect settings, name, colour and level, and picks one of 4 [channels](/docs/amps-and-cabs#channels-a-to-d) on every amp and cab. There is room for 512 presets.

Use scenes for the sounds of one song, such as clean, crunch and solo. Use another preset when you need a different layout, or more than 4 amps in one block.

## Switch

![The preset bar with the preset's name, REVERT and SAVE, above its eight scenes](../../assets/screenshots/rig-scene-bar.webp)

<video src="/media/scenes-switch.webm" autoplay muted loop controls playsinline style="width: 100%; border-radius: 8px;"></video>

- **Scenes**: click **1** to **8** under the preset's name, or press the keys <kbd>1</kbd> to <kbd>8</kbd>.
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

- **Name, colour and level** also sets the scene's output level, for example to lift a solo.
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

- **Save Current** the rig as a new preset.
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

## Set lists

To play songs in order with a tone per song, use [set lists](/docs/practice/player#set-lists) in PLAYER and TABS, with [ToneLink](/docs/practice/player#tonelink) switching presets and scenes.

## Playing live

Before a gig:

- **Download your captures ahead of time.** A preset stores which `.nam` or IR it uses, not the file itself — make sure every capture in your set is in your local library (and test offline).
- **Map your footswitch once.** [MIDI mappings](/docs/control/midi) belong to the app, not to individual presets, so your switches do the same job across every song and travel in your [backup](/docs/your-data#back-up-and-restore).
- **Tune silently.** Opening the full-size [tuner](/docs/control/tuner) mutes the output until you close it.
- **Keep latency low.** On the desktop app, pick the smallest buffer in [Audio setup](/docs/audio-setup#latency) that runs without crackles.

## Coming from an older version

Before version 0.24, a scene was a list of 8 preset slots, and every slot loaded a whole preset. Now the 8 scenes are inside the preset. OpenAxe moves your presets the first time you open the new version, and they sound the same:

- **An old scene whose presets had the same blocks** is now one preset. Its slots are the scenes, and different amps, models or IRs become [channels](/docs/amps-and-cabs#channels-a-to-d) of one block, up to 4.
- **More than 4 settings of the same amp or cab** need a second copy of the block next to the first. Each scene switches on one of the two.
- **An old scene that mixed different rigs**, or more than 4 models in one block, is split into several presets, one for each rig.

A report shows where everything went.

:::caution[Check your footswitches]
A switch that chose slots 1 to 8 now chooses scenes 1 to 8 of the current preset. Where an old scene was split, some of its sounds are in another preset, so the same switch can give a different sound. Look up those scenes in the report before you play live, and map a switch to **Next Preset** or to the preset's number.
:::

Your old presets, scenes and MIDI mappings are kept. In **Settings → Storage → Presets from before 8 scenes** you can:

- **What Moved** shows the report again.
- **Export Old Copy** saves a file that older versions can import.
- **Restore** converts the old copy again. This replaces the presets you have now.
- **Delete Old Copy** removes it for good.

Old backups and preset files still import. Backups from the new version don't open in older ones, so update the desktop app and the plugin together.
