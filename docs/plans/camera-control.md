# PRD: Camera control (hands, head, body and guitar as a controller)

Status: proposal. Nothing here is implemented. Code references were read on
branch `dev` at `bb3e6004` (v0.20.0); external facts were checked on
2026-12-17 (sources in §13). Numbers marked **target** are goals that the
Phase 0 spike has to confirm.

## 1. Summary

Use the computer's camera and on-device vision models to follow the player's
hands, fingers, head, upper body and guitar, and turn that movement into
controls for the app:

- **VISUALS**: movement drives scenes, next to the existing audio features.
- **RIG**: movement acts as a virtual MIDI device that moves knobs and triggers
  presets, like a hands-free expression pedal.
- **THEORY**: the app sees the fretting hand on the neck, shows it live, checks
  fingerings and takes hands-free commands.

Video is processed on the device and discarded. Nothing is uploaded.

### Decisions already made

| #   | Decision       | Choice                                                                                                                                 |
| --- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Order          | VISUALS ships first, then RIG, then THEORY.                                                                                            |
| D2  | MIDI scope     | Inside OpenAxe only, no MIDI out. The app also gets proper MIDI device settings, with the camera as one of the devices.                |
| D3  | Guitar         | The user marks the neck once and the app tracks it from there. A small guitar model of our own comes in a later phase.                 |
| D4  | Platforms      | Web and desktop in the first release. Not in the plugin.                                                                               |
| D5  | Camera setup   | One laptop or USB webcam facing a seated player, 0.6–1.5 m away.                                                                       |
| D6  | Camera picture | Shown only in the setup preview and the floating camera window. Scenes and recordings get points and motion values, never the picture. |
| D7  | THEORY         | Fingering check, live hand on the neck, posture and technique, hands-free navigation.                                                  |

## 2. Problem

A guitarist's hands are on the guitar, so changing a sound, moving a visual or
turning a page means stopping or buying a pedal. Guitar learning software hears
notes but cannot see fingers: the same pitch exists in several places on the
neck, so audio alone cannot say whether a scale was played in the position
shown, or with which finger.

A webcam is already there on most computers, and hand, face and body tracking
now runs in a browser.

## 3. Goals and non-goals

**Goals**

1. Control any visual parameter with movement, with no hardware and under a
   minute of setup.
2. Offer movement as a MIDI source that works with the existing MIDI Learn,
   without accidental sound changes.
3. Show and check the fretting hand in THEORY, and say "not sure" instead of
   guessing.
4. Never disturb the audio: no added dropouts with the camera on.
5. Keep all video on the device, with no third-party reporting.

**Non-goals**

