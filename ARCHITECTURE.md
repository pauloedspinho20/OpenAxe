# Architecture: one C++ engine, four front ends

OpenAxe ships (or plans to ship) as a web app, a native desktop app, a
VST3/CLAP/AU plugin, and mobile apps. They are four shells around **one**
audio engine: `packages/core`, C++20, no platform APIs, no UI.

The rule this codebase is converging on:

> **All application logic lives in `packages/core`. A front end owns
> presentation, device/host integration, and persistence plumbing — nothing
> that decides how the rig sounds or behaves.**

"Logic" here means anything a second front end would otherwise have to
reimplement: DSP, signal routing and its rules, param semantics and ranges,
model/IR loading, metering, and the mapping between what a user sees and what
the DSP does.

## Layers

```
┌──────────────────────────────────────────────────────────────────────────┐
│ Presentation      apps/web (React) · desktop webview · VST3 editor ·     │
│                   mobile webview (planned) — one shared React UI         │
├──────────────────────────────────────────────────────────────────────────┤
│ Integration       Web Audio worklet · miniaudio + window.openAxe bridge  │
│                   · iPlug2 processor · mobile: miniaudio + JNI / Swift   │
├──────────────────────────────────────────────────────────────────────────┤
│ Engine ABI        packages/core/include/openaxe/api.h — extern "C",   │
│                   int ids, float params, no exceptions, no allocation on │
│                   the real-time path                                     │
├──────────────────────────────────────────────────────────────────────────┤
│ Core              graph_rig · graph_validation · engine · dsp/*          │
└──────────────────────────────────────────────────────────────────────────┘
```

Every front end talks to the same `extern "C"` surface. It is deliberately
narrow (int block ids, float params, out-params instead of exceptions) so it
survives WASM, FFI, JNI, and a plugin host equally well.

### What the ABI already covers

