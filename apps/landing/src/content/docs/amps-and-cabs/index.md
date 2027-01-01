---
title: Amps & cabs
description: Load Neural Amp Modeler captures of amps, pedals and outboard gear, and impulse responses for cabinets, with 4 channels in every block.
---

![An Amp block selected in the inspector showing its knobs, channels A to D, model loader and levels](../../../assets/screenshots/doc-amp-inspector.webp)

OpenAxe's amps aren't simulations designed by hand. They're **captures**: Neural Amp Modeler models trained on real gear, played back by the open-source Neural Amp Modeler engine. Cabinets are **impulse responses** (IRs) of real speaker cabinets.

## The blocks

| Block        | Loads        | For                                         |
| ------------ | ------------ | ------------------------------------------- |
| **Amp**      | `.nam` model | An amp head or preamp, without a cabinet    |
| **Amp/Cab**  | `.nam` model | An amp captured through its cabinet and mic |
| **Pedal**    | `.nam` model | A drive, fuzz or boost pedal                |
| **Outboard** | `.nam` model | Studio gear: compressors, preamps, tape     |
| **Cab**      | `.wav` IR    | A speaker cabinet and mic                   |

Pair an **Amp** with a **Cab**. An **Amp/Cab** already includes one.

## Load a model

- **From TONE3000**: press **MODELS** in the inspector to search thousands of free community captures. See [TONE3000](/docs/amps-and-cabs/tone3000).
- **From a file**: press **UPLOAD NAM** (or **UPLOAD IR** on a cab) and choose a file.
  - Models: `.nam`, up to 32 MB. Standard WaveNet (A1), A2, LSTM and other Neural Amp Modeler architectures load.
  - IRs: `.wav`, up to 8 MB. Any sample rate; stereo IRs are mixed to mono, and anything past 10 seconds is trimmed. Every IR is levelled, so switching cabs doesn't jump in volume.

Models captured at any sample rate are converted to yours. Files you load are saved on your computer and travel in your [backup](/docs/your-data#back-up-and-restore).

## The controls

**Amp, Amp/Cab, Pedal and Outboard**

- **Input** and **Output**: how hard you drive the model, and its level to the next block.
- **Bass**, **Mid**, **Treble** and **Presence**: a ±12 dB tone stack after the model.
- **Match** (Loudness), in **Model Details**: plays every capture about equally loud, so you compare their tone and not their volume. It is off until you press it, and each channel has its own. To have it on in every block you add, turn on **Match new blocks** in [Settings → Sound](/docs/settings). An amp gets a fixed loudness; a pedal or outboard comes out as loud as what goes in. **Output** still works on top.

The model's own calibration is applied automatically.

**Cab**

![A Cab block selected in the inspector showing IR mix, low cut and high cut controls](../../../assets/screenshots/doc-cab-inspector.webp)

- **IR Mix**: how much of the cabinet you hear.
- **Low Cut** (20 Hz to 1 kHz) trims boom; **High Cut** (2 to 20 kHz) trims fizz.
- **Input** and **Output** levels.

To save processing on big models, lower **Settings → Sound → Neural Amp Modeler Quality**. It only affects models captured as "slimmable", such as most TONE3000 A2 captures.

## Channels A to D

Each of these blocks has 4 channels, **A** to **D**. A channel has its own model or IR and its own knobs, so one **Amp** block can hold your clean, crunch and lead amps.

![The channels of an Amp block in Model Details, each with its model and the scenes that use it](../../../assets/screenshots/doc-amp-channels.webp)

- **Pick a channel** with the letters in the inspector. The [scene](/docs/presets-and-scenes) you're on now uses it; the other scenes keep theirs.
- **A channel you haven't used** has a dashed outline. It starts as a copy of the one you were on.
- **Changing scene** changes the channel with no gap in the sound.

When a block uses more than one channel, its letter shows on the grid.

:::caution[A knob change is heard in every scene on that channel]
The knobs belong to the channel, not to the scene. If scenes 1, 3 and 4 use channel A, turning up the bass on A changes all three. Point at a letter to see its scenes, or open **Model Details**. To change one scene only, put it on another channel first. Bypass always belongs to the scene.
:::

### Copy, swap and clear

**Model Details** (**IR Details** on a cab) lists the 4 channels with their models and scenes. Press the button at the end of a row, or right-click a letter in the inspector:

- **Use A in scenes** puts other scenes on the channel you're on.
- **Copy** and **Paste** copy the model and knobs to another channel of the same block.
- **Swap with** exchanges two channels. Scenes keep their letter, so they change sound.
- **Clear** empties a channel that no scene uses.

Channels you don't hear use memory, but no processing power. During a change, the old and new channel both run for a moment. On a slow computer or phone, a scene that changes two or more amps at once can crackle.

## Model details

![Model Details in two columns: the channels, controls and tone variants on the left, and a sample capture's picture and description on the right](../../../assets/screenshots/doc-model-details.webp)

**Model Details** (**IR Details** on a cab) in the inspector shows where the model came from: its TONE3000 page, the gear, its creator, tags and license. **Tone Variants** lists the other captures in the same pack, such as other gain settings or sizes, to **Download** and **Load**. Turn on **Simple names** to leave out the words that all their names repeat; OpenAxe remembers it.

## Make your own

Capture your own amp or pedal with [CAPTURE](/docs/capture).
