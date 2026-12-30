# Known issues and workarounds (third-party)

Bugs, quirks and surprising behaviour in libraries, browsers and tools that
this repo works around. Each entry says what goes wrong, how it shows up, and
where the workaround lives, so nobody "simplifies" a workaround away and the
original problem comes back. When an upstream fix lands, re-test, remove the
workaround and delete the entry.

Most entries came out of the Media Center / tab editor work (issues #205,
#206, #459).

## alphaTab (`@coderline/alphatab` 1.9)

### The canvas engine crashes on whammy-bar symbols

- **Symptom:** rendering a score that has a whammy bar on a notation staff
  with `core.engine = 'html5'` throws `Cannot read properties of undefined
(reading 'textAlign')` from `ScoreWhammyBarGlyph.paintOrMeasure`. The glyph
  reads `canvas.textAlign` while being measured, before the canvas has a 2D
  context (`Html5Canvas.beginRender` creates it).
- **Workaround:** video export renders with the default SVG engine and
  rasterises each SVG part itself (`apps/web/src/media/tabs/videoExport.ts`,
  `renderSheet` / `rasterise`). The app view always used SVG, so it isn't
  affected.

### SVG parts turned into images lose the music font

- **Symptom:** an alphaTab SVG drawn via `<img>`/canvas shows empty boxes or
  nothing for note heads, rests, clefs and so on. Glyphs are `<text
class="at">` styled by the page's `@font-face` (`alphaTab` → Bravura), and
  an SVG used as an image can't load page or external fonts.
- **Workaround:** `videoExport.ts` fetches `/font/Bravura.woff2` once, embeds
  it as a data URL in an `@font-face` inside each SVG, and adds alphaTab's own
  `.at` glyph rule (font family, `font-size: 36px`, `line-height: 1`) before
  rasterising.

### `activeBeatsChanged` doesn't fire with `PlayerMode.EnabledExternalMedia`

- **Symptom:** when alphaTab only follows our core player (it doesn't play
  the audio itself), `api.activeBeatsChanged` never fires, so nothing tracks
  "the beat playing now".
- **Workaround:** look the beat up from the tick position instead:
  `api.tickCache.findBeat(new Set([track]), api.tickPosition)`. This is used by
  the fretboard highlight and Listen mode (`TabWorkspace.tsx`).

### Exporting MIDI throws on bends unless written as SMF 1

- **Symptom:** `MidiFileGenerator` with the default handler throws on scores
  with bends.
- **Workaround:** use `new midi.AlphaSynthMidiFileHandler(file, true)` (SMF 1
  mode), which writes bends as pitch-wheel events (`TabWorkspace.tsx`,
  `exportAs('mid')`).

### Drum articulations come back wrong after a Guitar Pro save

- **Symptom:** percussion notes written with articulation ids read back as
  other kit pieces after a `.gp` round trip. `note.percussionArticulation` is
  an index into the track's registered articulations, not a GM id.
- **Workaround:** register the articulation on the track with
  `track.getOrRegisterPercussionArticulation(...)` and store the returned
  index. The default kit table is taken from a GP7 round trip
  (`scoreOps.ts`, `drumId` / `toggleDrumHit`). Tests cover the round trip.

### Printing opens a pop-up window

- **Symptom:** `api.print()` renders into `window.open(...)`. Pop-up blockers
  (and embedded browsers without `window.open`) make it throw on
  `preview.document`.
- **Workaround:** `printWith` in `TabWorkspace.tsx` catches the failure and
  asks the user to allow pop-ups. On the desktop webview, check that printing
  works before relying on it.

### Downloads and printing from a generated page (THEORY Sheet)

- **Symptom:** Safari ignores an `<a download>` that is not in the document
  and fails when the blob URL is revoked right after `click()`. The desktop
  webview (WKWebView / WebKitGTK through `webview.h`) has no download or
  print handler, so both silently do nothing there.
- **Workaround:** `media/theory/saveFile.ts` uses `showSaveFilePicker` where
  it exists, otherwise attaches the link and keeps the URL for a minute;
  `printFrame` catches a refused `print()`. On the desktop shell the Sheet
  disables Print and Download and says to open the page in a browser. A
  native save/print bridge call would lift that.

### Print and video copy the current colours

- **Note:** `api.print()` copies the live `settings` (via
  `settingsToJsObject`), including the dark-sheet colours. `printWith` puts
  alphaTab's default colours back just for the print call, so prints are
  always black on paper.

### Smaller gotchas

- **`score.tempo` is read-only:** it's derived from the first bar. To change
  tempo, edit `masterBar.tempoAutomations` (see `scoreAudio.ts`, `tempoScale`).
- **String numbers differ:** alphaTex counts strings from the highest (`5.3`
  is the G string), while the model's `note.string` counts from the lowest
  (1 = low E on a 6-string). Tests written in alphaTex must convert.
- **alphaTex note effects** go after the string, before the duration:
  `3.6{pm}.4`, not `3.6.4 {pm}`.
- **AlphaTex parse errors** carry their details in `lexerDiagnostics` /
  `parserDiagnostics` on the error; `describeError` shows them to the user.
- **The attribution must stay visible.** alphaTab's "♪ alphaTab.net" mark is
  drawn inside the first system's top band. The practice view never covers
  the first system, and video export also draws the mark on every frame.
- **Build-only optional peer:** `@coderline/alphatab-vite` lists `vite` as an
  optional peer, which pulled Vite into the redistributed licence list.
  `scripts/sync-licenses.mjs` excludes build-only optional peers.

## three.js TSL / WebGPU (`three` 0.181)

These came out of porting the VISUALS scenes from GLSL to TSL
(`apps/web/src/visuals/scenes/`).

### WGSL reserved words break `Fn().setLayout()` names

- **Symptom:** a black canvas and `'type' is a reserved keyword` from the WGSL
  parser. TSL writes layout input names and function names into the WGSL as
  they are, and WGSL reserves many common words (`type`, `ptr`, `fn`, `let`,
  `var`, `loop`, `target`, `sample`, `filter`, `meta`...).
- **Workaround:** pick other names (`kind` in
  `scenes/distilledCube/scene.ts`).

### A layout function shared by several materials loses its uniforms

- **Symptom:** `unresolved value 'NodeBuffer_…'` or `struct member nodeUniform0
not found` when a scene compiles. A `Fn().setLayout()` function becomes one
  WGSL function, generated once; materials built after the first don't
  register the uniforms or uniform arrays it reads, so their shaders refer to
  bindings that don't exist. A single material is fine (Distilled Cube,
  Holographic Cube Grid); Digital Core has five sharing helpers.
