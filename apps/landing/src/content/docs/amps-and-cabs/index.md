---
title: Amps & cabs
description: Load Neural Amp Modeler captures of amps, pedals and outboard gear, and impulse responses for cabinets.
---

![An Amp block selected in the inspector showing model loader, input/output levels and tone stack](../../../assets/screenshots/doc-amp-inspector.webp)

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

The model's own calibration is applied automatically.

**Cab**

![A Cab block selected in the inspector showing IR mix, low cut and high cut controls](../../../assets/screenshots/doc-cab-inspector.webp)

- **IR Mix**: how much of the cabinet you hear.
- **Low Cut** (20 Hz to 1 kHz) trims boom; **High Cut** (2 to 20 kHz) trims fizz.
- **Input** and **Output** levels.

To save processing on big models, lower **Settings → Sound → Neural Amp Modeler Quality**. It only affects models captured as "slimmable", such as most TONE3000 A2 captures.

## Model details

**Model Details** (**IR Details** on a cab) in the inspector shows where the model came from: its TONE3000 page, the gear, its creator, tags and license. **Tone Variants** lists the other captures in the same pack, such as other gain settings or sizes, to **Download** and **Load**.

## Make your own

Capture your own amp or pedal with [CAPTURE](/docs/capture).
