# Plan: Mixer and EQ - phase flip, fixes and improvements

Status: agreed, tracked in #644. PR 1 (phase flip, M3), PR 2 (EQ fixes E1-E4, E6, E8, and the cab's cuts), PR 3 (mixer pan and amp input, M1, M2) PR 4 (channel strips and output level, M4, M5) and PR 5 (EQ curve, E5, E7) are implemented; the rest is not. Written 2026-12-15 against `HEAD`
(`31ac0ad3`) of `feat/618-reverb-fdn-dattorro`.

Supersedes the EQ and mixer rows of [graphic-eq-and-rta.md](./graphic-eq-and-rta.md)
§6; graphic mode and the analyser from that plan have already shipped.

**Evidence labels.** _Measured_: reproduced with a native Release build of core at
48 kHz, 128-frame blocks. _Read_: found in the source, not run. The web app,
desktop app and plugin were not run for this audit.

## 1. Order of work

| PR  | Contents                                                         | Size | Depends on |
| --- | ---------------------------------------------------------------- | ---- | ---------- |
| 1   | **Mixer phase flip** per input (requested), mixer CPU fix        | S    | -          |
| 2   | EQ click, burst and NaN fixes                                    | S    | -          |
| 3   | Mixer stereo fixes: pan drops a channel, amp hears only the left | M    | -          |
| 4   | Mixer channel strip UI: mute, solo, meters, labels               | M    | 1          |
| 5   | EQ curve for both modes, draggable bands                         | M    | 2          |
| 6   | EQ output level, band types, cut slopes                          | M    | -          |
| 7   | Mixer per-input delay and auto-align                             | L    | 1, 4       |

PRs 1-3 all touch `packages/core`, and PRs 1 and 3 touch `engine.cpp`, which has
uncommitted reverb work in it. Start them from `dev` after #618 lands. Any core
change needs the WASM rebuild (`bash scripts/build-core-wasm.sh`) to reach the web
app; run 1 and 2 close together and rebuild once.

## 2. Bugs

### Mixer

