# PRD: FM Synth block

Status: proposal, 2027-01-01. Nothing here is built. Code references were read on v0.28.0.

A grid block that is a complete six-operator FM synthesizer: 16 voices, the 32 classic algorithms, DX7
patch import, and the player's own guitar as a modulation source. It joins the Synth and P-Synth in the
palette's Synthesizers group.

**How to read this.** Choices marked **[decided]** came from the maintainer. Choices marked
**[proposed]** are this document's recommendation; the ones that matter most are listed in
[Open questions](#11-open-questions).

## 1. Problem

OpenAxe's two synths are both subtractive: bright waves through a low-pass filter. They cannot make the
sounds FM is known for, such as electric pianos, bells, mallets, glassy pads and hard plucked basses.
P-Synth's Poly Mod gets near a bell but has two oscillators and one modulation path.

Players who want those sounds need a second plugin, which the web and standalone apps cannot host.
There is no user research behind this; it is the maintainer's product judgement.

## 2. Goals

1. Cover the classic FM range in one block, played from MIDI or from a guitar or bass.
2. Load existing DX7 patches and have them sound recognisably right.
3. Let someone who knows nothing about FM get a good sound in under a minute, and let someone who does
   reach every operator setting.
4. Offer something an ordinary FM synth does not: the guitar's own signal shaping the tone.
5. Behave the same on web, desktop and plugin.

## 3. Decisions

| #   | Topic           | Decision **[decided]**                                                                                      |
| --- | --------------- | ----------------------------------------------------------------------------------------------------------- |
| D1  | Engine          | Six operators, 32 DX7 algorithms, one feedback loop                                                         |
| D2  | DX7 files       | Import `.syx` single voices and 32-voice banks. No export                                                   |
| D3  | 32-param limit  | About 30 automatable params (levels and macros). Everything else is editable and saved                      |
| D4  | Sound           | A Character knob, from clean at 0 to DX7-like grit                                                          |
| D5  | Guitar input    | Plays notes through the pitch tracker, and can modulate the operators as audio                              |
| D6  | Beyond the DX7  | Filter per voice, operator waveforms, stereo spread and unison, tempo-synced LFO                            |
| D7  | Editor          | Two tabs: **Play** and **Edit**                                                                             |
| D8  | Polyphony       | 16 voices                                                                                                   |
| D9  | Scenes          | Each of the 8 scenes keeps a whole patch                                                                    |
| D10 | Factory patches | About 24, all original, about 6 of them for guitar or bass                                                  |
| D11 | Delivery        | One pull request into `dev`, tracked by a GitHub epic with one issue per stage ([section 10](#10-delivery)) |

**Naming [proposed].** Palette and dialog name **FM Synth**, wire kind `fm-synth`. "DX7" and "Yamaha"
appear only descriptively ("imports DX7 patches"), never in the block's name, icon or panel design.

## 4. Non-goals for v1

| Not doing                              | Why                                                                                       |
| -------------------------------------- | ----------------------------------------------------------------------------------------- |
| `.syx` export                          | Our extras have no DX7 equivalent, so an exported patch could sound different             |
| Receiving SysEx live over a MIDI cable | Needs a separate browser permission. Files cover the need                                 |
| DX7II, TX81Z and other FM file formats | Different parameter sets; each needs its own mapping                                      |
| Free operator routing                  | Not chosen. The 32 algorithms cover the classic sounds and every imported patch           |
| FM applied to the guitar's own sound   | Not chosen. It would be a separate effect mode                                            |
| Chords from a normal guitar signal     | The tracker follows one note at a time. Tracked separately in pauloedspinho20/OpenAxe#659 |
| MPE, custom tunings                    | Neither existing synth has them; better added to all three together                       |
| Bundling Yamaha's ROM patches          | Copyright. Users can import files they already have                                       |

## 5. Who uses it

- **Keyboard player with OpenAxe:** loads a DX7 bank they already own, picks a voice, plays chords.
- **Guitarist:** picks a guitar patch, sets Blend, and has bells or an electric piano doubling their
  lead line, with pick attack affecting the brightness.
- **Bassist:** layers a hard FM bass under the dry signal.
- **Sound designer:** opens Edit and builds a patch operator by operator.
- **Live player:** switches from electric piano to pad by changing scene.

## 6. Requirements

### 6.1 Sound engine

**R1. Operators and algorithms**

- [ ] Six operators per voice and all 32 DX7 algorithms, each with the feedback loop on its original
      operator.
- [ ] Each operator can be switched on or off, and tuned by ratio (coarse 0.5, then 1 to 31; fine up to
      +99%) or to a fixed frequency, with detune of -7 to +7.
- [ ] Each operator has one of eight waveforms. Sine is the default and is what imported patches use.
- [ ] Oscillator key sync restarts every operator's phase on each note, and can be turned off.

**R2. Envelopes and scaling**

- [ ] Each operator has a four-rate, four-level envelope, plus velocity sensitivity, amplitude
      modulation sensitivity, rate scaling, and keyboard level scaling with a break point, two depths
      and two curves.
- [ ] One pitch envelope (four rates, four levels) per voice.
- [ ] Values use the DX7's 0 to 99 scales and curves, so imported numbers mean what they meant.

**R3. LFO**

- [ ] One LFO for all voices: triangle, saw up, saw down, square, sine, and sample and hold.
- [ ] Rate, delay, key sync, pitch depth, amplitude depth and pitch sensitivity.
- [ ] Rate can be a note value instead. It follows the app's BPM on web and desktop, and the DAW's tempo
      in the plugin, including while the plugin window is closed.

**R4. Filter, stereo and unison**

- [ ] Each voice has a 24 dB low-pass filter with its own envelope (ADSR), a bipolar envelope amount and
      key tracking. Off by default, off for imported patches, and costing no CPU while off.
- [ ] Spread places voices across left and right. At 0 the output is mono.
- [ ] Unison stacks four voices per note, separated by Detune, leaving four-note polyphony.

**R5. Character**

- [ ] At 0: high-precision sine and no added noise.
- [ ] Turning it up progressively adds coarser sine lookup and 12-bit-style output steps.
- [ ] Imported patches set it to a fixed vintage value. Everything else defaults to a low setting.

### 6.2 Playing it

**R6. Notes**

- [ ] **Play From**: MIDI, input pitch, or both, with the same channel, instrument, pitch mode and
      sensitivity settings as P-Synth, using the same pitch tracker.
- [ ] Velocity, pitch bend, mod wheel, breath, aftertouch, expression (CC 11) and sustain (CC 64)
      behave as they do on P-Synth. The mod wheel drives LFO depth.
- [ ] A seventeenth note takes the oldest releasing voice, or else the oldest held one, without a click.

**R7. Guitar as modulator**

- [ ] **Input Mod** sends the raw guitar signal into the operators' phase. At 0 it has no effect and no
      cost.
- [ ] It affects sounding notes only. With no note held, the synth stays silent.
- [ ] It works with every Play From setting, including MIDI: hold a chord on a keyboard and shape it with
      the guitar.
- [ ] It adds no latency beyond the block's reported latency. The signal is band-limited first to keep
      aliasing down.

### 6.3 Patches

**R8. DX7 import**

- [ ] **Import** accepts a `.syx` file by picker or by dropping it on the console: single voice
      (163 bytes) or 32-voice bank (4,104 bytes). Files holding several such messages also work.
- [ ] A bank shows its voice names. Choosing one plays it immediately; **Save** stores that voice as a
      block preset, and **Save all** stores the bank under a category named after the file.
- [ ] Out-of-range values are clamped. A bad checksum gives a warning but still loads, because many
      files in circulation have one.
- [ ] Anything else is refused with a message naming the problem, and the current patch stays as it was.
- [ ] Files never leave the device.

**R9. Presets and scenes**

- [ ] A patch saves, loads and travels in rig presets and block presets like any other block.
- [ ] Every scene holds a whole patch. On a scene change that alters the patch, sounding notes fade
      within 30 ms and new notes use the new patch.
- [ ] A patch is always applied as a unit: no note plays a mixture of two patches.
- [ ] Undo restores a whole patch in one step after an import or preset load.

**R10. Factory patches**

| Category          | About | Examples                                                 |
| ----------------- | ----- | -------------------------------------------------------- |
| Keys              | 6     | Tine piano, hard electric piano, clavinet, drawbar organ |
| Bells and mallets | 4     | Tubular bells, marimba, glass, vibraphone                |
| Bass              | 3     | Solid bass, slap-style bass, rubber bass                 |
| Brass and leads   | 3     | FM brass, hollow lead, feedback lead                     |
| Pads              | 2     | Glass pad, slow shimmer                                  |
| From your guitar  | 6     | Bell double, pick-driven keys, sub layer, input-mod pad  |

- [ ] Every patch is made for OpenAxe, not converted from a ROM or third-party bank.
- [ ] Patches are level-matched within 3 dB, and none clips on an eight-note chord.

### 6.4 Editor

The console fits 1280 x 720 without scrolling, like the other two synths, and uses `@openaxe/ui`
controls throughout. The preset bar, **Import** and the tab switch stay visible in both tabs.

**R11. Play tab (opens first)**

- [ ] Note source with the tracking readout, and voices: transpose, glide, velocity, bend, unison,
      spread.
- [ ] The algorithm as a drawing, with each operator's live level shown on it.
- [ ] Macros: Brightness, Feedback, Attack, Decay, Release, Input Mod and Character.
- [ ] LFO, filter and output (Blend, Level, bypass, meters).

**R12. Edit tab**

- [ ] Selecting an operator in the drawing shows all of its settings. Carriers and modulators look
      different, and the difference does not rely on colour alone.
- [ ] The envelope and keyboard scaling are graphs with draggable points, and every value can also be
      typed or changed from the keyboard.
- [ ] An algorithm picker shows all 32 as drawings.
- [ ] Copy and paste an operator, mute it, and solo it while editing. Solo is never saved.
- [ ] The pitch envelope is edited here.
- [ ] On a phone-width screen each section stacks, and all settings remain reachable.

## 7. Parameters

A block can have at most 32 params. That number is fixed by the plugin's host parameter ids
(`kAutomationParamsPerSlot`), and raising it would break automation in existing DAW projects. So
settings are split in two, as on the other synths.

**Params [proposed]: 30, leaving two spare.** They can be automated, MIDI-learned and smoothed.

| Group     | Params                                                                               | Count |
| --------- | ------------------------------------------------------------------------------------ | ----- |
| Operators | `op1_level` to `op6_level`, 0 to 99                                                  | 6     |
| Macros    | `brightness`, `feedback`, `attack`, `decay`, `release`, `input_mod`, `character`     | 7     |
| LFO       | `lfo_rate`, `lfo_pitch`, `lfo_amp`                                                   | 3     |
| Filter    | `cutoff`, `resonance`, `filter_env`, `f_attack`, `f_decay`, `f_sustain`, `f_release` | 7     |
| Voices    | `unison_detune`, `spread`, `glide`, `velocity`, `tracking_sens`                      | 5     |
| Output    | `blend`, `level`                                                                     | 2     |

Brightness, Attack, Decay and Release are offsets around 0: at 0 the patch sounds as written.
Brightness moves the level of modulators only, as defined by the current algorithm.

**Patch fields: about 155.** Saved per scene, not automatable: 22 for each operator (everything in R1
and R2 except level), plus the algorithm, pitch envelope, remaining LFO settings, tempo division, filter
switch and key tracking, transpose, tune, bend range, unison and note source.

## 8. Quality targets

The numbers are **[proposed]** starting points. CPU is to be confirmed in stage 1.

| Area             | Target                                                                                                      | Checked by                         |
| ---------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| Tuning           | Within 1 cent from A0 to C8 at 44.1, 48 and 96 kHz                                                          | Core test                          |
| Algorithms       | All 32 match a reference table of carriers, modulators and feedback                                         | Core test                          |
| DX7 likeness     | Envelope times within 5% and partial levels within 2 dB of Dexed renders, for a set of our own test patches | Offline comparison, plus listening |
| Aliasing         | At Character 0, aliases at least 60 dB below the loudest partial for the factory patches, up to C7          | Core test                          |
| CPU, native      | At most 3% of one core: 16 voices, filter off, MIDI only, 48 kHz, 128 frames, Apple Silicon                 | Benchmark                          |
| CPU, web         | At most 5% in the same case, and at most 9% with filter and pitch tracker on                                | Benchmark, in Chromium             |
| Real-time safety | No allocation or lock while processing, including patch and scene changes                                   | Realtime-safety tests              |
| Import           | Every byte of a voice maps to the right field. Truncated and random files never crash or change the patch   | Unit and fuzz tests                |
| State            | A rig with the block saves and reloads identically, on web, desktop and plugin                              | Core and web tests                 |
| First sound      | A new block makes a pleasant sound from MIDI or guitar with no setting changed                              | Manual                             |

For comparison, P-Synth measures about 2.2% native and 2.8% in WASM with eight voices, MIDI only.

**Release gate:** every row passes, and the maintainer has listened to all factory patches, several
imported patches, and the guitar patches played on a real guitar and bass.

## 9. Technical approach and risks

- **Layers.** `fm_synth.{h,cpp}` is the voice engine and `fm_synth_block.{h,cpp}` the block wrapper, the
  same split as P-Synth. The kind is appended to `BlockKind` and `OpenAxeBlockKind`.
- **Reuse.** The pitch tracker, MIDI queue, event handling, preset store and console components are
  shared. P-Synth's ladder filter lives inside `poly_synth.cpp` and has to move to a shared header, with
  P-Synth's output unchanged.
- **Patch storage.** Synth settings are an array of atomics in every scene of every block, sized for the
  Mono Synth. About 155 fields there would make every block pay for them, so FM patches get their own
  storage, allocated only for this kind.
- **Patch loading.** Settings are sent one field at a time today, so an audio buffer could land in the
  middle of a patch load. R9 needs a new call that sets a whole patch at once, on the C ABI, the worklet,
  and the desktop and plugin bridges.
- **Import.** The parser turns bytes into block settings in TypeScript, next to the block preset code.
  All front ends share that UI, and the core never sees a file.
- **DX7 behaviour.** The implementation is ours. Google's Apache-2.0 `music-synthesizer-for-android`
  engine documents the curves and can be consulted, or its tables reused with a licence notice. Dexed is
  used only as an offline reference and is not copied.

| Risk                                                                                                                                      | Response                                                                                                                                            |
| ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| In the plugin, tempo-synced effects follow the app's BPM, not the DAW's, and that sync runs in the UI, which stops when the window closes | The core computes this LFO's rate from a tempo passed to the graph: the host's in the plugin, the app's elsewhere. Other effects could use it later |
| FM aliases heavily at high notes and high modulation                                                                                      | Run the voices at 2x like the other synths, and measure before choosing. Aliasing that belongs to the vintage sound comes only from Character       |
| 16 voices of six operators, with filters, may be too much for phones and slower browsers                                                  | Skip silent operators and idle voices, process operators in batches, and benchmark WASM in stage 1, before any UI exists                            |
| Input Mod may sound like noise instead of expression                                                                                      | Prototype it in stage 1 with real guitar recordings. If it does not earn its place, bring that result back before building the UI                   |
| About 185 settings could overwhelm people                                                                                                 | The Play tab stands on its own. Edit is never needed to get a good sound                                                                            |
| One pull request will be larger than P-Synth's, which changed 86 files                                                                    | One reviewable commit per stage, each passing tests by itself                                                                                       |

## 10. Delivery

**[decided]** One pull request, `feat/<epic>-fm-synth` into `dev`. Each stage is one GitHub issue and one
or more signed-off commits. The pull request closes all of them.

| Stage            | Contents                                                                                                                 | Done when                                         |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------- |
| 1. Voice engine  | R1 to R5 in the core without a block; Input Mod prototype; native and WASM benchmarks                                    | Engine rows of section 8 pass; CPU is known       |
| 2. Block         | R6, R7 and R9: params, patch fields, whole-patch call, state, scenes, graph tempo, WASM build, desktop and plugin        | The block works through the ABI, hidden in the UI |
| 3. Editor        | R11 and R12, palette entry, icon and colour                                                                              | Every setting is reachable on all front ends      |
| 4. DX7 import    | R8                                                                                                                       | Import rows pass; likeness comparison is recorded |
| 5. Patches, docs | R10, user guide page, guided tour, screenshots, landing page, `docs/synth-guide.md`, `ARCHITECTURE.md`, end-to-end tests | The release gate passes                           |

Stages 1 and 2 come first and in order. Stages 3 and 4 can overlap.

## 11. Open questions

None of these blocks stage 1 except Q1, which stage 1 answers.

| #   | Question                                                           | Recommendation                                                                                         |
| --- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| Q1  | Which operators does Input Mod reach?                              | The carriers, for a direct and predictable result. Compare against the top modulators in the prototype |
| Q2  | Should the eight waveforms copy the TX81Z's set?                   | Yes: a known, useful set derived from sine segments, which keeps aliasing manageable                   |
| Q3  | Should other tempo-synced effects follow the DAW's tempo here too? | No. Build the graph tempo so that they can, and change them separately                                 |
| Q4  | Should the AI Rig Builder be able to choose this block?            | Not in v1                                                                                              |
