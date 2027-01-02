# Developer guide

How OpenAxe is built, what each part does, and every command to work on it. For the short
version, see the [README](../README.md). For contribution rules, see
[CONTRIBUTING.md](../CONTRIBUTING.md).

## Project decisions

| Area             | Decision                                                                                                                                                                                 |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Distribution     | Free & open source, licensed [GPLv3](../LICENSE)                                                                                                                                         |
| Stack            | Vite + React + TypeScript SPA (web) / C++ + webview.h + miniaudio (desktop) / iPlug2 (VST3) / webview shells + miniaudio (mobile, planned)                                               |
| Signal graph     | **Modular grid (GraphRig)** — blocks placed on a 4×10 grid, cabled left-to-right                                                                                                         |
| Audio (web)      | AudioWorklet + WASM — the same C++ core as native, compiled via Emscripten (#22 shipped)                                                                                                 |
| Audio (native)   | C++ DSP core → direct call (no FFI, no language bridge)                                                                                                                                  |
| Shared DSP core  | **C++** — hand-written permissive reverb/DSP + DSPark, NeuralAmpModelerCore (pedals/outboard gear also modeled as NAM captures, not a separate engine)                                   |
| State management | [Zustand](https://github.com/pmndrs/zustand)                                                                                                                                             |
| CSS              | CSS Modules + CSS custom properties (two hardware-inspired finishes: Carbon / Aluminum)                                                                                                  |
| Persistence      | IndexedDB (web) / filesystem (desktop/mobile)                                                                                                                                            |
| Monorepo (#13)   | pnpm + Turborepo workspaces: `apps/web`, `apps/desktop`, `apps/landing`, `apps/ios`, `apps/android`, `packages/core` (C++), `packages/vst3` (iPlug2), `packages/ui`, `packages/defaults` |

## Platform targets

| Target            | Status         | Tech                                                                                                                     | Latency Target          | Issue                                                         |
| ----------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------ | ----------------------- | ------------------------------------------------------------- |
| **Web**           | Live           | Vite + React + AudioWorklet running the C++ core as WASM (one `RigWorkletNode` owns the whole graph)                     | ~15ms round-trip        | [#22](https://github.com/pauloedspinho20/OpenAxe/issues/22)   |
| **Desktop**       | Live           | C++ + webview.h + miniaudio + React UI (webview)                                                                         | <5ms round-trip         | [#15](https://github.com/pauloedspinho20/OpenAxe/issues/15)   |
| **VST3/CLAP/AU**  | Beta           | iPlug2 (C++) + webview (React) + `packages/core` — same React UI as web/desktop, loopback HTTP + `window.openAxe` bridge | <5ms (DAW audio thread) | [#16](https://github.com/pauloedspinho20/OpenAxe/issues/16)   |
| **iOS**           | Planned        | Swift + WKWebView (same React UI) + miniaudio (CoreAudio) + `packages/core`; after Android                               | 5-8ms round-trip        | [#208](https://github.com/pauloedspinho20/OpenAxe/issues/208) |
| **Android**       | In development | Kotlin + WebView (same React UI) + miniaudio (AAudio, OpenSL ES fallback) + `packages/core` via JNI                      | ~20ms round-trip        | [#17](https://github.com/pauloedspinho20/OpenAxe/issues/17)   |
| **Shared DSP**    | Live           | C++ library with extern "C" API (`packages/core`) — drives web (WASM), desktop and plugin                                | —                       | [#14](https://github.com/pauloedspinho20/OpenAxe/issues/14)   |
| **Design System** | Live           | Storybook + `packages/ui/` + token pipeline (`design-tokens.json` → CSS + `packages/vst3/generated/tokens.h`)            | —                       | [#21](https://github.com/pauloedspinho20/OpenAxe/issues/21)   |

### Why these choices

- **C++ for DSP core** — All vendored DSP libraries are C++ (DSPark, NAMCore, Signalsmith). Wrapping them in Rust requires FFI layers for no algorithmic benefit. C++ compiles natively everywhere — desktop, VST3, iOS, Android, and WASM (via Emscripten). One language, no bridges between DSP and platform APIs.
- **Desktop: C++ + webview.h** — React UI runs in a native system webview, same process as audio engine. Zero IPC overhead for parameter changes. 5-10MB binary vs 150MB+. miniaudio after the RtAudio CoreAudio crash and the JUCE AGPL removal (issue #374; see `apps/desktop/CMakeLists.txt`). webview.h ships no menu bar, so `src/mac_menu.mm` installs the standard App/Edit/Window menus — without an Edit menu macOS gives you no ⌘C/⌘V in text fields (#300 H1).
- **VST3: iPlug2 (C++, zlib-style), not JUCE** — Direct C++ DSP integration. Its permissive license avoids JUCE's proprietary/AGPL restrictions. Supports VST3, CLAP, AU, AAX Native. Editor is the same React SPA as web/desktop via `IWebViewControl` + loopback HTTP + `window.openAxe` bridge (no IGraphics fork).
- **Mobile: webview shells, like desktop** (planned, Android first) — the same React UI runs in a WebView (Android) or WKWebView (iOS) and controls the engine over `window.openAxe`. The C++ DSP runs in a native miniaudio callback, so the audio thread never touches the webview, JNI, the JVM or Swift.

### What every platform shares

- **C++ DSP core** (`packages/core/`) — NAM inference, 15 effects, audio graph logic, capture alignment. Exposed via `extern "C"` API for maximum portability. Wraps best-in-class C++ libraries.
- **Design tokens** — Single source of truth (`packages/ui/tokens/design-tokens.json`) generating CSS custom properties (web/desktop) and `packages/vst3/generated/tokens.h` (C++ `IColor`/`constexpr float`) via `node packages/ui/scripts/generate-tokens.mjs [--target=css|cpp]`.
- **React components** — Shared between web, desktop _and_ VST3 plugin (native shells host them in a webview). The planned mobile apps reuse the same UI.

## App views

The app has six views, switched from the header (`apps/web/src/appViews.ts`).
They share the engine, so the rig keeps running whichever one is open.

| View        | What it is                                                                                                           | Where           |
| ----------- | -------------------------------------------------------------------------------------------------------------------- | --------------- |
| **RIG**     | The 4×10 block grid, up to 4 inputs and 4 outputs, presets with 8 scenes, tuner, MIDI and the Tone3000 model library | every front end |
| **THEORY**  | Scales, chords, circle of fifths, chord progressions with backing tracks, printable sheets, ear training             | web, desktop    |
| **TABS**    | Guitar Pro / MusicXML / MIDI / AlphaTex viewer and editor with practice tools, played through the rig                | web, desktop    |
| **PLAYER**  | Backing tracks with speed, pitch and A-B loops, YouTube/Spotify embeds and a 3D turntable                            | web, desktop    |
| **VISUALS** | Audio-reactive WebGPU scenes driven by your playing, with presets and recording                                      | every front end |
| **CAPTURE** | Record your own amp, pedal or outboard gear and train a `.nam` model locally                                         | every front end |

THEORY, TABS and PLAYER are the Media Center: one library and transport,
three views. The plugin doesn't offer them: in a DAW, the host is the
transport. Guided tours (Help) walk through each view.

### Media Center: THEORY, TABS and PLAYER

Code: `apps/web/src/media/` (library, transport, waveform, embeds,
turntable), `apps/web/src/media/tabs/` (the tab workspace) and
`apps/web/src/media/theory/` (see its [README](../apps/web/src/media/theory/README.md)).
Audio goes through the core `BackingPlayer` (`openaxe_player_*`), rendered
after the rig and mixed in the Global Mixer (`openaxe_global_mixer_*`), which
also carries the metronome and can send each source to its own output. Issues
#205, #206, #459, #519, #697, #700.

- **Library:** import audio, Guitar Pro (GP3–8, GPX), MusicXML, MIDI or
  AlphaTex by picker or drag-and-drop, or add a YouTube or Spotify link.
  Stored in the shared kv/asset stores (IndexedDB on the web, the on-disk
  store on desktop). Set lists and `.oapack` practice packs (song +
  recording + sync points + loops) for sharing.
- **THEORY:** six modes. **Scales** and **Chords** on a guitar or bass neck
  or a piano, with key-aware spelling, position boxes and a **Listen** mode
  that checks what you play (MIDI or guitar). **Circle** of fifths with each
  key's chords. **Progressions**: type or click a chord chart and get a
  drums / bass / chords backing track. **Sheet**: one printable page per
  scale or chord family. **Ear** training. Exercises open in TABS as
  AlphaTex.
- **TABS:** alphaTab 1.9 viewer and a keyboard-first Guitar Pro–style editor
  (durations, techniques, repeats, chord library, auto-fingering, find &
  replace, drum lane, fretboard/piano/touch keypad input, MIDI and guitar
  step entry, lead-sheet view). Playback synthesizes the score (selectable
  SoundFonts) through the core player, with per-track mute/solo and a
  metronome. Practice: wait mode, count-in, scored runs with a bar heat-map
  and a progress chart, recordings paired to the tab by tapping bar starts,
  and a preset and scene per section, so the rig changes with the song.
  Export: `.gp`/`.atex`/`.mid`, print (PDF via the browser) and video of the
  scrolling tab (`tabs/videoExport.ts`).
- **PLAYER:** pitch-preserving speed 0.25–2× (Signalsmith Stretch), ±12
  semitone transpose, waveform with drag-to-loop, markers and score
  sections, speed trainer, keyboard shortcuts, a 3D vinyl turntable (ported
  from [rauchg/vinyl](https://github.com/rauchg/vinyl)) and a dock that
  keeps the transport on screen in other views.

### VISUALS

Code: `apps/web/src/visuals/` (see its [README](../apps/web/src/visuals/README.md)
for adding a scene). three.js `WebGPURenderer` with TSL node materials, so
the same scene runs on WebGPU or falls back to WebGL2. three.js loads only
when the view is opened, and each scene is its own chunk.

- **Audio features** (`visuals/audio/`): from an analyser tap, computed on
  the UI thread every frame. Volume (auto-ranged), sustain, activity; pitch
  (the core detector) as note colour wheel, register, vibrato, bend and note
  changes; timbre as brightness, grit, attack (spectral flux) and four bands.
  Source: the dry input, the rig output, or both (pitch from the input, tone
  from the output). One responsiveness dial, sensitivity and a noise gate.
- **Scenes** declare their params, default audio routes and credit as data;
  the control panel, persistence, presets and MIDI learn are generic. Each
  route maps a feature to a param with an amount, curve and smoothing.
- **Audio as click and drag** (`engine/AudioPointer.ts`): volume and attacks
  send scenes the pointer events a mouse would, so playing turns, sways or
  stirs them. On by default; the real mouse takes over when used.
- **Control panel:** editable audio and camera-motion routes (with tuned opt-in
  `motionPresets.ts`), live feature meters, per-scene saved presets, MIDI CC
  learn, fullscreen, and live recording at preset sizes with the monitor mix
  (MediaRecorder).
- **Scenes shipped (27):** Armillary, Aura Smoke, Digital Core, Distilled
  Cube, Fluid Figure, Folded Glass Fractal, Glass Cube Fractal, Holo Fish, Holographic Cube
  Grid, Inside Quantum Core, Layered Matter, Liquid Blobs, Liquid Ink, Neon
  Kaleidoscope and Neural Brain by
  [Sabo Sugi](https://codepen.io/sabosugi); Cymatics (Sidmaz666);
  Event Horizon and Koch Bloom (original); Ferrofluid and Phase Transition (Robert Leitl); Fluid Simulation (Pavel
  Dobryakov); Fractal Studio (Bianca Dogareci); Physarum (Domenicobrz);
  Plasma Globe (Adam Chernick); Procedural Fire (Leon Lin); Cloud Lab (Lovis Odin); and Cinematic DoF (kajukabla).
  The list has a search and type and creator filters.
  Ported scenes are adapted to TSL, or run their original GLSL through
  `engine/glslStage.ts`, and are credited in their `definition.ts`.

### Camera control

Code: `apps/web/src/motion/` (design: [docs/plans/camera-control.md](./plans/camera-control.md)).
A webcam becomes a controller on web and desktop; the plugin doesn't have it.
The camera button in the header turns it on and opens a small camera window
over the app: drag its title bar to move it, its corner to resize it, or make
it fullscreen. Right-click the button for its options, where **Show camera
window** turns the window off. Everything else is in **Settings → Camera**.

- **Movements:** head, mouth, eyebrows, body lean, strumming and hand position
  become signals. Right-click a knob to control it with one, or pick one as a
  VISUALS route.
- **Gestures:** open palm, fist, point, nod and raised hand. Hold one and a
  ring fills before it acts. It can switch presets and scenes, move through
  THEORY, or change the visual. The screen you are on gets a gesture first, so
  one movement never does two things.
- **THEORY on a real neck:** mark the neck in the preview to see your fingers
  on the on-screen fretboard. Mark it again if the guitar moves.
- **Safety:** it can't change your sound until you turn on **Control the rig**,
  which is off at every start. `Alt+Shift+X` stops it at once.
- **Privacy:** MediaPipe runs on your device from files served with the app.
  The picture is never saved, recorded or sent.

### CAPTURE (`.nam` training)

Code: `apps/web/src/capture/` and the alignment in
`packages/core/src/dsp/capture_align.cpp`. Four steps, shown one at a time:

1. **Audio pair:** drop a dry/wet WAV pair, or re-amp through your audio
   interface (a probe checks the loop and levels first; desktop and web).
2. **Alignment:** latency, polarity, clock drift (corrected by resampling),
   clipping and SNR, measured by the C++ core.
3. **Train:** NAM's A1 WaveNets (Nano / Feather / Lite / Standard) or A2
   (Lite + Full as one slimmable file, or either alone) on WebGPU or the CPU
   in a Web Worker, with NAM's MRSTFT spectral loss, Stop & Keep Best, and
   resume after any epoch; or the local `nam-full` CLI on desktop (A1).
4. **Audition & save:** A/B against the hardware, NAM-compatible metadata
   (loudness and gain computed as NAM does), then load into the rig, save to
   the library or download the `.nam`.

How it works, how to record well, and troubleshooting:
[docs/capture-training.md](./capture-training.md).

## Architecture

### Signal graph (GraphRig)

```
                                                          ┌──────────────────────────────┐
  Input ─► [IN rail] ─► Block ─► Block ─► Block ─► ... ─► [OUT rail] ─► Master bus ─► Output
 (mic/       (left)    (Amp/A)  (Gate)   (Delay)          (right)        (level/mute)
interface)
```

- **Block types**: `Amp` / `AmpCab` / `Pedal` / `Outboard` (NAM captures via NeuralAmpModelerCore), `Cab` (IR convolution), 15 effects, `Mixer` and `Send` / `Return` — 22 kinds on the block shelf (`OpenAxeBlockKind` in `packages/core/include/openaxe/api.h`). A block's output can feed several blocks, so a separate splitter isn't needed
- **Send / Return** (#274, #566): any number of pairs; each Send owns a bus and any Return can read it. A relay can also go out to or come back from an audio-interface channel (up to 16), for outboard gear in the loop, with round-trip measurement and delay compensation
- Blocks sit on a **4-row × 10-column grid** with IN/OUT rails
- Graph validates connections for feedback loops; automatic semi-smart wiring on block placement

### Effects suite

15 effect blocks, all in `packages/core` — every front end runs the same C++
code (web via WASM in an AudioWorklet, desktop and plugin by direct call), so
there is no separate per-platform implementation to keep in step. Headers live
in `packages/core/include/openaxe/dsp/`.

The DSP is **written from scratch** rather than extracted from LSP, BYOD or
ChowDSP: those depend on JUCE `dsp`/`AudioBuffer` or pull in large plugin
frameworks, so they can't be compiled standalone into a portable core (the
reasoning is recorded per-file, e.g. `dsp/chorus.h`). Reverb, amp modelling and
cab IR are the exceptions — they wrap vendored libraries.

| Effect         | Implementation                                                                                                                                                                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Noise Gate     | `noise_gate.h`                                                                                                                                                                                                                                          |
| Compressor     | `compressor.h`                                                                                                                                                                                                                                          |
| M-Comp         | `multiband_compressor.h` — multiband compressor                                                                                                                                                                                                         |
| Parametric EQ  | `equalizer.h`                                                                                                                                                                                                                                           |
| Chorus         | `chorus.h`                                                                                                                                                                                                                                              |
| Flanger        | `flanger.h`                                                                                                                                                                                                                                             |
| Phaser         | `phaser.h`                                                                                                                                                                                                                                              |
| Tremolo        | `tremolo.h` — stereo + harmonic modes (#268)                                                                                                                                                                                                            |
| Ring Mod       | `ring_mod.h` — oversampled sine carrier, level-matched drive, tone and stereo width (#268)                                                                                                                                                              |
| Filter         | `filter.h` — Wah (4 voices) / Envelope / 4-pole Moog-style ladder (12/18/24 dB), with envelope and LFO modulation (#268, #619)                                                                                                                          |
| Pitch Shifter  | `pitch_shifter.h` — Whammy (±12 st) + Detune (#268)                                                                                                                                                                                                     |
| Granular Delay | `granular_delay.h` — grains that line up with each other, pitch inside the feedback, freeze (#268)                                                                                                                                                      |
| Rotary         | `rotary.h` — mda/Faust Leslie: horn/drum, mic distance, drive (#268)                                                                                                                                                                                    |
| Delay          | `delay.h` — digital / analog / tape models, each stereo or ping-pong (#314)                                                                                                                                                                             |
| Reverb         | Permissive clean-room DSP (#372) — hall / room / plate / early reflections + spring tank                                                                                                                                                                |
| Synth          | `synth_block.h` / `mono_synth.h` / `pitch_tracker.h` — 3-VCO + 24 dB ladder monosynth played by guitar/bass audio-to-MIDI pitch tracking or MIDI, with 14 factory block presets ([user guide](./synth-guide.md), #588)                                  |
| P-Synth        | `poly_synth_block.h` / `poly_synth.h` — 8 voices of 2 oscillators, 24 dB ladder and 2 ADSRs, with hard sync, poly-mod and unison, from MIDI or the same pitch tracker ([user guide](./synth-guide.md#6-p-synth))                                        |
| FM Synth       | `fm_synth_block.h` / `fm_synth.h` — 16 voices of 6 operators in the 32 DX7 algorithms, with a filter, unison and the input as a modulator; the whole patch is set at once with `openaxe_set_fm_synth_patch` ([user guide](./synth-guide.md#7-fm-synth)) |
| Looper         | `looper.h` / `bar_clock.h` — one stereo loop of up to 2 minutes with overdubs and undo, sample-timed presses, bar sync to the metronome or DAW, and a saved loop library ([plan](./plans/looper-block.md), #710)                                        |

Vendored libraries and their licences: [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).

### Amp modeling

| Target              | Library                                 | Integration                                                                                                                                                       |
| ------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **All platforms**   | NeuralAmpModelerCore (MIT, C++)         | ✓ Direct C++ link — same code everywhere                                                                                                                          |
| **Web**             | NAMCore compiled to WASM via Emscripten | AudioWorklet + SAB params                                                                                                                                         |
| **Pedals/outboard** | NeuralAmpModelerCore (MIT, C++)         | Same engine, not a separate one — NAM's format isn't amp-specific, so pedal captures reuse the amp wrapper directly (RTNeural was evaluated and dropped for this) |

### Design system

Two hardware finishes: **Carbon** (dark, TX-6-style) and **Aluminum** (light, OP-1-style). Shared components live in `packages/ui/src/primitives/` (`ButtonGroup`, `Chip`, `ContextMenu`, `Fader`, `HardwareButton`, `HardwareKnob`, `IconButton`, `Kbd`, `Knob`, `Led`, `LogoKnob`, `Meter`, `Panel`, `ParamGroup`, `StatusLed`, `Stepper`, `Toggle`) and `packages/ui/src/shared/` (`Badge`, `BottomSheet`, `Button`, `Callout`, `Card`, `Dialog`, `Drawer`, `FormField`, `OutlineButton`, `Pagination`, `RackCard`, `ScreenshotFrame`, `Select`, `StatusText`, `Toaster`, `Wordmark`). Tokens in `packages/ui/tokens/design-tokens.json` generate CSS custom properties and `packages/vst3/generated/tokens.h` via `node packages/ui/scripts/generate-tokens.mjs`; brand artwork, favicons, desktop/mobile icons, and `LogoKnob`/`Wordmark` geometry are generated from `scripts/gen-brand-icons.mjs`.

### Landing site, docs & Media Studio (`apps/landing`)

Static [Astro](https://astro.build) + [Starlight](https://starlight.astro.build) site at [openaxe-site.pages.dev](https://openaxe-site.pages.dev) styled directly with `@openaxe/ui` tokens and components (see [apps/landing/README.md](../apps/landing/README.md)):

- **Home & feature pages:** interactive `SignalRack` preview, 6-room `RoomsShowcase`, Capture steps, platform matrix, per-feature pages with param tables generated from the app's schema, and build-time OG images.
- **Documentation (`/docs`):** Starlight user guide (one page per effect and guided tour, verified in CI) alongside a synced developer guide copied from repo docs (`scripts/sync-landing-docs.mjs`), with Pagefind search.
- **Blog, changelog & downloads:** `/blog` (with tags and RSS), `/changelog` built from `CHANGELOG.md`, and `/download` driven by the release manifest.
- **Automated media & dev Media Capture Studio:** Playwright screenshot/video pipelines (`capture:screenshots`, `capture:videos`, `media:audit`) plus a dev-only in-app Media Studio (`Alt+Shift+M` or `?media-studio=1` during `pnpm dev`, tree-shaken out of production builds) for capturing screenshots/videos and updating homepage sections, feature pages, blog covers, and docs pages directly.

## Project structure

pnpm + Turborepo monorepo (#13). `apps/ios` is a placeholder (README + icons), and `apps/android` builds but has no release yet (issue #17). Everything else is live/built.

```
OpenAxe/
├── apps/
│   ├── web/                  # Vite + React app (the current live product)
│   │   ├── src/
│   │   │   ├── audio/            # Metronome, mic feedback guard
│   │   │   ├── capture/          # CAPTURE view: WAV pair / hardware re-amp, alignment UI, trainer/ (WebGPU + CPU WaveNet)
│   │   │   ├── components/       # App-specific React UI (grid, global, scenes, midi, presets...)
│   │   │   ├── dev/              # Dev-only in-app Media Capture Studio + Vite middleware (tree-shaken in prod)
│   │   │   ├── effects/          # Effect param schema, generated block config, tempo sync
│   │   │   ├── engine/           # Audio engine (GraphRig, AudioContext lifecycle)
│   │   │   ├── hooks/            # React hooks
│   │   │   ├── factory/          # Factory content pack download and setup
│   │   │   ├── media/            # THEORY / TABS / PLAYER: library, transport, theory/, tabs/, turntable/
│   │   │   ├── midi/             # MIDI message handling
│   │   │   ├── motion/           # Camera control: MediaPipe hands/face/pose tracking, gestures, neck overlay
│   │   │   ├── native/           # Desktop/plugin bridge facades (window.openAxe)
│   │   │   ├── onboarding/       # Guided tours
│   │   │   ├── presets/          # Presets and their 8 scenes: capture, storage, sharing, the move from old data
│   │   │   ├── scenes/           # Switching presets and scenes; reading the old scene bank
│   │   │   ├── settings/         # App settings
│   │   │   ├── state/            # Zustand stores
│   │   │   ├── storage/          # IndexedDB
│   │   │   ├── test/             # Vitest setup
│   │   │   ├── tone3000/         # Tone3000 API
│   │   │   ├── tuner/            # Pitch detection
│   │   │   └── visuals/          # VISUALS view: audio features, scene host, 25 scenes/ (three.js TSL and GLSL)
│   │   └── e2e/                  # Playwright E2E tests
│   ├── landing/               # Marketing site & docs (Astro + Starlight), see apps/landing/README.md
│   ├── desktop/               # Native desktop shell — C++ + webview.h + miniaudio + React UI (#15), see apps/desktop/README.md
│   ├── ios/                   # Placeholder — WKWebView shell + C++ core, after Android (#208)
│   └── android/               # In development — Kotlin WebView shell + C++ core via JNI (#17), see apps/android/README.md
├── packages/
│   ├── core/                  # C++ DSP library — graph engine, NAM, permissive reverb done (#14, #372)
│   │   ├── include/openaxe/    # Graph engine, dsp/ wrappers, extern "C" lifecycle API
│   │   ├── src/                   # Implementation + tests/ (CTest, all passing)
│   │   └── third_party/           # NeuralAmpModelerCore, DSPark, Signalsmith Stretch/Linear, TinySoundFont
│   ├── shared/                 # C++ shared by desktop + plugin: app_storage, secure_storage, monitor tap, UI URL rules
│   ├── vst3/                   # VST3 + standalone plugin (iPlug2 + packages/core, WHOLE_ARCHIVE) — live/beta (#16), see packages/vst3/README.md
│   ├── defaults/               # Factory presets/scenes shared by every front end
│   └── ui/                     # Shared React component library + design tokens
│       ├── src/primitives/         # ButtonGroup, Chip, ContextMenu, Fader, HardwareButton, HardwareKnob, IconButton, Kbd, Knob, Led, LogoKnob, Meter, Panel, ParamGroup, StatusLed, Stepper, Toggle
│       ├── src/shared/              # Badge, BottomSheet, Button, Callout, Card, Dialog, Drawer, FormField, OutlineButton, Pagination, RackCard, ScreenshotFrame, Select, StatusText, Toaster, Wordmark
│       └── tokens/                  # CSS custom properties + design-tokens.json → generated/tokens.h
├── brand/                     # Generated brand SVGs (logo, cap, lockups, wordmarks) from scripts/gen-brand-icons.mjs
├── .storybook/                # Storybook, scans packages/ui stories
├── .github/workflows/         # ci, desktop, plugin, release, auto-release, release-pr-changelog, pages, landing-screenshots, labeler, stale
├── scripts/                   # setup.mjs, drift guards, gen-brand-icons, sync-landing-docs, sync-licenses, sync-version, auto-bump, build-core-wasm.sh
├── .vscode/tasks.json         # 71 tasks — mirrors every command below (⇧⌘B)
├── pnpm-workspace.yaml
└── turbo.json
```

## Development

### Requirements

- [Node.js](https://nodejs.org) 22+ and [pnpm](https://pnpm.io) 10.16.1 (`corepack enable`) — for `apps/web` and `packages/ui`. `.nvmrc` pins 22.
- [CMake](https://cmake.org) 3.22+ and a C++20 compiler (Clang, GCC, or MSVC) — for `packages/core`, `apps/desktop`, `packages/vst3`. Not needed for pure web-app work. On macOS with CMake.app: **Tools → How to Install For Command Line Use** first.
- Git — vendored DSP libs under `packages/core/third_party/` are git submodules.
- Emscripten SDK (optional) — only for `bash scripts/build-core-wasm.sh` (see WASM section).
- Linux desktop/plugin builds need `libwebkit2gtk-4.1-dev libgtk-3-dev libasound2-dev libpulse-dev` (the same `scripts/ci-local.mjs` stages run in CI — see `docs/ci-github-actions.md`).

```bash
# One-time setup (idempotent) — submodules + pnpm install (repairs Rosetta x64 binaries) + CMake configure
node scripts/setup.mjs
# Web-only variant (no C++ toolchain / submodules)
node scripts/setup.mjs --web-only
# Then:
pnpm dev          # web dev server (Vite)
pnpm dev:desktop  # desktop native shell (debug + bundled UI)
pnpm dev:all      # both, parallel (or use VS Code tasks below)
```

> **Rosetta / wrong-arch pnpm:** If `pnpm` was installed under Rosetta (`darwin-x64`), `pnpm install` succeeds but `pnpm build` fails on `rolldown`/`lightningcss`/`oxlint` native bindings. Fix: `node scripts/setup.mjs` (reinstalls correct arch) or `npm exec pnpm@10.16.1 -- install`. Detect with `node -p process.arch` vs `pnpm --version` arch.

### Quick start (VS Code)

`Terminal → Run Task` (`⇧⌘B` / `Ctrl+Shift+B`) — **71 tasks** mirror every CLI below:

- `Setup: everything` — start here (submodules + install + CMake). `Setup: everything (web only, no C++)` for frontend-only.
- `Web: Dev server` → Vite, `Build` (default `build`), `Lint`/`Format check`/`Format write`, `Test (watch)`/`Test (run once)` (default `test`)/`Test coverage`/`E2E test`/`Storybook`/`Full check (lint+format+build+test+e2e)` (mirrors `ci.yml`).
- `C++: Init submodules` → `C++: Configure` → `C++: Build` → `C++: Test` (+ `Setup & run everything (web + C++)`).
- `Desktop: Configure (with tests)` → `Desktop: Build` → `Desktop: C++ tests` → `Desktop: Dev (Debug build + launch)` / `Dev (fast)` / `Dev (attach to web dev server)` → `Dev: web + desktop (parallel)` → `Build: web + desktop` → `Desktop: Package` → `Desktop: Full check`.
- `VST: Configure (Release/Debug)` → `VST: Build (×2)` → `VST: Build CLAP`/`AU` → `VST: Test` → `VST: Full check` → `VST: Standalone` → `VST: Install bundle (macOS)`/`Install CLAP`/`Install AU` → `VST: Reveal VST3 bundle` → **`VST: Export (all-in-one) — web + VST3/CLAP/AU + install`** (one-click: web UI, SDK fetch, all three formats, ctest, install) → `VST: Generate design tokens (CSS/C++ header/all)` → `VST: Design tokens drift check` → `VST: TSan build & test` → `VST: RTSan build & test (Clang 18+)` → `VST: Validators`.
- Drift/WASM: **`Drift: all checks (matches ci.yml)`** runs all six guards in CI order; individual tasks are `Drift: gen-param-schema --check` / `--target=automation-map`, `check-grid-dims --check`, `check-wasm-exports --check`, `sync-version --check`, plus `WASM: Build core` and `Build Storybook`.

See [`.vscode/tasks.json`](../.vscode/tasks.json) for the full list and `AGENTS.md#Verification commands` for the CLI equivalents.

### pnpm scripts (run at repo root — Turborepo fans out)

| Script                                    | Purpose                                                                        |
| ----------------------------------------- | ------------------------------------------------------------------------------ |
| `pnpm dev` / `pnpm dev:web`               | Vite dev server (`apps/web`) — no C++ toolchain needed                         |
| `pnpm dev:desktop`                        | Debug-build and launch native desktop app (`apps/desktop`)                     |
| `pnpm dev:desktop:attach`                 | Same, pointed at Vite dev server (`OPENAXE_UI_URL=http://localhost:5173`, HMR) |
| `pnpm dev:all`                            | Both dev targets in parallel                                                   |
| `pnpm build` / `pnpm build:web`           | Typecheck + production build of web app + `packages/ui`                        |
| `pnpm build:desktop`                      | Release build of native desktop app + bundled UI                               |
| `pnpm build:all`                          | Web + desktop (all Turbo `build` targets)                                      |
| `pnpm package:desktop`                    | Desktop build + CPack installer (`.dmg` / `.zip` / `.deb`)                     |
| `pnpm lint`                               | oxlint                                                                         |
| `pnpm check:grid`                         | Drift: `node scripts/check-grid-dims.mjs`                                      |
| `pnpm check:unused`                       | Files and dependencies nothing uses (knip, exceptions in `knip.jsonc`)         |
| `pnpm format` / `pnpm format:check`       | Prettier                                                                       |
| `pnpm test` / `pnpm test:run`             | Vitest (watch / one-shot)                                                      |
| `pnpm test:e2e`                           | Playwright E2E (real `AudioContext` — jsdom can't)                             |
| `pnpm storybook` / `pnpm build-storybook` | Storybook dev server / static build (`packages/ui`)                            |

`pnpm dev`/`build` cover **web only**; `:desktop`/`:all` opt into native. The two apps are independent — `pnpm dev:all` or two terminals side-by-side; desktop serves bundled UI on ephemeral loopback, never collides with Vite 5173.

### Drift guards (run if you touch duplicated values)

| Check                                         | Command                                                                                       | Fix                                                                     | When                                                                                      |
| --------------------------------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Param schema (web ↔ core + plugin automation) | `node scripts/gen-param-schema.mjs --check` (+ `--target=automation-map`, `--target=effects`) | remove `--check`                                                        | Edit `packages/core/param_schema.json`, `effects.config.json`, or `api.h` ranges          |
| Third-party licenses                          | `node scripts/sync-licenses.mjs --check`                                                      | remove `--check`                                                        | Bump or add a vendored or npm dependency                                                  |
| Grid dims (TS ↔ C++ `4×10`)                   | `node scripts/check-grid-dims.mjs --check`                                                    | `--fix`                                                                 | Edit `apps/web/src/engine/gridConfig.ts` or `packages/core/include/openaxe/grid_config.h` |
| Channel modes (TS ↔ desktop C++)              | `node scripts/check-channel-modes.mjs`                                                        | update matching constant                                                | Edit channel-routing modes or capture send masks                                          |
| Landing docs & tours                          | `node scripts/sync-landing-docs.mjs --check`                                                  | remove `--check`                                                        | Edit `tourCatalog.ts` or any repo doc synced into `apps/landing/src/content/docs/dev/`    |
| WASM exports                                  | `node scripts/check-wasm-exports.mjs --check`                                                 | `--fix` rewrites `EXPORTED_FUNCTIONS` in `packages/core/CMakeLists.txt` | Add `_openaxe_*` symbol called from JS                                                    |
| Version sync                                  | `node scripts/sync-version.mjs --check`                                                       | run without flag (syncs `VERSION` → 5 `package.json` + CMake)           | Bump version (don't edit `package.json` manually)                                         |
| Design tokens                                 | `node packages/ui/scripts/generate-tokens.mjs --check` (`--target=css`/`cpp`)                 | run without flag                                                        | Edit `packages/ui/tokens/design-tokens.json`                                              |
| Accent & LED semantics                        | `node scripts/check-accent-usage.mjs`                                                         | fix CSS selector                                                        | Edit component CSS in `packages/ui`                                                       |

CI runs all of these on every push/PR (`ci.yml`). Locally run the `Drift: * --check` tasks or the commands above.

### C++ DSP core (`packages/core`)

Not part of pnpm/Turborepo — CMake/CTest:

```bash
# One-time: pull vendored DSP library submodules (selective, fast)
node scripts/setup.mjs --submodules-only
# or manually:
git submodule update --init --recursive -- packages/core/third_party/nam-core
git submodule update --init -- packages/core/third_party/dspark

cmake -S packages/core -B packages/core/build -DOPENAXE_BUILD_TESTS=ON -DCMAKE_BUILD_TYPE=Debug
cmake --build packages/core/build
ctest --test-dir packages/core/build --output-on-failure
```

VS Code: `C++: Init submodules` → `C++: Configure` → `C++: Build` → `C++: Test` (each depends on previous).

See [packages/core/README.md](../packages/core/README.md) for what's implemented (graph engine, NAM inference, all 4 permissive reverb algorithms + spring tank), vendored-library licensing, and gotchas.

#### WASM build (manual, Emscripten)

```bash
bash scripts/build-core-wasm.sh   # needs emsdk on PATH — overwrites apps/web/public/wasm-core/{js,wasm}
```

Run after changing `packages/core/include/openaxe/api.h` or `EXPORTED_FUNCTIONS`. Check diff (or lack thereof). Guarded by `node scripts/check-wasm-exports.mjs --check` in CI.

### Desktop app (`apps/desktop`)

Native shell reuses web UI, drives `packages/core` directly (no Web Audio). See [apps/desktop/README.md](../apps/desktop/README.md) for full command list + debugging.

```bash
pnpm dev:desktop          # Debug build + bundle UI + launch window
pnpm build:desktop        # Release build + bundle UI
pnpm package:desktop      # build + CPack -> build/openaxe-desktop-<v>.dmg|.zip|.deb

# Side by side with Vite HMR:
pnpm dev:web              # terminal 1
pnpm dev:desktop:attach   # terminal 2 (OPENAXE_UI_URL=http://localhost:5173)

# C++ tests (needs OPENAXE_DESKTOP_BUILD_TESTS=ON):
cmake -S apps/desktop -B apps/desktop/build -DOPENAXE_DESKTOP_BUILD_TESTS=ON -DCMAKE_BUILD_TYPE=Debug
cmake --build apps/desktop/build
ctest --test-dir apps/desktop/build --output-on-failure   # audio_io, bridge, latency
```

VS Code: `Desktop: Configure (with tests)` → `Desktop: Build` → `Desktop: C++ tests` → `Desktop: Dev (×3 variants)` → `Dev: web + desktop (parallel)` → `Build: web + desktop` → `Desktop: Package` → `Desktop: Full check`.

Debugging: `apps/desktop/build/bin/openaxe_desktop.log` (mirrors stderr + backtrace on segfault), `OPENAXE_DESKTOP_DEBUG=1` enables webview inspector, `~/Library/Logs/DiagnosticReports/openaxe_desktop-*.crash`, or `lldb -- build/bin/openaxe_desktop`. Full guide in [desktop README](../apps/desktop/README.md#debugging).

### VST3 / CLAP / AU plugin (`packages/vst3`)

iPlug2 + `packages/core` (`WHOLE_ARCHIVE`) + **React webview** — the same `apps/web` SPA as web and desktop, no IGraphics fork. Metal/NanoVG on macOS. See [packages/vst3/README.md](../packages/vst3/README.md).

How the editor is wired (issue #300):

- **The UI ships inside the bundle.** Each plugin target copies `apps/web/dist`
  into `Contents/Resources/ui` as a build step, and `src/ui_root.cpp` finds it at
  runtime via `dladdr` on the plugin's own module — so it works wherever the host
  loaded the bundle from. If you build the plugin without building the web app
  first you get a loud warning and the "UI not found" placeholder.
- **The bridge polyfill is served, not injected.** `src/http_server.cpp` splices
  `src/bridge_polyfill.cpp`'s script into `index.html` before the SPA's module
  scripts run. That ordering matters: the React app decides web-vs-native once,
  at module scope, so a polyfill injected after page load would leave it on the
  Web Audio path — which made the host prompt for microphone access.
- **The app knows it's a plugin.** The polyfill publishes
  `window.openAxe.shell = "plugin"`, and `shellOwnsAudioDevice()` in
  `apps/web/src/native/openaxe.ts` gates the device pickers, power gate and
  buffer-size controls that the DAW owns instead.
- **The window is host-resizable** (`PLUG_HOST_RESIZE`, `EUIResizerMode::Size`),
  and the webview control is re-targeted rather than recreated, so a resize keeps
  the React tree.

`OPENAXE_UI_URL=http://127.0.0.1:5173` points the webview at Vite, but note the
polyfill can't be spliced into Vite's HTML, so the bridge is unavailable in that
mode until a Vite plugin does the same injection (#300 A1).

```bash
# One-click export (builds web UI, fetches SDKs if needed, builds VST3+CLAP+AU, tests, installs to ~/Library/Audio/Plug-Ins/*):
# VS Code: Tasks → VST: Export (all-in-one) — web + VST3/CLAP/AU + install

# Or manually:
pnpm build  # web UI for the plugin webview
cmake -S packages/vst3 -B packages/vst3/build -DCMAKE_BUILD_TYPE=Release
cmake --build packages/vst3/build --config Release -j      # VST3 (default)
cmake --build packages/vst3/build --target openaxe_clap --config Release  # CLAP
cmake --build packages/vst3/build --target openaxe_au --config Release     # AU (macOS)
ctest --test-dir packages/vst3/build --output-on-failure   # 15 non-validator tests: smoke, latency, suspend, param_surface, state, asset, realtime_safety, editor, primitives, grid, ui_serving, midi, app_storage, input_routing + validators (SKIP if the tool is absent)
# Sanitizers:
cmake -S packages/vst3 -B packages/vst3/build-tsan -DOPENAXE_VST3_ENABLE_TSAN=ON -DCMAKE_BUILD_TYPE=RelWithDebInfo && cmake --build packages/vst3/build-tsan && ctest --test-dir packages/vst3/build-tsan --output-on-failure # issue #130, Linux only
cmake -S packages/vst3 -B packages/vst3/build-rtsan -DOPENAXE_VST3_ENABLE_RTSAN=ON && cmake --build packages/vst3/build-rtsan && ctest --test-dir packages/vst3/build-rtsan --output-on-failure -R realtime # Clang 18+

# No DAW — builds OpenAxe.app on macOS, a bare binary elsewhere:
cmake --build packages/vst3/build --target openaxe_standalone && open packages/vst3/build/OpenAxe.app
# Dev HMR — point plugin webview at Vite:
# terminal 1: pnpm dev:web
# terminal 2: OPENAXE_UI_URL=http://127.0.0.1:5173 open /Applications/REAPER.app
```

VS Code: `VST: Configure (Release/Debug)` → `VST: Build (×2)` → `VST: Build CLAP`/`AU` → `VST: Test` → `VST: Full check` → `VST: Standalone` → `VST: Install bundle (macOS)` / `Install CLAP` / `Install AU` / `Reveal VST3 bundle` → **`VST: Export (all-in-one)`** → `Generate design tokens (CSS/C++ header/all)` → `Design tokens drift check` → `TSan`/`RTSan`/`Validators`.

Design tokens: `node packages/ui/scripts/generate-tokens.mjs [--target=css|cpp] [--check]`.

### Verification (what CI runs)

```bash
pnpm lint
pnpm format:check
pnpm build              # web + packages/ui (desktop excluded — separate job)
pnpm test:run
pnpm test:e2e           # needs: pnpm --filter @openaxe/web exec playwright install --with-deps chromium firefox webkit (once)
pnpm build-storybook
node scripts/gen-param-schema.mjs --check
node scripts/gen-param-schema.mjs --check --target=automation-map
node scripts/gen-param-schema.mjs --check --target=effects
node scripts/sync-licenses.mjs --check
node scripts/check-grid-dims.mjs --check
node scripts/check-channel-modes.mjs
node scripts/sync-landing-docs.mjs --check
node scripts/check-wasm-exports.mjs --check
node scripts/sync-version.mjs --check
node packages/ui/scripts/generate-tokens.mjs --check
node scripts/check-accent-usage.mjs
```

Or **Run Task** `Full check (lint + format + build + test + e2e)` + `C++: Test` + `Desktop: Full check` + `VST: Full check`. Branch protection requires all green on `main`/`dev` PRs.

### Branching

`feature/* → dev` via **squash** (one commit per feature). `dev → main` is the only PR targeting `main` and is merged with a **merge commit** (ancestry preserved); `auto-release.yml` then bumps `VERSION`, tags `vX.Y.Z` and merges `main` back into `dev` so `dev` never falls behind (see `CONTRIBUTING.md#Branching`). The tag drives `.github/workflows/release.yml` — desktop/plugin builds on all three OSes → Cloudflare R2 + `manifest.json` + landing, mirrored onto the GitHub Release (see `docs/ci-github-actions.md`).

## Roadmap

| #   | Epic                                              | Status   |
| --- | ------------------------------------------------- | -------- |
| 1   | Project scaffolding, tooling & licensing          | ✓ Closed |
| 2   | Audio engine core — NAM WASM integration          | ✓ Closed |
| 3   | Dual signal-chain / stereo architecture           | ✓ Closed |
| 4   | Effects suite                                     | ✓ Closed |
| 5   | Preset management (local-first)                   | ✓ Closed |
| 6   | Tone3000 integration                              | ✓ Closed |
| 7   | Guitar/bass tuner                                 | ✓ Closed |
| 8   | UI/UX & design system                             | ✓ Closed |
| 9   | Audio I/O management                              | ✓ Closed |
| 10  | Offline / PWA support                             | ✓ Closed |
| 11  | Testing, performance & QA                         | Open     |
| 12  | Deployment & release                              | Open     |
| 13  | Monorepo scaffold                                 | ✓ Closed |
| 14  | Shared C++ DSP core + best-in-class DSP libraries | ✓ Closed |
| 15  | Desktop app (C++ + webview.h + miniaudio)         | Live     |
| 16  | VST3/CLAP/AU/AAX Plugin (iPlug2, C++)             | Beta     |
| 17  | Mobile apps (webview shells + C++ shared core)    | Open     |
| 18  | CI/CD cross-platform build pipeline               | Live     |
| 21  | Design system: Storybook + CSS deduplication      | ✓ Closed |
| 22  | Web: WASM DSP migration (C++ Emscripten + SAB)    | ✓ Closed |

## License

[GPLv3](../LICENSE): this and any derivative work stay free and open. `Copyright (C) 2024-2026 OpenAxe Contributors`.

The shared DSP core wraps MIT, BSD and MPL-2.0 C++ libraries. iPlug2 has a zlib-style licence, and the VST3 SDK is used under its GPLv3 arm. The dependencies' own notices ship inside every binary, from [`licenses/`](../licenses/); [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) lists them all. [CONTRIBUTING.md](../CONTRIBUTING.md) has the rules for licensing a contribution.