- **Workaround:** only pure functions (hashes, noise) keep `setLayout`; any
  helper that reads a scene uniform is a plain `Fn` and inlines at each call
  (`scenes/digitalCore/materials.ts`).

### Shader errors don't throw

- **Symptom:** a WGSL compile or pipeline error is only logged; `compileAsync`
  resolves and the canvas stays black.
- **Workaround:** `VisualsEngine.loadScene` wraps scene creation in a WebGPU
  validation error scope and shows the first error over the stage.

### `screenCoordinate` is top-left on both backends

- **Symptom:** a ported fullscreen shader renders upside down.
  `gl_FragCoord` is bottom-left in GLSL, but TSL's `screenCoordinate` follows
  WebGPU (top-left) on WebGL2 too.
- **Workaround:** flip it: `vec2(screenCoordinate.x, screenSize.y.sub(screenCoordinate.y))`.

### Headless Chromium drops the device on heavy scenes

- **Symptom:** `Instance dropped in popErrorScope` when capturing screenshots
  in headless Playwright. Headless Chromium runs WebGPU on SwiftShader (on the
  CPU), and the ray-marching scenes lose the device.
- **Workaround:** `apps/landing/scripts/capture-screenshots.mjs` launches with
  `--enable-gpu --ignore-gpu-blocklist --use-angle=metal` to use the real GPU
  (`CAPTURE_HEADED=1` for a visible window).

### `positionLocal` is already displaced when varyings are built

- **Symptom:** normals computed by finite differences in the vertex stage
  (sample the displacement at `p`, `p + dx`, `p + dz`, then `cross`) come out
  tilted or flipped, and the surface shades wrong. A material copies its
  `positionNode` into `positionLocal` before it builds varyings, so a varying
  that reads `positionLocal` sees the displaced vertex and displaces it again.
- **Workaround:** build displacement and its neighbour samples from
  `positionGeometry` (the raw attribute), as `scenes/ferrofluid/scene.ts` does.

### `Vector4` uniforms read in a compute loop can keep stale values

