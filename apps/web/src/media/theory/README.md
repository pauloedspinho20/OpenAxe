# theory/

Chords, scales and harmony for the LEARN view's **THEORY** sub-view (issue #519).

- `pitch.ts`: key-aware spelling (D♭ major spells with flats).
- `scales.ts`: scale catalog, notes, interval formula.
- `neck.ts`: where a pitch set sits on any tuning, plus position boxes (3 notes
  per string for 7-note scales, 2 for pentatonics).
- `harmony.ts`: diatonic triads/sevenths and common progressions.
- `generate.ts`: AlphaTex for a scale exercise, chord sheet or progression.
- `TheoryView.tsx`: the UI; "Study in tabs" imports the generated `.atex`
  (tagged `theory`) and opens it in the tabs engine, which does the playback,
  loop, speed, wait mode and scoring.

Everything but `TheoryView.tsx` is pure and unit-tested. Chord voicings live in
`../tabs/chords.ts` (`generateVoicings` covers any tuning). Frets are written
frets: pass `tunings + capo` to the neck maths, and the capo itself to AlphaTex.
