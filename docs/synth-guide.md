# Synth Block — User Guide, Pitch Tracking & MIDI Setup

OpenAxe’s **Synth** block is a monophonic subtractive synthesizer inspired by the classic three-oscillator + 24 dB ladder architecture, built directly into `packages/core` in C++20. You can play it from **your guitar or bass** (via its low-latency audio-to-MIDI pitch tracker), from a **MIDI keyboard or DAW track**, or **both at once** — and you can even route your raw polyphonic guitar/bass signal straight through its driven 24 dB ladder filter with zero tracking latency.

---

## 1. Signal Flow & Console Layout

Opening **Effect Details** on a **Synth** block opens the console: every control on one notebook screen (1280 × 720 and up), in three rows.

```
Guitar / Bass Input ─┬─► Pitch Tracker ─► Note / Gate / Velocity ─┐
                     │                                             ▼
                     │   MIDI Notes / Bend / Mod / Sustain ──► Voice & Glide
                     │                                             │
                     │   OSC 1 ─┐   OSC 2 ─┐   OSC 3 / LFO ─┐      │
                     └─► EXT ───┴──► MIXER (soft drive + Noise) ◄──┘
                                           │
                                           ▼
                              24 dB Ladder Filter (2× oversampled)
                              Cutoff + Emphasis + Contour + Kbd Track
                                           │
                                           ▼
                              VCA (Loudness Contour or Your Playing)
                                           │
                                           ▼
                                  Dry / Synth Blend ─► Level
```

1. **Row 1: what plays it**
   - **Note Source**: **Play From** (`Input pitch`, `MIDI`, or `MIDI + pitch`), the MIDI **Channel**, the tracker’s **Instrument** range (`Guitar`, `7-string / baritone`, `Bass`), **Pitch** behaviour (`Snap to notes`, `Follow bends`, `Free`) and **Sensitivity**, next to a live readout of the detected note, **Cents**, **Hz**, **Confidence** and a **Gate** LED. Whatever the chosen source doesn’t use is dimmed.
   - **Voice**: **Octave** (`−2..+2`), key **Priority**, **Trigger** (`Legato` or `Every note`), **Glide**, **Velocity** and **Bend** range.
2. **Row 2: the sound, left to right**
   - **Osc 1, 2, 3**: three band-limited (minBLEP) VCOs, each with its **Range** (`Lo`, `32'` to `2'`), **Wave** (`Triangle`, `Shark` / `Reverse saw` on Osc 3, `Saw`, `Square`, `Wide pulse`, `Narrow pulse`) and **Level**. Osc 2 and 3 have a fine-tapered `±7 st` **Detune**; Osc 1 carries the master **Tune** (`±100¢`).
   - **Noise & Input**: `White` or `Pink` **Noise**, **Input** (your raw instrument audio) and **Character** (oscillator drift, mixer overdrive and ladder saturation).
   - **Filter**: zero-delay-feedback 24 dB/oct ladder low-pass (2× oversampled) with **Cutoff**, **Emphasis** (self-oscillates near `100%`), **Contour** depth (up to `+4` octaves) and detented **Keys** tracking (`Off`, `1/3`, `2/3`, `Full`).
   - **Contours**: attack, decay and sustain for the filter and for the volume, sharing the **Release** switch (`On` = fade over each contour’s Decay time; `Off` = `8 ms` release).
3. **Row 3: movement and output**
   - **Modulation**: blends Osc 3 and noise (**Mod Mix**), sets the **Amount** (overridden live once you move a MIDI mod wheel) and the **LFO Rate** (`0.05–30 Hz`, for any oscillator in the `Lo` range), and sends them **To Pitch** and **To Filter**. **Osc 3 Keys** off turns Osc 3 into a fixed drone or steady LFO.
   - **Output**: **Volume follows** (`Contour` or `Your playing`), **Blend** (`0%` = latency-aligned dry instrument, `100%` = synth only), **Level**, bypass and live `IN` / `OUT` meters.

---

## 2. Guitar & Bass Pitch-Tracking Tips

Audio-to-MIDI tracking works directly on your dry instrument signal. Placement and technique make a dramatic difference:

