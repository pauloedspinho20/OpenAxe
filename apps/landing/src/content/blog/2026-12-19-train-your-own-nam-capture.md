---
title: Train your own NAM capture in the browser
description: CAPTURE turns your own amp or pedal into a Neural Amp Modeler model, trained on your own computer. How it works, from the test signal to the .nam file.
date: 2026-12-19
tags: [capture, guide]
cover: ../../assets/screenshots/feature-capture.webp
coverAlt: The CAPTURE view after aligning a recording, with latency, correlation and drift diagnostics
---

A Neural Amp Modeler capture is a small neural network that has learned how one piece of gear changes a signal. Making one usually means installing a Python training setup. OpenAxe's CAPTURE view does the whole job in the app instead: record your gear, check the recording, train the model and save it, on your own computer. Nothing is uploaded.

## Record the gear

Training needs two recordings of the same signal: the dry test signal, and the same signal after it has been through your gear. There are two ways to get them.

**Re-amp it live.** In the browser or the desktop app, connect an output of your interface to the gear's input, and the gear's output back to an input. OpenAxe plays a test sweep through it and records the return. A **safety probe** runs first: it plays a quiet tone, then one at your chosen level, and checks for feedback and headroom before the real sweep.

**Or bring a WAV pair.** Download the reference signal, play it through your gear in any DAW, and drop the reference and your recording into CAPTURE. Any common bit depth and sample rate works.

> **Protect your ears and your gear.** Re-amping sends a loud signal out of your interface. Turn your monitors down, and use a reamp box or attenuator where your gear expects an instrument-level or speaker-level signal.

## Check the alignment

A model can only learn from recordings that line up to the sample. The test sweep has timing clicks built in, so OpenAxe measures the latency itself, then shows you how well the two recordings match, any clock drift between playback and recording, the peaks and the noise floor. If it finds clipping, record again at a lower level. If your gear flips polarity, it tells you.

## Train

Pick a model size and how long to train, and press start. OpenAxe trains on your graphics card through WebGPU, or on the processor in a background worker when WebGPU isn't available. Model sizes go from tiny **Nano** models to the classic **Standard** WaveNet, plus the newer **A2** architecture.

You watch the error fall as it trains. A small model trains in minutes; a Standard model on two minutes of audio takes about 20 seconds per epoch on an Apple-silicon Mac. Progress is saved after every epoch, so a closed tab can **resume**, and **Stop & Keep Best** ends early with the best result so far.

## Listen, then keep it

**Play A/B** loops a clip and switches between your hardware recording and the trained model, so you can hear how close it is. Then load it straight into the rig, save it to your library, or download the `.nam` file. It's a standard Neural Amp Modeler model, so any NAM player can load it, and you can share it on TONE3000.

## Try it

Open the **CAPTURE** view in [the app](https://openaxe.pages.dev). **LOAD DEMO** loads an example pair if you want to see the whole flow before you plug anything in. The [CAPTURE guide](/docs/capture) covers every control, and the [developer notes on training](/docs/dev/capture-training) explain how the trainer works.
