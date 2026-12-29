# Effects suite

The app's side of the effects: their param schemas, ranges and string selectors. The DSP is in
`packages/core`, and [../engine/README.md](../engine/README.md) explains how blocks reach it.

## The licensing decision: everything here is original/native, nothing is ported

> **Update (issue #22):** the DSP has since migrated to a shared C++ core
> (`packages/core`), compiled to WASM and running in an `AudioWorkletNode`.
> The reverbs are hand-written there, and NoiseGate/Compressor/EQ/Tremolo are
> DSPark (MIT) - see `packages/core/README.md`. The section below describes the _original_ v1
> effects-suite decision and why the native-node implementations existed; it
> is kept for that history, not as a description of what runs today.

The epic's initial candidate list (Airwindows, ChowDSP, Guitarix/Rakarrack) was
research-stage, not a commitment. Every effect below is instead built from **native Web Audio
nodes** (`BiquadFilterNode`, `DelayNode`, `WaveShaperNode`, `DynamicsCompressorNode`, `GainNode`,
`OscillatorNode`) plus one small **self-authored** `AudioWorkletProcessor` for the noise gate,
implementing well-documented, decades-old public DSP techniques (LFO-modulated delay lines,
Schroeder allpass/comb reverb, waveshaping distortion) rather than porting any specific project's
source code.

Practical reasons this was the right call for v1, not a shortcut:

- **Zero license audit needed.** Nothing is derived from GPL or any other copyleft source, so the
  epic's "license audit checklist per effect" task has nothing to check - there's no borrowed code
  to clear. This also means every effect here is safe under commercial terms too, if that ever
  changes (see the scaffolding epic's license note).
- **No WASM porting risk.** Porting ChowDSP means extracting DSP out of a
  JUCE plugin wrapper and building an Emscripten pipeline for it - real work, disproportionate
  to a first version, and still wouldn't need to happen just to have "a reverb."
- Native nodes are genuinely good here: `DynamicsCompressorNode` and `BiquadFilterNode` are
  full-featured, hardware-accelerated implementations already tuned by browser vendors.

This isn't a closed door - a specific ported effect (for people who want one
project's exact character) is a reasonable future addition **alongside** these, not
a replacement for them. If that happens, apply the license audit process then, scoped to that one
addition.

## The effects

| Class               | Category   | Notes                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NoiseGate`         | Noise gate | DSPark gate compiled to WASM (packages/core/src/dsp/noise_gate.cpp): threshold/hysteresis/attack/hold/release/range, times in ms. Migrated from the old hand-rolled `noiseGateWorklet.js` envelope follower (issue #22).                                                                                                                                                |
| `Compressor`        | Dynamics   | DSPark compressor compiled to WASM (packages/core/src/dsp/compressor.cpp): threshold/ratio/attack/release + knee/makeup/character models (Clean/Opto/FET/Varimu) and a sidechain high-pass, times in ms. Migrated from the native `DynamicsCompressorNode` wrapper (issue #22).                                                                                         |
| `ParametricEQ`      | EQ         | 4-band DSPark EQ compiled to WASM (packages/core/src/dsp/equalizer.cpp): low-shelf, 2 peaking mids, high-shelf, frequency/gain/Q per band, plus a global low-cut/high-cut biquad pair in series after the bands (issue #373). Migrated from the series-`BiquadFilterNode` chain (issue #22). Band count/type is fixed by the wrapper, matching the old `DEFAULT_BANDS`. |
| `Chorus`, `Flanger` | Modulation | Compiled to WASM from `packages/core/src/dsp/chorus.cpp` / `flanger.cpp`: an LFO-modulated delay line with feedback, differing in delay/depth/feedback ranges. Migrated from the old `createModulatedDelay` Web Audio helper.                                                                                                                                           |
| `Phaser`            | Modulation | Compiled to WASM from `packages/core/src/dsp/phaser.cpp`: cascaded allpass stages swept by one shared LFO, with feedback for resonance. Migrated from the `BiquadFilterNode` chain.                                                                                                                                                                                     |
| `Tremolo`           | Modulation | DSPark stereo tremolo compiled to WASM (packages/core/src/dsp/tremolo.cpp): rate/depth/shape (Sine/Triangle/Square), right-channel LFO 180°-offset. Migrated from the LFO-modulated `GainNode` (issue #22).                                                                                                                                                             |
| `Delay`             | Delay      | Compiled to WASM from `packages/core/src/dsp/delay.cpp`: feedback delay with a tone filter in the loop and three models (Digital/Tape/Analog) selected through the core's `set_delay_model` ABI. Migrated from the `DelayNode` + `WaveShaperNode` loop.                                                                                                                 |