1. **Place Synth early in the chain**: patch the **Synth** block first after `IN` (or right after a light Compressor / Noise Gate), **before** overdrive, high-gain amp captures, chorus, delay, or reverb. Distortion and modulation add harmonics and pitch wobble that confuse fundamental detection.
2. **Select the neck pickup & roll tone back slightly**: the neck pickup emphasizes the string’s fundamental over upper harmonics and pick transient click. Rolling your guitar’s tone knob back 20–30% makes tracking rock-solid across the entire fretboard.
3. **Play clean single notes & mute unused strings**: the Synth voice is monophonic. Sympathetic ringing from open strings produces a chord, which has no single fundamental — when periodicity confidence drops on a chord, the tracker deliberately holds the last clean note rather than glitching or warbling. Use palm and fretting-hand muting between notes.
4. **Match the Instrument profile**:
   - **Guitar** (`E2 82 Hz – E6 1.3 kHz`): fastest window and lowest latency.
   - **7-string / baritone** (`B1 62 Hz – 1 kHz`): extends down to low B1.
   - **Bass** (`B0 31 Hz – G4 400 Hz`): sized for 4- and 5-string bass fundamentals.
5. **Dial in Sensitivity with the live Note Source readout**: open **Synth Details** and pluck quiet and loud notes. Raise **Sensitivity** if gentle hammer-ons drop out; lower it if fret squeaks or string noise trigger the **Gate** LED.
6. **Pick the right Pitch mode**:
   - **Snap to notes**: quantizes to the nearest semitone — ideal for synth bass, fifth stacks, and keyboard-like riffs.
   - **Follow bends**: snaps cleanly at note-on, then follows string bends and finger vibrato.
   - **Free**: continuous unquantized pitch tracking (great for fretless lines or sub-octave doubling).

### Honest Note on Bass Tracking Latency (Physics)

Every pitch estimator must observe roughly one wave period before it can distinguish a note from its neighbours without guessing wrong notes:

- Guitar low **E2 (`82.4 Hz`)**: 1 period = **`12.1 ms`** (typical pitch lock: **~6–12 ms**).
- 4-string bass **E1 (`41.2 Hz`)**: 1 period = **`24.3 ms`**.
- 5-string bass **B0 (`30.9 Hz`)**: 1 period = **`32.4 ms`** (typical bass pitch lock: **~15–30 ms**).

OpenAxe never guesses an unconfirmed pitch (a wrong note that jumps 15 ms later sounds far worse than a clean attack). To keep bass lines feeling instantaneous under your fingers:

- Blend **30%–50% dry bass** with the **Blend** knob (as in the **Sub Octave Blend** factory patch) so your dry pick/finger attack hits at `0 ms` while the synth sub swells seamlessly underneath, **or**
- Mix **15%–30% External** in the Synth Mixer so your raw bass transient passes straight through the 24 dB ladder filter at `0 ms`.

### Playing Full Chords: EXT-Only Filter Mode (Zero Tracking Latency)

When all three oscillators and noise are turned down to `0%`, **Input** is turned up, **Play From** is set to `MIDI`, and **Volume follows** is set to `Your playing`, the pitch tracker is completely bypassed and your polyphonic guitar or bass passes straight through the mixer saturation and 24 dB ladder filter. Check out the **Ladder Auto-Wah (EXT)** and **Ladder LFO Wah (EXT)** factory presets for funk chords and rhythm work.

---

## 3. Block Presets & Factory Patches

The Synth block ships with **14 built-in factory patches** in the **Per-Block Preset System** — selectable from the preset bar at the top of **Synth Details**:

- **Bass**: _Synth Bass (Oct −1)_, _Sub Octave Blend_, _Taurus Pedal Bass_
- **Lead & Brass**: _Fat 3-Osc Lead_, _Warm Synth Brass_, _Fifths Power Stack_
- **Pads & Swells**: _Filter-Sweep Pad_, _Bowed Drone (Osc 3 Free)_
- **Guitar Filter / EXT**: _Ladder Auto-Wah (EXT)_, _Ladder LFO Wah (EXT)_
- **MIDI Keys**: _Classic Pluck Keys_, _70s Prog Solo_, _Acid Squelch_, _Noise & LFO Mod FX_