- **Symptom:** in `scenes/ferrofluid`, twelve `uniform(new Vector4())` "poke"
  slots read in the integrate kernel kept a non-zero value on the GPU after the
  CPU had set them back to zero, pushing particles near the origin every step.
  Writing every slot to a new value and back cleared it. The root cause wasn't
  pinned down.
- **Workaround:** pass per-step vector data through a small `instancedArray`
  storage buffer written from the CPU (`attribute.array.set(...)`,
  `needsUpdate = true`) before each `compute()`.

### Vite hot reload doesn't refresh a loaded scene

- **Symptom:** editing `scenes/*/scene.ts` changes nothing on screen. Scenes
  are loaded with a dynamic `import()` and kept by the engine.
- **Workaround:** reload the page after editing a scene.

## Web Audio

### WebKit's `getOutputTimestamp()` gives a wrong `contextTime`

- **Symptom:** in Safari and WebKitGTK, `contextTime` is divided by the sample
  rate once too often: 0.0000127 after 0.6 s. It is not zero, so it looks like
  a valid reading. Looper presses then missed their frame, and loops came out up
  to 25 ms wrong on macOS and about 100 ms on Linux.
- **Workaround:** `apps/web/src/engine/pressClock.ts` ignores a timestamp that is
  not near `currentTime`, and reads the render time instead (`pressClock.test.ts`).
  That time moves a whole audio burst at a time, so it takes more readings (`RENDERED`).
  Keep those settings away from the other browsers: they let in Firefox's odd readings.
  In headless Linux CI, Playwright's WebKitGTK GStreamer dummy sink still cannot hold a
  2 ms loop-length budget, so `e2e/looper.spec.ts` skips that timing assertion on Linux
  WebKit while keeping it enforced on Chromium, Firefox, and macOS WebKit.

## MediaPipe Tasks Vision (`@mediapipe/tasks-vision`, camera control)

All worked around in `apps/web/src/motion/visionWorker.ts`.

### The classic runtime build fails in a module worker

`FilesetResolver.forVisionTasks(base)` loads its runtime with
`importScripts()`, which module workers don't have. Every model then fails to
load. Pass `true` as the second argument to get the `vision_wasm_module_*`
build (the only one `vite.config.ts` copies).

### The second model fails with "ModuleFactory not set"

MediaPipe reads `self.ModuleFactory` and clears it after each model, counting
on the loader script to set it again. An ES module only runs once, so the first
model loads and the rest don't. We import the factory ourselves and set it again
before each model.

### Usage metrics are sent to Google, past the page's CSP

The library posts usage metrics to `odml.pa.googleapis.com`. A `<meta>` CSP
doesn't apply inside a worker loaded from a URL, so it can't stop them.
`networkGuard.ts` refuses every cross-origin request in the worker and has to be
installed before the library is imported.

## Neural Amp Modeler core (`NeuralAmpModelerCore` 0.6)

### Captures aren't resampled to the host rate

- **Symptom:** a capture trained at 48 kHz sounded different when the audio
  device ran at 44.1 or 96 kHz. `nam::DSP::Reset(rate, ...)` only records the
  rate, and the model keeps treating each sample as 1/48000 s, so its whole
  frequency response shifts (about +3 dB at 10 kHz for the example WaveNet at
  44.1 kHz). Since 0.6, only `Linear` models adapt by themselves
  (`SupportsArbitrarySampleRate()`).
- **Workaround:** `NamAmp::Reset` runs any other model at its own rate behind
  AudioDSPTools' `ResamplingContainer` (Lanczos, A=12), the same approach the
  official NAM plugin takes (`packages/core/src/dsp/nam_amp.cpp`; tests in
  `packages/core/tests/nam_amp_test.cpp`). Captures with no rate are taken to
  be 48 kHz. The converter adds roughly 1 ms of latency.

### AudioDSPTools' resampler headers need iPlug2 symbols

- **Symptom:** `ResamplingContainer.h` / `LanczosResampler.h` don't compile on
  their own. They use `iplug::PI` and `DEFAULT_BLOCK_SIZE`, which came from
  iPlug2's `IPlugConstants.h` and are left for the includer to define. Their
  shared kernel table is also filled without a lock on first construction.
