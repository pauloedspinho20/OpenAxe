# PRD: Looper block

Status: built, all phases of #710; the results are in [section 11](#phase-5-results-issue-719). Depends on
[Presets with 8 scenes](./preset-scenes.md), and uses its words: a **preset** is one grid of blocks and
holds 8 **scenes**.

A grid block that records what passes through it, repeats it, and lets the player stack layers on
top, controlled hands-free from footswitches.

**How to read this.** Choices marked **[decided]** came from the maintainer. Choices marked
**[proposed]** are this document's recommendation, listed for confirmation in
[Open questions](#10-open-questions) where they matter.

## 1. Problem

A guitarist playing live with OpenAxe cannot build a part and play over it without a separate looper
pedal or a DAW. An external pedal sits before or after the whole rig, so it cannot record the clean
signal and still sit under the player's effects, and it knows nothing about OpenAxe's scenes, tempo or
MIDI map. Fractal and Line 6 floor units include a looper, so players coming from them will expect one.

There is no user research behind this statement; it is the maintainer's product judgement.

## 2. Goals

1. A player can record, layer, stop and clear a loop on stage without touching the screen.
2. A loop never clicks, drifts or drops out, including when the player changes scene.
3. A loop can be placed anywhere in the signal path, so it can be captured clean and re-toned, or
   captured with its full sound.
4. A loop worth keeping can be saved, reloaded and tied to the preset that uses it.
5. Behaviour is the same on web, desktop and plugin.

## 3. Non-goals for v1

| Not doing                             | Why                                                                                                |
| ------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Several independent loops or tracks   | One loop with overdubs was chosen. Multitrack needs a different UI and much more memory.           |
| More than one Looper per rig          | Keeps footswitch targets unambiguous and memory bounded.                                           |
| Importing audio files as loops        | Left out of the v1 library scope. The backing-track player already plays files on web and desktop. |
| Time-stretching a loop to a new tempo | A loop keeps its recorded length. Changing BPM does not change it.                                 |
| Loop audio inside presets             | Presets store a reference only, so they stay small and shareable.                                  |
| Loops that continue into a new preset | Loops belong to one preset. See [Presets and scenes](#6-presets-and-scenes).                       |
| Usage analytics                       | The app has no backend or accounts. Success is judged on quality targets.                          |

## 4. Users and stories

**Live player with a MIDI footcontroller** (primary)

- I want one footswitch per function, so that each press does exactly what I expect.
- I want to change scene from rhythm to lead while the loop plays, so that I can solo over it.
- I want to undo a bad layer without stopping, so that a mistake does not end the song.
- I want to see the loop's state from standing distance, so that I know whether I am recording.

**Player with a single footswitch**

- I want one switch to record, play, overdub, stop and clear, so that I can loop with minimal gear.

**Player performing with a click or a DAW**

- I want loops to start and end on the bar, so that they stay with the metronome or the host.

**Player preparing a set**

- I want to save a loop and attach it to a preset, so that it is ready when I open that preset.
- I want to be told when a linked loop is missing, so that I find out before I press Play.

## 5. Controls and behaviour

### 5.1 Controls **[decided: separate controls plus an optional cycle switch]**

Record, Play, Overdub, Stop, Undo/Redo, Clear, Half Speed, Reverse and Once are separate on-screen
buttons and separate MIDI actions. **Cycle** is an extra MIDI action for single-switch players.

### 5.2 What each press does **[proposed]**

States: Empty, Recording, Playing, Overdubbing, Stopped.

| Press       | Empty           | Recording               | Playing            | Overdubbing                   | Stopped                   |
| ----------- | --------------- | ----------------------- | ------------------ | ----------------------------- | ------------------------- |
| **Record**  | Start recording | Close the loop and play | Ignored            | Ignored                       | Ignored                   |
| **Play**    | Ignored         | Close the loop and play | Restart from top   | End layer, keep playing       | Play from top             |
| **Overdub** | Ignored         | Close and overdub       | Start a layer      | End layer, keep playing       | Play from top and overdub |
| **Stop**    | Ignored         | Close and stop          | Stop               | End layer and stop            | Ignored                   |
| **Undo**    | Undo a Clear    | Cancel, back to Empty   | Remove last layer  | Discard this layer, keep play | Remove last layer         |
| **Clear**   | Ignored         | Discard, back to Empty  | Fade out and empty | Fade out and empty            | Empty                     |
| **Cycle**   | Start recording | Close the loop and play | Start a layer      | End layer, keep playing       | Play from top, on release |

- **Record never overwrites an existing loop.** The player clears first, so a mis-press on stage
  cannot destroy a loop.
- **Undo has one level.** A layer is everything recorded between starting and ending an overdub, even
  over several passes. Pressing again redoes it. After Clear, Undo restores the loop until a new
  recording starts.
- **Cycle, double press:** Stop. If the first press began a layer, that layer is discarded.
- **Cycle, hold for 1 second:** Clear. From Stopped, playback waits for release so that a hold is silent.
- **Half Speed** plays at half rate, one octave down. **Reverse** plays backwards. Both toggle, and are
  ignored during the first recording. In v1, Overdub is unavailable while either is on, and the button
  says why.
- **Once** toggles a mode in which Play runs the loop a single time and then stops.
- **At 2 minutes** the loop closes itself and starts playing.

### 5.3 Settings stored with the block

| Setting    | Range              | Default | Notes                                  |
| ---------- | ------------------ | ------- | -------------------------------------- |
| Loop Level | Silent to +6 dB    | 0 dB    | Playback only; live signal stays unity |
| Sync       | Off, On            | Off     | See R6                                 |
| Count-in   | Off, 1 bar, 2 bars | 1 bar   | Used only when Sync is on              |

Transport state, Half Speed, Reverse and Once are live performance state. They are not saved.

## 6. Presets and scenes

**Prerequisite [decided].** The scene model changes first, under
[its own PRD](./preset-scenes.md). Today every sound change builds and swaps in a whole new engine
(`rig_switch.h`), which would drop the loop. In the new model, the 8 scenes of a preset share the same
blocks and differ only in settings and bypass.

The Looper needs three guarantees from that work:

1. Changing scene within a preset keeps the same Looper instance, including its audio and position.
2. Block bypass and params can differ per scene.
3. A preset can store a reference to a saved loop.

| Event                                  | Loop behaviour                                                                              |
| -------------------------------------- | ------------------------------------------------------------------------------------------- |
| Change scene, same preset              | Continues uninterrupted, including during recording. Loop Level moves to the scene's value. |
| Change to a scene that bypasses Looper | Playback is muted; live signal passes. The loop keeps its position and returns in time.     |
| Change preset **[decided]**            | Fades out with the old preset and is discarded. No dialog interrupts the performance.       |
| Delete the Looper block                | Fades out and is discarded.                                                                 |
| Audio device change                    | Loop is kept, stopped, and resampled if the rate changed.                                   |
| Close the app                          | Unsaved loop is lost.                                                                       |

## 7. Requirements

### 7.1 Must have (P0)

**R1. Looper block in any grid cell**

- [ ] It has one input and one output, is stereo, and can be placed, moved, wired and bypassed like
      other effects.
- [ ] The live signal passes at unity gain in every state, with no added latency.
- [ ] Placed before an amp, changing the amp changes the sound of the playing loop.
- [ ] When a rig has a Looper, the palette disables the entry and explains why. Duplicate, paste and
      imported presets cannot create a second one, and the engine enforces the limit.

**R2. Recording, playback and overdub**

- [ ] All controls behave as in section 5.2, on every front end.
- [ ] Loops last up to 2 minutes and record in stereo.
- [ ] A layer repeats with the same timing against the loop that the player heard while playing it.
- [ ] The loop seam and every start, stop, undo and clear are free of clicks.
- [ ] If memory for the loop cannot be reserved, the block says so and passes the live signal.

**R3. Half Speed, Reverse and Once**

- [ ] Each behaves as in section 5.2, and each switch is free of clicks.
- [ ] Turning Half Speed or Reverse off returns the loop to its original sound exactly.

**R4. Footswitch control**

- [ ] Each control in 5.1, and Cycle, can be learned from a CC, note or program change message.
- [ ] Hold-to-clear works with switches that send a release message. For program change, which has no
      release, the mapping screen says hold is unavailable.
- [ ] Loop start and end follow the time of the press, not the time the app processed it.
- [ ] Mappings point at "the Looper", not a block id, so they work in every preset.
- [ ] A press with no Looper in the rig does nothing and shows no error.

**R5. Visible state**

- [ ] The grid card shows state, position and loop length without opening the inspector.
- [ ] State is given by text and shape as well as colour.
- [ ] While recording, the time remaining is visible. While waiting for a bar, it shows as armed.
- [ ] Controls use `@openaxe/ui` components and work by keyboard and screen reader.

**R6. Optional tempo sync**

- [x] With Sync off, press timing defines the loop.
- [x] With Sync on, the first Record gives the count-in and starts on the bar. Closing rounds to the
      nearest whole bar, with a minimum of one.
- [x] If the nearest bar has already passed, the loop is trimmed to it and playback joins in time.
- [x] Web and desktop follow the global BPM and time signature, in phase with the metronome.
- [x] The plugin follows the host's tempo, time signature and bar position. If the host is stopped, it
      uses the host tempo with its own count-in.
- [x] Changing tempo leaves the loop's length alone and shows that it no longer matches the grid.

**R7. Loop library**

- [ ] The player can save the current loop with a name, reload, rename and delete it.
- [ ] Saving does not interrupt playback, and includes committed layers only.
- [ ] A saved loop records its length, sample rate, date, and BPM and time signature if synced.
- [ ] Loading a loop into a Looper that holds unsaved audio asks first.
- [ ] Desktop and plugin share one library. Web keeps its own, in the browser.
- [ ] A full disk or browser quota gives a clear error and leaves the current loop intact.

**R8. WAV export**

- [ ] Any current or saved loop exports as a stereo WAV that repeats seamlessly in a DAW.
- [ ] Export contains the loop at its recorded level, without Loop Level, Half Speed or Reverse.

**R9. Link a loop to a preset**

- [ ] A preset can reference one saved loop. Opening it loads the loop, stopped at the top.
- [ ] The preset is playable at once; if the loop is still loading, the block says so.
- [ ] A missing loop gives a notice on the block. The rest of the preset works normally.
- [ ] Deleting a linked loop warns first and names the presets that use it.
- [ ] Sharing a preset does not include the audio, and the export screen says so.

### 7.2 Nice to have (P1)

- Overdub while Half Speed or Reverse is on.
- Overdub decay, so that older layers fade with each pass.
- Default keyboard shortcuts. Digits 1 to 8 already select scenes.
- A compact Looper strip visible from other views.
- Recovery of the last loop discarded by a preset change.
- Looper controls as host-automatable plugin parameters.

### 7.3 Later (P2): keep the design open to these

- Several synchronised loops, more undo levels, and importing audio files.
- Setting the global tempo from a free loop's length.
- iOS and Android. Loop length should be a per-platform limit, not a constant in the UI.

## 8. Quality targets **[decided: success is measured by quality, not usage]**

The numbers are proposed starting points. CPU and memory need confirming in the phase 1 prototype.

| Area                  | Target                                                                                      | Checked by                           |
| --------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------ |
| Drift                 | 0 samples of drift over 1 hour of playback                                                  | Core test                            |
| Overdub timing        | A layer plays back at the exact sample position where it was recorded                       | Core test                            |
| Seams and transitions | No sample jump beyond that of the source signal, using sine and sustained-chord input       | Core test, plus listening            |
| Scene change          | 0 dropped or repeated loop samples over 1,000 changes                                       | Core test                            |
| Press timing          | Loop length within 1 sample of event timing in the plugin; within 2 ms (p95) on web/desktop | Core test, and MIDI loopback         |
| Sync                  | Loop length within 1 sample of whole bars, at 44.1, 48 and 96 kHz                           | Core test                            |
| Real-time safety      | No allocation, lock or file access while processing audio                                   | RealtimeSanitizer, realtime test     |
| CPU                   | Under 1% of one core at 48 kHz with 128-frame blocks, native                                | Benchmark                            |
| Memory                | At most 100 MB at 48 kHz, reserved only when a Looper exists                                | Benchmark                            |
| Save and reload       | Identical samples when the sample rate is unchanged                                         | Core and web tests                   |
| Hands-free use        | Record, two layers, undo, scene change, stop and clear, without touching the screen         | Manual script on all three platforms |

**Release gate:** every row passes on web, desktop and plugin.

## 9. Technical notes and risks

These are findings from the current code, not a design.

- **Placement.** Loop audio and the state machine belong in `packages/core`; front ends only send
  commands and draw state. The backing player's chunked load (`LoadBegin`/`LoadWrite`/`LoadEnd`) is a
  useful pattern for loading loops.
- **Commands are not params.** Record and similar are timed events, so they need their own call with a
  sample offset, like `openaxe_synth_block_midi`. Only the settings in 5.3 belong in
  `param_schema.json`.
- **Overdub timing needs no round-trip correction.** The loop and the live signal leave through the same
  output, so recording them as they line up inside the block preserves what the player heard. Players
  who use an interface's direct monitoring are the exception.

| Risk or gap                                                                                                                                    | Consequence and response                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| The scene rework is large and not built                                                                                                        | It blocks R9 and the scene-change guarantees. Phase 1 can proceed without it.                                       |
| A bypassed block's DSP stops once it holds no old audio (`engine.h`)                                                                           | The Looper must keep advancing while bypassed, or it returns out of time.                                           |
| MIDI actions today cover slots, scenes and, on the web side, knobs only. Release messages are dropped on purpose (`midi.h`, `midi/message.ts`) | R4 needs new actions in both the TypeScript and core models, plus press and release handling.                       |
| The core metronome exposes no beat position, and the plugin does not read host tempo                                                           | R6 needs a shared bar clock in core and new host-transport code in the plugin. This is the largest cost in sync.    |
| A 2-minute stereo float loop is 46 MB, and undo doubles it to 92 MB. At 96 kHz that becomes 184 MB                                             | Reserve memory only when the block is added. See Q3 for high sample rates.                                          |
| On web, the engine runs inside the audio worklet                                                                                               | Reserving or copying large buffers there can cause a dropout. Prototype this first, and move audio in small chunks. |
| Desktop and plugin asset writes go through the bridge as base64                                                                                | A 46 MB loop becomes about 61 MB of text in one call. It may need chunked writes.                                   |

## 10. Open questions

| #   | Question                                                                             | Recommendation                                                                             | Who         | Blocks      |
| --- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ | ----------- | ----------- |
| Q1  | Should Record be ignored when a loop exists, or start over?                          | Ignore it; losing a loop on stage is worse than one extra press                            | Maintainer  | Phase 1     |
| Q2  | Can overdubbing during Half Speed and Reverse wait until after v1?                   | Yes; it needs separate resampling work                                                     | Maintainer  | Phase 1     |
| Q3  | Above 48 kHz, should the Looper use more memory or allow shorter loops?              | Keep 2 minutes on desktop and plugin; shorten on web if the prototype shows memory trouble | Engineering | Phase 1 end |
| Q4  | A DAW project will not contain an unsaved loop. Is that acceptable?                  | Yes for v1, with a visible "Not saved" label on the block                                  | Maintainer  | Phase 4     |
| Q5  | Should a preset change discard an unsaved loop for good?                             | Yes for v1; add recovery in P1                                                             | Maintainer  | No          |
| Q6  | Should the library view sit in the block's details dialog or with the media library? | Details dialog, since the plugin has no media views                                        | Design      | Phase 3     |

## 11. Phasing

No deadline has been set. Phase order follows the dependencies.

| Phase           | Contents                                                                     | Depends on         |
| --------------- | ---------------------------------------------------------------------------- | ------------------ |
| 0. Scene rework | See [preset-scenes.md](./preset-scenes.md)                                   | -                  |
| 1. Core looper  | R1 to R3 in the engine with tests; web memory prototype. Compiled but hidden | Q1, Q2             |
| 2. Hands-free   | R4 and R5 on all front ends; scene-change behaviour verified                 | Phases 0 and 1     |
| 3. Library      | R7 to R9                                                                     | Phases 0 and 1, Q6 |
| 4. Sync         | R6: shared bar clock, count-in, plugin host transport                        | Phase 1, Q4        |
| 5. Release      | Quality gate, then show the block in the palette                             | Phases 2 to 4      |

### Phase 1 results (issue #715)

- Q1 and Q2 were built as recommended.
- Q3: 2 minutes at any rate on desktop and plugin. On web the memory is capped at what 2 minutes take
  at 48 kHz, so 96 kHz holds 1 minute, because a page never gives WebAssembly memory back.
- Native, 48 kHz, 128 frames, one core of the development Mac: 0.06% in the most expensive state,
  92 MB (`packages/core/tools/looper_bench.cpp`).
- Web prototype, headless Chromium 151 and Firefox 153: reserving the memory in the running worklet
  took 2 to 9 ms and left no longer gap between audio callbacks than usual; nothing is cleared or
  copied. Safari has not been measured.
- Still open: during a preset switch the old and the new rig exist together, so two presets that both
  have a Looper need 184 MB for that moment, and on web the page keeps it. For phase 2.

### Phase 4 results (issue #718)

- Q4 was built as recommended: a DAW project does not hold an unsaved loop, and the block says
  "Not saved" until it is in the library.
- One bar clock (`openaxe/bar_clock.h`) belongs to the core metronome and the Looper reads it, on web,
  desktop and plugin alike. In the plugin the host drives it.
- With the metronome off, the count-in starts at the press. With it on, the rest of the bar comes
  first. While a DAW plays there is no count-in: recording starts at its next bar line.
- Loop lengths are whole bars to within one sample at 44.1, 48 and 96 kHz. The app's own metronome is
  put back on the loop's start each pass, so the two never drift. A DAW's bar cannot be moved: where a
  bar is not a whole number of samples, the loop can drift by up to half a sample per pass.
- Tested against a simulated host transport only. A real DAW is in
  [the hands-free test](../looper-hands-free-test.md).
- Not in this phase: the plugin's own BPM, which tempo-synced effects use, does not follow the host.

### Phase 5 results (issue #719)

The block is in the palette, with a guided tour, a [user guide page](../../apps/landing/src/content/docs/looper.mdx)
that includes the footswitch setup, screenshots and a demo video. Nothing had to be cut.

The quality targets of section 8, on 2026-12-22 (development Mac, macOS 14):

| Area                  | Result                                                                                                                                                                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Drift                 | Pass, core test                                                                                                                                                                                                                             |
| Overdub timing        | Pass, core test                                                                                                                                                                                                                             |
| Seams and transitions | Pass, core test. **Listening: open**                                                                                                                                                                                                        |
| Scene change          | Pass, core test                                                                                                                                                                                                                             |
| Press timing          | Core test passes. Browser p95 under 2 ms in 14 of 16 runs of Chromium and Firefox, and in 6 of 6 of macOS WebKit after a fix. The two misses (3 and 16 ms) were on a very busy Mac. WebKit on Linux is measured by CI. **Real pedal: open** |
| Sync                  | Pass, core test. **Real DAW: open**                                                                                                                                                                                                         |
| Real-time safety      | Pass: realtime test, and RealtimeSanitizer (LLVM 21) over 87,200 blocks in all six states                                                                                                                                                   |
| CPU                   | Pass: 0.09% mean in the most expensive state                                                                                                                                                                                                |
| Memory                | Pass: 92 MB at 48 kHz                                                                                                                                                                                                                       |
| Save and reload       | Pass, core, web and native tests                                                                                                                                                                                                            |
| Hands-free use        | Pass in a browser with a simulated pedal. **[Manual script](../looper-hands-free-test.md) on the three platforms: open**                                                                                                                    |

If scope must shrink, cut in this order: preset-linked loops (R9), then sync (R6).

**Launch checklist:** web engine rebuild, drift guards, a guided tour, an effects reference page,
manifest screenshots, a demo video, and a footswitch setup guide.