Block presets are **independent of Rig Presets and their 8 Scenes**: you can load or save per-block presets on any tunable block (Synth, Delay, Reverb, EQ, Compressor, etc.) and reuse them across different rigs. On Desktop and in DAW plugins, user block presets live in the shared `block-presets` store on disk so standalone and plugin instances see the same presets.

---

## 4. MIDI Setup Per Target

Set **Play From** to **`MIDI`** (keyboard/DAW only, pitch tracker off) or **`MIDI + pitch`** (MIDI takes priority while any key is held; guitar tracking resumes when keys are released).

| Target               | How MIDI notes reach the Synth block                                                                                                                                                                                                                                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Web App**          | Uses the browser’s **Web MIDI API** (`Chromium` browsers — Chrome, Edge, Brave, Arc — and `Firefox`). Open the top **MIDI** dialog to enable MIDI access, and timestamps are converted to sample-accurate AudioWorklet frame offsets. _(Safari / WebKit does not implement Web MIDI; use pitch tracking in Safari or run the Desktop app.)_ |
| **Desktop App**      | Native C++ MIDI input via **libremidi** (CoreMIDI on macOS, WinMM / Windows MIDI Services on Windows, ALSA on Linux) with automatic hot-plug detection and hardware timestamp scheduling. Select active MIDI inputs in the **MIDI** dialog.                                                                                                 |
| **VST3 / CLAP / AU** | Sample-accurate host MIDI event bus. Because OpenAxe registers as an audio effect (`Fx\|Amp`) so you can insert it on live guitar tracks, route MIDI to it in your DAW as shown below.                                                                                                                                                      |

### Routing MIDI to OpenAxe in Your DAW

- **REAPER**: Insert OpenAxe on your guitar track. Either record-arm your MIDI controller directly on that track, or drag the **Route** button from a MIDI track onto the guitar track (enable MIDI → All / Channel `1–16`).
- **Ableton Live**: Insert OpenAxe on your Audio track. Create a separate MIDI track, set its **MIDI To** dropdown to the Audio track, and select **OpenAxe** in the channel/target chooser below it.
- **Logic Pro**: Create a Software Instrument track, click the **Instrument** slot, and choose **AU MIDI-controlled Effects → OpenAxe → OpenAxe**. Then pick your guitar audio input or audio track from the **Side Chain** menu in the top-right corner of the plugin window.

### Supported MIDI Performance Controls

- **Notes & Velocity**: Note On / Note Off (velocity scales loudness and filter contour depth via the **Velocity** knob).
- **Pitch Bend**: 14-bit pitch wheel, scaled by **Bend** (`0–12` semitones).
- **Modulation**: **CC1** (Mod Wheel), **CC2** (Breath), and **Channel Aftertouch** all drive modulation depth (whichever is strongest wins; moving the UI **Amount** knob reclaims manual control).
- **Expression**: **CC11** smoothly scales the block’s output level like a volume pedal.
- **Sustain & Panic**: **CC64** holds notes until pedal-up; **CC120 / CC123** (All Sound/Notes Off), **CC121** (Reset Controllers), and DAW **Transport Stop** cleanly release all held notes.

---

## 5. CPU Footprint (48 kHz, 128-Frame Buffer)

Measured on Apple Silicon (`Release` / `-O3`) with all 3 oscillators + noise + driven 2× oversampled 24 dB ladder filter active:

| Runtime                                  | MIDI Mode (Tracker Off) | Guitar Pitch Tracking + 3 Oscillators  |
| ---------------------------------------- | ----------------------- | -------------------------------------- |
| **Native C++ (`packages/core`)**         | **~0.69%** of one core  | **~1.93%** of one core (`< 2%` budget) |
| **Browser WASM (Chromium AudioWorklet)** | **~1.09%** of real-time | **~3.76%** of real-time                |

---

## 6. P-Synth

**P-Synth** is a separate block: eight voices, each with two oscillators, a 24 dB ladder filter and its own filter and loudness envelopes (`poly_synth.h`, wrapped by `poly_synth_block.h`). It shares the Mono Synth's pitch tracker, MIDI path, config calls and console components.

