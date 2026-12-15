# Plan: Mono Synth block (Minimoog-style, MIDI or guitar/bass pitch driven)

Status: proposal. Nothing here is implemented. File references below were read
on branch `fix/csp-tone3000-files-host` (v0.16.0).

Goal: a grid block that is a complete monophonic subtractive synthesizer
following the classic Minimoog Model D signal architecture (three VCOs, a
mixer with noise and an external input, a 24 dB/oct ladder filter with its own
contour, a loudness contour, glide and a modulation mix). It is played either
by **MIDI** or by **the pitch of the audio coming into the block**, and is
tuned for guitar and bass first.

Naming: the block is called **Mono Synth** (wire kind `synth`) in code and UI.
"Moog" and "Minimoog" are trademarks: use them only descriptively in docs
("Minimoog-style architecture"), never as the block name, an icon or a panel
replica. The panel is built from `@openaxe/ui` controls like every other block.

## 1. What exists today (the facts the plan builds on)

- **Block plumbing.** A DSP block is: an enumerator in
  `packages/core/include/openaxe/block.h` (`BlockKind`), an entry in
  `packages/core/effects.config.json` (`compiled` / `inPalette` flags, so a
  block can ship compiled but hidden), a param list in
  `packages/core/param_schema.json` (generated into C++, TS ranges and the
  plugin automation map by `scripts/gen-param-schema.mjs`), dispatch and a
  smoothing table in `packages/core/src/engine.cpp`, and the wire string in
  `src/serialization/rig_state.cpp`. `dsp::RingMod` (`dsp/ring_mod.h`) is the
  smallest complete example of the class shape (`Reset`/`Process`/
  `ParamCount`/`GetParamInfo`/`Get`/`SetParam`, pimpl).
- **Per-block variants / non-param config.** The reverb algorithm and the EQ
  mode (`docs/plans/graphic-eq-and-rta.md`) are set through dedicated ABI
  (`openaxe_set_reverb_algorithm`) and stored in the state doc, outside the
  param list. The synth's discrete settings reuse that pattern.
- **Automation stride is 32** (`pluginAutomation.paramsPerSlot`). The
  generator fails if any kind has more than 32 params, and raising the stride
  remaps every host parameter id. This is the main budget constraint (D3).
- **Synthesis building blocks already vendored (MIT):**
  - `dspark::Oscillator` (`Core/Oscillator.h`): band-limited (minBLEP)
    sine/saw/square/triangle, hard sync.
  - `dspark::LadderFilter` (`Core/LadderFilter.h`): 4-pole Moog-topology TPT
    zero-delay-feedback ladder, drive in the feedback path, stable
    self-oscillation with drive > 1. Note its documented passband loss of
    `1/(1+4*res)`; the real Minimoog has the same, so no compensation by
    default.
  - `dspark::ADSREnvelope` (`Core/EnvelopeGenerator.h`): RC-style curves,
    click-free retrigger from the current value.
  - `dspark::Oversampling` (already used by `ring_mod.cpp`, 4x polyphase).
  - `dspark::PitchFollower` (`Analysis/PitchFollower.h`): YIN-FFT detector +
    confidence gating, octave-jump correction, jump confirmation and
    semitone-domain glide. Audio-thread `pushSamples`, lock-free getters.
  - `dspark::OnsetDetector` (SuperFlux): accurate but frame-based (tens of ms);
    too slow to fire note-on for guitar by itself (see D5).
  - DaisySP (`third_party/daisysp`, MIT part only): noise sources, `Adsr`.
- **Pitch detection today** is `dsp::DetectPitch` (`dsp/pitch_detect.h`), a
  UI-thread autocorrelation used by the tuner, a few updates per second. It is
  not suitable for audio-rate tracking and must not be reused for it.
- **MIDI reaches core only as mapping triggers.** `midi::ParseMidiMessage`
  deliberately drops note-off, velocity-0 note-on, pitch bend and aftertouch,
  and `openaxe_midi_handle_message` dispatches slot/scene actions.
  - Plugin: `OpenAxePlugin::ProcessMidiMsg` (`packages/vst3/src/plugin.cpp`)
    already forwards every message from the host with its sample offset.
  - Web: Web MIDI is handled on the main thread (`apps/web/src/midi/`) and
    never reaches the worklet.
  - Desktop: **no native MIDI input.** The webview on macOS (WKWebView) has no
    Web MIDI, so on desktop there is currently no way to play notes at all.
