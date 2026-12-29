# packages/core

Shared C++ DSP core — a single library housing all audio DSP and graph logic,
usable by every target with zero language bridges between DSP and platform
APIs (web via Emscripten/WASM, desktop, VST3/CLAP/AU/AAX, iOS, Android).

## What's real (issue #14, first PR)

- **Audio graph engine** (`include/openaxe/{grid_config,block,graph_validation,graph_rig}.h`
  - matching `src/*.cpp`) — an original, dependency-free C++ port of the
    app's existing TypeScript graph engine (`apps/web/src/engine/GraphRig.ts`
    and friends). Blocks live on a grid, wired left-to-right by column;
    column ordering alone makes cycles structurally impossible, so there's no
    topological sort anywhere. Deliberately excludes anything Web-Audio- or
    real-time-processing-specific from the TS original (live node wiring,
    analyser taps, master bus, params) — this is the topology/bookkeeping
    layer only.
- **NAM inference wrapper** (`include/openaxe/dsp/nam_amp.h` +
  `src/dsp/nam_amp.cpp`) — wraps NeuralAmpModelerCore's `nam::DSP`, exposing
  model loading, sample-rate-aware reset, real-time process, input/output
  level calibration (dBu), loudness, and slim-size quality control as a
  clean C++ class (`openaxe::dsp::NamAmp`).