Topology (`add_block`/`connect`/`move_block`, with validation), params by index
plus metadata (`block_param_info`), NAM model load/unload, reverb algorithm
choice **and** the user-facing reverb control mapping (`set_reverb_control`),
delay models, the Synth, P-Synth and FM Synth blocks' structured config, sample-accurate
MIDI note queue and live audio-to-MIDI pitch-tracking readout
(`openaxe_set_synth_block_config`, `openaxe_synth_block_midi`,
`openaxe_get_synth_block_tracking`, epic #588), the Looper's timed commands
and status (`openaxe_looper_command`, `openaxe_looper_pedal`, `openaxe_looper_status`, `openaxe_looper_transfer`, epic #710; one
Looper per rig, hidden from the palette until its release), per-block bypass and I/O trims,
master level/mute, per-block meters, and CPU load. Next to the graph, a separate `OpenAxePlayer` handle
(`openaxe_player_*`, issue #205) plays a backing track with pitch-preserving
speed, transposition and an A-B loop (Signalsmith Stretch). It has no routing
path into the rig: shells render it after the graph and mix it in the Global
Mixer, so it reaches the user's device and survives staged rig switches. Decoding stays in the UI (`decodeAudioData`), which every webview has.
A third handle, `OpenAxeMidiSynth` (`midi_synth.h`, TinySoundFont), plays a
tab's score from a SoundFont with per-track mute/solo/volume/pan, metronome
and count-in, rendered the same way.

**Rail ports (issue #697).** The IN and OUT rails have up to four ports each
(`openaxe_set_rail_input_config` / `openaxe_set_rail_output_config`: interface
channel, trim or level, mute). The shell passes every hardware input channel
in; core picks each port's channel and renders one stereo bus per OUT port
(`openaxe_copy_rail_output`). `RigSwitch` blends all four buses on a preset
switch, so read them only after `openaxe_process*`.
`openaxe_set_rail_live_state` applies the built-in-mic guard and the DI
audition mute to IN 2-4.

**Global Mixer (issue #700).** `OpenAxeMetronome` (sample-accurate click) and
`OpenAxeGlobalMixer` are separate handles that outlive rig switches. The mixer
takes the four OUT buses plus metronome, player and tabs, applies level, pan,
mute, solo and a per-source OUT port, then the master and an optional true-peak
limiter (off by default, issue #723), and returns four stereo
buses that the shell maps to hardware channels. The player and the tab synth
share a transport, so the shell routes a loaded track to the `player` or `tabs`
channel by the `bus` it was loaded with. YouTube and Spotify embeds never reach
it: they play in a cross-origin iframe.

The rest of the surface: Send/Return relays (`openaxe_set_relay_*`, bus
links, interface channels, mute, delay compensation and a round-trip ping,
issue #566), and capture (`openaxe_capture_*`): the reference and probe
signals, dry/wet alignment (latency, polarity, clock drift, clipping, SNR)
and ESR, used by the CAPTURE view on every shell (see
[docs/capture-training.md](./docs/capture-training.md)).

### What a front end is still allowed to own

- Device and host integration: Web Audio graph plumbing, miniaudio streams, the
  plugin's process callback.
- Persistence _mechanism_: IndexedDB in the browser, a shared on-disk store
  for the desktop app and the plugins, host state chunks for a plugin's rig.
  See [Persistence](#persistence) — which mechanism is available is not a
  free choice, it follows from what a webview can actually keep. The preset
  _model_ belongs in core (see below).
- Rendering, layout, interaction, theming — `packages/ui` and the design
  tokens.
- Network services with no audio meaning (the Tone3000 model library client).
- Training `.nam` models: the CAPTURE view's WaveNet trainer runs on WebGPU
  or a CPU worker in the UI (or the local NAM CLI on desktop). Training is
  offline work on recorded files, not part of the rig; the analysis it
  depends on is core's.
- Visualisation: the VISUALS view's scenes and the audio features that drive
  them read analyser taps on the UI thread and never touch the signal path,
  so they stay in the front end.

## Per-target status

| Concern                      | Web                                                                                                                        | Desktop                                                                                       | VST3/CLAP/AU                                                           | Owner it should have                            |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ----------------------------------------------- |
| DSP effects                  | core via the rig worklet                                                                                                   | core, in-process                                                                              | core, in-process                                                       | core ✅                                         |
| Synth + audio-to-MIDI        | core (`SynthBlock`, `PolySynthBlock`: `PitchTracker` + a voice engine) via the rig worklet                                 | core, in-process                                                                              | core, in-process                                                       | core ✅                                         |
| MIDI note input (Synth)      | Web MIDI timestamps → worklet frame offsets (`openaxe_synth_block_midi`; Chromium/Firefox)                                 | native `libremidi` hot-plug + timestamps → `openaxe_synth_block_midi`                         | host MIDI bus → `openaxe_synth_block_midi` (sample-accurate `mOffset`) | core ✅                                         |
| Looper footswitches          | Web MIDI timestamps → audio clock (`engine/pressClock.ts`) → worklet frame offsets                                         | native MIDI thread (`midi_input.h`) → `openaxe_looper_pedal`, one period later                | host MIDI bus → core mapping model (sample-accurate `mOffset`)         | core ✅                                         |
| Saved loops (Looper)         | worklet pieces → stereo float WAV asset in IndexedDB (`looper/loopFiles.ts`); export through the browser                   | `LoopFiles` (`packages/shared`) → the same WAV in the shared store; export to `Music/OpenAxe` | the same as the desktop app                                            | core ✅ (`openaxe_looper_transfer`)             |
| Amp (NAM inference)          | core's `NamAmp` via the rig worklet                                                                                        | core's `NamAmp`                                                                               | core's `NamAmp`                                                        | core ✅                                         |
| Amp tone stack               | core (`tone_stack.cpp`) via the rig worklet                                                                                | core                                                                                          | core                                                                   | core ✅                                         |
| Signal graph + routing rules | core `graph_rig` (single rig worklet)                                                                                      | core `graph_rig`                                                                              | core `graph_rig`                                                       | core ✅                                         |
| Reverb control mapping       | core (`set_reverb_control`)                                                                                                | core                                                                                          | core                                                                   | core ✅                                         |
| Block I/O trims              | core trims via the rig worklet                                                                                             | core trims                                                                                    | core trims                                                             | core ✅                                         |
| Send/Return relays           | core relays; interface channels via the worklet's I/O                                                                      | core relays + miniaudio channels                                                              | core relays                                                            | core ✅                                         |
| Rail ports (4 IN / 4 OUT)    | core; the worklet passes every interface channel                                                                           | core; miniaudio passes every device channel                                                   | one stereo IN / OUT (host bus)                                         | core ✅                                         |
| Global Mixer + metronome     | core `GlobalMixer` / `Metronome` in the worklet                                                                            | core, in the miniaudio callback                                                               | no mixer (the DAW mixes); the metronome is a Web Audio click           | core ✅                                         |
| Bypass / master bus          | core via the rig worklet                                                                                                   | core                                                                                          | core                                                                   | core ✅                                         |
| Cab / IR convolution         | core (`convolver.cpp`) via the rig worklet                                                                                 | core, IR decoded by `wav.cpp`                                                                 | core, via `loadIrWav`                                                  | core ✅                                         |
| Tuner pitch detection        | core via WASM, TS fallback kept for tests                                                                                  | core (`openaxe_detect_pitch`)                                                                 | core, fed by the monitor tap                                           | core ✅                                         |
| Metering                     | core peak (`get_meter`) via the rig worklet                                                                                | core peak + a synthesized waveform                                                            | core peak + `MonitorTap` (seqlock ring)                                | core ✅                                         |
| Param ranges                 | generated from core (`generatedParamRanges.ts`); step/format/labels hand-written                                           | core table                                                                                    | core table + generated automation map                                  | core ✅                                         |
| Input channel routing        | Web Audio splitter/merger                                                                                                  | device layer (`audio.cpp`), same mode strings                                                 | host bus → `input_routing.cpp`, in the state chunk                     | front end ✅                                    |
| Host automation              | n/a                                                                                                                        | n/a                                                                                           | generated slot map, params reported to host                            | core ✅                                         |
| MIDI mapping                 | TS Web MIDI → core mapping model                                                                                           | core mapping model                                                                            | host MIDI bus → core, sample-accurate                                  | core ✅                                         |
| Rig state (save/restore)     | browser store                                                                                                              | browser store                                                                                 | core state doc in the host chunk (authoritative)                       | core ✅                                         |
| Presets / scenes / bank      | TS model + IndexedDB                                                                                                       | TS model + shared on-disk store                                                               | TS model + the same shared store                                       | **core model**, front-end storage ❌            |
| Per-block presets            | TS model (`blockPresets/`) + IndexedDB (`block-presets`)                                                                   | TS model + shared on-disk store (`block-presets`)                                             | TS model + the same shared store (`block-presets`)                     | front end (factory in code + shared store) ✅   |
| Library, prefs, asset cache  | IndexedDB + localStorage                                                                                                   | shared on-disk store                                                                          | the same shared store                                                  | front end ✅                                    |
| Backing-track player         | core `BackingPlayer` rendered after the rig in the worklet                                                                 | core, rendered after the graph in the miniaudio callback                                      | not offered (the DAW is the transport)                                 | core ✅                                         |
| Tab viewer/editor            | alphaTab (render/edit) → core `MidiSynth` (SoundFont) in the worklet                                                       | same UI in the webview, core `MidiSynth` in the miniaudio callback                            | not offered                                                            | front end (alphaTab) + core synth ✅            |
| Audio-reactive visuals       | three.js WebGPU (WebGL2 fallback), features from analyser taps                                                             | same UI in the webview; 256-point output tap, recordings without audio                        | same UI in the webview                                                 | front end ✅ (rendering only)                   |
| Capture & `.nam` training    | core `openaxe_capture_*` via WASM (reference, align, drift, ESR) + WebGPU/CPU WaveNet trainer + AudioWorklet duplex re-amp | same UI, core called natively; miniaudio duplex re-amp; optional local `nam-full` CLI         | Import WAV Pair only (the DAW does the recording)                      | core ✅ (analysis) + front end ✅ (trainer, UI) |

✅ done · ⚠️ core owns it, a front end still duplicates part · ❌ not in core yet

## Migration order

Each step is useful on its own and unblocks the plugin target.

1. ~~**Amp on one engine.**~~ Done: the web path runs core's `NamAmp`, and the
   `neural-amp-modeler-wasm` npm package is gone - web and desktop no longer run
   different inference code. It also needed `openaxe_load_nam_model_json` (a
   browser has no filesystem to hand a path to), which the desktop bridge now
   uses too rather than staging a temp file.
2. ~~**One graph.**~~ Done: the web path drives core's `graph_rig` from a single
   rig worklet (`wasm-core/openAxeRigWorklet.js`) that owns one `openaxe_core`
   module and one `openaxe_graph` for the whole rig, replacing the per-effect
   worklets and the TS Web Audio node graph. The trims, bypass, master bus,
   mixer per-input level/pan, splitter per-output level (the splitter has since
   been removed: any block's output can feed several blocks), routing validation and
   metering all collapsed into the engine in one move - `GraphRig.ts` is now a
   thin driver (mirroring `NativeGraphRig`), `graphValidation.ts` is a UI
   pre-check kept in lock-step with `graph_validation.cpp` by mirrored tests, and
   the per-effect worklets are deleted. This is the step the plugin needs, since
   a VST3 has no Web Audio to fall back on.
3. ~~**Convolution in core.**~~ Done: `dsp/convolver.cpp` is a zero-latency
   partitioned convolver, and `dsp/wav.cpp` decodes and resamples IR files
   for the platforms with no `AudioContext.decodeAudioData` - so the desktop app
   loads IRs by handing the core the file's bytes
   (`openaxe_load_ir_wav`), exactly as it loads NAM models. The audio path now
   has no web-only DSP left.
4. ~~**Tuner in core.**~~ Done (issue #123): `dsp/pitch_detect.cpp` is the one
   detector, compiled to WASM for the web and called natively on
   desktop/plugin. `pitchDetect.ts` is now a thin forwarder that keeps the
   original TS algorithm only as a deterministic fallback for tests and for
   the window before the WASM module is ready. It is not in the audio path,
   so it costs no latency either way.
5. **Preset/scene model in core**, with front ends supplying only storage.
   Half done: the _rig_ state document is core's
   (`openaxe_load_state`/`save`), which is what the plugin writes into the
   host chunk and what makes the core graph authoritative in a DAW. A preset's
   eight scenes are in that document, and core switches between them (issue
   #711). The list of 512 presets is still the TS model in
   `apps/web/src/presets`.
6. ~~**Generate the UI's param ranges.**~~ Done (issue #72): every
   symbol-mapped knob's min/max comes from `generatedParamRanges.ts`, which
   `scripts/gen-param-schema.mjs` writes from `packages/core/param_schema.json`.
   Step, default, formatting and grouping are presentation and stay in
   `paramSchema.ts`; `paramSchema.coreDrift.test.ts` still guards the rest.
7. ~~**MIDI mapping in core.**~~ Done (issue #124): the mapping model, learn
   and dedupe live in core, bindings ride the rig state document (so they
   survive a DAW session), and the plugin declares a MIDI input bus and
   forwards the host's event list sample-accurately. The web path feeds the
   same core model from Web MIDI.

## Latency

For most rigs the engine's own contribution is zero: `latency_test` pushes an
impulse through a rig and confirms the DSP path adds no delay. Everything a user
feels then comes from the I/O layer.

The main exception is the Pitch block: its phase vocoder (Signalsmith Stretch)
delays its wet output by about 40 ms (50 ms in the WASM build). The engine
reports that through `BlockLatencySamples`, delays the block's own dry
side to match so the mix does not comb-filter, and compensates parallel paths
the same way it does for the synth's oversampler. `openaxe_get_rig_latency` is
what that adds up to at OUT 1, and the plugin tells its host. There a bypassed
block keeps its delay (`openaxe_set_bypass_keeps_time`), or the figure would be
wrong; the apps play it at once.

An amp adds under 1 ms when the session is not at 48 kHz, for the resampler
around its model, and 0.5 ms with 2x oversampling on
(`openaxe_set_model_oversampling`). Everywhere, that delay is the same with no model loaded and
while the amp is bypassed, so neither moves it against a parallel path.

| Target  | What sets latency                                                                           | Lowest available                                                                                                                                                                                                                              |
| ------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Desktop | miniaudio block size + the device's own buffering                                           | `bufferFrames: 0` asks the device for its smallest block; default is 128 frames ≈ 2.7ms one-way at 48kHz. `getConfig()` reports the backend's measured round-trip.                                                                            |
| Web     | The 128-frame AudioWorklet render quantum, plus the context's `baseLatency`/`outputLatency` | Fixed by the platform. `latencyHint: 'interactive'` is what the app requests; chaining worklet nodes adds **no** extra latency (they all run inside one quantum), so the win from step 2 above is CPU and behaviour parity, not milliseconds. |
| VST3    | The host's block size                                                                       | Nothing to add for most rigs. The plugin reports the rig's own latency, so the host can line the track up.                                                                                                                                    |

Rules that keep it that way:

- **Never allocate, lock, or do IO on the audio thread.** Params reach the
  audio thread as plain atomics; anything that allocates (model loading,
  algorithm switches, buffer resizes) happens on the control thread with audio
  suspended. Each core function's comment states which side it belongs on.
- **Don't resample if you can avoid it.** Desktop falls back to the device's
  preferred rate rather than forcing 48kHz through the OS resampler.
- **Ask for low latency.** The desktop stream requests miniaudio's
  `ma_performance_profile_low_latency`; the callback runs on the backend's
  own audio thread (CoreAudio's, WASAPI's, ALSA/Pulse's worker).

## Persistence

Which storage a shell uses is not a free choice — it follows from what a
webview can actually keep.

**The web** uses IndexedDB and localStorage, and always has. Nothing below
changes that: `getOpenAxe()` is null in a browser, so every store takes the
same path it always took.

**The desktop app and the plugins cannot.** Two independent reasons, and both
have to be dealt with:

1. The UI server binds a port, and the webview's origin is
   `http://127.0.0.1:<port>`. When that port was ephemeral the origin was
   different on every launch, and IndexedDB and localStorage are scoped to an
   origin — so every launch got an empty partition. Nothing was lost, exactly;
   it was stranded under an origin nothing would visit again. This is why the
   factory pack appeared to need reinstalling every time the app started. The
   server now prefers a fixed port (`kPreferredPorts`) so the origin is
   stable.
2. WKWebView and WebView2 scope website data to the **host application**. The
   desktop app's lives under `com.openaxe.desktop`; a plugin's lives under
   whatever the DAW is, a different container per DAW. So a stable port fixes
   (1) but can never let the desktop app and a plugin see one library.

Hence a filesystem store both shells reach —
`packages/shared/src/app_storage.cpp`, under the platform's per-user
application data directory. The UI talks to it through the `openAxe.storage*`
and `openAxe.asset*` bridge calls, which `storage_bridge.cpp` implements once
for both shells. This is the same conclusion `secure_storage` reached earlier
for the Tone3000 refresh token, whose header already documented the
ephemeral-port problem.

What lives where:

| Data                                       | Web                                     | Desktop + plugins                     |
| ------------------------------------------ | --------------------------------------- | ------------------------------------- |
| Presets, preset list, MIDI map             | IndexedDB                               | shared store, one record per key      |
| Tone3000 library metadata                  | IndexedDB                               | shared store                          |
| Cached `.nam` / IR blobs                   | IndexedDB                               | shared store, fetched via `/__asset/` |
| Trained captures (CAPTURE → Save)          | IndexedDB asset cache                   | shared store                          |
| Media library (tracks, tabs, theory)       | IndexedDB `media` + assets `media:<id>` | shared store (same keys)              |
| Theme, onboarding, factory-setup flag, I/O | localStorage                            | localStorage, mirrored to the store   |
| Tone3000 refresh token                     | localStorage                            | OS keychain (never the shared store)  |
| The rig itself, in a plugin                | n/a                                     | core state doc in the host chunk      |

Three details that are easy to get wrong:

- **Asset blobs do not ride the bridge on read.** The loopback server serves
  `GET /__asset/<key>` so the webview streams bytes straight into a Blob;
  base64 through the bridge would inflate every capture by a third. The
  bridge remains the fallback for when there is no such server (running a
  shell against a Vite dev server via `OPENAXE_UI_URL`).
- **Preferences stay synchronous.** Theme, onboarding and the factory-setup
  flag are read during the first render, so `prefsMirror.ts` copies the
  shared store into localStorage _before_ React mounts and mirrors writes
  back out, rather than making a dozen hooks async for a few bytes.
- **The plugin's bridge surface is a hand-written list.** The plugin has no
  `webview::bind`; `bridge_polyfill.cpp` defines one stub per name in a
  literal array. A handler added to `VstBridge` but not named there does not
  exist as far as the UI is concerned — and since the app reads "no bridge
  method" as "we must be on the web", it silently falls back to browser
  storage. `scripts/check-bridge-methods.mjs` guards that gap.

## Adding to the core

- Put it in `packages/core`, with a test in `packages/core/tests`, before any
  front end learns about it.
- Extend `api.h` with the same shape as its neighbours (int ids, float values,
  no exceptions) and note its threading contract in the comment.
- If it's a user-facing control that doesn't map 1:1 onto a DSP param — like
  the reverb's room size — resolve that **in core** (`ReverbControl` is the
  pattern), not in each front end.
- Params come from `packages/core/param_schema.json`; run
  `node scripts/gen-param-schema.mjs` and commit the generated files (CI fails
  on drift).
- Two WASM build requirements that fail _silently_ if forgotten: the module is
  linked **whole-archive** (NAM's architecture parsers self-register via static
  initializers, and a plain link drops them - every model load then fails with a
  generic "bad model"), and it is compiled with **`-fexceptions`** (Emscripten
  disables exceptions by default, so the `throw` NAMCore uses to report a bad
  model aborts the whole AudioWorklet instead of being caught and turned into an
  error code).
- New ABI a browser needs must be added to `EXPORTED_FUNCTIONS` in
  `packages/core/CMakeLists.txt`, then `scripts/build-core-wasm.sh` re-run and
  the artifacts committed — nothing rebuilds them automatically.

## Diagrams

Rendered inline by GitHub (Mermaid). Same content as the sections above, in
picture form — added during the OpenAxe rebrand (issue #151).

### One engine, four shells

```mermaid
flowchart TB
    subgraph shells["Presentation + integration (four shells)"]
        WEB["apps/web<br/>React SPA<br/>AudioWorklet + WASM"]
        DESK["apps/desktop<br/>C++ webview shell<br/>miniaudio"]
        VST["packages/vst3<br/>plugin editor + processor"]
        MOBILE["apps/ios · apps/android<br/>webview shells + miniaudio (planned)"]
    end

    ABI["packages/core/include/openaxe/api.h<br/>extern 'C' ABI<br/>int ids · float params · no exceptions"]

    subgraph core["packages/core (the one engine)"]
        GR["graph_rig<br/>topology + routing rules"]
        ENG["engine<br/>live DSP + meters"]
        DSP["dsp/*<br/>NamAmp · convolver · effects · capture_align"]
        MEDIA["BackingPlayer · MidiSynth<br/>rendered after the rig"]
        VAL["graph_validation"]
    end

    WEB -- "rig worklet calls _openaxe_*" --> ABI
    DESK -- "in-process calls" --> ABI
    VST -- "in-process calls" --> ABI
    MOBILE -- "in-process calls" --> ABI
    ABI --> GR --> ENG --> DSP
    ABI --> MEDIA
    GR --> VAL
```

The desktop shell and the plugin editor are the _same_ React SPA: each serves
`apps/web/dist` over a loopback HTTP server and points a webview at it, with a
`window.openAxe.*` bridge standing in for Web Audio. That is why they share a
storage problem, and now a store.

### Where persisted data actually goes

```mermaid
flowchart TB
    subgraph ui["The one React app, in three shells"]
        KV["storage/kv.ts<br/>get · put · delete · getAll · clear"]
        AC["engine/assetCache.ts<br/>.nam + IR blobs"]
        PM["storage/prefsMirror.ts<br/>keeps localStorage synchronous"]
    end

    BROWSER["IndexedDB + localStorage<br/>scoped to the page origin"]

    subgraph shells["Native shells"]
        BRIDGE["window.openAxe.storage* / asset*<br/>storage_bridge.cpp, shared by both"]
        HTTP["loopback server<br/>GET /__asset/:key"]
    end

    STORE[("app_storage<br/>~/Library/Application Support/OpenAxe/data<br/>%APPDATA% · $XDG_DATA_HOME")]
    KEYCHAIN[["OS keychain<br/>Tone3000 refresh token"]]
    CHUNK[["DAW session chunk<br/>the rig, from core"]]

    KV -- "web" --> BROWSER
    AC -- "web" --> BROWSER
    KV -- "desktop · plugin" --> BRIDGE
    AC -- "writes" --> BRIDGE
    AC -- "reads, streamed" --> HTTP
    PM -- "hydrate at boot,<br/>mirror on write" --> BRIDGE
    BRIDGE --> STORE
    HTTP --> STORE
    BRIDGE -. "never mirrored" .-> KEYCHAIN
    CHUNK -. "plugin only:<br/>core graph is authoritative" .-> STORE

    DESKTOP_APP["desktop app"] --> STORE
    PLUGIN_A["plugin in DAW A"] --> STORE
    PLUGIN_B["plugin in DAW B"] --> STORE
```

One store, reached by every native shell — which is the point: the desktop app
and a plugin instance in any DAW see the same presets, the same library and the
same factory pack. The browser keeps its own, because a web page has no
filesystem to share.

### Core engine: signal, params, and assets

```mermaid
flowchart LR
    subgraph fe["Front end (web worklet / desktop bridge)"]
        UI["user gesture"]
    end

    subgraph abi["extern 'C' boundary"]
        SETP["openaxe_set_param"]
        ADD["openaxe_add_block / connect"]
        LOAD["openaxe_load_nam_model_json<br/>openaxe_load_ir_wav"]
        PROC["openaxe_process"]
    end

    subgraph engine["AudioEngine (control thread unless noted)"]
        TOPO["graph_rig: block placement,<br/>edge validation, semi-smart wiring"]
        PARAM["param tables<br/>(param_schema.json generated)"]
        ASSETS["NamAmp model load · wav decode +<br/>resample · convolver partitioning"]
    end

    RT["real-time path: atomics in,<br/>float buffers out, no allocation"]

    UI --> SETP --> PARAM --> RT
    UI --> ADD --> TOPO
    UI --> LOAD --> ASSETS
    TOPO --> RT
    ASSETS --> RT
    PROC --> RT
```

### Design system: token pipeline

```mermaid
flowchart TB
    DT["packages/ui/tokens/design-tokens.json<br/>(source of truth)"]
    GEN["packages/ui/scripts/generate-tokens.mjs<br/>(--check in CI, issue #131)"]
    CSS["packages/ui/tokens/*.css<br/>CSS custom properties"]
    CPP["packages/vst3/generated/tokens.h<br/>C++ colours + sizes"]
    UI["packages/ui components<br/>primitives: Knob · Fader · Led · Meter · Toggle ·<br/>HardwareButton · ButtonGroup · Stepper · Panel"]
    SB[".storybook<br/>(component workbench)"]

    DT --> GEN
    GEN --> CSS
    GEN -- "--target=cpp" --> CPP
    CSS --> UI --> SB
```