- **Tab playback synth** (`midi_synth.h`, SoundFont) is a separate renderer
  after the rig. It is not a grid block and is not reused here.

## 2. Design decisions to settle first

| #   | Decision                      | Recommendation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | What the block is in the grid | An ordinary 1-in/1-out block (`BlockKind::kSynth`). Its input is the instrument: it feeds the pitch tracker and the mixer's EXT channel. Output is stereo (mono voice, duplicated; room for a later stereo spread). Dry/synth blend is a param, so the common "octave-down synth bass under the dry bass" needs no Mixer block.                                                                                                                                                                                                           |
| D2  | Voice architecture            | Monophonic voice, like the original, in the normal mode. Key priority defaults to **last-note** (what keyboard players and every modern mono synth expect; tracked audio is single-note so priority never matters there), with `low` (true to the Model D) and `high` selectable. Single vs. multiple triggering (legato) selectable. A **hex mode** runs six of these voices, one per string, from a hexaphonic pickup (PR 7); the voice code is written so N instances share one block from PR 1 on.                                    |
| D3  | Param budget (32 max)         | Continuous, performance-relevant controls are params (automatable, smoothed, preset-stored). Discrete patch switches that hosts rarely automate (oscillator ranges, waveforms, key priority, trigger source, tracking profile, MIDI channel) go in a **synth config** struct set by `openaxe_set_synth_config` and serialized in the state doc, following the reverb-algorithm precedent. Table in §3.                                                                                                                                    |
| D4  | Note source                   | `source` config: `midi`, `pitch` (audio tracking), or `both` (MIDI wins while any key is held, tracking otherwise). Each block also has a MIDI channel (omni default), so two synth blocks can be played from different channels.                                                                                                                                                                                                                                                                                                         |
| D5  | Pitch tracking engine         | A new audio-thread `dsp::PitchTracker` in core (not the tuner's `DetectPitch`). Gate/note-on from a fast **envelope-follower onset** (sub-ms, threshold + hysteresis + retrigger hold-off), pitch from `dspark::PitchFollower` with instrument profiles, plus a fast period estimate on a low-passed signal for the first cycles. Details in §4.                                                                                                                                                                                          |
| D6  | Where MIDI notes enter core   | A new **note-event path** separate from mapping triggers: `openaxe_synth_midi(graph, data, size, sample_offset)` takes raw bytes, fans note on/off, pitch bend, CC1 (mod wheel), CC64 (sustain), channel aftertouch and CC2/CC11 out to every synth block listening on that channel. The mapping parser stays as is. Both are called for every message.                                                                                                                                                                                   |
| D7  | Desktop MIDI input            | **Decided: libremidi.** Native MIDI input in `apps/desktop` (C++20; CoreMIDI, ALSA, WinMM/Windows MIDI Services; unused backends disabled) feeding `openaxe_synth_midi` and `openaxe_midi_handle_message` directly from its callback. Chosen over RtMidi (already in the tree via iPlug2's standalone) for hot-plug observer events, stable port ids that survive reconnects, and absolute timestamps for jitter-free frame scheduling. Licence verified when vendoring. Also gives desktop the MIDI mapping it lacks today. Separate PR. |
| D8  | Aliasing / CPU                | Oscillators are band-limited (minBLEP), so they run at base rate. Only the nonlinear part (mixer overdrive + ladder with drive) runs 2x oversampled; report the oversampler's group delay through `openaxe_get_block_latency` so compensation sees it. Budget: whole block under 2% of one core at 48 kHz/128 native, measured in WASM too.                                                                                                                                                                                               |
| D9  | Analog character              | Small and switchable: per-oscillator slow random drift (a few cents), soft mixer saturation (the Minimoog's "overloaded mixer" sound), filter drive. A `character` param 0..1 scales all three, 0 = clean digital.                                                                                                                                                                                                                                                                                                                        |
| D10 | Preset / state compat         | New kind, so nothing old changes. Config absent in a state doc means defaults. Ship `compiled: true, inPalette: false` until the UI PR, so presets created during development still load.                                                                                                                                                                                                                                                                                                                                                 |

## 3. Synth model and parameters

Signal path (per sample):

```
input ─┬─► PitchTracker ─► note/gate/velocity ─┐
       │                                         ▼
       │   MIDI events ─► voice (key priority, glide, bend) ─► pitch
       │                                                        │
       │   OSC1 ─┐   OSC2 ─┐   OSC3 (or LFO) ─┐   NOISE ─┐      │
       └─► EXT ──┴── MIXER (soft-sat) ◄───────┴──────────┘◄─────┘
                         │
                         ▼
               LADDER 24 dB (cutoff + kbd track + filter contour + mod)
                         │
                         ▼
               VCA (loudness contour, or input dynamics)
                         │
                         ▼
               dry/synth blend ─► level ─► out (stereo)
```

### Params (`param_schema.json`, 32 max, all continuous or 2-state)

| #   | Symbol           | Range / unit        | Notes                                                                   |
| --- | ---------------- | ------------------- | ----------------------------------------------------------------------- |
| 1   | `osc2_detune`    | -7..+7 semitones    | fine near 0 (cubic taper in the UI)                                     |
| 2   | `osc3_detune`    | -7..+7 semitones    |                                                                         |
| 3   | `osc1_level`     | 0..1                | mixer                                                                   |
| 4   | `osc2_level`     | 0..1                |                                                                         |
| 5   | `osc3_level`     | 0..1                |                                                                         |
| 6   | `noise_level`    | 0..1                |                                                                         |
| 7   | `ext_level`      | 0..1                | the instrument itself through the filter; 0 latency, no tracking needed |
| 8   | `cutoff`         | 20 Hz..20 kHz, log  |                                                                         |
| 9   | `emphasis`       | 0..1                | self-oscillates near 1                                                  |
| 10  | `contour_amount` | 0..1 (up to +4 oct) | filter envelope depth                                                   |
| 11  | `kbd_track`      | 0..1                | 0, 1/3, 2/3, 1 detents in the UI                                        |
| 12  | `f_attack`       | 1 ms..10 s, log     | filter contour                                                          |
| 13  | `f_decay`        | 4 ms..20 s, log     |                                                                         |
| 14  | `f_sustain`      | 0..1                |                                                                         |
| 15  | `a_attack`       | 1 ms..10 s, log     | loudness contour                                                        |
| 16  | `a_decay`        | 4 ms..20 s, log     |                                                                         |
| 17  | `a_sustain`      | 0..1                |                                                                         |
| 18  | `release`        | 0/1                 | Minimoog "decay" switch: release uses the decay time when on            |
| 19  | `glide`          | 0..5 s, log         | portamento; also smooths tracked pitch                                  |
| 20  | `mod_mix`        | 0..1                | OSC3/LFO ↔ noise, as on the original                                    |
| 21  | `mod_amount`     | 0..1                | the mod wheel; MIDI CC1 and an expression pedal map here                |
| 22  | `mod_osc`        | 0/1                 | modulation → oscillator pitch                                           |
| 23  | `mod_filter`     | 0/1                 | modulation → cutoff                                                     |
| 24  | `lfo_rate`       | 0.05..30 Hz, log    | used when OSC3 is in LFO range                                          |
| 25  | `bend_range`     | 0..12 semitones     | MIDI pitch bend                                                         |
| 26  | `velocity`       | 0..1                | velocity / pick-strength → loudness and contour amount                  |
| 27  | `tracking_sens`  | 0..1                | gate threshold for audio tracking (ignored in MIDI-only)                |
| 28  | `character`      | 0..1                | drift + mixer saturation + filter drive (D9)                            |
| 29  | `tune`           | -100..+100 cents    | master tune                                                             |
| 30  | `blend`          | 0..1                | 0 = dry input, 1 = synth only                                           |
| 31  | `level`          | -inf..+12 dB        | output                                                                  |

31 params, one slot of headroom. The generator enforces the cap.

### Synth config (`openaxe_set_synth_config`, state doc `synthConfig`)

- `osc1Range`, `osc2Range`, `osc3Range`: `lo | 32 | 16 | 8 | 4 | 2` (feet;
  `lo` on OSC3 = LFO, on 1/2 = sub-audio).
- `osc1Wave`, `osc2Wave`, `osc3Wave`: `triangle | shark | saw | square |
wide | narrow` (the six Model D shapes; `shark` = triangle/saw hybrid,
  `wide`/`narrow` = 30%/15% pulse; OSC3 offers reverse saw instead of shark,
  as the original does).
- `osc3KeyTrack`: `on | off` (off = drone / LFO independent of the key).
- `noiseColor`: `white | pink`.
- `source`: `midi | pitch | both` (D4). `midiChannel`: `omni | 1..16`.
- `keyPriority`: `last` (default) `| low | high`. `trigger`: `single | multi` (legato).
- `trackProfile`: `guitar | bass | baritone | custom` (§4).
- `pitchMode`: `quantize | bend | free` (§4).
- `ampSource`: `contour | input` (input = VCA follows the playing dynamics,
  the most natural feel on guitar).
- `octave`: `-2..+2` (transpose the tracked or played note; `-1` on guitar
  gives synth bass).

## 4. Audio-to-MIDI (pitch tracking), tuned for guitar and bass

The audio-to-MIDI converter is what makes or breaks this block, so it is
treated as a product of its own: a standalone core component
(`dsp::PitchTracker`) with a published quality bar, a labelled corpus and a
CI gate, built before the block and reusable later (tuner, MIDI out). It is
not done until it meets every number below. Hard requirements:

| Profile    | Range               | Note-on (gate) latency | Correct-pitch latency (p50 / p95) | Note accuracy | Octave errors | False / missed onsets |
| ---------- | ------------------- | ---------------------- | --------------------------------- | ------------- | ------------- | --------------------- |
| guitar     | E2 82 Hz-E6 1.3 kHz | < 2 ms                 | 8 ms / 12 ms                      | > 98%         | < 0.5%        | < 1% / < 1%           |
| baritone/7 | B1 62 Hz-1 kHz      | < 2 ms                 | 12 ms / 18 ms                     | > 98%         | < 0.5%        | < 1% / < 1%           |
| bass (4/5) | B0 31 Hz-G4 400 Hz  | < 2 ms                 | 20 ms / 30 ms                     | > 97%         | < 1%          | < 1% / < 2%           |

Plus: steady-state pitch error under 3 cents RMS on sustained notes; no
spurious notes during decay, string noise, palm mutes or slide noise; bends
followed within 5 cents in `bend`/`free` modes; identical results at 44.1, 48
and 96 kHz and at any host block size (the tracker works sample-wise, block
size never sets its latency); zero allocation and a bounded per-sample cost.
Latency is measured from the true onset in the labelled corpus, and is the
tracker's own latency only (audio buffer latency is extra and the same as for
every block).

The bass figures are close to the physical floor (one period of low B is
32 ms; any estimator needs most of a period). Getting under that requires the
gate-first strategy below; the plan does not promise more than physics
allows, and the docs will say so.

Pipeline (`packages/core/src/dsp/pitch_tracker.cpp`, audio thread, no
allocation after `Reset`):

1. **Pre-conditioning.** DC block, then a profile-dependent band-pass (bass:
   25-600 Hz; guitar: 70-1500 Hz) and a gentle compressor so the detector sees
   a steady level through the note's decay. Pick noise above the range is
   removed before detection.
2. **Gate / onset.** A fast/slow envelope-follower pair (attack ~0.5 ms vs.
   ~20 ms): note-on fires when the fast envelope crosses `tracking_sens` and
   rises a set ratio above the slow one (catches re-picked notes at the same
   pitch). Hysteresis for note-off, a minimum retrigger interval, and a
   release threshold relative to the note's peak so long sustains don't chop.
   Pick strength at onset becomes velocity.
3. **Pitch: two estimators fused, not one.** A single windowed detector
   either has good accuracy (long window) or low latency (short window), never
   both. So:
   - **Fast path (time domain, per sample):** a McLeod/MPM-style normalized
     square difference computed incrementally over a sliding window of about
     1.5 periods of the lowest expected note, plus peak-period timing on the
     band-passed signal. Gives a usable pitch after 1-1.5 periods, updated
     every few samples. This sets the note-on pitch.
   - **Accurate path:** `dspark::PitchFollower` (YIN-FFT, longer window) for
     steady-state precision, with its confidence gating, octave fold and jump
     confirmation. Once confident, it corrects the fast path within the note
     (in `quantize` mode only if the semitone actually differs).
   - **Fusion:** a small state machine (attack → provisional → locked →
     release) chooses between them by confidence and agreement; disagreement
     by an octave is resolved toward the candidate whose harmonics best
     explain the spectrum (harmonic-sum check), which fixes the
     strong-2nd-harmonic case on low strings right after the pick.
   - **Never a wrong note:** if no estimate is trustworthy when the gate
     fires, the voice either starts at the held pitch and glides, or keeps the
     VCA closed up to a profile limit (configurable, 0-10 ms) while EXT is
     already audible. A wrong note followed by a correction is the failure
     players notice most, so a short hold beats a guess.
   - **Same-pitch repicks and legato:** repicks retrigger from the onset
     detector; hammer-ons/pull-offs/slides (no new attack) change pitch
     without retriggering, sent as legato.
4. **Pitch modes.** `quantize` snaps to the nearest semitone (with `tune` as
   the reference), the classic guitar-synth sound. `bend` quantizes the note
   at onset and then follows deviations, so bends and vibrato come through.
   `free` follows the continuous pitch (glide still applies).
5. **Polyphonic input.** Chords have no single pitch. When confidence drops,
   the tracker holds the last note (no warbling). The UI says the block
   tracks single notes. Chords and polyphony are what hex mode (PR 7) is for.

Outputs per sample block: `gate`, `velocity`, `pitch_hz`, `confidence`,
written to atomics for the UI indicator. The tracker is not consulted when
`source = midi`, and costs nothing then.

The test corpus is dry DI recorded by the maintainer on 6- and 7-string
guitar and 4- and 5-string bass (standard and drop tunings; single notes,
legato hammer-ons/pull-offs, slides, bends, staccato, palm mutes, harmonics,
repicks, a few chords). It is committed in plain git under
`packages/core/tests/data/pitch_tracker/`: 48 kHz mono 16-bit WAV (core's
`DecodeWav` reads WAV only), about 1-2 minutes in total (~10 MB). The
recording script in that folder's README is deliberately note-dense (short
notes, many onsets per second) to get the most events out of that budget.
Because the set is small, every CI threshold also requires a minimum event
count, and synthetic stimuli (Karplus-Strong plucks with controlled harmonics,
vibrato, bends and noise) add statistics that cost no storage.

Labels come from `pitch_labeler` (built with the core tests): an offline,
non-causal analysis (dspark `OnsetDetector` offline mode with onset
backtracking, long-window `PitchDetector` medians per note) writes a CSV and
an Audacity label track. The maintainer corrects the labels in Audacity and
the tool converts them back. Format in the folder's README.

## 5. Work breakdown

PRs branch `feat/<issue>-slug` off `dev` and squash back, per the repo
convention; every commit `git commit -s`. PR 1 and PR 2 are independent and
can run in parallel; PR 4b is independent of everything after PR 4a.

### PR 0 - Issue, ADR and corpus

1. Open an umbrella issue and one per PR below; record D1-D10 in the issue.
2. Record and label the DI corpus (§4). This gates PR 2's acceptance tests.

### PR 1 - Core: the synth voice (C++, not yet a block)

1. `packages/core/include/openaxe/dsp/mono_synth.h` + `src/dsp/mono_synth.cpp`:
   `dsp::MonoSynth` with a note interface (`NoteOn(note, vel, offset)`,
   `NoteOff`, `PitchBend`, `ModWheel`, `SetTrackedPitch(hz, gate, vel)`), the
   three oscillators (`dspark::Oscillator`, shark and pulse widths built on
   top), noise (white + pink filter), mixer with soft saturation, EXT input,
   `dspark::LadderFilter` (2x oversampled with the mixer), two
   `dspark::ADSREnvelope`s with the release switch, glide in the
   semitone/log domain, key-priority note stack (fixed-size, no allocation),
   modulation mix, drift.
2. Sample-accurate event handling: events carry a frame offset; `Process`
   splits the block at event boundaries.
3. Hex-mode readiness: voice state lives in a `Voice` struct, and the block
   owns a fixed array of up to six of them (one active in mono mode). Shared
   params apply to all; each voice has its own pitch, gate, envelopes and
   filter state. No allocation when the voice count changes.
4. Tests (`packages/core/tests/mono_synth_test.cpp`): oscillator alias
   residual against an oversampled reference (each wave, 8 Hz-8 kHz);
   self-oscillating filter at full `kbd_track` follows the key within 5 cents
   over 4 octaves; envelope stage times within 5%; glide time; key priority
   and legato behaviour; note at exact sample offset; silence and no denormals
   after release; no allocation in `Process` (existing realtime-safety
   harness).

### PR 2 - Core: audio-to-MIDI tracker (C++) - the quality-critical PR

This is the longest PR and deliberately comes with its own measuring tool,
because "excellent" has to be a number that CI checks.

1. `dsp/pitch_tracker.{h,cpp}` per §4, profiles as constexpr tables. Output is
   a stream of note events (on/off/legato, velocity, sample offset) plus a
   continuous pitch, so the same object can drive the synth or emit MIDI.
2. **Evaluation harness** `packages/core/tests/pitch_tracker_eval.cpp` (+ a
   CTest target): runs the corpus at 44.1/48/96 kHz and block sizes 32-1024,
   reports every metric from the §4 table per profile (onset P/R/F within
   10 ms, note accuracy, octave errors, latency p50/p95/max, cents error,
   spurious notes per minute) and writes a JSON report. CI fails when any
   metric misses its threshold, so quality can only go up.
3. **Baseline comparison** recorded in the PR: run the same corpus through a
   reference offline tracker (e.g. pYIN or CREPE, offline, as the accuracy
   ceiling); no hardware guitar-to-MIDI unit is available, so the offline
   reference is the only baseline. The report shows where ours sits. Reference tools are dev-only, never shipped.
4. Tuning pass: iterate thresholds and windows per profile against the
   corpus, with a held-out part of the corpus that tuning never sees, to
   avoid overfitting.
5. Synthetic tests that need no corpus (Karplus-Strong plucks with strong
   2nd harmonics, vibrato, bends, noise bursts, silence), CPU benchmark,
   realtime-safety (no allocation, no locks).
6. Listening test before merge: the maintainer plays guitar and bass live
   through the block (desktop, lowest buffer) with the report beside it.
7. The tuner keeps `DetectPitch` in this PR; switching it is §6.

### PR 3 - Core: the block (C++ + generators + WASM)

1. `BlockKind::kSynth` in `block.h`; `"synth"` in `effects.config.json`
   (`compiled: true, inPalette: false`); wire string in `rig_state.cpp`.
2. `param_schema.json` entry (§3); run `node scripts/gen-param-schema.mjs`
   and commit the generated outputs including the automation map.
3. `engine.cpp`: construction, dispatch, a smoothing table (cutoff,
   emphasis, levels, blend smoothed; switches not), latency report (D8).
4. Config ABI `openaxe_set_synth_config` / `openaxe_get_synth_config`, Tier 1
   (atomics, applied at the next block). Serialization of `synthConfig`; old
   docs default. State round-trip test.
5. Tracker readout ABI for the UI:
   `openaxe_synth_get_tracking(graph, block, &hz, &confidence, &gate)`.
6. Hex-mode readiness: the synth config carries `inputMode: rig | hex` and
   `hexChannels` (six interface input channels, one per string). The block
   reads those raw channels from `HardwareIo` exactly as a hardware Return
   relay does (issue #566), so no change to the graph's stereo bus is needed.
   Only `rig` is accepted until PR 7.
7. `EXPORTED_FUNCTIONS` in `packages/core/CMakeLists.txt`, then
   `node scripts/check-wasm-exports.mjs`, `bash scripts/build-core-wasm.sh`,
   commit `apps/web/public/wasm-core/`.
8. Drift guards: `gen-param-schema --check`, `check-grid-dims`,
   `check-wasm-exports`, the plugin `realtime_safety` and `latency` tests.

### PR 4a - MIDI notes into core, web and plugin

1. Core: `openaxe_synth_midi(graph, data, size, sample_offset)` (D6), Tier 1,
   lock-free SPSC event queue per graph, drained at the start of `Process` and
   fanned out to synth blocks by channel. Running status, note-off as
   note-on velocity 0, 14-bit pitch bend, CC1/2/11/64, channel aftertouch.
   "All notes off" on CC123 and on transport stop/bypass.
2. Plugin: `ProcessMidiMsg` also calls `openaxe_synth_midi` with `mOffset`
   (sample accurate). Declare the plugin can receive notes (it already has
   `PLUG_DOES_MIDI_IN 1`); verify in Logic/Ableton/Reaper that a MIDI track
   can feed it, and note instrument-vs-effect host quirks in
   `docs/known-issues.md`.
3. Web: in `apps/web/src/midi/midiAccess.ts`, forward every raw message to the
   rig worklet (`RigWorkletNode` message carrying bytes + `event.timeStamp`).
   The worklet converts the timestamp to a frame offset using the context's
   output timestamp, so main-thread jitter becomes fixed latency instead of
   timing wobble. Mapping dispatch is unchanged.
4. Tests: core fan-out/channel filter, queue overflow drops oldest without
   blocking; vitest for the forwarding; Playwright e2e that a synthesized
   MIDI note produces output (Web MIDI mocked).

### PR 4b - Desktop native MIDI input (D7)

1. Vendor libremidi (submodule pinned to a release tag; build only the CoreMIDI, ALSA and WinMM/Windows MIDI Services backends; uses its observer API for hot-plug and its absolute timestamps; licence into `licenses/` via
   `scripts/sync-licenses.mjs`, `THIRD_PARTY_NOTICES.md`).
2. `apps/desktop/src/midi_input.{h,cpp}`: enumerate/open ports, hot-plug, the
   callback forwards bytes to `openaxe_synth_midi` and
   `openaxe_midi_handle_message`. Port list and selection through the bridge
   (`window.openAxe.*`; update `scripts/check-bridge-methods.mjs` and the
   plugin `bridge_polyfill.cpp` list so the guard passes).
3. The web MIDI settings UI uses the bridge on desktop and Web MIDI in the
   browser, behind the existing `midiAccess` module.
4. CTest for the callback → core path with a fake port; 3-OS CI build.

### PR 5 - UI

1. Palette entry (`blockOptions.ts`, `generatedBlockConfig.ts` via the
   generator), icon in `blockIcons.tsx`, colour in `blockColors.ts`.
2. Param metadata in `paramSchema.ts` (labels, formats, tapers, detents).
3. Details dialog panel `apps/web/src/components/grid/SynthPanel/`, sections
   Oscillators, Mixer, Filter, Contours, Modulation, Play (source, MIDI
   channel, tracking profile, pitch mode, octave, key priority). Only
   `@openaxe/ui` controls (Select, HardwareButton, knobs); no native selects.
   A live tracking readout (note name, cents, confidence, gate LED) from
   `openaxe_synth_get_tracking`, polled only while the dialog is open.
4. Storybook stories in `packages/ui` for any new shared control, and an
   accessibility pass (keyboard on every knob and switch).
5. Desktop and plugin get it for free through the webview; check the plugin
   editor at its fixed size.

### PR 6 - Patches, docs, release

1. Factory patches (about 12) as block param + config sets: synth bass
   (octave down, `quantize`), fat lead, brass, filter-sweep pad, "auto-wah"
   (EXT only through the filter contour, no tracking), sub octave, fifths
   stack, bass "Taurus"-style pedal tones, and a few MIDI-keyboard patches.
   Use whatever per-block preset mechanism exists then, or ship them as rig
   presets.
2. Docs: a section in `ARCHITECTURE.md`'s status table (synth: core ✅;
   MIDI notes per target), `docs/known-issues.md` entries for anything worked
   around, a short user guide (tracking tips: neck pickup, tone rolled off,
   play cleanly, mono notes).
3. Flip `inPalette: true`, rebuild WASM, landing copy and screenshots
   (`apps/landing/scripts/capture-screenshots.mjs`).

### PR 7 - Hex mode: polyphonic, one voice per string

Hexaphonic pickups (Roland GK-3/GK-5, Boss/Roland 13-pin, Cycfi Nu) give each
string its own signal. Per-string tracking is easier than chord tracking: each
channel is monophonic, the string's range is known (about two octaves), so each
tracker gets a narrow profile, shorter windows and lower latency than the
whole-instrument profile.

1. Input: the interface's six channels via `hexChannels` (PR 3 step 6), on
   desktop and web (web: the worklet's multichannel input, up to the existing
   16-channel cap). Plugin: a 6-channel (or 8) input bus on hosts that allow it,
   routed through `input_routing.cpp`; documented as host-dependent.
2. Six `PitchTracker`s with per-string profiles derived from a `tuning`
   config (standard, drop D, 7-string, bass 4/5/6) and per-string
   sensitivity, since GK pickups differ in level string to string.
3. Crosstalk rejection: a string's tracker ignores energy that matches a
   louder neighbour's pitch and arrives in phase with it (common with GK
   pickups mounted close to the bridge).
