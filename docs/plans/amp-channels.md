# PRD: Channels A to D for amp, model and cab blocks

Status: built, except for sharing resamplers (#727). Written 2026-12-22. Tracked in #725. Builds on
[Presets with 8 scenes](./preset-scenes.md) (#709), and starts after the [Looper engine](./looper-block.md)
(#715) lands.

A block that loads a model or an IR gets 4 channels, A to D. Each channel has its own model or IR and its
own knobs. Each of the 8 scenes picks one channel. This follows the Fractal FM3.

**How to read this.** Choices marked **[decided]** came from the maintainer on 2026-12-22. Choices marked
**[proposed]** are this document's recommendation, listed in [Open questions](#11-open-questions) where they
matter. **[measured]** numbers are explained in [section 8](#8-measurements).

## 1. What this replaces

The scene PRD decided on one model per block, the same in all scenes, and ruled out channels. This PRD
replaces both choices for the blocks below. Everything else in the scene PRD stands.

| Topic                         | Scene PRD (on `dev` today)          | This PRD                                                    |
| ----------------------------- | ----------------------------------- | ----------------------------------------------------------- |
| Models and IRs                | One per block, shared by all scenes | Up to 4 per block; each scene picks one                     |
| Knobs of model and cab blocks | Stored in each scene, 8 sets        | Stored in the channel, 4 sets, shared by scenes that use it |
| A second amp sound            | Needs a second amp block            | Another channel. A second block is still possible           |
| All other blocks              | Settings per scene                  | Unchanged                                                   |

## 2. Problem

A clean and a lead sound usually need different models, not only different knobs. Today that takes two amp
blocks, often two cabs, and bypassing the right ones in each scene. It fills a 4 by 10 grid, and it is easy
to leave two amps on by mistake.

This comes from the maintainer using the app. There is no wider user research behind it.

## 3. Goals and non-goals

1. One block holds up to 4 models or IRs, each with its own knobs.
2. A scene change can change model with no gap and no click.
3. Unused channels cost memory only, never CPU.
4. No existing preset changes how it sounds.
5. It works the same on web, desktop and plugin.

| Not doing in v1                                      | Why                                                                                |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------- |
| MIDI or footswitch actions for channels              | **[decided]** Screen and scenes only. A footswitch changes channel through a scene |
| Channels on effects (delay, reverb, EQ and the rest) | They keep settings per scene, which already gives 8 versions                       |
| Knob values that a scene overrides                   | **[decided]** Knobs belong to the channel                                          |
| More than 4 channels                                 | 4 was the request, and matches the FM3                                             |
| Blending two channels                                | Two blocks into a Mixer do this today                                              |

## 4. User stories

- As a live player, I want my clean and lead scenes to use different amp models in one block, so that one
  press changes the whole sound without a gap.
- As a player building sounds, I want to fix the bass on my rhythm channel once, so that every scene using it
  is fixed.
- As a player building sounds, I want to see which scenes use a channel before I edit it, so that I do not
  change another scene by accident.
- As a player comparing captures, I want 4 models side by side in one block, so that I can choose by ear.
- As an existing user, I want my presets to sound the same after the update.

## 5. What belongs where

**Blocks with channels [decided]:** `amp`, `amp-cab`, `pedal`, `outboard`, `space` and `cab`.

| Shared by all 4 channels    | Stored in each channel                                              | Stored in each scene      |
| --------------------------- | ------------------------------------------------------------------- | ------------------------- |
| Block type, cell and cables | Model or IR, with its name                                          | Which channel, A to D     |
| Block name on the grid      | Tone knobs; for a cab, mix, low cut and high cut                    | Bypass                    |
|                             | Input and output trims                                              | Scene level, name, colour |
|                             | Slim Size and the model's own calibration, which describe the model |                           |

- Amp and cab blocks switch independently. A scene that changes both changes them together **[proposed]**.
- Each block has its own A to D. There is no rig-wide channel.

## 6. Behaviour

### 6.1 Switching

- **Seamless, settled in 50 ms [decided].** The old channel plays on for about 40 ms while the new one hears
  the live input unheard. A 10 ms crossfade follows.
- The warm-up is needed because an idle model holds old audio. After 40 ms its output is within about -50 dB
  of a model that never stopped **[measured]**.
- Two scenes using the same channel share everything, so changing between them only changes bypass.
- At most two channels of a block run at once. If presses come faster, the last one wins.
- A bypassed block switches at once, with nothing to fade.
- Two channels holding the same model share one loaded copy, and their knobs glide **[proposed]**. A copied
  channel then costs almost nothing until it gets its own model.

### 6.2 Editing

| Action                               | Effect                                                                                   |
| ------------------------------------ | ---------------------------------------------------------------------------------------- |
| Pick a channel on the block          | The current scene now uses it. Other scenes keep theirs                                  |
| Pick a channel never used before     | It starts as a copy of the one you were on, model and knobs **[decided]**                |
| Turn a knob, load a model or IR      | Changes that channel, in every scene that uses it                                        |
| Bypass the block                     | Current scene only, as today                                                             |
| **Copy, paste, swap, clear channel** | Works on the whole channel, within the block. Clear is unavailable while a scene uses it |
| **Use this channel in scenes**       | Replaces "Copy settings to scenes" for these blocks                                      |
| Copy, paste or swap a scene          | Moves channel letters and bypass, not channel contents                                   |
| Apply a block preset                 | Sets the knobs of the current channel                                                    |
| Undo, save, revert                   | Cover all 4 channels                                                                     |
| Add a block                          | All 8 scenes use channel A. Which scenes it is on in follows the scene PRD               |

### 6.3 On screen

- Block details show an A B C D selector with the model name, and the scenes that use each channel, such as
  "Scenes 1, 3, 4". This replaces the "All scenes" label on these blocks.
- The grid card shows the current letter once more than one channel is used.
- Unused channels look different by shape or text, not only colour. Everything works by keyboard and screen
  reader, and uses `@openaxe/ui` components.

### 6.4 Knobs moved from outside

MIDI knob mappings, camera control and plugin automation move the **current channel**. Because knobs belong
to the channel, the change is also heard in other scenes that use it. The docs must say so.

## 7. Existing presets

8-scene presets are on `dev` but in no release (latest is 0.23.0). **They wait and ship together with
channels [decided]**, so users' data moves once. `dev` cannot go to `main` until this is done.

### 7.1 Rules

1. For each block with channels, collect the different settings its scenes use (knobs and trims).
2. Up to 4 become channels A to D, in scene order, all with the same model. Each scene picks its match.
3. **More than 4: a second copy of the block is added next to it, in series [decided].** It holds settings 5
   to 8. Each scene switches on only one of the two; where the original was bypassed, both are.
4. If no free cell allows that, the preset splits in two, placed next to each other. A DAW project cannot, so
   it keeps the first 4 and the plugin names the scenes that changed.
5. A scene in which the block is bypassed does not need a channel of its own. It takes a matching one, else A.
   Its unheard knob values are dropped **[decided]**. A bypassed block still applies its input and output
   level, so the channel it takes has the same level, and the copy that a scene does not use is on one that
   leaves the level alone. Where no channel does, one is added, which can take a third copy.
6. Presets from before scenes use channel A everywhere.
7. Mappings and song links follow to the new place. The report lists any that cannot.

**Example.** A preset with one amp and 3 knob settings over 8 scenes becomes one amp using channels A, B and
C. One with 6 settings becomes two amps in series, using A to D and A to B.

### 7.2 Merging old presets with different amps **[decided]**

Before channels, the move from the old 64 scenes (`planMove.ts`) only joined presets whose models match, so an
old scene of four different amps became four presets, and its footswitches changed meaning. Now slots that
differ only in model, IR or knobs, and need at most 4 of them per block, stay one preset. That removes the
main cost the scene PRD accepted.

### 7.3 Safety

- [ ] The old data is kept, as the scene PRD requires. Converting is safe to interrupt and to run twice.
- [ ] Every scene renders the same before and after, within -90 dBFS, in settled playback.

## 8. Measurements

Apple M3, 128-frame buffers, Release builds of `dev` (`d42275e0`), best of repeated runs. "Web" is the WASM
engine in Node, which uses Chrome's V8. One-playing CPU and load times come from the committed web engine
through its C interface. Two real architectures were used: A1 standard WaveNet and A2, from NAM's example
models. **Not measured:** Safari, Firefox, phones, slow laptops, or Windows.

### 8.1 Memory

| Loaded in one block            | Native, 48 kHz | Web, 48 kHz   | Either, at 44.1 kHz |
| ------------------------------ | -------------- | ------------- | ------------------- |
| 1 model                        | 2.2 to 2.4 MB  | 1.7 to 1.8 MB | 3.8 to 4.5 MB       |
| 4 different models             | 8.1 to 8.2 MB  | 6.8 to 7.1 MB | 15.3 to 15.8 MB     |
| 4 stereo cabs, 2048-sample IRs | 0.5 MB         | 0.5 MB        | same                |
| 4 stereo cabs, 2-second IRs    | 24 MB          | 24 MB         | same                |

- A rig with 4 model blocks, all channels different, needs about 30 MB, or about 62 MB at 44.1 kHz. A preset
  change holds two rigs for a moment.
- The extra memory at 44.1 kHz is each model's own resampler, about 2 MB. Only two channels ever run, so two
  per block are enough. That would bring 4 models down to about 11 MB.

### 8.2 CPU, share of real time

| State                                         | Native A1        | Native A2 | Web A1 | Web A2 |
| --------------------------------------------- | ---------------- | --------- | ------ | ------ |
| 1 playing, 0 to 3 idle                        | 5.7%             | 3.5%      | 23%    | 17%    |
| 2 running, during a 50 ms switch (calculated) | 11%              | 7%        | 46%    | 33%    |
| All 4 running                                 | 23% (calculated) | 14%       | 95%    | 68%    |

- Idle models add nothing measurable on the web: playing one cost the same with 1 or 4 loaded. Natively this was
  not measured on its own, but idle models are not run there either.
- Running all 4 to avoid the warm-up is not possible on the web.
- **On the web, two A1 amp blocks switching together would need about 92%, which would drop out.** See R3.
- **After phase 1 (#726).** The table's web figures are from before it. The web engine is now built with WASM SIMD and
  Emscripten's SSE headers, so Eigen uses its vector kernels. One amp, in Chromium's AudioWorklet:

  | Capture | Before | After | Two running (calculated) | Load, before and after |
  | ------- | ------ | ----- | ------------------------ | ---------------------- |
  | A1      | 25.9%  | 15.1% | 30%                      | 34 and 25 ms           |
  | A2      | 15.4%  | 4.9%  | 10%                      | 44 and 31 ms           |

  Amp output differs by less than -138 dB from before.

- **On a slow machine (phase 8, #733).** The committed web engine in Node on an Apple M3, one 128-sample buffer at
  48 kHz as a share of its 2.67 ms. The efficiency cores, at background priority, stand in for a slow laptop: about
  3.5 times slower, and noisier than a real audio thread. Median values:

  | Amps switching together | Fast cores, playing | Fast, switching | Slow cores, playing | Slow, switching |
  | ----------------------- | ------------------- | --------------- | ------------------- | --------------- |
  | 1 A1                    | 13%                 | 18%             | 46%                 | 65%             |
  | 2 A1                    | 29%                 | 41%             | 97%                 | 135%            |
  | 1 A2                    | 5%                  | 15%             | 15%                 | 37%             |
  | 2 A2                    | 11%                 | 28%             | 30%                 | 85%             |

  So one amp switches in time on the slow cores, and two together may crackle there. Two A1 amps nearly fill that
  machine without switching. A real phone and a real slow laptop are still to be checked by ear.

- A stereo 2048-sample cab costs 1.8% native and 2.9% web, so its switch is cheap. Cost grows with length: a
  half-second IR costs 22% and 33%, and a 2-second one 95% and 122%. That problem exists today.

### 8.3 All loaded, or load on demand

|                               | Keep all loaded             | Load when chosen                                                        |
| ----------------------------- | --------------------------- | ----------------------------------------------------------------------- |
| Memory, 4 models at 48 kHz    | 7 to 8 MB                   | About 2 MB, or 4 during a switch                                        |
| Delay before a switch, native | 50 ms                       | 7 to 9 ms to load, then 50 ms, if loaded off the audio thread           |
| Delay before a switch, web    | 50 ms                       | 36 to 73 ms to load, then 50 ms                                         |
| Sound during a switch, web    | Continuous                  | **Drops out for 13 to 27 buffers**, as loading runs on the audio thread |
| If the file is missing        | Known when the preset opens | Found out on stage                                                      |

**Conclusion: keep all used channels loaded.** The memory saved is small, and on-demand loading cannot meet the
decided 50 ms switch on the web. Loading still happens when a preset opens, so 16 models would take about 0.8 s
of the web audio thread. R4 deals with that.

## 9. Requirements

**R1. Channels in the engine**

- [ ] The 6 block types hold 4 channels, and each scene stores one letter for each.
- [ ] A knob, trim, model or IR change reaches one channel, and is heard in every scene using it.
- [ ] Other block types behave exactly as before.
- [ ] All rules live in `packages/core`. Front ends use new C calls and stay thin.

**R2. Seamless switching**

- [ ] Settled within 50 ms, with no gap and no click, over 10,000 random switches.
- [ ] No allocation, lock or file access on the audio thread.
- [ ] An amp and a cab that change in the same scene change fade at the same time.
- [ ] Switching between channels whose models have different sample rates does not shift timing against a
      parallel path.

**R3. Protection on slow devices**

- [ ] If two models at once would not fit in the time available, the block uses a short fade out and in
      instead of dropping audio **[proposed]**.
- [ ] Idle channels use no CPU.

**R4. Loading**

- [ ] Loading a model into any channel does not interrupt what is playing, on any front end.
- [ ] A preset is playable once its current scene's channels are loaded. The rest follow, and choosing one
      that is still loading keeps the old sound until it is ready.
- [ ] A missing model affects its channel only, and the block names it.

**R5. Editing and screen** follow sections 6.2 and 6.3.

**R6. Saved state**

- [ ] Presets, browser storage, the shared desktop store and DAW projects hold all channels.
- [ ] The rig document moves to version 3. Versions 1 and 2 still open; older builds refuse version 3 instead
      of loading it wrongly.
- [ ] A model used by several channels or blocks is embedded once in a DAW project.

**R7. Existing presets** follow section 7. Factory presets are rebuilt to use channels.

**Later:** MIDI channel actions, channels as plugin parameters, and channels on effects.

## 10. Technical notes and risks

- The engine already keeps several ready versions of a reverb or delay, called lanes, and lets each scene pick
  one (`PrepareLane`, `TakeScene`). A channel can be a lane. Two things differ: values must live in the
  channel, not in `SceneSettings`, and amps are excluded from crossfading today (`CrossfadesScenes`).
- The tone stack, the convolvers, the cab cuts and the calibration flags sit on the block, not in the lane.
  They have to move, or the two sounds in a crossfade would share them.
- Loading suspends the audio on desktop and plugin, and blocks the audio thread on web. `PrepareLane` already
  shows the safer pattern: build it aside, then publish it.
- In the web load, about 14 to 17 ms is JSON parsing and 19 to 22 ms is the model's settling run. Parsing can
  move to the main thread, and settling can be split over many buffers.
- The web app keeps one `modelId` and one `irId` per block, in about 20 files. Undo, unsaved-change checks,
  the preloader (64 MB budget), import and the Tone3000 target all need the channel added.

**Where this meets other work**

| Work                   | Overlap                                                                                                                                                                                                              | Plan                                            |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Looper, #715           | `engine.cpp` (`AddBlock`, `Process`), `engine.h`, `api.h`, `api.cpp`, `rig_state.cpp` (`LoadState`), `scenes.ts`, `apply.ts`, `graphStore.ts`, `param_schema.json`, and the built WASM files, which cannot be merged | Start every phase from `dev` after it lands     |
| Looper, #716 to #718   | MIDI actions, block details, preset links                                                                                                                                                                            | Agree the order per PR; one engine PR at a time |
| Sound engine, #723     | Will count amp resampler delay in the routing. Channels may differ in it                                                                                                                                             | Always use the longest of the block's channels  |
| NAM oversampling, #574 | Multiplies amp CPU, and so the cost of a switch                                                                                                                                                                      | R3 covers it                                    |

| Risk                                                        | Response                                                                                                                                  |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| A switch drops out on slow devices or with several amps     | R3, WASM SIMD in phase 1, and a test on a phone and a slow laptop before release                                                          |
| Editing a channel changes a scene the player is not hearing | The "Scenes 1, 3, 4" text beside the channel, and undo                                                                                    |
| Long IRs use too much CPU, and a switch doubles it          | R3 for the switch. The convolver itself needs a separate fix                                                                              |
| Holding the scene release makes `dev` hard to release from  | Short phases. Urgent fixes would need a branch from `main`                                                                                |
| Two versions of the conversion rules, in TypeScript and C++ | One shared set of example presets tested in both                                                                                          |
| A DAW project from a `dev` build cannot split in two        | If it needs more than 4 settings and the grid is full, keep the first 4 and say which scenes changed. Only `dev` builds can have made one |

## 11. Open questions

| #   | Question                                                                       | Recommendation                                               | Who         | Blocks  |
| --- | ------------------------------------------------------------------------------ | ------------------------------------------------------------ | ----------- | ------- |
| Q1  | Should the move from the old 64 scenes join presets that differ only in model? | **Decided: yes.** Footswitches keep their meaning            | Maintainer  | Phase 7 |
| Q2  | Is dropping unheard knob values of bypassed scenes acceptable (7.1, rule 5)?   | **Decided: yes.** Levels, which are heard, are kept          | Maintainer  | Phase 7 |
| Q3  | Should a slow device get a short dip instead of a dropout (R3)?                | Yes, chosen automatically                                    | Maintainer  | Phase 2 |
| Q4  | Can the web build require WASM SIMD?                                           | Yes. The app's own bundle already needs Safari 16.4 or later | Engineering | Phase 1 |
| Q5  | Does a 40 ms warm-up sound right on high-gain captures?                        | Listen in phase 2, before the C calls are fixed              | Maintainer  | Phase 2 |

## 12. Phases

One PR each, in this order. Nothing is visible to users until phase 6. No deadline has been set.

| Phase                            | Contents                                                                                           | Done when                                                 | Depends on      |
| -------------------------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | --------------- |
| 1. Web engine speed (#726)       | WASM SIMD build, and CPU measured in a real browser and on a slow device                           | Existing tests pass; the numbers in section 8 are updated | #715, Q4        |
| 2. Model channels in core (#727) | R1 to R3 for the 5 model blocks, with C calls and tests. Shared resamplers and shared model copies | Switch, click, timing and real-time tests pass            | Phase 1, Q3, Q5 |
| 3. Cab channels in core (#728)   | The same for `cab`                                                                                 | Amp and cab fade together                                 | Phase 2         |
| 4. Saved state in core (#729)    | R6: document version 3, reading versions 1 and 2                                                   | Old documents render the same                             | Phase 3         |
| 5. Loading and app state (#730)  | R4, the web store, preset files, undo, and the desktop and plugin bridges. No new controls         | A 4-channel preset saves, loads and switches on all three | Phase 4         |
| 6. Screen (#731)                 | R5: selector, scene list, channel actions, card letter                                             | Works by keyboard and on a phone                          | Phase 5         |
| 7. Existing presets (#732)       | R7: conversion, the old 64-scene move, the report, and factory presets                             | Render comparison passes on real backups                  | Phase 6, Q1, Q2 |
| 8. Release (#733)                | Docs, tour, screenshots, release note, then scenes and channels go to `main` together              | Launch checklist complete                                 | Phase 7         |

If phase 5 grows too large, split loading from app state.

**Launch checklist:** `presets-and-scenes.md`, the amp and cab docs, the MIDI, camera and plugin docs, a tour
step, manifest screenshots, the web engine rebuild, the drift guards, and a correction to the scene PRD that
points here.