- MIDI output to DAWs or hardware (D2).
- The plugin (D4): the DAW owns camera permission there.
- Stage use at 2–4 m, several cameras or several players.
- Playing notes in time from video. A 30 fps camera gives one sample every
  33 ms, so picking and note timing stay with the audio tracker (#588).
- Identifying people, or storing face or body data.
- Medical or injury advice from posture tracking.

## 4. User stories

- As a player, I tilt my head or raise the guitar neck and the scene reacts, so
  my performance is visible as well as audible.
- As a player without an expression pedal, I open my mouth to sweep a wah while
  both hands keep playing.
- As a player, I hold up an open hand to go to the next preset, and it never
  happens by accident in the middle of a solo.
- As a learner, I see my own fingertips on the on-screen neck next to the scale.
- As a learner, I am told that I played the right note with the wrong finger or
  in the wrong position.
- As a learner, I go to the next chord or restart the loop without letting go of
  the guitar.
- As a MIDI user, I see every device, switch each on or off, watch its activity
  and know which one a mapping listens to.
- As a privacy-conscious user, I can see when the camera is on, and stop it with
  one click.

## 5. What exists today

| Area            | What is there                                                                                                                                                       | What it means for this feature                                                                                         |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Visual features | `visuals/audio/features.ts` defines 0..1 audio features; `visuals/modulation.ts` routes any of them to any numeric param with amount, curve and smoothing.          | Motion features fit the same shape. `Modulation.source` is typed `FeatureId`, so it needs widening.                    |
| Visuals MIDI    | `visuals/useVisualsMidi.ts` writes each CC with `setParam`, changing the saved base value.                                                                          | Continuous motion should use modulation routes, not this path.                                                         |
| MIDI input      | `midi/midiAccess.ts` has one entry point for web and desktop: learn, note and CC listeners, then mappings.                                                          | The virtual camera device joins here.                                                                                  |
| MIDI selection  | `selectedInputId` is one input or all of them, in `midiStore`, `midiConfigStore` and the desktop `MidiRouter::Select`.                                              | Proper device settings need a set of enabled devices on both sides.                                                    |
| MIDI matching   | `MidiMatch` is type + channel + number, with no device.                                                                                                             | A camera CC 20 and a pedal CC 20 would collide. Matches need an optional device.                                       |
| MIDI UI         | `components/midi/MidiManager` mixes the device picker and the mappings. The Settings dialog has Audio, Sound, General, Tone3000 and Storage tabs, but no MIDI tab.  | Devices move to a new Settings tab; mappings stay.                                                                     |
| THEORY input    | `theory/useListenInput.ts` hears MIDI note-ons and single guitar notes, matched by pitch class.                                                                     | Vision adds string, fret and finger. Camera triggers must not be sent as notes, or Listen would score them as playing. |
| THEORY neck     | `tabs/FretboardPanel.tsx` (`FretNeck`) and `theory/neck.ts` already know tunings, positions, CAGED boxes and left-handed view.                                      | Live fingertips are a new layer on this component.                                                                     |
| Workers and GPU | CAPTURE runs a WebGPU trainer in a worker; known-issues documents `navigator.gpu` differences in workers and WebKit.                                                | There is a pattern to follow for our own models.                                                                       |
| CSP             | `apps/web/index.html`: `connect-src` is an allowlist, `worker-src 'self'`, `script-src 'self' 'wasm-unsafe-eval'`.                                                  | Runtime and model files must be served from our own origin. No new host is needed.                                     |
| Desktop         | `packaging/Info.plist` has a microphone text only. The bundled `webview.h` allows clipboard permission only on Windows, and sets no media-capture handler on macOS. | Camera permission is real work on each OS.                                                                             |

Where it lives: web and desktop run the same React UI, so the engine belongs in
`apps/web/src/motion/`. It has no audio meaning, so it does not belong in
`packages/core`.

## 6. Features

Priority: **P0** needed for its release, **P1** should have, **P2** later.

### 6.1 Motion engine (shared)

| ID  | Feature               | Details                                                                                                               | Pri |
| --- | --------------------- | --------------------------------------------------------------------------------------------------------------------- | --- |
| M1  | Camera setup          | Pick a camera, mirrored preview with landmarks, hints for light, distance and framing.                                | P0  |
| M2  | On/off and indicator  | Off by default. A visible indicator in every view while on; one click stops the camera track.                         | P0  |
| M3  | Hand tracking         | 21 points for each of 2 hands. Roles are "fretting" and "picking", not left/right, with a left-handed option.         | P0  |
| M4  | Face and head         | Head yaw, pitch and roll, mouth opening, eyebrows, from face landmarks and blendshapes.                               | P0  |
| M5  | Upper body            | Shoulders, elbows, wrists and lean, from pose landmarks.                                                              | P1  |
| M6  | Motion features       | Named 0..1 signals (§7) with personal range calibration, smoothing and confidence.                                    | P0  |
| M7  | Triggers              | Discrete gestures (open palm, fist, point, nod, raised neck) with hold time, cooldown and an on-screen progress ring. | P0  |
| M8  | Lost tracking         | Each control chooses: hold the last value, ease to rest, or go to a set value. Never jumps.                           | P0  |
| M9  | Load only what's used | Models load on first use. Only those a control needs run, at a rate that drops when the device is busy.               | P0  |
| M10 | Quality levels        | Low, Medium and High, plus Auto that steps down when frames run late.                                                 | P1  |

### 6.2 MIDI devices (Settings → MIDI)

| ID  | Feature             | Details                                                                                                                                 | Pri |
| --- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | --- |
| I1  | Device list         | Every input with name, connection state, on/off switch and activity light. Several can be on at once. Disconnected devices stay listed. | P0  |
| I2  | Per-device options  | Channel filter, custom name, and whether it may control the rig, play synth blocks, or both.                                            | P0  |
| I3  | Camera device       | "Camera" listed as a virtual device, with a shortcut to its setup.                                                                      | P0  |
| I4  | Mappings by device  | A mapping can listen to one device or any. Existing mappings keep meaning "any hardware device" and never match the camera.             | P0  |
| I5  | Monitor             | Live list of recent messages with device, type, channel, number and value; pause and clear.                                             | P1  |
| I6  | All notes off       | One button that releases stuck notes.                                                                                                   | P1  |
| I7  | Permission and help | Access state, retry, and a clear message on browsers without Web MIDI. The camera device still works there.                             | P0  |

### 6.3 VISUALS (first release)

| ID  | Feature                | Details                                                                                        | Pri |
| --- | ---------------------- | ---------------------------------------------------------------------------------------------- | --- |
| V1  | Motion as a source     | Motion features appear in the modulation source list, in a "Motion" group, for every scene.    | P0  |
| V2  | Camera off is harmless | Motion routes rest at zero effect when the camera is off or the person is out of view.         | P0  |
| V3  | Triggers               | Gestures fire a scene's action params and switch scenes.                                       | P1  |
| V4  | Starting routes        | Tuned motion presets for 3 scenes, offered but never applied over a user's own routes.         | P0  |
| V5  | Points for scenes      | `SceneFrame` gets optional smoothed landmarks, so a scene can attract particles to fingertips. | P1  |
| V6  | A player scene         | A new scene drawn from hands, body and guitar outline points. No camera picture (D6).          | P2  |

### 6.4 RIG

| ID  | Feature             | Details                                                                                                                      | Pri |
| --- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------- | --- |
| R1  | Knob control        | Right-click a knob → "Control with camera…", choose the movement, set range, direction and curve.                            | P0  |
| R2  | Learn one at a time | During MIDI Learn the camera sends only the movement being assigned. Otherwise the first thing that moves would be captured. | P0  |
| R3  | Preset and scene    | Gestures change slot or scene. Off until the user turns it on, with a hold time and cooldown.                                | P0  |
| R4  | Arm and panic       | Camera control of sound is armed per session. A key and an on-screen button disarm it at once.                               | P0  |
| R5  | Smooth values       | Internal values keep full precision instead of 128 steps, and go through the same param smoothing as a knob.                 | P0  |
| R6  | Ready-made setups   | "Mouth wah", "Head-tilt volume", "Neck-up boost".                                                                            | P1  |
| R7  | Synth expression    | Movement as mod wheel, expression or pitch bend for synth blocks (#588).                                                     | P2  |

### 6.5 THEORY

| ID  | Feature                | Details                                                                                                                                                                                                     | Pri |
| --- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --- |
| T1  | Neck calibration       | The user marks four points: both edges of the neck at the nut and at the 12th fret. The app draws the frets over the preview to confirm, then tracks them.                                                  | P0  |
| T2  | Live hand on the neck  | Fingertips shown on the on-screen neck in finger colours with numbers 1–4, fading as confidence drops.                                                                                                      | P0  |
| T3  | Fingering check        | Compares the finger, string and fret with the scale or chord shown. Answers are right, wrong place, wrong finger, or not sure. "Not sure" never counts as a miss.                                           | P0  |
| T4  | Audio and video fusion | The detected pitch limits the possible positions; video chooses between them.                                                                                                                               | P0  |
| T5  | Hands-free navigation  | Next, previous, play, stop, tempo up and down, by nod or free-hand gesture.                                                                                                                                 | P0  |
| T6  | Recalibration          | Detects when the neck is lost and asks for a new calibration; keeps one per camera and guitar.                                                                                                              | P0  |
| T7  | Chords                 | Whole chord shapes: from video first, confirmed by polyphonic pitch when #659 exists.                                                                                                                       | P1  |
| T8  | Posture and technique  | Wrist angle, finger spread, fingers lifting too far, hunched shoulders. Worded as observations ("your wrist is bent more than usual"), compared with the user's own baseline. Can be turned off separately. | P2  |

The thumb sits behind the neck and is usually hidden from a front camera, so
thumb position is reported only when it is visible.

### 6.6 Guitar model (later)

| ID  | Feature               | Details                                                                                    | Pri |
| --- | --------------------- | ------------------------------------------------------------------------------------------ | --- |
| G1  | Guitar keypoints      | Finds nut, 12th fret, end of the fretboard, bridge, headstock tip and body outline points. | P1  |
| G2  | Automatic calibration | Replaces T1 when confident; manual marking stays as the fallback.                          | P1  |
| G3  | Guitar movement       | Neck angle, guitar tilt and position as motion features without calibration.               | P1  |

## 7. Motion features (first set)

Both hands are busy while playing, so the list starts with what stays free.

| Group       | Features                                                              | Usable while playing |
| ----------- | --------------------------------------------------------------------- | -------------------- |
| Head        | `headYaw`, `headPitch`, `headRoll`, `headNod` (impulse), `headMotion` | Yes                  |
| Face        | `mouthOpen`, `browRaise`                                              | Yes                  |
| Body        | `leanX`, `leanForward`, `shoulderTilt`, `bodyMotion`                  | Yes                  |
| Picking arm | `strumSpeed`, `strumHeight`                                           | Yes                  |
| Fretting    | `fretHandPosition` (along the neck), `fretHandSpread`                 | Yes                  |
| Guitar      | `neckAngle`, `guitarMotion` (needs T1 or G1)                          | Yes                  |
| Free hand   | `handHeight`, `handX`, `pinch`, `handOpen`                            | Between phrases      |
| General     | `presence`                                                            | Yes                  |

As with audio features, shipped ids are never renamed: they are stored in
presets and mappings.

## 8. Frameworks

### 8.1 Recommendation

| Job               | Choice                                                                               | Why                                                                                                                                                |
| ----------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hands, face, body | **MediaPipe Tasks Vision** (`@mediapipe/tasks-vision` 1.4.0, Apache-2.0)             | One package with ready models for all three: 21 points per hand, 478 face points plus 52 expression scores and a head matrix, 33 body points.      |
| Our guitar model  | **ONNX Runtime Web** (`onnxruntime-web` 1.31.1, MIT) on WebGPU, WASM fallback        | Keeps tensors on the GPU and takes models from any training framework. Compare with **LiteRT.js** (`@litertjs/core` 2.6.0, Apache-2.0) in Phase 6. |
| Neck tracking     | Our own code: a four-point homography plus optical flow, in WGSL or plain TypeScript | The neck is a flat rectangle and fret spacing is known maths. OpenCV.js is the fallback if our tracker is not stable enough.                       |
| Smoothing         | One Euro filter, our own code                                                        | Small, and made for this trade-off: steady at rest, quick when moving.                                                                             |
| Drawing           | Canvas 2D for the preview, existing three.js for scenes                              | Nothing new.                                                                                                                                       |
| Training          | PyTorch, exported to ONNX; a permissively licensed keypoint network such as RTMPose  | See the licence notes below.                                                                                                                       |

"WebGPU or WebGL": MediaPipe's `GPU` option chooses its own backend, and the
1.4.0 bundle contains both WebGL and WebGPU code. Phase 0 records which one each
model uses per browser. Either is fine: the rest of the app sees only our
interface.

### 8.2 Considered and not chosen

| Option                         | Why not                                                                                                                             |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| Ultralytics YOLO               | AGPL-3.0 unless a paid licence is bought, while this project is GPL-3.0-only. Combining them would add AGPL duties to what we ship. |
| TensorFlow.js                  | Last npm release January 2025. It would be a second runtime for the same models.                                                    |
| Transformers.js                | Sits on top of ONNX Runtime. Useful for prototypes, extra weight in the product.                                                    |
| Native vision in C++ (desktop) | Two implementations of the same feature. Only a fallback if a desktop webview cannot open the camera.                               |
| Cloud vision APIs              | Break the on-device promise and add latency.                                                                                        |

### 8.3 MediaPipe sends usage metrics to Google by default

This needs handling before anything ships:

- MediaPipe's privacy notice (June 2026) says the Tasks APIs send performance
  and usage metrics to Google, and that the app must obtain users' consent. The
  images themselves stay on the device.
- The 1.4.0 bundle does contain a logger that posts to `odml.pa.googleapis.com`.
- Our CSP does not list that host, so the browser should refuse the request.
  That is protection by accident today.

Requirement: no camera-related request may leave the app. Keep the host out of
the CSP, disable the logger when building if that is practical, and add a
Playwright test that fails on any request to another origin while tracking runs.

### 8.4 Licences and data

- MediaPipe's code and the published hand model card say Apache-2.0. Confirm the
  face and pose models too. New packages go through `scripts/sync-licenses.mjs`
  and `THIRD_PARTY_NOTICES.md`; models get a manual entry.
- The public guitar datasets found are unsuitable for weights we ship: GuiFiR
  (2026, hand and fretboard coordinates) allows non-commercial use only, and the
  Guitar Transcription Dataset is CC BY-NC-SA.
- So the guitar model needs our own data: synthetic renders with exact labels,
  plus photos from volunteers who sign a release. Never frames from app users.

### 8.5 Download size

| File                                      | Size    |
| ----------------------------------------- | ------- |
| MediaPipe runtime (`.wasm`, uncompressed) | 14.8 MB |
| Hand model                                | 7.8 MB  |
| Pose model (lite)                         | 5.8 MB  |
| Face model                                | 3.8 MB  |
| **All**                                   | ~32 MB  |

All are served from our origin, loaded only when the camera is first turned on,
and included in the desktop app.

## 9. Architecture

```
camera ─► <video> ─► frame ─► Vision worker ─► landmarks + confidence
                               (hands, face,        │
                                pose, guitar)       ▼
                                             MotionEngine
                                 One Euro filter · calibration · roles
                                  (fretting/picking) · gestures · neck map
                                                    │
              ┌──────────────────────┬──────────────┴───────────┐
              ▼                      ▼                          ▼
       motion features        virtual MIDI device          neck position
              │                "Camera" (CC only)         finger/string/fret
              ▼                      ▼                          ▼
     VISUALS modulation      MIDI router ─► RIG params     THEORY neck,
     and SceneFrame           presets, navigation          fingering check
```

| #   | Design choice                 | Reason                                                                                                                                                                                      |
| --- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1  | Inference runs in a worker    | MediaPipe web tasks run synchronously and would block the UI. Its maintainers report module workers fixed since 0.10.35. If a webview cannot do it, run on the main thread at a lower rate. |
| A2  | Only the newest frame is used | One frame in flight; late frames are dropped, so delay never builds up.                                                                                                                     |
| A3  | A `VisionBackend` interface   | Landmarks in, nothing MediaPipe-specific out. Lets us swap runtimes and feed recorded landmarks in tests.                                                                                   |
| A4  | Visuals use routes, not CC    | Keeps full precision and leaves saved base values alone.                                                                                                                                    |
| A5  | The rig uses the MIDI router  | One mapping system, one learn, one settings page. `MidiMessage` gains an optional device id and an optional precise 0..1 value.                                                             |
| A6  | Triggers are sent as CC       | Note-ons would be taken as playing by THEORY's Listen mode and the tab editor.                                                                                                              |
| A7  | MIDI config version 3         | Adds enabled devices and an optional device per match. Version 2 migrates with behaviour unchanged.                                                                                         |
| A8  | Nothing personal is saved     | Saved: camera id, settings, range calibration, neck corners, mappings. Never saved: frames, landmarks, face data.                                                                           |

### Reading the neck

Four marked points define how the flat neck appears to the camera. Fret `n` sits
at `1 − 2^(−n/12)` of the scale length, so every fret and string position
follows from the calibration and the tuning.

A 1280-pixel webcam with a 65° view covers about 1.27 m at 1 m distance, roughly
**1 pixel per millimetre**. At that size (648 mm scale):

| Part                           | Real size | In the image |
| ------------------------------ | --------- | ------------ |
| 1st fret                       | 36 mm     | ~36 px       |
| 12th fret                      | 19 mm     | ~19 px       |
| Between two strings at the nut | ~7 mm     | ~7 px        |

Frets are realistic. Telling neighbouring strings apart from video alone is
borderline, and fingertips often hide each other. That is why T4 (pitch plus
video) is P0 and "not sure" is a normal answer. THEORY should ask for 1080p and
a closer camera when possible.

## 10. Quality requirements

| Area           | Target                                                                                                                                    |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Processing     | Frame received to control value: p95 ≤ 50 ms with hands and face on a mid-range laptop (**target**). Camera and screen delay come on top. |
| Rate           | ≥ 25 updates/s on Medium (**target**).                                                                                                    |
| Audio          | No added dropouts in a 10-minute run with camera, a full rig and a scene at 128 samples.                                                  |
| Visuals        | A scene that holds 60 fps alone stays at or above 50 fps with the camera on (**target**).                                                 |
| Stability      | A still person moves a control by less than 1% of its range.                                                                              |
| False triggers | None in 10 minutes of normal playing on the default settings, across the test recordings.                                                 |
| Fret accuracy  | ≥ 90% right fret on single notes when the app gives an answer, and an answer on ≥ 70% of them (**target**).                               |
| String         | ≥ 90% right string after fusion with pitch (**target**).                                                                                  |
| Fairness       | Test recordings cover different skin tones, lighting, clothing, and left- and right-handed players. Report results per group.             |
| Accessibility  | Everything the camera does can also be done without it. Keyboard-operable setup, and feedback that does not rely on colour alone.         |

How we will know it works: setup done in under a minute by first-time testers,
motion routes kept after trying them, and volunteers finishing a scale with the
fingering check without turning it off. There is no analytics in the app, so
this comes from test sessions and GitHub feedback.

## 11. Platforms

| Platform        | Camera                                                                                                                                       | Notes                                                                                           |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Chrome, Edge    | Standard permission prompt                                                                                                                   | Main target.                                                                                    |
| Safari, Firefox | Standard permission prompt                                                                                                                   | Safari has no Web MIDI, but the camera device does not need it. Check the GPU path per browser. |
| Desktop macOS   | Add `NSCameraUsageDescription`, a camera entitlement when signing with the hardened runtime, and probably a media-capture permission handler | The app supports macOS 12+, but WebGPU in WebKit needs macOS 26, so WebGL or CPU must work.     |
| Desktop Windows | WebView2 permission event; `webview.h` only answers for the clipboard today                                                                  | Expected to be the easiest desktop target.                                                      |
| Desktop Linux   | WebKitGTK camera support is inconsistent in the reports found                                                                                | Highest risk. If the spike fails, hide the feature on Linux desktop and point to the web app.   |
| Plugin          | Not supported                                                                                                                                | Hide the controls; motion routes in shared presets stay at rest.                                |

## 12. Plan

Sizes are relative: S, M, L. Each phase is one or more `feat/<n>-slug` branches
into `dev`. **The first release is Phases 0–3.**

### Phase 0 — Spike and go/no-go (S)

- [ ] Throwaway page: hands, face and pose in a worker. Record speed, backend used and CPU in Chrome, Safari and Firefox.
- [ ] Open the camera in the desktop shell on macOS, Windows and Linux.
- [ ] Run it with a full rig and a heavy scene; count audio dropouts.
- [ ] Record short test clips with consent: seated, with guitar, in different light.
- [ ] Confirm that no request leaves the app, and the model licences.

**Go** if processing and audio targets hold on one mid-range laptop in Chrome
and the camera opens on macOS and Windows desktop. Otherwise revise this PRD.

### Phase 1 — MIDI device settings (M, can run next to Phase 2)

- [ ] Fix learn problems first: #396 (cancel when its UI closes) and #397 (silent replacement).
- [ ] I1, I2, I4, I7: device set, per-device options, config version 3 with migration.
- [ ] Desktop `MidiRouter` and bridge accept a set of devices; update `check-bridge-methods` and the plugin polyfill.
- [ ] Settings → MIDI tab; mappings stay in MIDI Control with a link between them. Then I5, I6.

**Done when** two hardware devices work at once with separate mappings on web
and desktop, and an old config behaves as before.

### Phase 2 — Motion engine (L)

- [ ] `apps/web/src/motion/`: `VisionBackend`, worker, MotionEngine, filters, calibration, gestures.
- [ ] Self-hosted runtime and models, loaded on demand. M1–M4, M6–M9, then M5 and M10.
- [ ] Desktop camera permission and packaging on each supported OS.
- [ ] Camera setup screen with `@openaxe/ui` controls, indicator and privacy text. I3.
- [ ] Network test from §8.3.

**Done when** recorded landmarks replay to the same values in tests, and the
camera starts and fully stops on web and desktop.

### Phase 3 — VISUALS (M) → first release

- [ ] V1, V2, V4, then V3 and V5. Update `visuals/README.md`, the guided tour and the changelog.

**Done when** a new user drives a scene parameter by movement in under a minute,
and existing presets look the same with the camera off.

### Phase 4 — RIG (M)

- [ ] R1–R5 with the safety rules, then R6. Depends on Phases 1 and 2.

**Done when** the false-trigger target holds and losing tracking in the middle
of a sweep makes no audible jump.

### Phase 5 — THEORY (L)

- [ ] T5 first, since it needs no neck tracking. Then T1, T2, T6, and T3 with T4. T7 last.

**Done when** the fret and string targets hold on the test recordings, and
"not sure" never counts against the player.

### Phase 6 — Guitar model (L)

- [ ] Dataset, labels, training scripts and a model card, then G1–G3. Compare ONNX Runtime Web and LiteRT.js.

**Done when** automatic calibration matches manual marking on guitars that were
not in the training data.

### Phase 7 — Posture and technique (M), and V6, R7

- [ ] T8, reviewed by at least one guitar teacher before release.

### Testing

- Vitest: filters, gestures, neck maths, fusion and config migration, using recorded landmarks and no camera.
- Playwright: Chromium with a fake camera fed from a video file, permission denied, camera unplugged, no outside requests.
- CTest: `MidiRouter` with several devices.
- By hand, on real hardware: latency, audio dropouts and each desktop OS.

## 13. Risks and open questions

| Risk                                                  | Response                                                                                           |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| The hand model is unreliable when fingers wrap a neck | Measure it in Phase 0. Show confidence, use pitch, and fine-tune later if needed.                  |
| Vision and scenes compete for the GPU                 | Lower vision rate first, then scene resolution. Audio always wins.                                 |
| A gesture changes the sound during a performance      | R3 and R4: off by default, armed, hold time, panic key.                                            |
| Desktop webviews refuse the camera                    | Tested in Phase 0. Per-OS fallback is to hide the feature; native capture only if there is demand. |
| Users distrust a camera in an audio app               | Off by default, indicator, plain explanation, no outside requests, open source.                    |
| Posture advice is wrong or reads as medical           | Last phase, observations only, teacher review.                                                     |

Open questions, each answered by the phase named:

1. Which backend does MediaPipe use in each browser and webview? (Phase 0)
2. Does Linux desktop make the first release? (Phase 0)
3. Is an optional printed marker on the headstock worth offering when neck tracking is unstable? (Phase 5)
4. Who can contribute guitar photos, and under which release text? (before Phase 6)

### Related issues

#588 and #594 (synth and desktop MIDI), #659 (polyphonic audio-to-MIDI),
#396 and #397 (MIDI Learn), #480 (visuals script editor), #522 (THEORY
follow-ups), #17 (mobile).

### Sources

- MediaPipe: [hand](https://developers.google.com/edge/mediapipe/solutions/vision/hand_landmarker), [face](https://developers.google.com/edge/mediapipe/solutions/vision/face_landmarker), [pose](https://developers.google.com/edge/mediapipe/solutions/vision/pose_landmarker), [privacy notice](https://github.com/google-ai-edge/mediapipe#privacy-notice), [worker fix](https://github.com/google-ai-edge/mediapipe/issues/5257), [hand model card](https://huggingface.co/litert-community/MediaPipe-HandLandmarker-Full)
- Runtimes: [ONNX Runtime WebGPU](https://onnxruntime.ai/docs/tutorials/web/ep-webgpu.html), [LiteRT.js](https://developers.google.com/edge/litert/web), [Ultralytics licence](https://github.com/ultralytics/ultralytics)
- Guitar vision: [TapToTab](https://arxiv.org/abs/2409.08618) (YOLO fretboard detection plus audio), [GuiFiR](https://github.com/kmu-ee-ailab/guifir_dataset), [Guitar Transcription Dataset](https://www.kaggle.com/datasets/jacksonlightfoot/guitar-transcription-dataset)
- Webviews: [WebGPU status](https://github.com/gpuweb/gpuweb/wiki/Implementation-Status), [WKWebView capture permission](https://bugs.webkit.org/show_bug.cgi?id=223806), [WebKitGTK camera](https://bugs.webkit.org/show_bug.cgi?id=290841)
