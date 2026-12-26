---
title: CAPTURE
description: Capture your own amp or pedal and train a .nam model of it on your own computer, from a recorded WAV pair or by re-amping your gear live.
---

CAPTURE turns your own amp, pedal or preamp into a Neural Amp Modeler model. You play a test signal through the gear, record what comes back, and OpenAxe trains a model on your computer. Nothing is uploaded. CAPTURE is in the browser, the desktop app and the plugin.

![CAPTURE training a model, with the error curve falling](../../assets/screenshots/feature-capture.webp)

It works in four steps: **1. CAPTURE**, **2. ALIGNMENT**, **3. TRAIN** and **4. SAVE**. Each opens once the one before it is done, and OpenAxe moves on by itself when a step finishes. The badge at the top shows whether training will use your graphics card (**WebGPU Ready**) or the processor (**CPU Worker Fallback**).

:::caution[Protect your ears and your gear]
Re-amping sends a loud test signal out of your interface. Turn your monitors down, and use a reamp box or attenuator wherever the gear expects an instrument-level or speaker-level signal.
:::

## 1. Record the gear

![CAPTURE Step 1: choose between hardware re-amp, importing a WAV pair, or loading the demo pair](../../assets/screenshots/capture-source.webp)

### From a WAV pair

Use this if you record in a DAW, or in the plugin.

1. Press **DOWNLOAD REFERENCE** to get the test signal: an 18-second, 48 kHz sweep with timing clicks.
2. In your DAW, play it out through your gear and record what comes back, sample-aligned with the original.
3. Drop the reference on **Input · Dry Reference** and your recording on **Output · Recorded Gear**.

Both files are WAV: 8, 16, 24 or 32-bit PCM, or 32 or 64-bit float, at any sample rate. Stereo files are mixed to mono. Analysis starts as soon as both are loaded.

To try it first, **LOAD DEMO** loads a short example pair.

### By re-amping live (Hardware Re-Amp)

The browser and desktop app can play the test signal and record the return themselves. In the plugin, record in your DAW instead.

1. Connect an output of your interface to the gear's input, and the gear's output to an input of your interface.
2. Power on OpenAxe. Choose **Send Output** and **Return Input**, a **Sweep Duration** (6, 18 or 45 seconds) and a **Send Level**.
3. Press **SAFETY PROBE**. It plays a quiet tone, then one at your send level, to check for feedback and headroom. Fix whatever it reports.
4. Press **RECORD SWEEP**. Your monitors are muted while it records. **ABORT** stops it.

There's no separate latency step: the timing clicks in the sweep measure it.

## 2. Check the alignment

**Alignment & Diagnostics** shows the latency it found, how well the recording matches (correlation), clock drift, peaks, the noise level (SNR) and loudness.

- If it warns about clipped samples, record again with a lower level.
- Nudge the timing with **-1 smp**, **+1 smp** or **Auto**.
- **Invert Polarity** if your gear flips the signal; the analysis tells you when it thinks so.
- **Correct Clock Drift** is on by default. It fixes small timing drift between the play and record clocks.

**Export Aligned WAVs** saves the lined-up pair, for training elsewhere.

## 3. Train

1. Choose an **Architecture family**:
   - **A1**: classic NAM WaveNet, from **Nano** to **Standard**. **Feather** is the default.
   - **A2**: the newer architecture used by TONE3000, in **A2-Lite**, **A2-Full** or **A2 (Lite + Full)**. The Lite + Full model is "slimmable": the **Neural Amp Modeler Quality** setting can trade accuracy for speed.
2. Choose **Epochs**: from **20 (Quick preview)** to **400 (Max, slow)**. **80 (Standard)** is the default.
3. Choose a **Compute Backend**: **Auto**, **WebGPU (GPU)** or **CPU (Web Worker)**. The desktop app on macOS and Linux can also use the **Local Python NAM CLI** if `nam-full` is installed (A1 only).
4. Press **Start Training**.

Watch the error curve: **Fit Quality** reads **Studio** (below 0.01), **Good**, **Fair** or **High Error**. Training can take from minutes to hours: a Standard model on two minutes of audio takes about 20 seconds per epoch on an Apple-silicon Mac.

- Keep the tab visible: browsers slow down background tabs.
- **Stop & Keep Best** ends training early and keeps the best epoch so far.
- Progress is saved after every epoch. If the page closes, **Resume** carries on, as long as you train on the same audio.

## 4. Audition and save

- **Play A/B** loops a clip and switches between **A: Hardware** (your recording) and **B: Trained NAM**, so you can compare.
- Fill in the details: **Model Name**, **Modeled By**, **Gear Make**, **Gear Model**, **Gear Type**, **Tone Type**, and the send and return levels if you know them.
- **Load into Rig** loads the model into the first amp, pedal or outboard block on the grid.
- **Save to Library** keeps it in your [library](/docs/amps-and-cabs/tone3000#your-library).
- **Download .nam** saves the file, to share or upload to TONE3000.

The file is a standard `.nam` model that any Neural Amp Modeler player can load.
