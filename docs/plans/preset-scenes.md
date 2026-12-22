# PRD: Presets with 8 scenes

Status: built, and released together with channels (#733). Written 2026-12-21, tracked in #709. Prerequisite for
the [Looper block](./looper-block.md).

> **Partly replaced on 2026-12-22 by [Channels A to D](./amp-channels.md) (#725).** Blocks that load a model or
> an IR now hold 4 channels, each with its own model and knobs, and a scene picks one. The places below that
> this changes say so. Everything else stands.

A preset becomes one grid of blocks holding 8 scenes. Scenes share the blocks, cables and models, and
differ in block settings and bypass. This follows the Fractal FM3.

**How to read this.** Choices marked **[decided]** came from the maintainer. Choices marked
**[proposed]** are this document's recommendation, listed in [Open questions](#11-open-questions) where
they matter.

## 1. Words used here **[decided]**

The names swap, so this table matters. Everything below uses the new words.

| New word        | Meaning                                                 | Closest thing today                  |
| --------------- | ------------------------------------------------------- | ------------------------------------ |
| **Preset**      | One grid: blocks, cables and models, plus its 8 scenes  | A preset, but with only one sound    |
| **Scene**       | One of 8 sounds in a preset: settings, bypass and level | A slot                               |
| **Preset list** | 512 numbered positions                                  | The preset bank                      |
| _(removed)_     | -                                                       | The 64 scenes that each held 8 slots |

## 2. Problem

Players switch sounds within a song: clean verse, crunch chorus, boosted solo. Today each of those is a
separate preset, and each switch builds a second engine, loads every model into it and crossfades.

- **Edits do not carry over.** Changing the amp or EQ for a song means repeating the edit in up to 8 presets.
- **Nothing persists across a switch.** Delay and reverb tails are cut after about half a second, and a
  loop could not survive at all.
- **It is unfamiliar.** Players from Fractal and Line 6 units expect one rig with several scenes or
  snapshots.

There is no user research behind this; it is the maintainer's product judgement and a dependency of the
Looper.

## 3. Goals

1. Changing scene is immediate and seamless: no gap, no click, and tails ring out in full.
2. A player can build a whole song in one preset and edit shared parts once.
3. Switching scene never changes blocks, cables or models, so a running block such as the Looper is
   never interrupted.
4. Every existing user keeps every sound they have.
5. It works the same on web, desktop and plugin.

## 4. Non-goals for v1

| Not doing                               | Why                                                                                                               |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Different models or IRs per scene       | **Replaced by [Channels A to D](./amp-channels.md).** Was: one model per block, a second block for a second sound |
| Channels A to D per block               | **Replaced by [Channels A to D](./amp-channels.md)** for blocks that load a model or an IR                        |
| Different cables or positions per scene | That would be a different rig, which is what presets are for.                                                     |
| Setlists in the preset list             | Not chosen for v1. Song set lists already exist in PLAYER and TABS.                                               |
| Tempo per scene                         | Not chosen. BPM stays global.                                                                                     |
| Sending MIDI on a scene change          | Not chosen. It would need MIDI output.                                                                            |
| More or fewer than 8 scenes             | A fixed count keeps footswitch layouts the same in every preset.                                                  |

## 5. User stories

**Live player**

- I want to go from clean to lead with one press and no gap, so that a switch never disturbs the song.
- I want to boost the level of my solo scene, so that it stands out without changing its tone.
- I want each scene's name and colour visible from a distance, so that I know where I am.

**Player building sounds**

- I want to swap the amp model once and have all 8 scenes use it, so that I do not repeat work.
- I want to copy a block's settings to other scenes, so that my rhythm sounds stay consistent.
- I want to compare scenes while editing without losing changes, so that I can balance them.
- I want to add an effect for one scene without altering the others.

**Existing user**

- I want my presets and scenes to sound the same after the update, so that I can still play my next gig.
- I want to know what moved, so that I can fix my footswitches before I need them.

## 6. What belongs to the preset and what belongs to the scene

**Changed by [Channels A to D](./amp-channels.md), section 5:** models, IRs, Slim Size, knobs and trims of amp, model and cab
blocks belong to a channel. A scene stores the channel's letter and the bypass.

| Shared by all 8 scenes           | Stored per scene                                                 |
| -------------------------------- | ---------------------------------------------------------------- |
| Blocks, positions and cables     | Bypass of every block                                            |
| NAM models and IRs               | All continuous knobs, switches and per-block I/O trims           |
| Amp Slim Size, Send/Return links | Reverb algorithm and delay model **[decided]**, Send/Return mute |
| Master level and mute            | Scene output level **[decided]**, silent to +12 dB               |
| Preset name, tags, favourite     | Scene name and colour **[decided]**                              |

**Reverb algorithm and delay model per scene [decided].** Today, changing either one means suspending
the audio (`api.h`, Tier 2): a new reverb type replaces the old one and cuts its tail, and a new delay
model rewrites the block's settings. Scenes need a different mechanism:

- The block prepares every type its 8 scenes use in advance, outside the audio path.
- A scene change moves the input to the new type while the old one rings out.
- Types that no scene uses take no memory. Types that are silent take no CPU.
- Each scene keeps the settings that belong to its own type.

**Shared settings [proposed].** Amp Slim Size resizes the model, and Send/Return links change routing, so
both stay shared. The Synth's discrete settings and other mode switches need checking one by one in
phase 1; the aim is per scene wherever audio can keep running.

**The interface must show which is which.** Shared controls carry an "All scenes" label.

## 7. Behaviour

### 7.1 Changing scene

- All of a scene's settings apply together, in the same audio block.
- Bypass changes use the engine's existing 10 ms crossfade. Knob changes use its existing smoothing.
- Delay and reverb tails keep ringing for their natural length.
- Rapid presses land on the last one requested, as today.
- Next and previous scene wrap around within the preset.

### 7.2 Changing preset

This keeps today's gapless crossfade between rigs, including its limited tail time. A preset opens on
the scene that was active when it was last saved **[proposed]**.

### 7.3 Editing

| Action                                | Effect                                                                                             |
| ------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Turn a knob or bypass a block         | Changes the current scene only                                                                     |
| Change scene with unsaved edits       | Edits are kept; coming back shows them **[decided]**                                               |
| **Save**                              | Stores the whole preset, including all 8 scenes                                                    |
| Leave the preset with unsaved edits   | Asks to cancel, discard or save, following today's setting and rules. Never asks on a scene change |
| **Revert scene** or **Revert preset** | Returns to the last saved version                                                                  |
| Move, rewire                          | Changes all 8 scenes                                                                               |
| Load a model or IR                    | Changes the block's channel, in the scenes that use it ([Channels A to D](./amp-channels.md))      |
| Remove a block                        | Removes it from all 8 scenes, and a message names the other scenes that had it switched on         |
| **Copy block settings to scenes**     | Copies this block's settings, with or without bypass, to chosen scenes                             |
| **Copy, paste or swap scene**         | Works on the whole scene, within one preset                                                        |

### 7.4 Adding a block **[decided: depends on block type]**

| Block type                                       | In the current scene | In the other 7 scenes |
| ------------------------------------------------ | -------------------- | --------------------- |
| Amps, amp and cab captures, cabs                 | On                   | On                    |
| Mixer, Send, Return                              | On                   | On                    |
| Effects, pedals, outboard, space captures, Synth | On                   | Bypassed              |

Because a second amp is also on everywhere, it changes scenes the player is not hearing. After adding an
amp or cab to a preset that already has one, a message offers **Bypass in other scenes**.

### 7.5 Several amps in one preset

**Changed by [Channels A to D](./amp-channels.md):** two amps that never play at once now fit in one block. The layouts below
are still the way to play two together, or to have more than 4.

With one model per block, a clean and a lead amp are two blocks. Two layouts work:

- **In series:** bypass the amp not in use. Its input passes straight through.
- **In parallel into a Mixer:** use the Mixer's per-scene input mutes. Bypassing an amp here would pass
  the unprocessed guitar into the mix.

Bypassed amps are not processed, so unused amps cost memory but almost no CPU.

## 8. Moving existing data **[decided: split, lose nothing]**

Today each of the 64 scenes points at up to 8 presets that may be completely different rigs.

### 8.1 Rules

**Changed by [Channels A to D](./amp-channels.md), section 7:** presets that differ only in model, IR or knobs also match, up to
4 settings for a block. The example below now becomes one preset if the four rigs have the same blocks.

1. For each old scene in order, slots whose presets **match** become scenes of one new preset. Match
   means the same block types in the same cells, the same cables, the same models and IRs, and the same
   values for the shared settings in section 6. Internal block ids are ignored.
2. Slots that do not match become separate presets, placed next to each other.
3. Each scene takes its old preset's name, and keeps its order. If master levels differ, the preset takes the loudest and quieter scenes are turned down by scene output level.
4. A new preset with fewer than 8 sounds fills the rest with copies of its first scene.
5. A preset built from several slots takes the old scene's name. A single one keeps its own name.
6. Old presets that no scene used become presets with 8 identical scenes, placed after the others.
7. If there are more than 512, the rest go to **Unplaced**, as today. Nothing is dropped.

**Example.** An old scene "Heavy" holds Lead, Metal, Metal Boost and Chime, all with different amps. It
becomes four presets. An old scene with four versions of one rig becomes one preset with four sounds.

### 8.2 Things that point at slots and scenes

| Item                              | After the update                                                                      |
| --------------------------------- | ------------------------------------------------------------------------------------- |
| MIDI "Slot 1 to 8", keys 1 to 8   | Scene 1 to 8 of the current preset                                                    |
| MIDI "Scene n", next and previous | The first preset made from old scene n; next and previous preset                      |
| Camera gestures                   | Same as MIDI                                                                          |
| ToneLink (song sections to slots) | Each section points at the exact new preset and scene, so songs sound the same        |
| MIDI mappings to knobs            | Kept where the block still exists under the same id; the report lists any that do not |
| Exported presets and backup files | Old files still import, through the same rules                                        |

**Footswitch positions change where an old scene is split.** This is the main cost of the decision. A
switch that used to jump between four rigs would now need preset changes, not scene changes.

### 8.3 Safety

- [ ] A full copy of the old data is kept, and can be exported or restored from Settings.
- [ ] The update is safe to interrupt and to run twice.
- [ ] A report shows what each old scene became and which footswitch and song links changed.
- [ ] An older desktop app or plugin sharing the same store must not overwrite the new data.

## 9. Requirements

### 9.1 Must have (P0)

**R1. Scenes in the engine**

- [ ] The engine holds all 8 scenes and recalls one by number, in one call that is safe while audio runs.
- [ ] A recall never adds, removes or resets a block, or reloads a model or IR.
- [ ] All front ends use this call; none applies scene settings knob by knob.
- [ ] A scene can use a different reverb algorithm or delay model from the scene before it. The change has
      no gap or click, and the old type's tail rings out.
- [ ] Choosing a new type while editing prepares it without interrupting the sound.
- [ ] MIDI and host automation of a knob the current type does not have do nothing.

**R2. Scene bar**

- [ ] 8 buttons show number, name and colour, with the active scene marked by more than colour.
- [ ] Preset name and number are visible beside them, with next and previous.
- [ ] Scenes can be renamed, recoloured, copied, pasted and swapped from the bar.

**R3. Editing**

- [ ] Follows sections 7.3 and 7.4, with "All scenes" labels on shared controls.
- [ ] Cabs gain a bypass control, which they do not have today.

**R4. Scene output level**

- [ ] Applies after the rig, before master level, and changes without a click.

**R5. Preset list**

- [ ] One list of 512 numbered presets with search, tags, favourites, reorder, import and export.
- [ ] The old scene manager is removed.

**R6. Control**

- [ ] MIDI can select a scene, a preset, and next or previous of each.
- [ ] Keys 1 to 8 select scenes. Camera gestures and ToneLink work with the new model.
- [ ] MIDI scene changes work in the plugin from the DAW's MIDI, which they do not today (section 10).

**R7. Saved state**

- [ ] Preset files, browser storage, the shared desktop store and DAW projects all hold 8 scenes.
- [ ] Projects and files saved before the update open with their sound unchanged.
- [ ] A DAW project reopens on the scene that was active, with unsaved edits intact.

**R8. Data move** follows section 8.

**R9. Factory content**

- [ ] Starter presets are rebuilt as single rigs with several useful scenes. Splitting the current ones
      would show new users 8 identical scenes.

### 9.2 Nice to have (P1)

- A "mute" bypass mode, so a bypassed parallel amp is silent instead of passing its input.
- Scene number as a host-automatable plugin parameter.
- Per-knob "copy to all scenes".
- A view comparing block states across all 8 scenes.
- MIDI program change selecting presets by number without learning each one.

### 9.3 Later (P2): keep the design open to these

- Different models per scene, channels, setlists, tempo per scene, and MIDI output.
- A link from a preset to a saved loop. This arrives with the Looper.

## 10. Quality targets, technical notes and risks

The numbers are proposed starting points, to be confirmed in phase 1.

| Area                    | Target                                                                             | Checked by                       |
| ----------------------- | ---------------------------------------------------------------------------------- | -------------------------------- |
| Scene change time       | Starts within one audio block of the request reaching the engine; settled in 50 ms | Core test                        |
| Continuity              | No dropout or click over 10,000 random changes on a full 40-cell grid              | Core test, plus listening        |
| Real-time safety        | No allocation, lock or file access during a scene change                           | RealtimeSanitizer, realtime test |
| Tails                   | Same decay as when no scene change occurs, if the block's settings are unchanged   | Core test                        |
| Recall accuracy         | Leaving and returning to a scene restores every value exactly                      | Core and web tests               |
| Data move: sound        | Each old preset renders the same audio before and after, within -90 dBFS           | Offline render comparison        |
| Data move: completeness | Every old preset is reachable, on real backups and generated worst cases           | Web tests                        |

**What the code tells us**

- The gapless engine swap (`rig_switch.h`) stays, but only for preset changes.
- Most params are already lock-free atomics with smoothing, so a fast recall is realistic for them. Reverb
  and delay types are the exception.
- `ARCHITECTURE.md` already names the core as the intended owner of the preset and scene model. Today it
  is TypeScript only.
- The state document rejects versions newer than it knows (`rig_state.h`). Older builds will therefore
  refuse new presets instead of loading them wrongly.

| Risk or gap                                                                                                     | Response                                                                                                         |
| --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| The data move damages a user's presets                                                                          | Section 8.3, tests on real backups, and a pre-release build for the maintainer's own library                     |
| Split scenes surprise players on stage                                                                          | Release note, and the report shown on first launch                                                               |
| The plugin calls the MIDI handler and discards the slot or scene action it returns (`plugin.cpp`)               | R6 needs the engine to act on scene changes itself. Preset changes need the UI's store, so they need more design |
| Cabs have no bypass control today (`BlockCard.tsx`)                                                             | R3 adds it; without it, two amp and cab chains in series cannot be switched per scene                            |
| Loading several NAM models per preset uses more memory                                                          | Measure in phase 1 on the web and on phones; warn rather than block                                              |
| Per-scene reverb and delay types need several prepared instances in one block, where the engine holds one today | The largest engine item in phase 1. Prototype it first, on web as well as native                                 |
| Host automation and a scene change can set the same knob                                                        | The latest change wins. Document it                                                                              |
| Scene output level also changes a playing loop, because the loop is inside the rig                              | See Q3                                                                                                           |

## 11. Open questions

| #   | Question                                                                                 | Recommendation                                                                                                                                                                                                                                                                                                                                    | Who         | Blocks      |
| --- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | ----------- |
| Q1  | How many reverb and delay types can one preset prepare before web memory or CPU suffers? | **Answered by the prototype (#711): no limit needed.** One block with all 5 reverb types adds 4.2 MB, all 3 delay types 2.6 MB. In WASM, all 5 reverbs ringing use 4.5% of real time and all 3 delays 0.5% (Mac, Node). A full 40-block grid without amps adds 28 MB, and each NAM amp model about 2 MB. Still to check on a slow phone or laptop | Engineering | Phase 1 end |
| Q2  | Should a preset open on its last saved scene, or always on scene 1?                      | Last saved, as the player chose it                                                                                                                                                                                                                                                                                                                | Maintainer  | Phase 2     |
| Q3  | Should a solo boost through scene level also raise a playing loop?                       | Accept in v1; advise boosting with a block after the Looper's branch. Revisit in the Looper's phase 2                                                                                                                                                                                                                                             | Maintainer  | No          |
| Q4  | How long should the copy of the old data be kept?                                        | Until the user deletes it; preset data is small, and models are not duplicated                                                                                                                                                                                                                                                                    | Maintainer  | Phase 3     |
| Q5  | How does the plugin change preset from DAW MIDI when its window is closed?               | Scenes only in v1 if this proves costly                                                                                                                                                                                                                                                                                                           | Engineering | Phase 2     |

## 12. Phasing

No deadline has been set.

| Phase               | Contents                                                                  | Depends on    |
| ------------------- | ------------------------------------------------------------------------- | ------------- |
| 1. Engine           | R1, R4, the state format in R7, and measurements                          | -             |
| 2. App              | R2, R3, R5 and R6, behind a flag                                          | Phase 1, Q2   |
| 3. Data and content | R8 and R9, tested on real backups                                         | Phase 2, Q4   |
| 4. Release          | Turn it on for everyone, with docs, tours, screenshots and a release note | Phases 1 to 3 |

Phases 2 and 3 must reach users together: the new screens cannot read the old data.

The Looper's engine work can start alongside phase 1. Its scene-change guarantees need phase 1, and its
hands-free phase needs phase 2.

**Launch checklist:** `presets-and-scenes.md`, the MIDI, camera, player, shortcuts and plugin docs, guided
tours, landing screenshots, the scene-switch video, web engine rebuild, and drift guards.
