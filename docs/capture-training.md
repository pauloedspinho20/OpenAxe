# Capture & `.nam` training

The **CAPTURE** view turns a recording of your gear into a Neural Amp Modeler
(`.nam`) model that the rig, the desktop app and the plugin can load. It
runs entirely on your machine: alignment in the C++ core (WASM on the web,
native on desktop), training on your GPU through WebGPU or on the CPU in a
Web Worker. Nothing is uploaded.

This page covers how to use it, how each step works, and where the code is.
For the third-party quirks it works around, see
[known-issues.md](./known-issues.md).

- [Quick start](#quick-start)
- [The four steps](#the-four-steps)
- [Recording a good capture](#recording-a-good-capture)
- [Alignment in detail](#alignment-in-detail)
- [Training in detail](#training-in-detail)
- [The exported `.nam`](#the-exported-nam)
- [Troubleshooting](#troubleshooting)
- [Compatibility with NAM and Tone3000](#compatibility-with-nam-and-tone3000)
- [Code map](#code-map)

## Quick start

1. Open **CAPTURE**. Step 1, **Audio Pair**, is shown.
2. Either:
   - **Import WAV Pair**: drop the dry signal you played into the gear
     (_Input · Dry Reference_) and what came back (_Output · Recorded Gear_).
     Best results come from re-amping **Download Reference WAV** (18 s).
   - **Hardware Re-Amp**: let the app play the reference through your
     interface and record the return (see
     [Recording a good capture](#recording-a-good-capture)).
3. When both files are in, the pair is analysed and the view moves to
   **Alignment**. Check the numbers, then press **Train →**.
4. Pick a family (**A1** or **A2**), an architecture and an epoch count,
   then press **Start Training**. When it finishes the view moves to
   **Audition & Save**.
5. Compare hardware and model with **Play A/B**, fill in the metadata, then
   **Load into Rig**, **Save to Library** or **Download .nam**.

**Load Demo Pair** loads a synthetic amp (re-amped reference, 96-sample
delay) to try the flow without gear.

## The four steps

The steps are tabs (`ButtonGroup` in `tablist` mode). Only the current step
is shown, with **←** / **→** buttons at the bottom. A step is locked until
the one before it is done, and a ✓ marks finished steps:

| Step               | Opens when               | Moves on by itself when    |
| ------------------ | ------------------------ | -------------------------- |
| 1. Audio Pair      | always                   | a valid analysis completes |
| 2. Alignment       | both WAVs are loaded     |                            |
| 3. Train           | the analysis is valid    | training finishes          |
| 4. Audition & Save | a model has been trained |                            |

Every step stays mounted while hidden, so a running training, a playing A/B
or typed metadata survive a look at another step. Loading new files sends
you back to the last step that is still reachable.

## Recording a good capture

### What to record

The best input is **our reference WAV** (Download Reference WAV, or what
Hardware Re-Amp plays). It is built for analysis:

| Part                     | Length          | Purpose                                                  |
| ------------------------ | --------------- | -------------------------------------------------------- |
| Lead silence             | 0.2 s           | noise floor                                              |
| Calibration bursts       | 3 clicks, 0.4 s | exact latency (sharp sinc pulses, middle one inverted)   |
| Log chirp 45 Hz → 12 kHz | ¼ of the body   | full-band response                                       |
| Pink noise at 3 levels   | ¼ of the body   | dynamics: −14, −6 and −1.4 dB steps                      |
| Synthetic plucked notes  | ½ of the body   | guitar-like transients at four velocities                |
| Calibration bursts       | 0.4 s           | the same clicks again, to measure clock drift            |
| Tail silence             | 0.7 s           | room for up to 0.5 s of latency plus the gear's ring-out |

Sweeps shorter than 3 s keep a 0.2 s tail so they still have content. The
generator lives in the core (`GenerateReferenceSweep` in
`packages/core/src/dsp/capture_align.cpp`), with a TypeScript copy for when
WASM can't load.

**Any other dry/wet pair also works**, such as a DI track and its re-amped
track from a song. The app recognises that it isn't the reference and
treats latency and drift more carefully (see
[Alignment in detail](#alignment-in-detail)). Longer and more varied
material trains better: a minute or more of real playing is a good target.

### File requirements

- WAV: 8/16/24/32-bit PCM, 32/64-bit float, or `WAVE_FORMAT_EXTENSIBLE`.
- Mono or stereo; channels are averaged to mono. A silent channel halves the
  level, which doesn't affect the model's tone.
- Any sample rate; everything is resampled to **48 kHz** (Lanczos, a = 8).
- Both files should start at the same moment. Record the output for at
  least as long as the input was played.
- Avoid clipping. The analysis counts samples at or above −0.01 dBFS and
  warns about them.

### Hardware Re-Amp

Hardware Re-Amp plays the reference out of one interface channel and records
the return on another, in one duplex stream so both share one clock.

1. Pick **Send Output** and **Return Input** channels, the **sweep length**
   (6 s Quick, 18 s Standard, 45 s Extended) and the **send level** (0 to
   −18 dB).
2. Run the **probe** first. It plays twice:
   - at −24 dBFS, to catch a feedback loop (return already hot) or a broken
     cable (return below −60 dBFS) before anything loud is sent;
   - at your chosen send level, to check headroom. A return peak at or above
     −1 dBFS (0.891) says lower the send or input gain; below −30 dBFS
     (0.0316) says raise the input gain.
3. Record. The pair loads into step 1 and is analysed.

On the web this uses an AudioWorklet duplex; on desktop the native
miniaudio engine (power the audio engine on first). In the plugin, routing
belongs to the DAW: record there and use Import WAV Pair.

## Alignment in detail

The analysis (`AnalyzeCapturePair`, exposed as `openaxe_capture_analyze`)
reports:

| Metric           | Meaning                                                                                  |
| ---------------- | ---------------------------------------------------------------------------------------- |
| Latency          | samples to remove from the start of the output so it lines up with the input (see below) |
| Correlation      | peak normalised cross-correlation; low through heavy distortion, which is normal         |
| Clock drift      | how much the latency grows from start to end, when it can be measured                    |
| Peaks (In / Out) | peak level of each file, flagged when clipped                                            |
| Output SNR       | output level against its noise floor (50 ms windows)                                     |
| Loudness         | K-weighted loudness of the recording (display only; the `.nam` gets NAM's own figure)    |

### Latency

- **On our reference**, the calibration bursts give the exact onset, and that
  latency is removed automatically. A filtering amp can make it read a
  sample later than the true delay; that is real group delay and trains
  best (tested over 94–97 samples on the demo amp).
- **On any other pair**, the number is a cross-correlation peak. Through
  distortion and a cab that peak sits _after_ the sound starts (where the
  cab's energy lands), so removing it would ask the model to predict the
  output before it hears the input. The app therefore **leaves the latency
  in** (`autoDelaySamples` returns 0) and shows the measured value only as a
  hint. The model's receptive field (4,093 samples, about 85 ms) absorbs
  any normal latency. On a real DI/amp song pair, validation ESR rose
  steadily with the shift removed: 0.490 at 0, 0.577 at the measured
  "best" correlation lag of 74, 0.676 at the head-window estimate of 172.
  NAM's own trainer does the same: without a known latency it uses 0.

Use **−1 smp / +1 smp** to adjust by hand, and **Auto** to go back to the
default. Only dial latency in on a non-reference pair if your recording has
a large known interface delay (say, several hundred samples).

**Invert Polarity** is set automatically when the correlation is negative.

### Clock drift

Drift happens when playback and recording run on different clocks (two
interfaces, or a re-amp box with its own converter). The output then
slowly slides against the input.

- **On our reference**, drift is the latency difference between the start
  and end burst trains. Because both are the same clicks, a filter's delay
  cancels out.
- **On other pairs**, it compares the first ~5 s with the last quarter
  (up to ~2.7 s), and only reports drift when **both windows correlate at
  0.9 or more**. Through distortion the peaks wander by tens of samples, so
  a lower correlation reports 0 rather than a false number.

When drift of at least 1 sample is measured, **Correct Clock Drift** (on by
default) resamples the output with a windowed-sinc interpolator (Blackman,
16 taps a side) so it lines up from start to end. Drift beyond 4 samples
also shows a warning. Using one interface for both directions avoids drift
altogether.

## Training in detail

### Architectures

The **A1 / A2** switch picks the family; the Architecture list then shows
that family's networks.

#### A1

NAM's standard two-array WaveNet presets (the neural-amp-modeler
v0.10–0.12 networks most models in circulation use), with identical weight
counts and a receptive field of 4,093 samples:

| Preset   | Channels | Weights | Good for                                |
| -------- | -------- | ------- | --------------------------------------- |
| Nano     | 4 / 2    | 842     | quick tests, lowest CPU                 |
| Feather  | 8 / 4    | 3,026   | pedals, clean and crunch amps (default) |
| Lite     | 12 / 6   | 6,554   | detailed high-gain                      |
| Standard | 16 / 8   | 13,802  | the full NAM model; best fit, most CPU  |

Nano, Feather and Lite split the dilations across the two arrays
(1…64, then 128…512 and 1…512); Standard uses 1…512 in both.

#### A2

NAM's newer architecture (neural-amp-modeler 0.13, and the one Tone3000's
A2 models use), matched layer for layer and weight for weight to NAM Core's A2 and
to Tone3000's own A2 exports:

- One array of 23 layers. Kernel sizes 6 (14 layers), 15 (2) and 6 (7);
  dilations 1, 3, 7, 17, 41, 101, 239 three times plus 1, 13.
- LeakyReLU (slope 0.01) instead of tanh, no gating, a 16-tap head, and a
  receptive field of 6,347 samples.

| Choice           | Networks                        | Weights        | Exported as                        |
| ---------------- | ------------------------------- | -------------- | ---------------------------------- |
| A2 (Lite + Full) | A2-Lite (3 ch) + A2-Full (8 ch) | 1,871 + 12,146 | one `SlimmableContainer` (default) |
| A2-Full          | A2-Full                         | 12,146         | a single v0.7 WaveNet              |
| A2-Lite          | A2-Lite                         | 1,871          | a single v0.7 WaveNet              |

**A2 (Lite + Full)** trains both sizes at once, like NAM's packed model: the
same windows go through each network, but each has its own weights, Adam
state, gradient clipping and best epoch. The chart's amber line and the
**A2-Lite Best Val ESR** box follow the small one; everything else follows
A2-Full. Players that support slimmable models (NAM Core, so the rig,
desktop app and plugin too) play A2-Full by default and A2-Lite at size
settings up to 0.5.

### Backends

| Backend              | Where                | Notes                                                                   |
| -------------------- | -------------------- | ----------------------------------------------------------------------- |
| Auto                 | everywhere           | WebGPU when available, else CPU; falls back to CPU if WebGPU fails      |
| WebGPU               | browsers with WebGPU | WGSL compute kernels; by far the fastest                                |
| CPU (Web Worker)     | everywhere           | same maths in TypeScript, off the main thread                           |
| Local Python NAM CLI | desktop, macOS/Linux | runs your installed `nam-full` with the same network and split; A1 only |

Training runs in a dedicated Web Worker, so the UI stays responsive. Keep
the tab visible: browsers throttle background tabs.

### What one epoch does

1. **Split.** Silence and isolated clicks at both ends are trimmed (10 ms
   blocks within 45 dB of the loudest, in runs of at least 300 ms). The
   last **15%** of the active material is held out for validation, between
   8,192 samples and 6 s. A capture too short to hold anything out
   validates on training audio, and the panel says so.
2. **Windows.** Training audio is cut into windows of 4,096 scored samples
   plus 4,092 samples of history (the receptive field minus one), so every
   scored output sees its full history, as at playback. Each epoch shifts
   the window grid by a random offset and shuffles the order.
3. **Loss.** Squared error normalised by the training target's mean power
   (≈ ESR, but steady on quiet windows) plus a small DC term (weight 0.001).
   With **Spectral Loss (MRSTFT)** on (the default), NAM's multi-resolution
   STFT term is added at NAM's weight (0.0005 next to the MSE): spectral
   convergence plus log-magnitude distance at FFT sizes 1,024, 2,048 and
   512, as auraloss computes it. It pushes the model to get the high
   frequencies right, which the squared error alone weighs lightly. On
   WebGPU it costs about 10% more time.
4. **Steps.** Gradients are averaged over 4 windows per step, clipped to a
   global norm of 1, and applied with Adam. The learning rate starts at
   0.004 and decays by 0.993 per epoch, as in NAM.
5. **Validate.** The model is run on the held-out stretch. The weights with
   the best validation ESR are kept, not the last ones.

### Reading the chart

Green is training ESR, orange validation ESR, on a log scale with guides at
0.01, 0.03 and 0.1. **Fit Quality** grades the best validation ESR:

| ESR         | Grade      |
| ----------- | ---------- |
| < 0.01      | Studio     |
| < 0.03      | Good       |
| < 0.06      | Fair       |
| 0.06 and up | High Error |

High-gain amps with a cab, recorded from real playing, often land between
0.1 and 0.2 and still sound right; clean and low-gain gear should go well
below 0.03. Compare by ear in step 4 before judging by the number.

Epoch presets: 20 (quick preview), 50, 80 (default), 150 (deep fit), 200
(Tone3000's default) and 400 (Tone3000's maximum). More epochs keep helping
on long, varied captures, and since the best validation epoch is kept, a
longer run never ends worse than a shorter one. They cost time on your own
GPU: Standard on 2 minutes of audio takes about 20 s an epoch on an
M-series Mac, so 400 epochs is over two hours with the tab kept visible.
By then the learning rate has decayed to about 6% of its start
(0.993^400), so late epochs are fine adjustments.

### Stopping and resuming

While training, **Stop & Keep Best** ends the run after the current window
and keeps the best epoch so far, as if that had been the epoch count.
**Cancel** throws the run away.

After every epoch the run is saved to the local asset cache (IndexedDB on
the web, the shared store on desktop): weights, Adam state, best epoch and
chart. If a run was stopped, cancelled, interrupted by a closed tab, or has
simply finished, **Resume (N → M epochs)** carries it on up to the epoch
count now selected (pick a higher count to train a finished run further).
A resumed run uses the architecture, learning rate and loss it started
with, replays the same window order, and ends exactly where an unbroken
run of M epochs would. Resume refuses if the aligned audio changed (other
files, latency, polarity or drift). Only the latest run is kept; starting a
new one replaces it.

### Safety checks

- Audio containing NaN or infinite samples is rejected before training.
- If an epoch's loss turns non-finite, training stops and keeps the best
  earlier epoch, with a warning. If no epoch was usable it fails with a
  message. (The usual cause, NaN from WGSL `tanh` on Apple GPUs, is fixed
  by clamping; see known-issues.md.)
- A recording shorter than the receptive field plus 512 samples is refused
  with the minimum length.

### Local Python NAM CLI (desktop)

On macOS and Linux the desktop app can train with the official
[neural-amp-modeler](https://github.com/sdatkinson/neural-amp-modeler)
trainer instead:

```bash
pip install neural-amp-modeler
```

The app looks for `nam-full` on `PATH`, in the usual pip, conda, pyenv and
Homebrew locations, or at the path in `OPENAXE_NAM_CLI`. It sends the same
architecture, learning rate, decay and train/validation split, using NAM's
batch settings (16 items of 8,192 samples). It writes the current config
format (checked against 0.13.0) and retries with the legacy one (0.10) if
the installed version rejects it. The resulting `.nam` is scored in-app
when it can be read; if not, it is still saved and playable. The CLI path
trains A1 only, so it is greyed out while A2 is selected.

## The exported `.nam`

A1 models are NAM's standard WaveNet JSON (`version` 0.5.4). A2 models use
the v0.7 layer format (`kernel_sizes`, `activation` objects, the head
`kernel_size`, `layer1x1`, inactive FiLM and gating keys), written key for
key as neural-amp-modeler 0.13 writes A2 so NAM Core takes its A2 fast path.
**A2 (Lite + Full)** produces a `SlimmableContainer`: `submodels` in
ascending `max_value` (A2-Lite 0.5, A2-Full 1.0), each a complete WaveNet
`.nam` with its own `loudness` and `gain`, as Tone3000 exports them.

Metadata:

| Field                     | Source                                                                                  |
| ------------------------- | --------------------------------------------------------------------------------------- |
| `name`, `modeled_by`      | step 4 fields                                                                           |
| `gear_make`, `gear_model` | step 4 fields                                                                           |
| `gear_type`               | `amp`, `pedal`, `pedal_amp`, `amp_cab`, `amp_pedal_cab`, `preamp`, `studio` (NAM's set) |
| `tone_type`               | `clean`, `overdrive`, `crunch`, `hi_gain`, `fuzz` (NAM's set)                           |
| `loudness`, `gain`        | computed as NAM does (below)                                                            |
| `validation_esr`          | best validation ESR                                                                     |
| `input_level_dbu`         | step 4 **Send Level (dBu)**: the send level that reaches 0 dBFS; left out when empty    |
| `output_level_dbu`        | step 4 **Return Level (dBu)**: the return level that reads 0 dBFS; left out when empty  |
| `date`                    | export time                                                                             |

`loudness` and `gain` are what players use to level-match models. They are
computed exactly as NAM's trainer computes them: the model is run on NAM's
own standard input (`apps/web/public/nam-trainer/loudness_input.wav`,
vendored unmodified from neural-amp-modeler 0.13.0, MIT), `loudness` is
the output's RMS in dB, and `gain` compares the output's level across 11
input levels. The results match NAM 0.13 to 0.001 dB. If that file can't
be loaded, the recording's loudness is used and `gain` is left out.

**Load into Rig** loads the model into the rig's first Amp, Amp+Cab, Pedal
or Outboard block (add one on the RIG view first). **Save to Library**
stores it in the local model library (IndexedDB). **Download .nam** saves
the file, for example to upload to Tone3000.

## Troubleshooting

| Symptom                                                  | Likely cause and fix                                                                                                                                        |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Training diverged at epoch N"                           | the loss became NaN. Fixed for Apple GPUs; if it recurs, lower the learning rate or try the CPU backend, and report it with the files                       |
| Validation ESR stuck high (0.5+) on a non-reference pair | latency was removed that shouldn't be. Press **Auto** (it returns to 0), or set it near 0 by hand                                                           |
| Clock drift shown on a one-interface recording           | one interface shouldn't drift; turn Correct Clock Drift off, retrain, and keep whichever validation ESR is lower                                            |
| "Could not align the audio pair"                         | the files don't match: wrong pairing, the output is much shorter, or the output is silent                                                                   |
| Clipping warning                                         | lower the send or input gain and record again; a clipped return teaches the model the clipping                                                              |
| Training is slow                                         | use Auto/WebGPU, keep the tab visible, or pick a smaller architecture; 150 epochs of Standard on 2 minutes of audio is around 50 minutes on an M-series GPU |
| "Validation measured on training audio"                  | the capture is too short to hold out a validation stretch; record longer                                                                                    |
| Local NAM CLI not offered                                | install `neural-amp-modeler`, or set `OPENAXE_NAM_CLI`; not available on Windows yet                                                                        |

## Compatibility with NAM and Tone3000

- Our models load in the NAM plugin, Tone3000 and anything built on
  NeuralAmpModelerCore, and models from those load here (the core reads
  `.nam` up to v0.7, including Tone3000's newer slimmable models).
- The current Python trainer (0.13) can't read our v0.5.4 WaveNet files back
  in; players are unaffected.
- A2 files and containers load in NAM Core; the tests play them through the
  compiled core and compare with our own forward pass.
- What we don't do yet: NAM's pre-emphasis loss, A2 training on the CLI
  path, and the CLI on Windows.

## Code map

| Area                                   | Files                                                                                |
| -------------------------------------- | ------------------------------------------------------------------------------------ |
| View, stepper                          | `apps/web/src/capture/CaptureView.tsx`, `CaptureView.module.css`                     |
| State                                  | `apps/web/src/capture/captureStore.ts`                                               |
| Step 1: files, hardware re-amp, probe  | `WavDropPanel.tsx`, `wavCodec.ts`, `HardwareCapturePanel.tsx`, `hardwareCapture.ts`  |
| Step 2: alignment UI, drift correction | `AlignmentPanel.tsx`, `captureWasm.ts` (`applyCaptureAlignment`, `autoDelaySamples`) |
| Analysis and reference generator (C++) | `packages/core/src/dsp/capture_align.cpp`, `include/openaxe/dsp/capture_align.h`     |
| C ABI                                  | `openaxe_capture_*` in `packages/core/include/openaxe/api.h`                         |
| Desktop bridge (capture, CLI)          | `apps/desktop/src/bridge.cpp`                                                        |
| Step 3: UI, job runner, worker         | `TrainingPanel.tsx`, `trainer/trainerClient.ts`, `trainer/trainerWorker.ts`          |
| Architectures                          | `trainer/wavenetConfig.ts`                                                           |
| Split                                  | `trainer/dataSplit.ts`                                                               |
| CPU trainer (reference implementation) | `trainer/cpuTrainer.ts`                                                              |
| MRSTFT loss                            | `trainer/mrstft.ts`                                                                  |
| Checkpoints (resume)                   | `trainingCheckpoint.ts`                                                              |
| WebGPU trainer                         | `trainer/webgpuTrainer.ts`, `trainer/wgslShaders.ts`                                 |
| NAM CLI configs                        | `trainer/namCliConfig.ts`                                                            |
| Step 4 and export                      | `AuditionSavePanel.tsx`, `trainer/namSerializer.ts`, `trainer/namLoudness.ts`        |

The CPU trainer is the reference implementation and the WebGPU kernels
mirror it (the MRSTFT gradient is computed on the CPU for both and added on
the GPU). There is no automated GPU-versus-CPU comparison yet (jsdom has
no WebGPU), so check a WebGPU change by training the demo pair in a real
browser on both backends: with the same settings their epoch figures agree
to about four decimals. `trainer/a2.test.ts` checks the A2 shapes, the
gradients and playback in the compiled NAM Core. Changing the analysis ABI means appending to
`OpenAxeCaptureAnalysis`, reading the new field at its offset in
`captureWasm.ts`, adding it to the desktop bridge's JSON, and rebuilding the
WASM (`bash scripts/build-core-wasm.sh`).
