# theory/

Chords, scales and harmony for the LEARN view's **THEORY** sub-view (issue #519).
Four modes: **Scales**, **Chords**, **Progressions** (iReal-style backing
tracks) and **Sheet** (one printable page per family). The Instrument select
picks the neck (guitar, bass) or keyboard (piano) for every mode.

- `pitch.ts`: key-aware spelling (D♭ major spells with flats).
- `scales.ts`: scale catalog, notes, interval formula.
- `chordTones.ts`: chord-symbol degree labels (9, ♯11, 13), spelled tones,
  extensions voiced above the octave, keyboard inversions.
- `neck.ts`: where a pitch set sits on any tuning, plus position boxes (3 notes
  per string for 7-note scales, 2 for pentatonics).
- `harmony.ts`: diatonic triads/sevenths and common progressions (blues,
  jazz blues, minor ii–V–i, Andalusian...), with per-bar quality overrides.
- `generate.ts`: AlphaTex for scale exercises (straight, in 3rds, groups of
  3 or 4) and chord sheets, as tab or as a piano staff.
- `chart.ts` + `backing.ts`: chord-chart parser (sections `*A`, repeats
  `{ }`, endings `N1`/`N2`, played out in order), transposition, the
  click-to-build edits, and the Drums / Bass / Chords backing-track
  arrangement, with an optional key change every chorus.
- `ChartBuilder.tsx`: Progressions' palette (the key's chords as Roman
  numerals, plus form marks). Each click edits the chart text, so typing and
  clicking stay interchangeable.
- `sheet.ts`: the Sheet page as standalone HTML (inline CSS and SVG), shared by
  the preview, print and download. Whole family in one key, or one chord or
  scale in all 12 keys.
- `audition.ts` + `useAudition.ts`: instant Web Audio preview (Play, click a
  fret or key), separate from the song transport, lighting notes as they sound.
  It follows the LEARN volume and, on the web, the output device picked in the
  audio settings. The desktop webview plays on the system default device,
  because the engine's device ids mean nothing to the webview.
- `listen.ts` + `useListen.ts` + `useListenInput.ts`: **Listen** mode for
  Scales and Chords. Play the run or chord yourself on a MIDI keyboard or the
  guitar (the tuner's pitch detection on the input analyser the tabs' Listen
  mode uses): each note lights on the neck or keys, the next one is marked,
  wrong notes count as misses, and a finished run shows accuracy and time.
  Notes match by pitch class, since detection often lands an octave off. It
  checks at your own pace; scoring against the beat stays in TABS.
- Note names: `pitch.ts` spells by key by default (D♭ major reads D♭ E♭ F…).
  The "Note names" toggle under the key buttons can force sharps (A♯) or
  flats (B♭) everywhere instead; `respell` renames notes and chord symbols
  for display, so the stored key and generated file names don't change.
  The Sheet and Ear modes still spell by key.
- Neck view: "Frets shown" picks the window the Scales / Chords neck draws
  (whole neck, 0–12, 5–17, 12–22) and "Left-handed" mirrors it (nut on the
  right). Both are `FretNeck` props (`fromFret`, `leftHanded`), so the tab
  editor can use them too. Positions are still worked out on the whole neck.
- Colours follow the plan in #520 (`docs/plans/accent-vs-led-colors.md`):
  orange is the one primary action per mode (Study in tabs / Generate,
  Print, Ear's Start/Next) and the root dot; green is playing or good
  (sounding notes, the playing bar, a right answer); red is a wrong answer
  or an error; chosen options stay neutral. Right and wrong also carry ✓ / ✗.
- `circle.ts` + `CircleMode.tsx`: the Circle mode. Majors on the outer
  ring, relative minors inside; click (or arrow-key) a key to choose it. Its
  seven triads light up in one wedge with their numerals (the diminished
  chord takes the slot of the minor chord on its root), with the key
  signature, the closest keys (relative, V, IV, parallel), a cadence to hear
  and hand-offs to Scales and Progressions. F♯ major and E♭ minor share the
  bottom slot; each is spelled from its own side.
- Backing styles (`backing.ts`): rock, ballad, blues shuffle, jazz swing,
  bossa, funk, reggae one drop, metal (power chords), jazz waltz (3/4) and a
  6/8 ballad, each with its own meter (`meterOf`, `barLengths`). Options: a
  count-in bar of sticks, a tempo step per chorus (written as `\tempo` at
  each chorus), and per-track levels (track `volume`, `mute` at Off), only
  written when moved off Full so default files are unchanged.
- `voicings.ts`: Chords' Voicings families besides the common shapes:
  drop 2 and drop 3 (four-note chords, every inversion on each string set),
  shells (R–7–3 from the 6th string, R–3–7 from the 5th) and triads in every
  inversion on each set of three strings. One search (`place`) puts a
  pitch-class pattern on a string set, ascending, within a four-fret span
  (open strings included).
- CAGED (`cagedBoxes` in `neck.ts`): Scales can switch between N notes per
  string and the five CAGED shapes, named after the parent major key's open
  chord forms (A minor pentatonic uses C's), on standard-shaped six-string
  tunings.
- `cleanup.ts` + `GeneratedCleanup.tsx`: the library's "Clean up…" in
  THEORY. Keeps the newest 10 or 25 generated exercises, or deletes them all,
  but never one that is starred, has a learning status or has practice runs.
- `useStored.ts`: settings that survive leaving THEORY (one `openaxe:theory`
  localStorage record; stale values fall back to the defaults).
- `PianoKeys.tsx`: the clickable keyboard.
- `TheoryView.tsx`: the shell. It holds what every mode shares (key,
  instrument, tuning, capo, labels, the audio preview, the Study-in-tabs flow)
  and hands it to the mode through `theoryContext.ts`. "Study in tabs" imports
  the generated `.atex` (tagged `theory`, plus `backing` for progressions) and
  opens it in the tabs engine, which does the playback, loop, speed, wait mode
  and scoring.
- `ScalesMode.tsx`, `ChordsMode.tsx`, `ProgressionsMode.tsx`, `SheetMode.tsx`
  (and `EarTrainer.tsx`): one component per mode, each owning its settings.
  A mode that hands off to another (a key chord opened in Chords, "Jam over
  this") writes the target's settings with `writeStored` and switches; the
  new mode reads them when it mounts.
- `TheoryFrame.tsx`: the shared layout. A toolbar (Library toggle, the mode
  switcher, Note names, the selects several modes share: Instrument, Tuning,
  Frets shown, then the Controls toggle), the stage, and the controls
  sidebar on the right (key, the mode's own settings, capo, its actions):
  docked and remembered on wide screens, a right-hand drawer on narrow ones,
  where the toolbar packs into two rows that scroll sideways. Plus reused
  controls (Play, Copy link, labels toggle, tempo, Study actions).
  `NeckStage.tsx`: the Scales/Chords stage (toolbar, Listen, neck or
  keyboard, chord namer).

Everything but the `.tsx` files and `audition.ts` is pure and unit-tested.
Chord voicings live in `../tabs/chords.ts` (`generateVoicings` covers any
tuning). Frets are written frets: pass `tunings + capo` to the neck maths, and
the capo itself to AlphaTex.
