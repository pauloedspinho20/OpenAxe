---
title: AI rig builder
description: Describe a guitar or bass rig in your own words and get a preset with blocks, cables, scenes and captures, made on your own device.
---

The AI rig builder turns a description into a preset with up to 8 scenes, for example _"Peavey 5150 with a tubescreamer for scene 1, and a delay and reverb for scene 2"_. It's free and runs an open-source model on your own GPU, in a browser with WebGPU. You don't need an account or an API key.

Open it with **AI RIG** in the preset bar, or **AI BUILDER** inside **PRESETS**.

![The AI rig builder before the first rig, with the description box, examples and the AI model](../../../assets/screenshots/doc-ai-rig-describe.webp)

## Build a rig

![The AI rig builder with a bass rig split into three paths, and the captures for its overdrive pedal at the side](../../../assets/screenshots/doc-ai-rig-builder.webp)

1. **Describe** the rig in your own words, or start from one of the examples, then click **Generate rig**. The first time, the AI model downloads to your device.
2. **Review** the result. It's drawn with the same blocks and cables as the grid. Choose a scene to see which blocks are on and which paths are muted.
3. **Click a block** to change it: the capture of an amp, pedal or cab, the block preset of an effect, or the level and pan of each path at the Mixer. A block marked **!** still needs a [capture](#captures-for-an-ai-rig).
4. **Ask for changes** in the box below the rig, for example _"make the metal path quieter"_, and click **Refine**. Changes you made by hand to presets, captures and levels are kept as the starting point. A capture you chose is replaced only if you ask for other gear on that channel.
5. **Apply to rig** to play it without saving, or **Save preset** to keep it.

**Start over** goes back to your description. The rig stays until you generate a new one.

If the first rig leaves out an amp, effect or scene you named, the builder tries once more, and lists anything still missing above the rig.

## What you can ask for

### Parallel paths

Ask for a split and the rig gets up to 4 paths into a Mixer — for example, _"bass rig with a gate split into 3 paths: clean with EQ and compressor, a Darkglass preamp into an Ampeg amp, and a Metal Zone"_. Each scene can use only some of the paths; the others are muted at the Mixer.

### A different amp per scene

Name an amp for each scene, for example _"Peavey 5150 for scene 1 and a Marshall JCM 900 for scene 2"_, and they share one block, each on its own channel. To do it by hand, choose the scene, click the amp, pedal or cab, pick a channel from **A** to **D**, then click **Use** on a capture. An empty channel starts as a copy of the current one.

### The same rig again

With the downloaded AI model, the same description gives the same rig on the same device, unless you add captures of the gear it names. Your browser's built-in AI can still vary. To get something else, change the words or use **Refine**.

## Captures for an AI rig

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

## Free up space

The AI model stays on your device after the first download. To delete it, use **Settings → Storage → Local AI Model Cache**. It downloads again the next time you generate a rig.