| #   | Severity | Finding                                                                                                                                                                                                                                                                               | Evidence |
| --- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| M1  | High     | **Panning a stereo source throws away one side.** Hard left silences the right channel instead of moving it. A ping-pong delay or stereo reverb panned left loses half its content. The code comment says it matches Web Audio's StereoPanner, which folds the far side in.           | Measured |
| M2  | High     | **An amp after a mixer hears only the left channel.** `RunDsp` feeds `input_l[0]` to the mono model. Anything panned right before an amp vanishes: a 440 Hz source panned hard right came out at -159 dBFS. Any stereo effect before an amp is affected too.                          | Measured |
| M3  | Medium   | **Settled non-unity inputs never reach a cheap path.** Every sample recomputes two `exp` and a `sin`/`cos` per input, forever. Four inputs at 80% cost 4.7x the unity case (0.159% vs 0.034% of real time on this Mac). Small in absolute terms natively; WASM cost was not measured. | Measured |
| M4  | Medium   | **The details dialog ignores the wiring.** The inspector labels knobs by source block and disables empty inputs (#428). `EffectDetailsDialog` calls the generic `getParamSchema`, so it shows `Input 1 Level` with every knob enabled.                                                | Read     |
| M5  | Low      | The web `MixerBlock` class is dead code with tests; only `MIXER_INPUT_COUNT` is used. The mixer is also excluded from the core/web drift test, so a missing web param would go unnoticed.                                                                                             | Read     |

Not a bug, but worth a control: four identical inputs at unity sum to +12 dB, and
the mixer has no output level knob of its own.

### EQ

| #   | Severity | Finding                                                                                                                                                                                                                                                                                                      | Evidence |
| --- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- |
| E1  | High     | **Low Cut and High Cut replay old audio.** At its default a cut is skipped with its filter memory frozen. Moving the knob off the default releases it: after more than 9 s of silence, re-enabling gave a burst at **-13.9 dBFS** (low cut) and -22.6 dBFS (high cut). Through a high-gain amp that is loud. | Measured |
| E2  | High     | **Cuts click when moved.** Cutoffs jump with no smoothing, and the filter hard-switches in and out at the end stop. Waveform discontinuity was about 1800x the steady signal at the on/off point, 60x for a 210 to 400 Hz step. Band gain and frequency moves are clean (1x).                                | Measured |
| E3  | Medium   | **Switching Parametric/Graphic clicks** (about 1000x, with one +12 dB band). The two paths are hard-swapped.                                                                                                                                                                                                 | Measured |
| E4  | Medium   | **One bad sample kills Graphic mode.** A single NaN leaves the block outputting NaN indefinitely. Parametric mode recovers because DSPark scrubs its input.                                                                                                                                                  | Measured |
| E5  | Medium   | **The drawn curve is incomplete.** It ignores Low/High Cut and assumes 48 kHz. Parametric mode, the default, has no curve at all.                                                                                                                                                                            | Read     |
| E6  | Low      | **EQ Mode is lost when core loads a web-format document.** The web stores `mode: "graphic"`; `rig_state.cpp` skips string params, so it would load as Parametric. Documents that core wrote itself store numbers and are fine.                                                                               | Read     |
| E7  | Low      | The graphic faders in the details dialog have no MIDI-learn menu, while the same faders in the inspector do.                                                                                                                                                                                                 | Read     |
| E8  | Low      | The automation-slot check counts 25 EQ params, but the engine appends Mix as a 26th. Stale comments still say 14 params.                                                                                                                                                                                     | Read     |

The cab block copied the E1/E2 pattern (`ApplyCabCuts`) and had the same burst and
clicks (confirmed by test). Both now share `internal/smoothed_cut.h`.

Found while fixing E1 and fixed separately: **block bypass froze audio the same way**,
and clicked. It affected nearly every effect, the cab and the amps. Bypass now
crossfades over 10 ms, then runs the block on silence until it is empty
(`BeginFadeBypass` in `engine.cpp`, `bypass_test.cpp`).

Checked and fine: graphic band accuracy at 44.1-192 kHz (within 0.03 dB), cut
accuracy at 30 Hz, and a flat EQ being transparent.

## 3. PR 1 - Mixer phase flip

One **Ø** button per mixer input that inverts the signal's polarity. Use it when two
paths blended together sound thin: flip one and keep whichever setting has more low end.

**Core**

1. Append `in0_invert` ... `in3_invert` (0-1, default 0) to the mixer in
   `param_schema.json`, at indices **8-11**. Appending keeps every existing level/pan
   index, preset and host automation slot valid. Run `gen-param-schema.mjs`.
2. In the mixer loop in `AudioEngine::Process`, treat values at or above 0.5 as
   inverted and ramp the polarity gain between +1 and -1 over about 10 ms. The ramp
   passes through zero, so flipping while playing does not click.
3. Include polarity in the fast path's "settled at unity" test. Otherwise an inverted
   input at default level and pan would be skipped and the button would do nothing.
4. Fix M3 here, since it is the same loop: once level, pan and polarity have settled,
   compute the two gains once per block.

**Front ends**

5. Add a `toggle` control type to `paramSchema.ts`, stored as the **number** 0/1.
   A boolean or string would be skipped by the core loader (see E6).
6. Handle `toggle` where code assumes "not a select means knob": `EffectParamsPanel`,
   `EffectDetailsDialog`, `blockPresetParams.ts`, `midi/params.ts`.
7. Render it with `HardwareButton` from `@openaxe/ui`, beside that input's level and
   pan; disabled when nothing is connected. Accessible name: "Invert phase, <source>".
   Allow MIDI learn, so a footswitch can flip it.

No new ABI function is needed: desktop, plugin and worklet resolve params by symbol.

**Done when**

- The same signal in two inputs, one inverted, nulls below -120 dBFS once settled.
- With the button off, output is bit-identical to today at unity.
- Flipping mid-note shows no discontinuity above the steady-signal baseline.
- Old presets load un-inverted, do not show as unsaved, and new ones round-trip.
- `engine_test.cpp`'s expected mixer param count goes from 8 to 12.

**Limit:** this is a polarity flip, not a time shift. If two paths are a few
milliseconds apart, flipping moves the comb filtering rather than removing it. That is
what PR 7 is for.

## 4. PR 2 - EQ click, burst and NaN fixes

1. Build one `SmoothedCut` helper (low or high cut, stereo) for both the EQ and the cab.
   It smooths cutoff on a log scale, crossfades in and out over about 10 ms at the end
   stop, and clears its memory when fully out. Fixes E1 and E2.
2. Crossfade the parametric and graphic paths over about 20 ms on a mode change, then
   stop and clear the one that is out. Fixes E3.
3. Replace non-finite input with 0 ahead of both modes. Fixes E4.
4. Let the core loader accept EQ mode strings, mirroring the delay model's handling (E6).
5. Make the generator count engine-appended params and correct the stale comments (E8).

**Done when:** re-enabling either cut after silence outputs silence; every move in the
E2/E3 table is within 3x of the steady baseline; the EQ recovers from a NaN in the next
block; default EQ and cab output is still bit-identical.

## 5. PR 3 - Mixer stereo fixes

1. **Pan (M1).** Fold the far channel into the near one as the knob moves, scaled so a
   source with identical left and right sounds exactly as it does now. Centre stays
   bit-identical. Only truly stereo sources panned off-centre change.
2. **Amp input (M2).** Feed the model `0.5 * (L + R)`. Identical channels give the same
   samples as today. Apply the same rule to the dry path of an amp with no model loaded.

**Host-input check (done).** Every front end can deliver a guitar on the left channel
only: all three offer a Stereo input mode and the plugin defaults to it. Averaging would
then halve the drive of an amp fed directly, and equally of one behind a gate, EQ or
chorus. So step 2 applies only when something in the amp's path made the signal stereo: a
mixer input panned off centre, a ping-pong or granular delay, a reverb, or a Return on a
hardware pair. Everywhere else the amp keeps reading the left channel, bit-identical to
before. With a left-only guitar in Stereo mode, adding one of those does still lower the
level into the amp, by up to 6 dB; the Ch 1 input mode avoids it.

## 6. Features after the fixes

**Mixer (PRs 4 and 7)**

- Channel strip in the details dialog: source name, fader in dB, pan, Ø, mute, solo and
  a level meter per input, using the same graph-aware labels as the inspector (M4).
- Output level knob. Keep the default sum at unity so existing presets do not change.
  Both done in PR 4. The dialog existed but no button opened it for a Mixer; now one does.
  Meters read after the strip (`openaxe_get_mixer_input_meter`), mute wins over solo, and
  a solo on an input with no cable is ignored.
- Per-input delay, 0-10 ms in whole samples (PR 7), for lining up two cabs or a dry path
  with a wet one. A change crossfades over 40 ms, so it neither clicks nor bends pitch.
- "Align" button (PR 7, `openaxe_mixer_align_start` / `_poll`). It listens to the inputs
  ahead of their strips while you play, records a second once two of them sound, and sets
  the delay and phase that make the sum fullest. The slowest path gets no delay. Near-ties,
  as with one held note, go to the smaller move. Inputs with too little in common
  (correlation under 0.3) are left alone. `capture_align.cpp` was not reused: its long FFT
  would stall the audio thread it shares on the web, so `input_aligner.h` searches at a low
  rate first and works in steps of about a millisecond.

**EQ (PRs 5 and 6)**

- Curve computed in core (`openaxe_eq_response`), covering both modes, cuts and the real
  sample rate. This replaces the duplicate TypeScript maths (E5).
- Drag bands on the curve: horizontal for frequency, vertical for gain, scroll for Q.
  Both done in PR 5. The function takes the block's values and no graph, so every front
  end calls it through the WASM module the tuner already loads, and the native shells need
  no new bridge method. It includes Mix, which partly cancels with the dry signal. A core
  test compares it with the measured impulse response at 44.1, 48 and 96 kHz. Scroll for Q
  needs a mouse; on touch the Q knobs below do it.
- Output level (PR 6), -24 to +12 dB, after Mix so it moves the whole block. The curve
  leaves it out: it shows tone, not volume. Auto-gain is not built.
- Band types (bell, low shelf, high shelf, notch) for the two mid bands, and 12 or 24 dB
  per octave cuts (PR 6). Changing either while playing does not click.
- Graphic band interaction: all ten sliders at +6 dB currently give up to +8.8 dB.
  That is normal for this design; show it honestly on the curve first, and consider
  compensation only as an opt-in.

**Parameter budget.** The plugin allows 32 params per block and changing that remaps
every host automation id. The mixer has room: it uses 25 with PR 7 in. The EQ is tight: 26 used, 6 free. Output level (1),
cut slopes (2) and two mid-band types (2) fit; four types plus four enables do not.
PR 6 used five of the six and pinned Mix at index 25, so one is left.

## 7. Decisions (made 2026-12-15, all as recommended)

| #   | Question                                                                 | Decision                                                                           |
| --- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| D1  | Fix panning for everyone, or only for new presets?                       | Everyone. Only stereo sources panned off-centre change, and today they lose audio. |
| D2  | Should amps sum stereo input to mono?                                    | Yes, subject to the host-input check in PR 3.                                      |
| D3  | Spend the 6 free EQ params as above, or raise the limit and remap hosts? | Stay within 6. Revisit only if per-band enable proves essential.                   |

## 8. Checks for every PR

- CTest for core, with the measurements above turned into regression tests in
  `equalizer_test.cpp` and `engine_test.cpp`.
- `gen-param-schema.mjs --check`, `check-wasm-exports.mjs`, and the mixer added to
  `paramSchema.coreDrift.test.ts` (M5).
- Plugin realtime-safety test, since these changes run on the audio thread.
- `pnpm test:run`, plus one Playwright check that the Ø button changes the output.

Related: #576 (per-block EQ) should reuse PR 2's helper and PR 5's curve. The session
mixer (#156, #203) is a separate feature; this plan covers only the grid's Mixer block.