- **Workaround:** `nam_amp.cpp` defines both constants (internal linkage, so
  they can't clash with iPlug2 in the plugin), and builds every converter
  under a mutex.

## libremidi (`v5.4.3`, desktop MIDI input)

### The observer's hot-plug callbacks don't fire on CoreMIDI

`libremidi::observer`'s `input_added` / `input_removed` never ran in testing on
macOS, not even with the creating thread's run loop pumped, although CoreMIDI
did send the add/remove notifications (a plain `MIDIClientCreate` client in the
same process received them) and `get_input_ports()` listed the new port
straight away.

**Workaround:** `apps/desktop/src/midi_input.cpp` doesn't use the callbacks. Its
worker re-lists the ports every 500 ms and opens or closes whatever changed,
keyed by each port's handle (CoreMIDI's unique ID). `midi_input_test` checks it
against a real virtual port. If a later libremidi fixes the callbacks, polling
can stay: it behaves the same on every backend.

### `v5.4.3` doesn't compile with MSVC 14.52 (Windows runners)

`libremidi/system_error2.hpp` fails with `error C2065: 'T': undeclared
identifier` in `default_error_constructors::copy_constructor`: MSVC 14.52 loses
a member template's parameter inside its dependent `noexcept(...)`. macOS and
Linux build fine.

