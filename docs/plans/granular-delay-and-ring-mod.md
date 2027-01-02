# PRD: Granular Delay and Ring Mod blocks

Status: phases 1 to 3 are implemented. Phase 4 (phones, listening, player test) is open. Written 2027-01-01 against v0.28.0;
the problem and measurements below describe the code before that work. It belongs beside Phase 4 (effects) of
[#723](https://github.com/pauloedspinho20/OpenAxe/issues/723), which already lists one Ring Mod fix as required before the
block is enabled.

**How to read this.** "Measured" means a throwaway program ran the current `ring_mod.cpp` and `granular_delay.cpp` natively
on an Apple M3 at 48 kHz. "From the code" means it was read, not run. Nobody has listened to either block on a guitar for
this document.

## 1. Problem

OpenAxe has no effect that turns a guitar into a texture, and none that makes it metallic or atonal. Both blocks exist in
`packages/core`, with controls, factory presets and icons, but `effects.config.json` compiles them out. The config's comment
says their defects are fixed and that both are in the palette. Neither flag agrees, and the measurements below show why
switching them on as they are would be a mistake.

**The two blocks are in very different shape:**

- **Ring Mod is close.** The modulation is clean. It needs latency reporting, a Drive that holds its level, and more range.
- **Granular Delay needs a new engine.** Time, Pitch and Feedback do not do what their labels say, and its own unit test
  fails. CI does not see that, because the block is not compiled.

There is no user research behind this. The case comes from the gap in the palette and from the AI Rig Builder, whose example
prompt asks for a granular delay it cannot place.

### What was measured

**Granular Delay**

| Finding                                                                               | Measured                                                                                        |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| **Time is wrong.** The grain length is added on top                                   | Time 400 ms arrives at 483 ms with 80 ms grains and 903 ms with 500 ms. Time 10 ms gives 93 ms  |
| **Pitch is out of tune.** With Jitter at 0 the strongest tone snaps to the grain rate | E2 up an octave: 80 cents flat. G3 up an octave: 18 cents sharp. E2 up a fifth: 121 cents sharp |
| **Some notes vanish.** Grains cancel each other at some settings                      | A3 up a fifth with 200 ms grains: -32 dB. Down an octave: silent                                |
| **Repeats do not climb.** Feedback skips the pitch shift                              | Four repeats of one note at +12 all come back at the same pitch                                 |
| **Feedback can run away.** Character multiplies the loop gain by up to 4              | Feedback 30%, Character 100%: still at -14 dBFS 40 s after the note                             |
| **Turning Time clicks**                                                               | Jump of 0.329 between two samples, against 0.010 in the steady tone                             |
| **Level follows grain settings**                                                      | +12 dB at the longest, densest setting with Jitter at 0                                         |
| **Freeze with Jitter at 0 buzzes.** Every grain reads the same spot                   | The held sound repeats exactly every 40 ms (25 Hz)                                              |
| **The web and core defaults disagree** (Density 8 and Jitter 20%, against 25 and 0)   | With the web values, 36% of the output is silence                                               |
| **Its unit test fails**                                                               | `TestPitchZeroIsCleanDelay`, because of the late Time                                           |

Three factory presets are affected directly. Octave Shimmer ("repeats that climb an octave at a time") does not climb and
barely decays. Sunken Octave does not fall, and gets louder after the note stops. Glitch is silent 51% of the time.

**Ring Mod**

| Finding                                                 | Measured                                                                                                                                                   |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Clean modulation is accurate                            | Sidebands within 0.01 dB of ideal, unwanted tones below -92 dB. Nothing to fix                                                                             |
| Aliasing with full Drive only shows on loud, high input | Below 20 kHz: at most -72 dB at half scale. At full scale, -61 dB with a 10 kHz tone and -44 dB with 15 kHz, far above where a guitar has that much energy |
| **Drive is a volume knob for quiet playing**            | +14 dB at full Drive on a quiet signal, +4 dB on a full-scale one. The code says it changes character, not level                                           |
| **Latency is not reported**                             | 37 samples (0.8 ms). The header says 48. The engine compensates neither its own mix nor parallel paths                                                     |
| Its unit test passes                                    |                                                                                                                                                            |

## 2. Goals

1. Every control does what its label says, and a test proves it.
2. A player gets a usable sound from the defaults, and from every factory preset.
3. No setting can run away, click, or jump in level.
4. Pitch-shifted grains are in tune with the rest of the band.
5. Both blocks work as every other block does on web, desktop and plugin: presets, scenes, MIDI, automation, tempo sync.

## 3. Non-goals

- **Modelling a named pedal.** These are our own designs.
- **Granular playback of audio files.** This block only works on what you play.
- **Spectral (FFT) freeze.** A different engine, with a different sound and more CPU.
- **External carrier for Ring Mod,** such as another path of the rig. It needs the key-input routing planned in #723.
- **Reverse grains.** Listed as P2. They need a different lead-time rule, and the basics must be right first.

## 4. User stories

**Ambient and shoegaze guitarist**

- I want repeats that dissolve into a cloud, so that one chord fills the space behind a melody.
- I want each repeat to climb an octave, in tune, so that I get a shimmer without a second block.
- I want to hold the sound with a footswitch and play over it, so that I can accompany myself.

**Experimental player**

- I want scattered, glitchy fragments in time with the song, so that they work in an arrangement.
- I want metallic and robotic tones at a level close to my clean tone, so that switching scenes is safe on stage.
- I want the ring modulation to follow the note I play, so that it stays musical across the neck.

**Plugin user**

- I want to automate grain size, pitch and carrier frequency without clicks.

## 5. Decisions

### D1. Write our own grain engine, and keep DSPark's readers

`dspark::GranularProcessor` cannot be fixed from outside. From the code, it starts every grain a full grain length behind the
newest sample, which is where the extra delay comes from. It also works in blocks, so its output cannot be fed back.

The new engine keeps **one** buffer holding the input plus the feedback, and each grain reads from it directly, starting
`time` behind the write position. That settles four findings together:

- Time is right, because nothing is added to it.
- Feedback takes the grains' output, one sample at a time, so each repeat is shifted again.
- Moving Time only affects new grains. Old ones finish where they were, so nothing clicks.
- Freeze stops writing to one buffer, not two.

It reuses `SincInterpolator` and `StretchedSincReader` from DSPark, which already read grains without aliasing. We do not edit
the vendored code. There is no new dependency or license.

**Limit to design for:** a grain shifted up reads faster than time passes, so it can catch up with the newest sample. It needs
`time >= grain length x (rate - 1)` plus the reader's margin. Below that the grain gets shorter. Time stays exact.

### D2. Line up grains so they do not cancel

Out-of-tune and vanishing notes have one cause: overlapping grains start at unrelated points of the waveform. When a grain
starts, search a few milliseconds around its target for the point that best matches the grain already playing, and start there.
This is the standard approach for time-domain pitch shifting (WSOLA).

- At Jitter 0 the search is fully on. It fades out as Jitter rises, because a scattered cloud is meant to be loose.
- **This is the main technical risk.** It works best on single notes, and chords will be less clean. Prototype it first and
  listen. If chords are not good enough, try the in-tree Signalsmith Stretch, which already runs the Pitch block. Its delay of
  about 40 ms could be taken out of Time.

### D3. Keep the feedback loop under 100% at every setting

The fault is the saturation: it boosts quiet signals by up to 4 and only loud ones are held back. Use a curve whose gain for
quiet signals is exactly 1. The loop can then never exceed the Feedback value, and Character only darkens and compresses. Maximum
Feedback stays at 90%. Endless sound is what Freeze is for.

### D4. Ring Mod keeps its current core

Clean modulation already measures well, so keep the 4x oversampled sine design. Add `LatencySamples()`, read from the
oversampler so that it is right at every sample rate, and connect it as the Filter and Pitch blocks are.

For Drive, apply the same rule as D3 and match loudness. The player hears more grit, not more volume.

### D5. Controls can still change

No release since v0.2.8, the first with this config, offered either block in the palette. So this is the last cheap moment to
change ranges and add controls: after release, presets and DAW automation depend on them. Existing names keep their meaning,
because the factory presets and the AI Rig Builder use them.

## 6. Requirements

### Granular Delay controls

| Param        | Range         | Default | Change                                                                     |
| ------------ | ------------- | ------- | -------------------------------------------------------------------------- |
| `time`       | 10 to 2000 ms | 400     | Exact. Tempo sync added                                                    |
| `grain_size` | 10 to 500 ms  | 80      | Log taper                                                                  |
| `density`    | 1 to 50 Hz    | 25      | Web default fixed. Under one grain at a time, gaps are intended            |
| `pitch`      | -12 to +12 st | 0       | Inside the feedback loop                                                   |
| `jitter`     | 0 to 1        | 0.1     | Redefined: scatter around Time, never later than twice Time                |
| `feedback`   | 0 to 0.9      | 0.3     | Takes the grains' output                                                   |
| `spread`     | 0 to 1        | 0.5     | Grain panning. The cross-feed between repeats stays                        |
| `character`  | 0 to 1        | 0       | Level-safe (D3)                                                            |
| `freeze`     | off / on      | off     | Fades in and out. Grains drift through the held sound, so it does not buzz |
| `mix`        | 0 to 1        | 0.4     | Engine mix, as today                                                       |

Today Jitter reaches up to 2.7 s back, whatever Time is set to. Measured at Time 400 ms and Jitter 20%, the sound is
centred on 820 ms.

### Ring Mod controls

| Param       | Range            | Default | Change                                                        |
| ----------- | ---------------- | ------- | ------------------------------------------------------------- |
| `frequency` | 1 to 4000 Hz     | 400     | Was 20 to 2000. Log taper. Under 20 Hz it works as a tremolo  |
| `drive`     | 0 to 1           | 0.2     | Level-matched (D4)                                            |
| `tone`      | 500 Hz to 20 kHz | 20 kHz  | New. Low-pass on the effect, to take the edge off             |
| `width`     | 0 to 1           | 0.3     | New. Carrier offset between left and right. Today it is fixed |
| `mix`       | 0 to 1           | 0.5     | Engine mix, as today                                          |

Defaults are a first guess, to be tuned by ear in Phase 4.

### P0: must have

**P0.1 Granular Delay sounds right.** At 44.1, 48 and 96 kHz:

- [ ] Time: a click arrives within 2 ms of the setting at every grain size, with Pitch and Jitter at 0.
- [ ] Pitch: single notes from E2 to E4 at -12, +7 and +12 land within 5 cents, with Jitter at 0.
- [ ] No vanishing notes: the level of those notes stays within 3 dB of the same note unshifted, at 80 and 200 ms grains.
- [ ] Repeats climb: at +12 with feedback, repeats 1, 2 and 3 are one, two and three octaves up, until they leave the range.
- [ ] No runaway: at Feedback 90% and every Character and Pitch, each repeat is at least 0.9 dB quieter than the one before, once
      the input stops.
- [ ] Level: the effect stays within 3 dB of the input on noise, for every grain size and density with at least one grain playing.
- [ ] No steps in the output when Time, Grain Size, Density, Pitch or Freeze changes while playing.
- [ ] Freeze holds its level within 1 dB for 60 s, with no repeat at the grain rate.
- [ ] The same result for any block size. Jitter is random but repeatable, so tests and bounces match.

**P0.2 Ring Mod sounds right**

- [ ] Reports its latency, and an impulse test confirms it at 44.1, 48 and 96 kHz.
- [ ] In parallel with a dry path, both arrive on the same sample. This closes the open item in #723.
- [ ] Drive from 0 to 100% changes the level by less than 2 dB on quiet and loud playing.
- [ ] Clean: unwanted tones at or below -90 dB. Full Drive, below 20 kHz: at or below -70 dB for tones up to
      15 kHz at half scale, and -60 dB for tones up to 10 kHz at full scale.
- [ ] Sweeping Frequency, by hand or by automation, makes no clicks.

**P0.3 Safe in real time**

- [ ] No allocation, lock or IO on the audio thread, including when Freeze toggles.
- [ ] Meets the CPU limits in section 7.
- [ ] Bypass lets the Granular Delay ring out. A frozen one is muted and kept, as the current engine test expects.

**P0.4 Works like every other block**

- [ ] `compiled` and `inPalette` are true for both, the WASM is rebuilt, and the stale config comment is corrected.
- [ ] One set of defaults: a test fails if the web and core defaults differ for these two blocks.
- [ ] All params survive save and load, scenes, undo, MIDI learn and plugin automation.
- [ ] Freeze can be assigned to a footswitch. Today it cannot: it is a dropdown, and `midi/params.ts` skips those. Make it a toggle.
- [ ] Tempo sync on the Granular Delay's Time, through `tempoSync.ts`, with the same options as Delay.
- [ ] The AI Rig Builder can place both. Run `bench:rigs` before and after, and the score does not drop.
- [ ] Existing blocks, presets and automation ids do not change.

**P0.5 Presets, docs and media**

- [ ] Every factory preset is re-voiced by ear, matches its description, and is within 3 dB of bypass.
- [ ] An effect page for each, an entry in `effects.ts`, and a screenshot in `mediaManifest.json`.
- [ ] Control descriptions say what the control does to the sound. Ring Mod's Frequency today reads "Centre frequency. Sets
      where the effect is focused", which is wrong.

### P1: soon after

- **Track mode for Ring Mod.** The carrier follows the note you play at a set ratio, so the metallic tone stays in key. The core
  already has a `PitchTracker` for the synths. Single notes only, and it holds the last note when unsure.
- **Carrier movement for Ring Mod:** an LFO on Frequency, with tempo sync.
- **Grain display** in the Granular Delay's details dialog: the buffer, with each grain shown as it plays.
- **Pitch randomness per grain,** in octaves and fifths, for the Granular Delay.

### P2: later, keep possible

- Reverse grains.
- Triangle and square carriers for Ring Mod.
- Another path as the carrier, once #723 has the routing.
- Density locked to the tempo, for rhythmic stutter.

## 7. CPU

Measured natively: M3, stereo, 128-frame blocks, `-O2`, best of 7 runs, current code.

| Block                                                 | Share of real time |
| ----------------------------------------------------- | ------------------ |
| Ring Mod                                              | 0.28%              |
| Granular Delay, core defaults                         | 0.29%              |
| Granular Delay, Octave Shimmer preset                 | 0.63%              |
| Granular Delay, longest and densest                   | 1.84%              |
| **Granular Delay, longest and densest, up an octave** | **3.28%**          |

The worst case costs 11 times the default, because about 25 grains play at once, each with a longer filter. D2 adds a search each
time a grain starts, which makes a spike in one block rather than a steady load, so **measure the slowest block, not only the
average**.

**WASM and phones are not measured.** Limits for release:

- Native: Ring Mod at most 0.4%, Granular Delay at most 0.6% at defaults and 3.3% at worst.
- On a mid-range phone, a rig with an amp, a cab and the Granular Delay at its worst setting has no dropouts. If it fails, cap how
  many grains play at once and keep the level constant.

## 8. What to build

Follow [Add an effect block](../../apps/landing/src/content/docs/dev/adding-an-effect.mdx). Most of it exists. The differences:

| Area     | Work                                                                                                                                   |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Granular | Rewrite `granular_delay.cpp` around one buffer (D1). Put the grain engine in `src/dsp/internal/` so it can be tested alone             |
| Ring Mod | `LatencySamples()`, Drive, `tone` and `width` in `ring_mod.cpp`                                                                        |
| Engine   | Ring Mod in `ConfigureDryDelay()` and in the latency sum. Check the 8 s tail limit for the Granular Delay against the new buffer       |
| Schema   | `param_schema.json`, then the generator. Time, Grain Size, Density, Pitch and Freeze are unsmoothed there: the engine must handle them |
| Web      | Defaults and descriptions in `paramSchema.ts`, tempo sync target, presets. Remove the commented-out palette entry in `blockOptions.ts` |
| Tests    | Tighten both unit tests to section 6. Golden entries for both: there are none today. Update `stability-regression.spec.ts`             |
| WASM     | Rebuild and commit. Merge alone: any two DSP PRs conflict on that binary                                                               |

**Tests that hid these defects.** The Granular pitch test uses one note and allows 8% (133 cents). The Ring Mod drive test only
uses a signal at three times full scale, where the level change is smallest. New tests need several notes, and quiet and loud
levels.

## 9. Success

OpenAxe has no accounts or backend, so there is no usage figure to track. Judge it by:

| When           | Measure                                                                                       |
| -------------- | --------------------------------------------------------------------------------------------- |
| Before release | Every P0 test passes on web, desktop and plugin, including `pluginval`                        |
| Before release | At least 3 players each make one sound they would keep from each block, in 5 minutes, unaided |
| Before release | The same players hear Octave Shimmer over a held chord and do not call it out of tune         |
| 30 days after  | No open bug about runaway feedback, clicks, level jumps or broken presets from these blocks   |

## 10. Phases

| Phase | Work                                                                            | Done when                                          |
| ----- | ------------------------------------------------------------------------------- | -------------------------------------------------- |
| 1     | **Ring Mod**, complete: DSP, controls, presets, docs, released                  | P0.2 passes, with its part of P0.3 to P0.5         |
| 2     | **Grain engine prototype**, outside the app: D1 and D2, judged by ear on chords | The pitch and level tests pass, and Q1 is answered |
| 3     | **Granular Delay**, complete: engine, controls, presets, docs                   | P0.1 passes, with its part of P0.3 to P0.5         |
| 4     | Phone CPU check, defaults tuned by ear, player test, release                    | Sections 7 and 9 hold                              |
| 5     | P1: Track mode, carrier movement, grain display                                 | One PR each                                        |

Ring Mod goes first because it is nearly ready and does not wait on the granular risk. Each block is its own PR. There is no fixed
deadline.

## 11. Risks

| Risk                                                       | What we do                                                             |
| ---------------------------------------------------------- | ---------------------------------------------------------------------- |
| Lining up grains does not work well enough on chords       | Phase 2 finds out before the block is built. D2 names the fallback     |
| Too heavy on phones at the worst setting                   | Limit the number of grains, measured in Phase 4                        |
| Shimmer builds up harsh highs as repeats climb             | The low-pass in the loop always runs. Tune its minimum by ear          |
| Ring Mod is seen as unmusical                              | Presets lead with low Mix and low Frequency. Track mode is first in P1 |
| A frozen pad is saved on in a preset and surprises someone | See Q2                                                                 |

## 12. Open questions

Only Q1 blocks anything, and only Phase 3.

- **Q1 (engineering, by ear). Is D2 good enough on chords?** Measured: yes. On the chords tried, every note stays within about 3 dB.
  Without D2, some drop by 60 dB. Still to be confirmed by ear.
- **Q2 (product). Should Freeze be saved with a preset?** A new session has nothing in the buffer to hold, so a preset saved
  frozen opens silent. Recommended: always load with Freeze off, but let scenes switch it. Built
  instead: it is saved, and a block that starts frozen holds the first sound it gets.
- **Q3 (product). Should Track mode be in the first Ring Mod release?** Recommended: no. It is the best idea here, but it depends on
  how well tracking works on guitar, and the block is useful without it.
