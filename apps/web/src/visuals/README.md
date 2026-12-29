# VISUALS

The VISUALS view: audio-reactive three.js scenes on WebGPU (with WebGL2
fallback), one global control panel, presets, MIDI learn and recording.

## Layout

| Path                      | What it does                                                                          |
| ------------------------- | ------------------------------------------------------------------------------------- |
| `audio/FeatureEngine.ts`  | Turns analyser taps into 0..1 features each frame (volume, pitch, timbre)             |
| `audio/features.ts`       | The feature ids, labels and descriptions every scene can use                          |
| `modulation.ts`           | Applies audio and motion routes (feature → param, amount, curve, smoothing) to params |
| `builtinPresets.ts`       | Calm, Balanced and Intense, for every scene                                           |
| `motionPresets.ts`        | Tuned opt-in starting motion routes for flagship scenes (PRD §6.3 V4)                 |
| `engine/VisualsEngine.ts` | Owns the renderer and the frame loop, loads scenes, catches shader errors             |
| `engine/recorder.ts`      | Live recording of the canvas plus the monitor mix (MediaRecorder)                     |
| `engine/glslStage.ts`     | Runs scenes written in plain GLSL and copies their frame to the host canvas           |
| `engine/AudioPointer.ts`  | Turns volume and attacks into the pointer events of a click and drag                  |
| `engine/dragOffset.ts`    | Moves a view by dragging, with a short glide and limits                               |
| `engine/dragSpin.ts`      | Turns an object by dragging, with inertia                                             |
| `types.ts`                | The scene contract                                                                    |
| `sceneParams.ts`          | Short builders for `definition.ts`, and a typed reader for the values                 |
| `registry.ts`             | The list of scenes shown in the view                                                  |
| `visualsStore.ts`         | Persisted state: per-scene params and routes, presets, audio settings, MIDI           |
| `VisualsView.tsx`, `ui/`  | The view and the generic control panel                                                |
| `scenes/<name>/`          | One folder per scene: `definition.ts` (data) and `scene.ts` (three.js code)           |

## Adding a scene

1. Create `scenes/<name>/definition.ts` exporting a `SceneDefinition`:
   - `params`: every control the panel shows, as data (`number`, `color`,
     `boolean`, `select`, `action`). Mark params that change shader
     constants or geometry `rebuild: true`; the host recreates the scene when
     they change and never modulates them. Never rename a shipped `key`: it
     is the id in saved presets and MIDI bindings.
   - `modulations`: the tuned starting routes, using feature ids from
     `audio/features.ts`. Users can edit, disable or reset them.
   - `credit`: author, link and licence, shown in the panel. The list
     filters by `author`, so spell it as the author's other scenes do.
   - `kind`: the type the list filters by.
   - `audioGesture`: what dragging does, so playing does it too: `turn` (spins
     an object), `sway` (moves the camera or picture, and comes back) or `stir`
     (follows the pointer; handle the `leave` event). Leave it out when the
     scene has no `pointer()` or already plays it from the audio.
   - `load: () => import('./scene')`, so the scene is its own chunk.
2. Create `scenes/<name>/scene.ts` exporting `createScene(ctx)`. The scene
   owns everything it renders and calls `renderer.render` (or its own
   `PostProcessing`) inside `update(frame)`. `frame.params` holds the
   modulated values; `frame.audio` the raw features; `frame.motion` the optional
   smoothed motion features and privacy-safe landmarks (never camera pixels)
   when camera control is active. Integrate speeds over
   time (`phase += dt * speed`) so a modulated speed never makes motion jump
   backwards. Restore any renderer state you change, and free everything in
   `dispose()`.
3. Add the definition to `SCENES` in `registry.ts`, next to the creator's
   other scenes. `registry.test.ts` then
   checks its param keys, defaults and routes.
4. Open it in a real browser. Read the TSL section of
   [docs/known-issues.md](../../../../docs/known-issues.md) first: most
   shader mistakes only show up when WebGPU compiles the WGSL, and the view
   shows that error over the stage.

### Scenes in plain GLSL

`WebGPURenderer` can't run GLSL shaders. Prefer TSL; for a scene that is mostly
large hand-written GLSL (ray marchers, fluid solvers), use `GlslStage`. It draws
with a private WebGL2 renderer and `present()` copies the frame to the host
canvas, so sizing, recording and the frame loop work as usual. Hand every GPU
resource to `stage.own()`, call `stage.assertShaders()` after the first frame so
a broken shader reaches the view, and never read the pointer or window size
directly. `scenes/liquidBlobs/` is a small example.

Scenes ported from someone else's work keep the author's credit and licence
in `credit`, and the PR notes the source.
