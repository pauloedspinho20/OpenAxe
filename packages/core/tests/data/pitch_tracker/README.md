# Pitch tracker corpus (issue #589, used by #591)

Dry DI recordings with note labels. The audio-to-MIDI tracker's evaluation
harness scores itself against these, and CI fails when it misses a target
(see `docs/plans/synth-block.md` §4). The set is small on purpose (plain git,
~1-2 minutes in total, ~10 MB), so the takes are **note-dense**: short notes,
many onsets per second.

## Recording setup

- **Signal:** straight DI into the interface. No amp, no effects, no
  compressor, no noise gate. Use the pickup you'd normally use for synth
  (neck for guitar), tone at about 7-10.
- **Format:** 48 kHz, mono, 16-bit WAV (core's `DecodeWav` reads WAV only).
  Peaks around -12 to -6 dBFS; never clip.
- **Tuning:** tune with the app's tuner right before each take, A = 440 Hz.
- **Edges:** about 1 s of silence (hands off the strings) at the start and the
  end of each file. Trim nothing else.
- **Tempo:** a click helps you stay steady, but don't print it into the file.
  Tempos below are a guide, not a requirement.

## What to record

One file per row, named exactly as shown. Durations are approximate; the
whole set should come to about 110 s.

| File             | Instrument / tuning               | ~Length |
| ---------------- | --------------------------------- | ------- |
| `gtr6_std.wav`   | 6-string, E standard              | 34 s    |
| `gtr6_dropd.wav` | 6-string, drop D (only segment L) | 6 s     |
| `gtr7_std.wav`   | 7-string, B standard              | 22 s    |
| `bass4_std.wav`  | 4-string bass, E standard         | 26 s    |
| `bass5_std.wav`  | 5-string bass, B standard         | 22 s    |

Play the segments in order inside each file, with about half a second of
silence between segments.

### Guitar, `gtr6_std.wav`

1. **Scale across the neck** (8 s): G major, two octaves from the low E
   string's 3rd fret up, then back down. Alternate picking, 8th notes at
   ~100 bpm.
2. **Low register** (6 s): low E and A strings, frets 0-7 chromatically,
   8th notes at ~120 bpm.
3. **Repicks** (3 s): the same note (A string, 5th fret) picked 16 times as
   16th notes at ~90 bpm, then the same on the B string 8th fret.
4. **Legato** (4 s): hammer-on and pull-off triplets on the G and B strings
   (e.g. 5-7-8, 8-7-5), only the first note of each group picked.
5. **Slides and bends** (5 s): slide 5→7 and 7→5 on the D string; whole-step
   bends on the B string 8th fret and G string 7th fret, hold, release; one
   note with wide vibrato.
6. **Palm mutes** (3 s): palm-muted 8ths on the low E (open and 3rd fret).
7. **Harmonics** (2 s): natural harmonics at the 12th, 7th and 5th frets on
   the D and G strings.
8. **Chords and noise** (3 s): an open E major and a C major strum, let ring,
   then a slide/fret-noise scrape with the strings muted.

### Guitar drop D, `gtr6_dropd.wav`

- **L. Low D** (6 s): low D string frets 0-5 and back, 8th notes at ~120 bpm,
  then 4 palm-muted open D's.

### 7-string, `gtr7_std.wav`

Segments 2, 3, 4, 5 and 6 from the 6-string list, but on the low B and E
strings for 2 and 6 (frets 0-7), and segment 3 on the low B 5th fret. About
22 s.

### Bass, `bass4_std.wav`

Fingerstyle unless noted.

1. **Scale** (7 s): E major, one and a half octaves from the open E, 8th
   notes at ~100 bpm, up and down.
2. **Low register** (6 s): E and A strings frets 0-7 chromatically, 8ths at
   ~110 bpm.
3. **Repicks** (3 s): the A string 5th fret as 16 fast 16ths, then the same
   with a pick.
4. **Legato and slides** (4 s): hammer-ons 3-5 on the D string, slide 5→7 and
   back on the A string.
5. **Staccato and ghost notes** (3 s): short muted notes on the E string with
   a few ghost notes in between.
6. **Harmonics and a double stop** (3 s): 12th and 7th fret harmonics on the
   D and G strings, then one double stop (E string 5th + D string 7th) let
   ring.

### 5-string bass, `bass5_std.wav`

Segments 2, 3, 4 and 5 from the 4-string list, played on the **low B and E
strings** (frets 0-7). About 22 s. Low B is the hardest note in the whole set,
so play it at several dynamics.

## Labels

Each `<take>.wav` has a `<take>.labels.csv` beside it:

```csv
onset_s,offset_s,midi,midi_end,technique,note
1.0215,1.2840,43,,pick,
1.2905,1.5520,45,,pick,
4.8120,5.4010,64,66,bend,whole step
7.1000,8.2000,-1,,chord,E major
```

| Column      | Meaning                                                                                                                                        |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `onset_s`   | True onset in seconds (start of the pick/pluck transient), to the millisecond.                                                                 |
| `offset_s`  | When the note stops sounding or the next note starts.                                                                                          |
| `midi`      | MIDI note number of the fretted pitch (A4 = 69). `-1` for chords and noise: the tracker must not invent notes there, but no pitch is expected. |
| `midi_end`  | Only for `bend` and `slide`: the target note. Empty otherwise.                                                                                 |
| `technique` | One of `pick`, `finger`, `repick`, `legato`, `slide`, `bend`, `vibrato`, `palm`, `staccato`, `ghost`, `harmonic`, `chord`, `noise`.            |
| `note`      | Free text, ignored by the harness.                                                                                                             |

Legato notes (hammer-ons, pull-offs, the arrival note of a slide) are their
own rows with `technique` `legato`/`slide`: the tracker should change pitch
there without a new attack.

**Held-out split:** every fourth labelled note in each file (rows 4, 8, 12,
...) is held out. Threshold tuning only sees the other rows; the CI gate
reports both and enforces the held-out numbers.

`takes.csv` lists the files with their instrument and tracker profile:

```csv
file,instrument,tuning,profile
gtr6_std.wav,guitar6,E standard,guitar
gtr6_dropd.wav,guitar6,drop D,guitar
gtr7_std.wav,guitar7,B standard,baritone
bass4_std.wav,bass4,E standard,bass
bass5_std.wav,bass5,B standard,bass
```

## Labelling workflow

`pitch_labeler` proposes labels; you correct them in Audacity (free).

1. Build the core tests (`pitch_labeler` is built with them):

   ```bash
   cmake -S packages/core -B packages/core/build -DOPENAXE_BUILD_TESTS=ON -DCMAKE_BUILD_TYPE=Release
   cmake --build packages/core/build --target pitch_labeler
   ```

2. Propose labels for a take (`--profile` is `guitar`, `baritone` or `bass`):

   ```bash
   packages/core/build/tests/pitch_labeler propose packages/core/tests/data/pitch_tracker/gtr6_std.wav --profile guitar
   ```

   This writes `gtr6_std.labels.csv` and `gtr6_std.audacity.txt` beside the
   WAV. Rows the tool is unsure of get `?` in their Audacity label text.

3. In Audacity: open the WAV, **File → Import → Labels…**, pick the
   `.audacity.txt`. Each label is a region named like `A2 pick` or
   `E4>F#4 bend`. Fix wrong notes, drag region edges to the true onset, delete
   false notes, add missed ones (**Edit → Labels → Add Label at Selection**),
   and remove every `?`. Set the technique word as you go.
4. **File → Export → Export Labels…** over the same `.audacity.txt`, then
   convert back:

   ```bash
   packages/core/build/tests/pitch_labeler import packages/core/tests/data/pitch_tracker/gtr6_std.audacity.txt
   ```

   It rewrites `gtr6_std.labels.csv`, and refuses (listing the lines) if a
   label still has a `?` or doesn't parse.

Commit the WAV, `.labels.csv` and `takes.csv`. The `.audacity.txt` files are
review scratch and are not committed.
