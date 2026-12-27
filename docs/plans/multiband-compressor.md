# PRD: Multiband compressor block

Status: proposal. Nothing here is implemented. Written 2026-12-27 against v0.25.0, from the code on
`feat/mobile-rig-app`. Tracked in
[#796](https://github.com/pauloedspinho20/OpenAxe/issues/796). It belongs beside Phase 4 (dynamics) of
[#723](https://github.com/pauloedspinho20/OpenAxe/issues/723).

**How to read this.** "Measured" means a throwaway test ran the vendored DSP natively on an Apple M3 at 48 kHz.
"From the code" means it was read, not run. Nobody has listened to it on a guitar or bass yet.

## 1. Problem

The Compressor block has one detector for the whole signal, so the loudest part of the spectrum decides how much
everything is turned down. In guitar and bass that is usually the lows:

- **Bass:** a hard low note pulls down the string and pick detail above it. Slap and pick players feel it most.
- **High-gain guitar:** palm mutes bloom around 100 to 250 Hz. An EQ cut that tames them also thins every open chord.
- **Full rig:** one compressor after the cab cannot hold the lows steady and leave the pick attack alone.

Measured, with a quiet 4 kHz tone and a loud 60 Hz tone entering (threshold -24 dB, 4:1):

| Compressor            | Change in the 4 kHz tone |
| --------------------- | ------------------------ |
| Single band           | -14.85 dB                |
| Three bands, 200/2000 | 0.00 dB                  |

Today's workaround is parallel paths with a Filter and a Compressor each. It takes many blocks, and those filters
are not a matched crossover, so the paths do not add back up to the original sound.

There is no user research behind this. The problem comes from how the current block works and from common practice.

## 2. Goals

1. A player can control one frequency range without changing the others.
2. Adding the block with no compression happening does not change the tone.
3. A player gets a useful result from the defaults with one or two knobs, without knowing what a crossover is.
4. It adds no latency, and runs on the same phones that run a normal rig today.
5. Presets, scenes, MIDI and DAW automation work as they do for every other block, on web, desktop and plugin.

## 3. Non-goals

- **Four or more bands.** See D1. Three cover the uses above, and four use up the plugin's parameter budget.
- **Linear-phase crossover.** It adds 3072 samples (64 ms), which is unplayable live.
- **Mastering features:** lookahead, limiting, mid/side, upward compression.
- **External key input.** #723 plans one routing design for all dynamics blocks. This block should use that one.
- **A crossover split block** (separate outputs per band). That is Phase 5 of #723.
- **Changing the existing Compressor.** Old presets must sound the same.

## 4. User stories

**Bassist**

- I want to hold my lows steady and leave my attack alone, so that I sit in the mix without losing definition.
- I want to see which band is working, so that I know which knob to turn.

**High-gain guitarist**

- I want to catch palm-mute boom only when it happens, so that open chords keep their body.
- I want to turn off the compression in bands I do not need, so that the rest of my tone is untouched.

**Any player**

- I want to drag the split points on a picture, so that I can set them by eye and ear.
- I want it to work on my phone, so that I can adjust it away from the computer.

**Plugin user**

- I want to automate each band, and find those lanes intact when I reopen the project.

## 5. Decisions

### D1. Three bands, fixed

The plugin gives each block 32 automation parameters. That number is frozen: raising it renumbers every parameter
in saved DAW projects (`packages/vst3/README.md`).

| Layout                 | Params | With solo per band |
| ---------------------- | ------ | ------------------ |
| **3 bands (proposed)** | 23     | 26                 |
| 4 bands                | 30     | 34, does not fit   |

Four bands also cost more CPU (section 8) and need a wider panel on a phone.

### D2. Build on the DSPark class we already vendor

`third_party/dspark/Effects/MultibandCompressor.h` (MIT, v1.9.0, already in the tree and in our notices) splits with a
Linkwitz-Riley crossover and runs one `dspark::Compressor` per band. That is the same class as our Compressor block,
so the characters will match. No new dependency or license work.

Measured on that class:

| Check                                       | Result                                                       |
| ------------------------------------------- | ------------------------------------------------------------ |
| Response with ratio 1:1, 25 Hz to 20 kHz    | Flat within 0.001 dB with 2, 3 or 4 bands                    |
| Same, with its own Mix at 50%               | Flat within 0.001 dB                                         |
| Latency                                     | 0 samples                                                    |
| Moving a split from 200 to 800 Hz in a tone | No click found: it glides, and the peak level stays at 0.500 |

### D3. Mix must be the DSP's own, not the engine's

The crossover shifts phase, as every zero-latency crossover does. Blending its output with the untouched input cancels
at the splits. Measured at a 50% blend: **a notch deeper than 37 dB**. The DSP's own `setMix()` blends inside each band
and stays flat.

So this kind stays **out of** `NeedsEngineMix()`, as the Compressor does. The same cancellation happens when a player runs
the block in parallel with a dry path, so the docs page must say to use Mix instead.

### D4. The two split ranges do not overlap

Low split 60 to 800 Hz, high split 1 to 8 kHz. DSPark reorders splits that cross, so a knob could end up controlling the
other split. Ranges that cannot cross remove that case without any clamping logic.

## 6. Requirements

### Parameters

Wire name `multiband-compressor`, palette label `Multi Comp`, colour group `dynamics`, vendor DSPark.

| Param                      | Range           | Default        | Notes                                                         |
| -------------------------- | --------------- | -------------- | ------------------------------------------------------------- |
| `low_split`                | 60 to 800 Hz    | 200            | Log taper                                                     |
| `high_split`               | 1000 to 8000 Hz | 2000           | Log taper                                                     |
| `{low,mid,high}_threshold` | -60 to 0 dB     | -24            |                                                               |
| `{low,mid,high}_ratio`     | 1 to 20         | 3              |                                                               |
| `{low,mid,high}_attack`    | 0.1 to 100 ms   | 20 / 10 / 5    | Slower in the lows, to avoid distorting low notes             |
| `{low,mid,high}_release`   | 1 to 2000 ms    | 200 / 120 / 80 |                                                               |
| `{low,mid,high}_gain`      | -12 to 12 dB    | 0              | Band level after compression                                  |
| `{low,mid,high}_on`        | 0 or 1          | 1              | Off means no compression. The band still plays, with its gain |
| `knee`                     | 0 to 20 dB      | 6              | All bands                                                     |
| `character`                | 0 to 3          | 0 (Clean)      | All bands. Same list as Compressor                            |
| `mix`                      | 0 to 1          | 1              | See D3                                                        |

That is 23. There is no output knob because every block already has an output trim. The defaults are a first guess, to be
tuned by ear in Phase 3.

### P0: must have

**P0.1 DSP block in `packages/core`**

- [ ] Ratio 1:1 on every band: response within 0.1 dB of flat from 25 Hz to 20 kHz, at Mix 0, 50 and 100%, at 44.1, 48
      and 96 kHz.
- [ ] A loud 60 Hz tone changes a quiet 4 kHz tone by less than 0.5 dB.
- [ ] Reports 0 latency, and an impulse test confirms it.
- [ ] No allocation, lock or IO on the audio thread.
- [ ] No step in the output when a split, a gain, `_on`, Character or Mix changes while playing.
- [ ] A scene change does not click: params ease over, as the Compressor's do. The splits and the band switches have smoothing of their own.
- [ ] Bypass: the 10 ms fade crosses two phase-shifted signals. Measure the dip, and fix it if it is audible.

**P0.2 A gain-reduction reading per band**

- [ ] New `openaxe_get_band_gain_reduction(graph, block_id, band)`: dB at or below 0, and a positive value for "no such
      band", so callers can loop as they do for mixer inputs.
- [ ] `openaxe_get_gain_reduction` returns the deepest band, so compact meters work unchanged.
- [ ] A band that is off reads 0.
- [ ] Readings arrive on web, desktop **and** plugin. See the finding below.

> **Existing bug found while writing this.** From the code, neither native shell sends gain reduction to the UI. Both
> `HandleMeters` functions (`packages/shared/bridge/bridge.cpp`, `packages/vst3/src/vst_bridge.cpp`) leave it out, and
> nothing calls `NativeGraphRig.updateGainReduction()`. So today's Comp meter should always read 0 on desktop and in the
> plugin. The Gate's reading is missing in the same way. This block sends its own per-band readings, so it does not
> depend on that fix, which stays a separate PR.

**P0.3 Controls**

- [ ] Rig panel: three titled groups (Low, Mid, High) with Threshold, Ratio and Gain, then Mix.
- [ ] Details dialog: every control, plus one gain-reduction meter per band.
- [ ] Built from `@openaxe/ui` parts and `paramSchema.ts`, with no new knob or meter styles.
- [ ] Every control has a description and works by keyboard. Meters have a text value.
- [ ] Usable at 375 px wide with no sideways page scroll.

**P0.4 Band display in the details dialog, like the EQ's**

- [ ] The spectrum with the three bands drawn over it, each showing its threshold, gain and live gain reduction.
- [ ] Drag a split sideways to change its frequency. Drag a band's threshold or gain up and down.
- [ ] The display and the knobs always agree, and double-click resets a handle.
- [ ] Every handle works by keyboard and touch, and has a name and a value for screen readers.
- [ ] A band that is off looks off.
- [ ] Built on `BlockSpectrum` and the drag pattern in `EqCurve`.

**P0.5 Works like every other block**

- [ ] All 23 params survive save and load, scenes, undo, MIDI learn and plugin automation.
- [ ] No existing block, preset or automation id changes. The new C enum value goes at the end.
- [ ] An older version opening a preset with this block reports it as unsupported and does not crash.

**P0.6 Docs and media**

- [ ] Effect page with starting points for bass, palm mutes and a full mix, the parallel-path warning from D3, and
      "Compressor or Multi Comp?".
- [ ] Summary in `effects.ts`, and a details screenshot in `mediaManifest.json`.

### P1: soon after

- **Solo per band**, for setting splits by ear. Three more params fit. DSPark's class has no band mute, so our wrapper would
  run its crossover and compressors directly. It must not stay on by accident in a saved preset (Q2).
- **Starting points in the app:** "Tight lows", "Palm mute control", "Bass glue".

### P2: later, keep possible

- Key input, once #723 settles the routing.
- One "Amount" knob over all thresholds.
- Expansion below the threshold per band.

## 7. What to build

Follow [Add an effect block](../../apps/landing/src/content/docs/dev/adding-an-effect.mdx). Only the differences are listed.

| Area     | Specific to this block                                                                                                    |
| -------- | ------------------------------------------------------------------------------------------------------------------------- |
| DSP      | `dsp/multiband_compressor.{h,cpp}` through `DsparkEffect<>`. Use `MultibandCompressor<float, 3>`: the default is 12 bands |
| Band off | Send ratio 1 to DSPark and keep the player's ratio in the param mirror                                                    |
| Engine   | Leave it out of `NeedsEngineMix()`. Add it to `GetGainReduction()`                                                        |
| ABI      | New meter call in `api.h`, `EXPORTED_FUNCTIONS`, the worklet's `meters` reply and both native bridges                     |
| UI       | Add the kind to `GROUP_PANEL_KINDS`. `DynamicsMeter` only accepts two kinds today, so it needs a band option              |
| Strings  | `character` already maps in `stringParamMaps.ts`. Check that it covers the new kind, and the core's preset loader too     |
| WASM     | Rebuild and commit. Merge alone: any two DSP PRs conflict on that binary                                                  |

## 8. CPU

Measured natively: M3, stereo, 128-frame blocks, `-O2`, median of 41 runs.

| Processor         | Share of real time | Against one Compressor |
| ----------------- | ------------------ | ---------------------- |
| Single compressor | 0.09%              | 1x                     |
| **3 bands**       | **0.36%**          | **4x**                 |
| 4 bands           | 0.51%              | 6x                     |

In WASM (Node, same machine, five blocks in a row less the cost of an empty rig), one block costs about 0.95% of real time
against 0.25% for the Compressor: **3.7x**.

**Phones are not measured.** That is Phase 3, before the release. Limit: the 3-band block in WASM costs at most 6x the
Compressor on the same device, and causes no dropouts in a rig with an amp and a cab on a mid-range phone.

## 9. Success

OpenAxe has no accounts or backend, so there is no usage figure to track. Judge it by:

| When           | Measure                                                                                              |
| -------------- | ---------------------------------------------------------------------------------------------------- |
| Before release | Every P0 test passes on web, desktop and plugin, including `pluginval`                               |
| Before release | At least 3 players, one of them a bassist, fix a boomy palm mute or uneven bass in 2 minutes unaided |
| Before release | The same players prefer it to the Compressor for that task, compared at matched loudness             |
| 30 days after  | No open bug about tone change, clicks or broken presets from this block                              |

## 10. Phases

| Phase | Work                                                                    | Done when                                    |
| ----- | ----------------------------------------------------------------------- | -------------------------------------------- |
| 1     | DSP, params, per-band reading on web, desktop and plugin, and the tests | P0.1 and P0.2 pass, and the WASM is measured |
| 2     | Controls, band display, docs and screenshot                             | P0.3 to P0.6 pass                            |
| 3     | Phone CPU check, defaults tuned by ear, and the player test             | Section 8's limit and section 9 hold         |
| 4     | Solo per band                                                           | Q2 is answered and built                     |

Phases 1 and 2 are one PR. There is no fixed deadline.

## 11. Risks

| Risk                                                 | What we do                                                                   |
| ---------------------------------------------------- | ---------------------------------------------------------------------------- |
| Too many controls for a beginner                     | 10 on the rig panel, the rest in details beside the band display             |
| Fast attack distorts low notes                       | Slower default in the low band. Test distortion on a 41 Hz sine (bass low E) |
| Too heavy on phones                                  | Measured in Phase 3, before the release                                      |
| Players run it beside a dry path and hear cancelling | Mix is flat, and the docs say to use it                                      |
| A DSPark update changes the sound                    | Golden cases for the block in `dsp_regression_test`                          |

## 12. Open questions

None of these blocks Phase 1.

- **Q1 (product). Is three bands enough?** Recommended: yes, for the reasons in D1. Changing this after release would
  break presets and automation, so settle it before Phase 1 merges.
- **Q2 (product). Should solo be saved with the preset?** The Mixer's is. Recommended: no, it is a listening aid. That makes
  it a command, not a param, and keeps it out of automation.
- **Q3 (design). One Character for all bands, or one each?** Recommended: one. Three would fit (25 params) but add
  controls few people will use.
- **Q4 (engineering). Does the block go in Effects or Core in the palette?** Recommended: Effects, next to Comp.