- **All four algorithmic reverbs** (`include/openaxe/dsp/{hall_reverb,room_reverb,plate_reverb,early_reflections}.h`
  - matching `src/dsp/*.cpp`) — hand-written, permissively licensed DSP
    (issues #372 and #618): `HallReverb`
    (20 params: dry/early/late levels, size, width, predelay, diffuse,
    low/high cut+crossover+multiplier, spin, wander, decay, early send,
    modulation, overall wet level, ducking), `RoomReverb` (19 params, its own
    size/damping/boost controls), `PlateReverb` (11 params, including
    an algorithm voicing switch), and
    `EarlyReflections` (9 params, no late-reverb tail — just the
    discrete early-reflection cluster). Stereo. They use no third-party
    code — the Pro link set contains no GPL/LGPL translation unit.
- **Real-time audio engine + full `extern "C"` API** (issue #14's follow-up
  PR): `include/openaxe/engine.h` + `src/engine.cpp` add
  `openaxe::engine::AudioEngine`, a layer on top of `GraphRig` that gives
  each block a live DSP object (NAM for the 5 amp-family kinds, one of the
  4 permissive reverb algorithms for `kReverb`, one of the 5 DSPark effects for
  `kCompressor`/`kEq`/`kNoiseGate`/`kTremolo`/`kPhaser`, hand-written DSP for
  `kChorus`/`kFlanger`/`kDelay`, and passthrough
  for `kCab`/`kMixer`, which aren't DSP effect kinds), pre-allocated
  buffers, and real column-ordered signal routing.
  `include/openaxe/api.h` + `src/api.cpp`
  expose it as an `extern "C"` surface (int32 ids, not `GraphRig`'s strings —
  portable across C/WASM/FFI): topology, `reset`/`process`, generic param
  get/set/info, NAM model management, reverb algorithm choice, and metering.
- **Compressor, EQ, Noise Gate, Tremolo** (`include/openaxe/dsp/{compressor,equalizer,noise_gate,tremolo}.h`
  - matching `src/dsp/*.cpp`) — four DSPark processors wrapped behind the same
    thin-class interface as the reverbs, via a generic adapter
    (`src/dsp/internal/dspark_wrapper.h`) that any future DSPark effect plugs
    into with just a param table. `Compressor` (9 params: threshold/ratio/
    attack/release/knee/makeup_gain/character — Clean/Opto/FET/Varimu —/mix/
    sidechain_hpf, a high-pass on the detector only, off at 20 Hz),
    `Equalizer` (12 params: 4 bands × frequency/gain/Q, low-shelf/2 mid
    peaks/high-shelf), `NoiseGate` (6 params: threshold/hysteresis/attack/
    hold/release/range), `Tremolo` (3 params: rate/depth/shape — Sine/
    Triangle/Square, stereo with the right LFO 180°-offset). Envelope times
    are in ms. These are the last four kinds issue #22 had still running on
    native Web Audio nodes — wired to the web app via `apps/web/public/
wasm-core/{compressor,eq,noiseGate,tremolo}Worklet.js` and the matching
    TS classes.
- **Chorus** (`include/openaxe/dsp/chorus.h` + `src/dsp/chorus.cpp`) — native
  modulated delay built on `internal::VariableDelay` (issue #622), replacing
  the earlier DaisySP wrapper. 5 params: rate/depth/delay/feedback/stereo.
  Output is wet-only, so the engine's own `mix` knob owns the blend; `stereo`
  holds the right channel's LFO 90° ahead of the left, or collapses to mono.
- **Phaser** (`include/openaxe/dsp/phaser.h` + `src/dsp/phaser.cpp`) — wraps
  `dspark::Phaser` through the same `DsparkEffect` adapter as the Compressor,
  voiced as an MXR Phase 90 (issue #317): the EVH pedal's circuit with its
  Script/Block switch, replacing a hand-rolled 4-param implementation
  (rate/depth/feedback/stages). 2 params: rate (the pedal's Speed knob,
  0.1–8 Hz, default 0.5) and script (the Script switch, default Script voice
  on). Stages (4), triangle LFO, 200 Hz–2.8 kHz sweep, mono sweep and wet-only
  output are fixed in `Configure()` — fewer knobs on purpose, the way the
  pedal has one. The engine's own `mix` knob (default 0.5 for `kPhaser`)
  owns the blend.
- **Convolver** (`include/openaxe/dsp/convolver.h` + `src/dsp/convolver.cpp`)
  — cabinet/room impulse-response convolution, the DSP behind a Cab block.
  Partitioned convolution in the standard two-part form: a direct time-domain FIR
  for the first 64 taps, then FFT partitions through a frequency-domain delay
  line (with a small hand-written radix-2 FFT, so no new third-party dependency).
  That shape is what makes it **zero-latency for any block size** - a purely
  block-based FFT scheme would either delay the stream or leave a gap in it. A
  2048-tap cab IR costs roughly 40x less than a direct FIR would.
- **WAV decoder** (`include/openaxe/dsp/wav.h` + `src/dsp/wav.cpp`) — decodes
  a WAV file held in memory (8/16/24/32-bit PCM, 32/64-bit float, any channel
  count folded to mono, WAVE_FORMAT_EXTENSIBLE, unknown chunks skipped) and
  resamples with a windowed-sinc kernel. Only a browser gets audio decoding for
  free, so this is what lets the desktop app and a plugin load an impulse response
  at all - bytes in, samples out, the same shape as loading a NAM model from JSON.
  A malformed or compressed file returns nullopt rather than throwing.
- **Tone stack** (`include/openaxe/dsp/tone_stack.h` + `src/dsp/tone_stack.cpp`)
  — the 4-band Bass/Mid/Treble/Presence stack the engine runs after every NAM
  model (low shelf 100Hz, peaking 1kHz Q0.7, high shelf 5kHz, peaking 8kHz Q0.5,
  each ±12dB). Frequencies and slopes match the Web Audio `BiquadFilterNode`
  chain the web app used to own privately, so moving it here didn't change how
  the web app sounds - and the desktop app, which had no tone controls at all,
  now matches it. Flat is bit-exact passthrough, so an un-EQ'd amp costs nothing.
- **Matched loudness** (issue #723) — every load also plays 0.2 s of guitar through
  a copy of the model and keeps how loud it came out (`NamAmp::LevelDb`). With an
  amp-family block's `match_level` at 1, the engine brings the model's output to a
  fixed level for amps, and to the level of its input for the other kinds. The
  `.nam` file's own `loudness` is not used: it is often missing, and it is measured
  with a signal so hot that a clean amp looks as loud as a driven one.
- `include/openaxe/core.h` + `src/core.cpp` — the pre-existing #13
  placeholder (`openaxe::core::version()`), unchanged.

**Test suite** (`tests/`, CTest): `graph_validation_test` and `graph_rig_test`
port the boundary-value matrix from `graphValidation.test.ts`/
`GraphRig.test.ts` almost 1:1. `api_test` checks handle lifecycle.
`nam_amp_test` is a real integration test — it loads an actual `.nam` model
bundled with the vendored NeuralAmpModelerCore submodule
(`third_party/nam-core/example_models/lstm.nam`), resets it, processes an
impulse through it, and asserts every output sample is finite.
`wav_test` builds WAV files byte by byte in memory to cover each sample format,
stereo folding, 24-bit sign extension, extensible headers and the malformed cases
(truncated, compressed, no data chunk), plus the resampler's length and frequency
behaviour.
`convolver_test` checks the convolver against brute-force direct convolution for
every combination of IR length and block size (including block sizes that aren't a
multiple of the partition), which is the only way to catch the off-by-one errors a
frequency-domain delay line invites - they sound like a comb filter rather than an
obvious failure.
`tone_stack_test` measures the stack's actual frequency response - each band
boosting and cutting its own region while leaving the others alone, holding at
96kHz, and staying bit-exact while flat.
`{hall_reverb,room_reverb,plate_reverb,early_reflections}_test` each sweep every
one of that algorithm's parameters to their min/max and process a real
stereo impulse through it, asserting a genuine non-silent, finite reverb
tail comes out. `reverb_all_algorithms_test` constructs and processes
audio through all four algorithms in one executable. `compressor_test`/`equalizer_test`/`noise_gate_test`/
`tremolo_test` do the same parameter-sweep + real-audio pattern for the four
DSPark wrappers (a loud sine comes out measurably compressed/gated/modulated,
a band boost measurably louder than a cut, silence measurably crushed), and
`engine_test`'s DSPark case + `api_realtime_test`'s `TestEndToEndDsparkRig`
run all four kinds in a chain through the engine and the full `extern "C"`
surface.

## The outputs

Each OUT port has a DC blocker (issue #573), a 5 Hz high-pass without delay before the
scene, port and master levels. Amp models put out an offset even at rest. Without the
filter that costs headroom, and mutes and rig switches thump. A bass low B (31 Hz) loses
0.1 dB. It is always on; tests that send a constant through a rig, or compare it bit by
bit, turn it off with `AudioEngine::blocks_dc`. A Send that drives the interface goes
out before it.

## Channels (issues #727, #728)

After `openaxe_enable_channels`, every amp, amp+cab, pedal, outboard, space and
cab block holds four channels, each with its own model or IR, params, calibration
and I/O trims. A scene keeps only the block's channel and bypass, so an edit is heard in
every scene on that channel. A channel never used before starts as a copy and
shares the loaded model or IR until it gets another.

A switch is over within 50 ms, counted from the buffer that sees it: the new
model listens unheard for 40 ms, because an idle one still holds old audio, then
fades in over 10 ms. Only then do two models run at once. If that would take
more than 80% of the time available, as measured, the block fades out and back
in over the same 50 ms instead. Channels that share a model only move their
knobs. All channels of a block come out equally late, bypass included, however
many of them run behind a resampler, and that delay counts in the routing. An amp
in a rig without channels is just as late.

`openaxe_set_model_oversampling` runs every capture at twice its rate (issue #574),
which moves most of its aliasing out of hearing. A capture looks back a fixed number
of samples, so it cannot be run faster: two copies of it take turns instead, one on
the samples as they are and one on the points halfway between, with linear-phase
half-band filters around them (`dsp/internal/model_oversampler.h`). That costs twice
the CPU and 25 samples at the capture's rate, which the latency above includes. A
`Linear` model makes no harmonics and is left alone.

A cab starts a switch with its tails cleared. An IR longer than the 40 ms is
therefore still filling up after the fade, as if the notes before the switch had
not been played into it. An amp and a cab that change in the same scene change
fade over the same samples.

The rig document stores all four as version 3, see below.

### Loading while it plays (issue #730)

`openaxe_asset_begin_model` / `_ir_wav` / `_ir` make a model or IR ready away from the
rig, in small steps: `openaxe_asset_step` never takes much of a 128-frame buffer in
the web build (0.7 ms at most on an M-series Mac, for A1, A2 and a 10 second IR).
`openaxe_asset_commit` then puts it in a channel, without a suspend, and a channel that
plays crossfades to it. It asks for a suspend only where channels are off, or where the
block would come out later than before. `openaxe_set_channel_loading` marks a channel
whose asset is on its way: choosing it keeps the old sound until the commit.
`openaxe_clear_channel` empties one that no scene is on.

- **Web:** the worklet does one step per buffer while audio runs, so a model takes 170 to
  240 ms instead of stopping the sound for 30 to 50.
- **Desktop and plugin:** `packages/shared/include/openaxe/live_load.h` does the steps on
  the calling thread. A rig without channels still pauses, for the commit alone.

## Rig state wire format (issues #119, #120)

`openaxe_serialize_state` / `openaxe_serialize_state_ex` /
`openaxe_load_state` (`include/openaxe/api.h`, implemented in
`src/serialization/{json rig_state sha256 base64}.{h,cpp}` — a hand-written
dependency-free JSON module plus the state mapping) turn an entire rig into
one JSON document and back. This is the single preset/scene model for host
chunks, preset files, and eventually IndexedDB - step 5 of ARCHITECTURE.md's
migration order, and the prerequisite that lets a plugin (#16) save state at
all. Model/IR asset payloads ride inside the document when the caller asks
for embedding (`serialize_state_ex(..., embed_assets=1)`); without it blocks
record relinkable references only.

```json
{
  "schemaVersion": 1,
  "blocks": [
    {
      "id": "2",
      "kind": "delay",
      "row": 0,
      "col": 3,
      "bypass": false,
      "inputTrim": 1.0,
      "outputTrim": 1.1,
      "delayModel": "digital",
      "params": { "time": 250, "feedback": 0.5, "tone": 6000 }
    },
    {
      "id": "3",
      "kind": "reverb",
      "row": 1,
      "col": 4,
      "reverbAlgorithm": "room",
      "params": { "decay": 2.1, "high_cut": 5200 }
    }
  ],
  "edges": [
    { "id": "7", "from": { "blockId": "-1", "port": 0 }, "to": { "blockId": "2", "port": 0 } },
    { "id": "9", "from": { "blockId": "2", "port": 0 }, "to": { "blockId": "-2", "port": 0 } }
  ],
  "masterLevel": 0.8,
  "masterMuted": false
}
```

Field notes:

- **Params are keyed by SYMBOL, never by index.** Index order is a core
  implementation detail (`GetParamInfo()` tables); a reorder must never remap
  a saved rig. On load, unknown symbols are skipped and counted - not a
  failure.
- **Block ids are strings** (the graph layer's ids, decimal here). Load maps
  them onto fresh engine ids through a document-local table, so edges resolve
  regardless of renumbering; duplicate ids in one document skip the second
  block. Rail jacks serialize as `"-1"`/`"-2"`; `"IN"`/`"OUT"` load equally.
- **`kind` strings** are the TS union's hyphenated literals
  (`noise-gate`, ..., `delay`, `reverb`, `amp`, `amp-cab`, `pedal`,
  `outboard`, `space`, `cab`, `mixer`) - block.h's documented
  future mapping lives in `rig_state.cpp`.
- **`bypass`** appears only for kinds with a bypass concept (everything except
  cab/mixer), mirroring types.ts. **`inputTrim`/`outputTrim`**
  (core extensions, always written) are the per-block I/O staging gains.
- **`reverbAlgorithm`** (`hall|room|plate|early-reflections`) rides on reverb
  blocks and **`delayModel`** (`digital|analog|tape`) on delay blocks - both
  choose which DSP object backs the block rather than being params, so they
  are applied BEFORE params on load (both calls re-seed the param table).
- **Amp calibration caveat**: an amp-family block's `input_level`/`output_level`
  params carry its loaded model's dBu calibration. They are serialized only
  while actually set (model-defined or user-written); restoring them cannot
  fabricate an override over whatever model gets loaded later.
- **Scenes** (issue #711) make it `"schemaVersion": 2`; a rig without them is
  still written as 1, and both load. The root gains `"activeScene": 0..7` and
  `"scenes"`, eight `{"level": 1.0}` objects, with a `"name"` when the UI gave them one. Each block gains `"scenes"` too:
  eight objects with that scene's `bypass`, `inputTrim`, `outputTrim`,
  `relayMuted`, `reverbAlgorithm` / `delayModel`, `synthConfig` and `params`,
  which then no longer appear on the block itself. What all scenes share stays
  there: the asset, relay link and an amp's `input_level`, `output_level` and
  `slim_size`. On load the block's own fields apply to every scene first, so a
  missing or damaged entry falls back to them. Builds from before scenes refuse
  version 2 rather than load it wrongly.
- **Channels** (issue #729) make it `"schemaVersion": 3`; a rig without them is
  still written as 1 or 2, and all three load. Each block that has channels gains
  `"channels"`, four entries for A to D with that channel's `inputTrim`,
  `outputTrim`, `model` or `ir`, and all its `params`, calibration and slim size
  included. An entry is `null` for a channel never used. Its `"scenes"` then hold
  only `"channel": "A".."D"` and `bypass`; in a rig without scenes, those two are
  on the block. Embedded assets move to the root's `"assets"`, base64 by SHA-256:
  `{"<hash>": "<payload>"}`, once for every channel and block whose `hash` names
  it. A letter the document has no channel for plays A, and an asset that cannot be
  found leaves only its own channel empty. Builds from before channels refuse
  version 3. Version 1 and 2 documents open with channels too (issue #732): a
  block's one setting is channel A, and the different settings its scenes use
  become A to D. More than four need a second copy of the block next to it; when
  the grid has no room, the first four stay and `openaxe_state_changed_scenes`
  names the scenes that lost theirs. The rules are in `channel_convert.cpp`,
  with examples in `tests/data/channel_conversion.json`.
- **`automationSlots`** (issue #121, optional) maps automation slots to the
  blocks they are bound to: `{"3": {"blockId": "0"}, "11": {"blockId": "1"}}`.
  Slot 0 is permanently the master bus and never appears; values don't ride
  here (they live in each block's own symbol-keyed params). Restored after
  blocks exist; dangling or malformed entries skip with a count. With scenes, a
  reverb's entry also names the `reverbAlgorithm` whose knobs the slot moves:
  they reach the same knobs of whichever algorithm a scene uses, by symbol, and
  do nothing where it has none. See
  packages/vst3/README.md's design note for the slot model itself.

### Embedded assets (issue #120)

A rig that references its NAM captures and cab IRs only by id is useless to a
plugin: reopen the DAW project on another machine and the amp has no capture.
So each amp-family block with a model loaded carries a `"model"` object, and
each cab block with an IR carries an `"ir"` object:

```json
{
  "id": "2",
  "kind": "amp",
  "...": "...",
  "model": {
    "name": "lstm",
    "hash": "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    "path": "/Users/you/Captures/lstm.nam",
    "payload": "<the entire .nam JSON, base64>"
  }
}
```

- **`name`** - display label, always written when an asset is loaded. A path-
  loaded capture reports its file's stem; a JSON-loaded one records whatever
  the document it was restored from carried (empty otherwise).
- **`hash`** - lowercase hex SHA-256 of the exact source bytes, always
  written. A UI verifying a relinked file matches the missing asset hashes the
  candidate and compares.
- **`path`** - the source file location, best-effort (empty for assets that
  never came from a file), so a load on the same machine can relink.
- **`payload`** - the asset itself, **only when `embed_assets` is non-zero**:
  the `.nam` JSON verbatim for models, the WAV file bytes (or a synthesized
  32-bit-float WAV when the IR arrived as raw samples) base64-encoded for IRs.
  Embedding is opt-in per call: a plugin writing a host chunk wants it, a
  desktop app writing a small `.preset` next to a model library does not.
  Blocks without a loaded asset write neither object.

Restoration order per block: **embedded payload first**, then **source path**
(relinking), then the block stays empty and the asset is reported as missing -
`openaxe_load_state` publishes the names of unresolvable assets, which
`openaxe_state_missing_asset_count` / `openaxe_state_missing_asset`
hand back to the caller until the next load. A payload that fails to decode,
overshoots the size ceiling below, or isn't a valid asset falls through to the
path attempt before giving up. Missing assets never abort the restore -
partial-failure tolerance applies to assets like everything else.

Embedded payloads are **untrusted input arriving from a project file**, so
they hit the issue #69 size ceilings on load, now enforced inside the core
(`engine.h`: `kMaxModelBytes` = 32 MiB of .nam JSON, `kMaxIrBytes` = 8 MiB of
WAV) rather than only in each front end. The decoder checks the decoded size
before allocating.

A small WAV can still describe a long IR, so its length is bounded too. A cab IR is
cut at `kMaxIrSeconds` (10 s) with a short fade, however it arrives, and `DecodeWav`
refuses header sample rates outside 8 to 768 kHz.

Cost: every amp-family block retains its capture's full source JSON and every
cab block its WAV bytes - a few MB per block. That is the price of a saved rig
that restores self-contained on a machine that has never seen the files, and
it buys byte-stable re-serialization: restoring a document and saving it again
reproduces it exactly, because restored blocks keep the document's own
name/path metadata (`SetModelSourceInfo` / `SetIrSourceInfo`).

### Versioning policy

`schemaVersion` is bumped for any breaking shape change. Missing field means
1 (the web app's existing presets predate it). Versions this build knows are
accepted; a NEWER version is rejected (`OPENAXE_LOAD_STATE_UNSUPPORTED_VERSION`)
rather than guessed at. Unknown fields inside a known version are ignored -
forward-compatible by construction.

### Compatibility with the web app's existing preset files

The shape is a superset of `apps/web/src/presets/types.ts`'s `Preset`
(`blocks[]` with `id/kind/row/col/bypass/params`, `edges[]` with `from`/`to`
jacks, `masterLevel`, `masterMuted`), so today's exported `.json` files load
as-is. Those files predate core symbols in a few places, so documents WITHOUT
a `schemaVersion` get exactly the interpretation `RigBlock.ts` +
`openAxeRigWorklet.js` apply today:

- `params.input_level`/`output_level` mean the **I/O trims**, not the amp
  family's calibration params (which canonical documents carry under those
  same names only when genuinely calibration).
- Reverb blocks' UI abstractions (`roomSize`, `damping`, `width`, `predelay`,
  `spin`, `wander`, `earlySend`, `dryLevel`, `wetLevel`, `duck`) route through the core's
  `ReverbControl` mapping; the algorithm select arrives as
  `params.reverbAlgorithm`.
- Delay blocks' `params.model` may be the select string
  (`"digital"|"analog"|"tape"`) or the numeric symbol value (0..2).

Canonical documents (with `schemaVersion`) always use core symbols directly.

### Failure semantics

Hard failures reject the whole document and leave the graph untouched:
unparseable JSON, wrong root shape, missing `blocks`/`edges` arrays, or an
unsupported `schemaVersion`. Everything else follows applyPreset's
partial-failure tolerance (#64): malformed entries, unknown kinds, dangling
or rejected edges, and unresolvable params each skip individually while the
rest restores. `openaxe_serialize_state` uses the usual two-call sizing
pattern (pass NULL to get the required capacity, NUL included). Both calls
are control-thread only - allocate/rebuild topology - so suspend audio around
them like every other mutation.

Tests: `tests/json_test.cpp` covers the JSON module itself (escapes, number
round-tripping, malformed input, depth limits); `tests/api_state_test.cpp`
is issue #119's round-trip proof - a non-trivial rig (amp + cab + effects +
mixer) serialized, reloaded into fresh graphs, and asserted
field-by-field PLUS bit-exact audio equivalence through `openaxe_process`;
`tests/api_state_assets_test.cpp` is issue #120's - a real capture and a real
IR embedded into a document that restores sample-identically after the source
graph is destroyed (the sources exist nowhere on disk), plus the payload ->
path -> missing fallback ladder, the size ceilings, and SHA-256/base64
known-answer tests; `tests/api_automation_slots_test.cpp` is issue #121's -
slot values surviving kind-swapping rebinds, save/reload landing on the same
control, master-slot immutability, and soft-failure tolerance for malformed
binding documents.

## Vendored third-party DSP libraries

All added as git submodules under `third_party/`:

| Path       | Upstream                                                                                | License | Wired into the build?                                              |
| ---------- | --------------------------------------------------------------------------------------- | ------- | ------------------------------------------------------------------ |
| `nam-core` | [`sdatkinson/NeuralAmpModelerCore`](https://github.com/sdatkinson/NeuralAmpModelerCore) | MIT     | **Yes** — see `nam_amp.cpp` above                                  |
| `dspark`   | [`CristianMoresi/DSPark`](https://github.com/CristianMoresi/DSPark)                     | MIT     | **Yes** — Compressor/Equalizer/NoiseGate/Tremolo/Phaser, see above |

The reverb algorithms (hall/room/plate/early-reflections/spring) are
hand-written and vendor nothing, so the Pro link set contains no GPL/LGPL
translation unit.

Only one of these libraries vendors its own nested submodules —
after cloning this repo, run:

```bash
git submodule update --init --recursive -- packages/core/third_party/nam-core
```

`nam-core`'s nested submodules are Eigen (`gitlab.com/libeigen/eigen`) and
`AudioDSPTools`.

`signalsmith-dsp`, `analog-tape-model`, and `lsp-plugins` were vendored
early on for effect kinds that were never built (tape delay character,
LSP-backed compression/EQ) and removed once it was clear nothing depended
on them — `analog-tape-model` in particular was investigated in depth
(a JUCE-bound `HysteresisProcessor`, plus a `switch`-not-`if constexpr`
solver branch that unconditionally pulled in RTNeural) and never got past
that scoping stage. If tape modeling or LSP-backed effects come back as a
real feature, re-vendor from scratch rather than reviving these — `LSP
Suite`'s upstream in particular had already been the wrong repo (post-1.2.0
decomposition moved the actual DSP classes to `lsp-plugins/lsp-dsp-units`).

**RTNeural was evaluated and deliberately dropped, not vendored.** It's a
generic neural-inference engine (no built-in amp/pedal-specific behavior at
all) used elsewhere in the Chowdhury-DSP ecosystem for standalone
neural-pedal captures (e.g. a Klon Centaur emulation). This project doesn't
need a second neural engine for that: pedal/outboard gear will be modeled
as NAM captures too (NAM's format isn't amp-specific — it captures any
nonlinear audio device), reusing the same `NamAmp` wrapper and graph engine
already built here rather than adding a second, narrower inference engine
alongside it.

## DSP regression testing (issue #315)

`tests/dsp_regression_test.cpp` is the guard on how the effects sound. Five
deterministic stimuli — impulse, exponential sweep, two-tone, silence, and a
synthetic pluck — are rendered through every compiled effect via `AudioEngine`
(so the engine's mix/level staging and param smoothing are covered too), and
each output is reduced to a fingerprint compared against
`tests/golden/dsp_metrics.json`.

| file                            | role                                                                        |
| ------------------------------- | --------------------------------------------------------------------------- |
| `tests/dsp_stimuli.h`           | the five signal generators, and why each one exists                         |
| `tests/dsp_metrics.h`           | the fingerprint and its tolerances, and why it is metrics rather than audio |
| `tests/dsp_regression_test.cpp` | the case table, the comparison, and `--bless`                               |
| `tests/golden/dsp_metrics.json` | the references — generated, reviewed by diff                                |

The metrics are chosen so a failure localises the change rather than just
reporting one: `onset` pins a delay time or added latency to the sample, the
band shape localises a filter move to an octave, and L/R correlation catches a
channel swap or a width change that no mono level metric would see.

Two things it deliberately does not do. It does not compare raw audio — float
results differ across the compilers and platforms CI runs, so every gate is a
tolerance. And it does not hash the output, for the same reason: a hash would
differ everywhere and could only ever be noise.

The band tolerance is level-dependent for the same reason, and the figures come
from a measurement rather than a guess: the harness' first Linux/GCC run against
macOS/clang references drifted in one case of 25 — the room reverb,
whose recursive feedback network compounds a libm difference over the render —
and only in bands 47–63 dB down. Bands carrying real energy are held to 1 dB;
bands below −45 dB relative get 6 dB, which costs no sensitivity that matters
because a change big enough to hear moves the loud bands and the level metrics
too. Both figures are re-checked against deliberately injected regressions.

Re-blessing is documented in [`CONTRIBUTING.md`](../../CONTRIBUTING.md#changing-how-an-effect-sounds).

`tests/dsp_quality_test.cpp` (helpers in `tests/dsp_quality.h`) covers what the
fingerprint cannot: noise on quiet signals, a Mix below 100%, a block that has run
and then settled, a param crossing the value that switches a stage in, DC, and
aliasing. Add a row when you change an effect. A row that names an issue is a known
fault: it has to keep failing until the fix lands, and then the test asks for the
marker to be removed.

## Non-goals (not yet — tracked for follow-up work)

- ~~Preset/JSON (de)serialization~~ — done (see "Rig state wire format" above);
  migrating the web/desktop front ends onto it is the follow-up.
- Full lock-free concurrency: `Process()` itself is allocation-free and its
  params are lock-free atomics, but topology mutation
  (add/remove/connect/disconnect) and NAM model loading are not claimed safe
  to call concurrently with `Process()` — no real host drives this from an
  audio thread yet (native tests + two browser AudioWorklets, see below).
- iOS is still unverified. Android builds but hasn't run on a device yet (issue
  #559).

## Build verification status

**Native (macOS, this environment): verified, not just authored.** CMake
4.4.2 configures, builds, and runs the full CTest suite, including the real
NAM model load-and-process test, all four permissive reverb algorithms' real
impulse-response tests, and the joint all-algorithms test, against Debug builds:

```bash
cmake -S packages/core -B packages/core/build -DOPENAXE_BUILD_TESTS=ON -DCMAKE_BUILD_TYPE=Debug
cmake --build packages/core/build
ctest --test-dir packages/core/build --output-on-failure
```

**Emscripten: verified for issue #22's first slice.** `openaxe_core`
itself stays a plain `STATIC` library (Emscripten's export/link flags only
apply to a final linked module); a small `openaxe_core_wasm` executable
target (empty `src/wasm_entry.cpp`, no `main()` needed for the
`MODULARIZE=1` factory-function pattern) links it and gets the actual
Emscripten treatment. `scripts/build-core-wasm.sh` builds it and copies the
output into `apps/web/public/wasm-core/`, where
`openAxeRigWorklet.js` (a real `AudioWorkletProcessor`) calls into it.
The exported functions are `CMakeLists.txt`'s `EXPORTED_FUNCTIONS` list;
extend it as more of the ABI gets used from the browser.

**Android: builds, not yet run on a device (issue #559).** NDK r30 compiles the
full engine and every test for `arm64-v8a` and `x86_64`, and the archive links
into a shared library the way the app's JNI library will. With a phone or an
emulator connected through `adb`:

```bash
bash scripts/android-core-test.sh              # build, push, run every test
bash scripts/android-core-test.sh nam_amp api_ # only the tests matching a name
bash scripts/android-core-test.sh --bench      # CPU time of NAM models per buffer
bash scripts/android-core-test.sh --build-only # no device needed
```

The Android build sets `-fsigned-char`: `char` is unsigned by default on ARM
Android, unlike every other target, and NAM's resampler refuses to compile that
way.

**iOS: still unverified.** The iOS branch in `CMakeLists.txt` is unchanged from
#13's scaffold.

### A gotcha worth knowing if you extend this

`openaxe_core` is a `STATIC` library. NeuralAmpModelerCore's architecture
parsers (LSTM, WaveNet, ConvNet, Linear) each self-register via a static
initializer with no other symbol anything here calls directly. A plain
static-archive link only pulls in object files that resolve a currently
undefined symbol, so those registration-only translation units get silently
dropped — `get_dsp()` then fails at runtime with "No config parser
registered for architecture: ...". Any executable that needs NAM model
loading to actually work must link `openaxe_core` with whole-archive
semantics, e.g. `$<LINK_LIBRARY:WHOLE_ARCHIVE,openaxe_core>` (CMake
3.24+, portable across GNU/Apple/MSVC linkers) — see `tests/CMakeLists.txt`
for the pattern `nam_amp_test` uses.

## Build targets

```bash
# Native desktop (macOS, Windows, Linux) - the one verified above
cmake -B build/native -DCMAKE_BUILD_TYPE=Release
cmake --build build/native

# WASM (web, via Emscripten) - verified for issue #22's first slice; use
# scripts/build-core-wasm.sh instead, which also copies the output into
# apps/web/public/wasm-core/
emcmake cmake -B build/wasm -DCMAKE_BUILD_TYPE=Release
cmake --build build/wasm --target openaxe_core_wasm
# Built with WASM SIMD (-msimd128 -msse4.1, #726): needs Chrome 91, Firefox 89 or Safari 16.4

# iOS - unverified
cmake -B build/ios -G Xcode -DCMAKE_SYSTEM_NAME=iOS
cmake --build build/ios

# Android (via NDK) - see "Build verification status"
ABI=arm64-v8a bash ../../scripts/android-core-test.sh --build-only
```