**Workaround:** `apps/desktop/CMakeLists.txt` pins libremidi to an upstream
commit past `v5.4.3` that carries the fix (`1f62921`, "Fix error callback
compilation with MSVC 14.52"). Return to a release tag once one includes it.

## DAW / Plugin MIDI routing (Synth block, epic #588)

### DAWs classify OpenAxe as an audio effect (`Fx|Amp`), not a synth instrument

- **Symptom:** dropping OpenAxe directly onto a MIDI/Instrument track in Logic
  Pro or Ableton Live either isn't offered in the Instrument list or has no
  live guitar input, because OpenAxe builds with `PLUG_TYPE 0` (audio effect) +
  `PLUG_DOES_MIDI_IN 1` so guitarists can insert it directly on audio tracks.
- **Workaround (per host):**
  - **REAPER:** insert OpenAxe on the guitar audio track and either record-arm
    a MIDI input on the same track or send MIDI from another track via
    **Route**.
  - **Ableton Live:** put OpenAxe on the guitar Audio track, create a MIDI
    track, and point its **MIDI To** chooser at the Audio track → **OpenAxe**.
  - **Logic Pro:** load OpenAxe on a Software Instrument slot under **AU
    MIDI-controlled Effects → OpenAxe**, then feed the guitar input via the
    plugin header's **Side Chain** selector.
  - See [docs/synth-guide.md](./synth-guide.md) for full per-target setup.

## iPlug2 on Linux (pinned `1527935`)

### Closing the editor can abort the host with an X `BadWindow`

- **Symptom:** the host process died when the plugin editor closed, with
  `Gdk-WARNING ... X Window System error ... BadWindow (invalid Window
parameter) ... request_code 12`. iPlug2's Linux webview is a GtkPlug inside
  the host's X11 window. A host that destroys that parent first also destroys
  our plug window, the requests GTK then makes against it fail, and GDK's
  default X error handler aborts the process. It reproduced on every pluginval
  Editor test, but is timing-dependent: `GDK_SYNCHRONIZE=1` hides it.
- **Workaround:** the plugin's Linux `OpenWindow`/`CloseWindow` run inside a
  GDK X-error trap that syncs and discards errors from requests made in it
  (`packages/vst3/src/x11_error_trap.{h,cpp}`). It's a separate translation
  unit because `<gdk/gdkx.h>` (Xlib) and iPlug2 both define `KeyCode`.
  Upstream-worthy.

### `IWebViewControl` doesn't exist on Linux

- **Symptom:** the macOS/Windows editor (an IGraphics `IWebViewControl`)
  can't be built on Linux. iPlug2 offers its Linux webview only as
  `WebViewEditorDelegate`, and doesn't define `iPlug2::Extras::IWebViewControl`
  there.
- **Workaround:** on Linux the plugin itself is the webview
  (`WEBVIEW_EDITOR_DELEGATE`). The page/bridge logic both shells need lives
  in `packages/vst3/src/webview_session.{h,cpp}`.

### Testing the Linux plugin under Docker on Apple Silicon

Not product bugs, but each one cost time. The CI image (`openaxe-ci-linux`)
is amd64, so it runs under Rosetta there:

- X11 shared memory trips a Rosetta assertion (`VMAllocationTracker.cpp ...
remove_shared_mem`, then `Trace/breakpoint trap`) as soon as GTK draws.
  Start Xvfb with `-extension MIT-SHM`, and set
  `WEBKIT_DISABLE_COMPOSITING_MODE=1 LIBGL_ALWAYS_SOFTWARE=1`.
- `gdb` can't trace under Rosetta (`Couldn't get registers`); use logs
  (`OPENAXE_DESKTOP_DEBUG=1` writes the plugin's) or an arm64 image.
- With no sound card the standalone app stops on a modal "Please check the
  audio settings". Run `pulseaudio -D --load=module-null-sink`, and dismiss the
  dialog with `xdotool key Return`.
- pluginval's Editor test closes the editor before WebKit finishes loading the
  page under emulation; use the standalone app to check the page and bridge.
- Building the VST3 SDK's own tools (validator, `editorhost`) needs VSTGUI's
  xcb/cairo/pango/gtkmm-3.0 dev packages. `editorhost` couldn't create its X
  window under Xvfb at all.

## Browsers

### A failed dynamic `import()` stays failed until the page reloads

- **Symptom:** a part of the app that loads on demand (a dialog, a media view, the
  tours) fails to download once, for example during a short loss of connection. Opening
  it again with the connection back fails at once, without a new request for the script:
  Chromium, Firefox and WebKit all keep the failed module. WebKit keeps it even after a
  reload or a new navigation.
- **Workaround:** the message offers a **Reload** button instead of asking the user to
  try again. It fetches the on-demand files with `cache: 'reload'` before it reloads,
  which is what makes WebKit recover. Nothing is fetched ahead of time while
  `navigator.onLine` is false
  (`apps/web/src/components/global/OnDemand/loadFailure.ts`).

### `std::random_device` aborts inside an AudioWorklet (Emscripten / WASM)

- **Symptom:** the rig worklet died as soon as the backing player was
  created. Signalsmith Stretch seeds its RNG from `std::random_device`, which
  Emscripten implements with `crypto.getRandomValues`, and that isn't
  available in `AudioWorkletGlobalScope`.
- **Workaround:** the core's backing player seeds the stretcher with a fixed
  seed (`packages/core/src/backing_player.cpp`). The worklet also wraps player
  calls in try/catch so a player failure can't take the rig down
  (`apps/web/public/wasm-core/openAxeRigWorklet.js`).

### An `AudioWorklet` from a blob URL works in dev and fails in production

- **Symptom:** CAPTURE's hardware probe and sweep did nothing in the browser, but
  worked under `pnpm dev`. The production Content-Security-Policy
  (`apps/web/index.html`) allows scripts from `'self'` only, which excludes
  `blob:`, and the dev server strips the policy. `addModule()` rejected with an
  `AbortError`, which the panel took for the user pressing Abort.
- **Workaround:** worklet processors are static files in `apps/web/public/`,
  loaded by path. `runWebHardwareCapture` rethrows a load failure as a plain error,
  and `apps/web/e2e/capture-csp.spec.ts` runs a capture with the policy in force.

### WGSL `tanh()` returns NaN for large inputs on Apple GPUs

- **Symptom:** WebGPU capture training on a Mac stopped after a few epochs
  with "Training diverged". Measured in Chrome on Apple Metal: `tanh(44)` is
  0 and `tanh(45)` or larger is NaN (negative inputs are fine). A loud,
  high-gain target pushes some layer past that, and one NaN poisons every
  weight within a step.
- **Workaround:** the trainer's activation kernel clamps its argument to
  ±15 first (`tanh(15)` is already 1.0 in f32), in
  `apps/web/src/capture/trainer/wgslShaders.ts`. `wgslShaders.test.ts`
  checks every `tanh()` call in the shaders is clamped.

### Safari can draw an SVG image without its masks

- **Symptom:** the header logo's gold cap turns flat brown in Safari. A colour layer
  that should show only through a `<mask>` covers everything. It comes and goes, and was
  not reproduced in Playwright's WebKit or a `WKWebView`; removing the masks from the SVG
  gives the same picture.
- **Workaround:** the logo has no masks. `scripts/gen-brand-icons.mjs` draws the cap's
  streak as opaque wedges (`capStreak`). Its blurred bevels are still filters, which only
  cost a little shading if they go missing.

### WebKit refuses to store a Blob/File in IndexedDB

- **Symptom:** "Error preparing Blob/File data to be stored in object store".
  Seen on Linux WebKit (Playwright `webkit-desktop` push runs) and Safari
  private mode. Theory's "Study in tabs" failed with "The library did not
  accept the generated file."
- **Workaround:** `putCachedAsset` (`apps/web/src/engine/assetCache.ts`) falls
  back to storing `{ bytes, type }` and `getCachedAsset` rebuilds the Blob.

### MediaRecorder records in real time, and formats vary

- **Symptom:** a video export takes as long as the song. Chrome and Safari
  record MP4 (H.264/AAC), while some browsers only offer WebM.
- **Workaround / status:** `pickMime()` in `videoExport.ts` chooses MP4 when
  `MediaRecorder.isTypeSupported` allows it, else WebM. Frames are driven by
  a timer, not `requestAnimationFrame`, so recording continues when the page
  isn't painted. Faster-than-real-time export needs WebCodecs plus a muxer
  (tracked in #459).

### Pop-ups and microphone in embedded browsers

- Pop-ups only open from a real user click. A pop-up opened from code (or in
  some embedded panes) returns `null`; see "Printing opens a pop-up window"
  above.
- Embedded preview panes may block microphone capture, so Wait/Listen mode
  and guitar step entry can't be tried there. Their timing logic is
  unit-tested (`waitMode.test.ts`, `practiceScore.test.ts`,
  `stepEntry.test.ts`).

### Assigning `destination.channelCount` during startup can deadlock WebKitGTK

- **Symptom:** Unconditionally assigning `audioContext.destination.channelCount`
  (especially twice during `powerOn()`) freezes WebKitGTK's renderer main thread
  during `AudioContext` / `AudioWorklet` startup on headless Linux (GStreamer's
  `AudioDestinationGStreamer` pipeline restart locking against the render thread).
- **Workaround:** `applyWebOutputRouting` in
  `apps/web/src/hooks/useAudioEngine.ts` only writes
  `destination.channelCount`, `destination.channelInterpretation`, and
  `destination.channelCountMode` when the value actually needs to change
  (never touching a fresh default stereo destination), and `useWebAudioEngine`
  deduplicates the post-`powerOn` routing effect via `appliedOutputRouteRef`.
- **Also (push-CI WebKit hang, post-#511): reading `maxChannelCount` freezes
  WebKit.** With every destination write gone, push CI's WebKitGTK run still
  reached `ready` and then stopped responding (or reported `Target crashed`)
  at the deferred `ctx.destination.maxChannelCount` read; waiting for the
  context to be `running` did not help. Workaround: `readMaxOutputChannels`
  (`apps/web/src/hooks/destinationChannels.ts`) never reads the property on
  WebKit (Safari, iOS browsers, WebKitGTK) and reports plain stereo, so WebKit
  users can't route above `Ch 1+2`. Power-on also always routes plain stereo
  first; a saved non-stereo mode is applied by the routing effect after
  `ready`. Pull-request CI runs Chromium only, so this shows only on push runs.

### Safari and WebKit do not implement Web MIDI (`navigator.requestMIDIAccess`)

- **Symptom:** in Safari (macOS/iOS) and Linux WebKitGTK, the web app's MIDI
  dialog reports that Web MIDI is not supported by this browser, so external
  MIDI keyboards cannot send notes to the **Synth** block or trigger MIDI
  mappings in Safari.
- **Workaround:** use a Chromium-based browser or Firefox on the web, or use
  the native Desktop app (`apps/desktop`), whose WKWebView shell bridges native
  MIDI ports directly from C++ via `libremidi` (#594). Audio-to-MIDI guitar/bass
  pitch tracking in the Synth block works in every browser including Safari.

### Hardware Send/Return needs a browser that exposes the interface's channels

- **Symptom:** On the web, a Send/Return's select lists no `Interface in/out`
  entries even though the audio interface has more than two channels.
- **Cause:** The select lists the channels the browser reports. Safari and
  other WebKit browsers report stereo by design (the `maxChannelCount` read
  above is skipped), Firefox's `getUserMedia` commonly delivers at most two
  input channels, and Chromium only delivers more inputs when the device
  driver exposes them to the OS.
- **Workaround:** Use Chromium, or the desktop app, which opens the device
  itself with up to 16 channels per direction. A hardware relay also puts the
  destination into `explicit` / `discrete` at its full channel count while one
  is placed (`applyHardwareOutputRouting` in `useAudioEngine.ts`); a plain rig
  never touches it, so the WebKitGTK hang above can't come from this path.
  The plugin has no hardware entries at all: the host owns the interface.

## TONE3000 catalog

### Curated picks can only hold IDs and usernames (no cached catalog)

- **Rule:** TONE3000's API terms say "do not bulk download, scrape, mirror, or
  cache the TONE3000 catalog" and forbid bundling or preloading catalog content
  without written permission.
- **Consequence:** the "Picked by OpenAxe" shelves
  (`apps/web/src/tone3000/picks.ts`, issue #535) store only lowercase creator
  usernames and tone IDs. Titles, images and counts are fetched live and kept in
  a module-level in-memory map for the session only
  (`apps/web/src/tone3000/picksLoader.ts`), never in IndexedDB/localStorage.
  Requests are serialized with a short gap (limit: 100 requests/minute).
- **Don't** list the `tone3000` account or word the shelves as "recommended by
  TONE3000": the terms forbid implying endorsement or an official partnership
  without written approval.

### Gear makes are free text, so they can't be curated

- **Symptom:** searching makes for "Marshall" returns things like
  `1968 Marshall Superlead` (1 tone each); "Boss" and "Orange" return pasted
  100+ character gear lists. Only a few clean names exist (`Friedman`, `Bogner`).
- **Workaround:** the picks use creators and pinned tone IDs, and brand chips
  run a plain text query instead of the `makes` filter.

### The `creators` filter is case-sensitive

- **Symptom:** `creators=AmalgamAudio` returns 0 results; `creators=amalgamaudio`
  (the `user.username` slug) returns the creator's tones. The leaderboard shows
  display names with capitals, so copying from the website breaks the shelf.
- **Workaround:** `picks.ts` is tested to hold lowercase usernames only.

## Tooling

### Vite's SPA fallback answers missing assets with `index.html`

- **Symptom:** in `pnpm dev:desktop:attach` mode, fetching an asset that
  doesn't exist returned `200 text/html` (the app shell), which was then
  cached as if it were the asset.
- **Workaround:** `apps/web/src/engine/assetCache.ts` rejects HTML responses
  for binary assets. There is a test for it.

### TypeScript 7 native binary missing on arm64 after install

- **Symptom:** `tsc` fails because the platform binary for the native
  TypeScript compiler isn't there (seen on Apple Silicon after switching
  branches).
- **Fix:** `pnpm install --frozen-lockfile --force` reinstalls the optional
  platform package.

### Vite hot reload and module-level stores

- **Symptom:** after editing `media/mediaDb.ts` (or another module a zustand
  store imports) in `pnpm dev`, the Media Center can show an empty library or
  "Power on the audio engine" with the engine already on. Hot reload creates
  a second store instance that the mounted hooks don't use.
- **Fix:** do a full page reload. Production builds aren't affected.

### Testing React inputs from scripts

- Synthetic `input`/`change` events plus `blur()` from a script can blur
  before React has re-rendered, so commit-on-blur fields (`TextField` in the
  tab toolbox) don't save. Use real typing (Playwright `fill`/`type`) for
  those fields.

### Playwright Firefox loses a `srcdoc` iframe that keeps re-navigating

- **Symptom:** in `e2e/theory.spec.ts`, stepping the THEORY Sheet through all
  12 keys (each click replaces the preview iframe's `srcdoc`) made a
  `frameLocator` expect hang on Firefox at a random key. It ran until the
  60s test timeout and never hit its own expect timeout. It happens on every
  CI retry, and locally about 2 runs in 3 when it enters the frame after many
  reloads. Chromium is fine.
- **Workaround:** the test reads the rendered sheet through the iframe's
  same-origin `contentDocument` with `locator.evaluate` from the parent page,
  so Playwright never has to track the frame itself.

### Playwright's Firefox runs WASM without its optimising compiler

- **Symptom:** the synth CPU test in `e2e/synth-midi.spec.ts` read 9 to 20 times
  higher on Firefox than on Chromium (46% against 2.3% on an Apple Silicon Mac, 29-62%
  against 3-4% on CI runners) and failed its 60% limit on some runs.
- **Cause:** in the bundled build (Firefox 153, `firefox-1538`) a plain arithmetic
  loop takes 4 times longer in WASM than in JavaScript. With
  `javascript.options.wasm_baselinejit` off, WebAssembly fails with
  `no WebAssembly compiler available`. It is the same with the browser started by hand, so the automation is not
  the cause, and no pref we tried turns the optimiser on. Why is unknown. We have not
  measured a release Firefox.
- **Workaround:** never read WASM speed from Playwright's Firefox. The test only asks
  it to keep up with real time; Chromium and WebKit hold the real budget.

### CI flakes

- `desktop.yml` on Linux occasionally fails in `apt-get` (mirror timeouts);
  re-run the failed jobs.

## In-app `.nam` Capture & WebGPU Trainer (issue #503)

### `navigator.gpu` inside Web Workers and Safari/WKWebView differences

- **Symptom:** WebGPU availability inside a dedicated Web Worker varies across
  browsers (Firefox Nightly / older WebKit builds), and macOS WKWebView or
  headless Chromium may lack `navigator.gpu` or fail `requestAdapter()`.
- **Workaround:** `apps/web/src/capture/trainer/trainerWorker.ts` probes
  `navigator.gpu?.requestAdapter()` inside the worker and automatically falls
  back to the `cpuTrainer.ts` Float32 WaveNet Adam trainer when WebGPU is
  unavailable or the user selects CPU. Desktop users with Python + `nam`
  installed can also delegate full PyTorch training via `openAxe.capture`
  (`cliInfo` / `cliTrain`).

### WebGPU validation errors don't throw

- **Symptom:** a WGSL compile error, or a command buffer that fails validation
  (for example `copyBufferToBuffer` from a buffer without `COPY_SRC`), raises
  no exception. The pipeline or command buffer is just marked invalid, every
  dispatch on it is skipped, and the job carries on. The trainer used to "train"
  every epoch this way, returning the untouched initial weights (validation ESR
  1.0). The cause was two loss shaders naming a binding `target`, a reserved
  WGSL word, plus a missing `COPY_SRC` on `dHeadAccBuf`.
- **Workaround:** `webgpuTrainer.ts` wraps pipeline creation and the first
  epoch in `pushErrorScope('validation')` / `popErrorScope()` and throws, so
  `auto` falls back to the CPU trainer. `wgslShaders.test.ts` rejects reserved
  words used as identifiers. Check any new shader in a real browser:
  Node/jsdom tests never compile WGSL.

### WebGPU `mapAsync` / `device.lost` and WGSL buffer sizing

- **Symptom:** long WebGPU WaveNet passes or oversized subgroup dispatch
  batches can trigger GPU watchdog timeouts or `device.lost` on integrated
  GPUs.
- **Workaround:** `webgpuTrainer.ts` caps per-step sequence windows and submits
  compact WGSL compute passes per batch, reads loss asynchronously via staging
  buffers, and surfaces clean abort / device-lost errors to `CaptureView` so
  users can fall back to CPU or resume without crashing the audio engine.

### Browser `AudioWorklet` duplex capture latency vs. Desktop `miniaudio`

- **Symptom:** browser `getUserMedia` + `AudioContext` has OS-dependent input
  buffering and sample-rate conversion (`latencyHint: 'interactive'`), whereas
  Desktop uses a lock-free `miniaudio` full-duplex callback.
- **Workaround:** both hardware capture paths record raw DI + wet return pairs
  and run `openaxe_capture_analyze` (`packages/core/src/capture_align.cpp`) to
  estimate exact sub-sample latency/polarity via normalized cross-correlation
  with the built-in calibration chirps before training.

## WebLLM (`@mlc-ai/web-llm` 0.2.89, AI Rig Builder)

### JSON schemas fill the grammar compiler's memory

- **Symptom:** `GrammarMatcherInitError: Failed to initialize the grammar matcher
for response format json_object: Aborted()`, and then every request fails until
  the model is loaded again.
- **Cause:** WebLLM compiles a schema with up to 16 spaces allowed between any two
  parts, and a rule state for each character of a `maxLength`. A rig schema took
  about 20 s and 700 MB. The compiler keeps every schema it has seen, so the third
  different one went past its memory. Nothing in the API clears or configures it.
- **Workaround:** `apps/web/src/ai/jsonGrammar.ts` writes the grammar itself, for
  compact JSON with text limited in words, and passes it as
  `response_format: { type: 'grammar' }`. That takes about 1.5 s and 16 MB, and
  nine in a row stay under 25 MB. Don't go back to `json_object` with a schema.