4. Six voices (PR 1 step 3), per-string pan option for a stereo spread, and a
   per-string MIDI channel layout (the usual guitar-to-MIDI channel-per-string
   mode, MPE-compatible) for the later MIDI output.
5. Corpus: the maintainer records a hex set (single notes per string, chords,
   strums, bends) with the same labels; the eval harness gains per-string and
   chord metrics (notes correct per chord, missing/extra notes). Targets: per
   string, the guitar profile numbers from §4 or better.
6. UI: a hex section in the Play panel (channel per string, tuning, per-string
   sensitivity with live meters and note readout).

## 6. Later (not in v1)

- Paraphonic/poly voice modes; MPE.
- Arpeggiator and tempo-synced LFO once a host/app tempo source is in core.
- Stereo spread/unison, a second filter type, a built-in delay.
- Using `PitchTracker` to make the tuner faster, and a standalone audio-to-MIDI output on
  the plugin (`PLUG_DOES_MIDI_OUT`), so the guitar can drive other synths.

## 7. Risks

| Risk                                                          | Mitigation                                                                                                                      |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Bass tracking latency is physics-bound (31 Hz = 32 ms period) | Instant gate from the envelope, start at the held pitch and glide, EXT path for attack. State the figure honestly in the docs.  |
| Tracking quality below the bar (wrong notes, octave errors)   | Two fused estimators, harmonic-sum octave check, hold-instead-of-guess, corpus eval with hard CI thresholds and a held-out set. |
| WASM CPU in the AudioWorklet                                  | Base-rate oscillators, 2x only on the nonlinear part, the tracker off in MIDI mode; benchmark in a real browser before PR 6.    |
| Web MIDI timing jitter                                        | Timestamp → frame-offset scheduling in the worklet (PR 4a).                                                                     |
| 32-param cap                                                  | Discrete switches in config (D3); one slot left. Anything more goes to config, never a stride change.                           |
| Trademark / look-alike                                        | Generic name, own UI, architecture described in docs only.                                                                      |
| DAW treats the plugin as an effect, not an instrument         | Document per host; it is an effect with MIDI in (aux/sidechain routing), which is what guitarists use anyway.                   |

## 8. Decisions and open questions

Decided (maintainer, 2026-12-10):

- Key priority: last-note default, low/high selectable (D2).
- The maintainer records the DI corpus on 6/7-string guitar and 4/5-string
  bass; `pitch_labeler` proposes labels, the maintainer reviews them in
  Audacity. Plain git, ~1-2 minutes (~10 MB), 48 kHz mono 16-bit WAV. (The
  earlier ~5 MB figure was an underestimate of how little audio that holds.)
- The `baritone` profile also covers 7-string guitar (low B1).
- No hardware guitar-to-MIDI unit: the baseline is an offline reference only.
- No hex pickup yet: PR 7 waits for one (its corpus needs it).
- Work runs one issue at a time in a single session.
- Hex-pickup polyphonic mode is in scope (PR 7). PR 1 and PR 3 reserve for it:
  multi-voice synth core, and hardware-channel input on the block.
- Desktop MIDI library: libremidi (D7).

Open: none.