```
MIDI (up to 8 notes) ─┐
Pitch tracker (1) ────┴─► Voice allocation / unison ─► 8 × [ OSC A + OSC B + Noise ─► 24 dB LPF ─► VCA ] ─► Blend ─► Level
                                                            ▲ sync A to B, poly-mod (filter env, osc B) ▲
                                       LFO (all voices) ─► pitch, pulse width, filter
```

- **What it is based on.** The architecture (what each voice owns, what is shared, the modulation routing, and the 0.73 ms smoothing of control voltages) follows the [published PRO-800 schematics](https://github.com/MusicTribeOpenSource/PRO800-Firmware-Packer). The voice board's component values are not in them, so the oscillators and the filter are our own models. No code comes from that repository.
- **From a guitar it is still one note at a time.** The tracker is monophonic. Each tracked note takes a voice of its own, so a long release layers successive notes; a strummed chord does not become a synth chord.
- **Voice stealing.** A free voice first, then the oldest one in release, then the oldest one held. A repeated key reuses its voice.
- **Modulation.** The LFO's depth is **LFO Amount** or the mod wheel, whichever moved last. Poly-mod runs in each voice, with oscillator B at audio rate.
- **CPU.** With eight voices sounding at 48 kHz and 128 frames on Apple Silicon, MIDI only: about 2.2% of one core native and 2.8% in WASM (measured in Node). With the pitch tracker running too, about 4.2% in WASM.

The user-facing page is [P-Synth](https://openaxe-site.pages.dev/docs/p-synth).

---

## 7. FM Synth

**FM Synth** has sixteen voices of six operators (`fm_synth.h`, wrapped by `fm_synth_block.h`). It shares the other synths' pitch tracker, MIDI path and console components.

```
MIDI (up to 16 notes) ─┐
Pitch tracker (1) ─────┴─► Voice allocation / unison ─► 16 × [ 6 operators in 1 of 32 algorithms ─► 24 dB LPF (optional) ] ─► Blend ─► Level
                                                                 ▲                        ▲
Instrument input ─► Input Mod ───────────────────────────────────┘                        │
                                       LFO (free or at the tempo) ─► pitch, operator levels
                                       Pitch envelope ─► all operators      Filter envelope
```

- **What it is based on.** The algorithms, 0 to 99 scales, envelope rates and keyboard scaling are the DX7's, following Google's [music-synthesizer-for-android](https://github.com/google/music-synthesizer-for-android) (Apache-2.0, in `THIRD_PARTY_NOTICES.md`). LFO speeds of imported voices use Jamie Bullock's measurements, as published in [hexter](https://github.com/smbolton/hexter). Operator waveforms, the filter, unison, tempo sync and the input modulation are additions.
- **A patch is set as a whole.** A patch is 158 settings and 30 parameters. `openaxe_set_fm_synth_patch` swaps them together, so no audio is ever rendered with half of one patch and half of another. Notes that are sounding fade out on the patch they started with; edits to a patch are heard on them at once.
- **Automation.** The 30 parameters (operator levels, tone, envelope and filter macros, LFO, output) can be automated and mapped to MIDI. The rest is edited in the console and saved with scenes and presets.
- **Solo** in the Edit tab is for listening only: it is never saved.
- **DX7 files.** `apps/web/src/blockPresets/dx7Import.ts` reads single voices and 32-voice banks. An imported voice keeps the block's note source, **Blend** and **Level**, uses sine waves, has the filter off and sets **Character** to 50%. There is no export, because the additions have no DX7 equivalent.
- **Character** goes from clean (0%) to the DX7's coarser converters. At 0% the factory patches stay more than 60 dB clear of aliasing up to C7 (`fmSynthPatches.integration.test.ts`).
- **CPU.** With sixteen voices sounding at 48 kHz and 128 frames on Apple Silicon: about 3.2% in WASM from MIDI, and 8.2% with the filter and the pitch tracker running too (measured in Chromium).

The user-facing page is [FM Synth](https://openaxe-site.pages.dev/docs/fm-synth).
