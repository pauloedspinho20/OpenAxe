# Plan: LEARN sub-views (Tabs, Player, Theory) and chord/scale study

Status: proposal. Nothing here is implemented. File references were read on
branch `dev` at `74ddaca4`.

## 1. What exists today

- **LEARN = `MediaCenter`** (`apps/web/src/media/MediaCenter.tsx`, 859 lines).
  One library drawer on the left, one stage on the right. The stage renders
  `AudioView` for `kind: 'audio'` items and the lazy `TabWorkspace` for
  `kind: 'score'` items. The library already has an All / Backing / Tabs / Sets
  `ButtonGroup`, so the "Tabs vs. Player" split is half there as a filter, not
  as a mode.
- **Single active item.** `useMediaStore` has one `activeId`, one `transport`
  and one `loaded` source. Playing a tab and playing a backing track are the
  same transport. So two sub-views cannot both be "playing" at once, and the
  existing `MediaDock` (shown when LEARN is not the active view) keeps working
  unchanged.
- **Tabs engine** (`apps/web/src/media/tabs/`, about 9k lines, alphaTab):
  - `TabWorkspace.tsx` (3.2k lines): renders, plays (via `scoreAudio.ts` into
    the shared backing-track transport), edits, practice and wait mode.
  - `chords.ts`: `ROOTS`, `QUALITIES` (16), `voicings()` (open + E/A-shape
    barres, standard-shaped tunings only), `nameChord()`.
  - `ChordLibrary.tsx` + `ChordDiagram`: root/quality pickers and voicing cards.
    Today it **needs a score and an edit cursor** (`score`, `c`, `apply`), so it
    cannot be used outside a loaded tab as it stands.
  - `fretboard.ts`: `openPitches`, `pitchAt`, `noteName`, `placePitch`, `INLAYS`.
  - `FretboardPanel.tsx`: interactive neck / piano / keypad, lights up cursor
    and playing notes (`cursorNotes`, `playingNotes`).
  - `scoreOps.ts`: `newSongTex()` (AlphaTex generator), `insertVoicing()`,
    `setChord()`, `tuningPresets()`, `INSTRUMENTS`.
  - `leadSheet.ts` / `LeadSheetView.tsx`: chord chart from chord names.
  - `waitMode.ts`, `practiceScore.ts`, `routine.ts`: practice and scoring.
- **There is no scale support anywhere**: no scale catalog, no neck highlighting
  of a pitch set, no diatonic harmony.
- Songs are persisted as files in IndexedDB (`mediaDb.ts`, `MediaItem`), and
  `NewSongForm` shows the way to create one from generated AlphaTex
  (`importFiles([new File([tex], 'x.atex')])` then `open(id)`).

## 2. Core idea

**Generate AlphaTex, let the tabs engine do the rest.** A chord or scale is
turned into an `.atex` score (notation + tab + chord diagrams), opened in the
existing `TabWorkspace`. That gives, with no new rendering or audio code:
playback through the user's output device, speed and transpose, A-B loop,
count-in, metronome, wait mode, scored practice, print, video export, the
fretboard panel lighting up what plays, and editing. The new code is the music
theory (pure TS) and a small "pick and generate" UI.

## 3. Decisions to settle first

| #   | Decision                        | Recommendation                                                                                                                                                                                                                                                                  |
| --- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Sub-view names and order        | **TABS**, **PLAYER**, **THEORY** (chords and scales). Switcher is a `ButtonGroup mode="tablist"` at the top of LEARN, no new component.                                                                                                                                         |
| D2  | How sub-views share the library | Keep one library drawer. Its kind filter follows the sub-view (TABS shows scores, PLAYER shows audio, THEORY shows only the items it generated, tagged `theory`). The existing "Sets" tab stays reachable from TABS and PLAYER.                                                 |
| D3  | Active item per sub-view        | Remember the last opened item per sub-view locally in `MediaCenter` state, and switch `activeId` when the sub-view changes. Do not add a second transport.                                                                                                                      |
| D4  | Generated study items           | Saved to the library as `.atex` with tag `theory` (reuses import, search, favourites, status "learning/learned", practice stats). Not ephemeral: that would need a second loading path in `TabWorkspace`.                                                                       |
| D5  | Chord voicings                  | Keep the current tables for open and E/A shapes, and add an algorithmic generator (all fingerings within a 4-fret span covering the chord tones, ranked by playability) so any tuning, 7-string and bass work. Gate on tests, since `voicings()` is standard-tuning only today. |
| D6  | Scale catalog v1                | Major, natural minor, harmonic minor, melodic minor, major/minor pentatonic, blues, the 7 modes, whole tone, diminished (W-H and H-W). Extendable table in one file.                                                                                                            |
| D7  | Where theory lives              | `apps/web/src/media/theory/` as pure TS. It is front-end study logic, not DSP, so it does not belong in `packages/core` (ARCHITECTURE.md layering rule).                                                                                                                        |

## 4. Phases

### Phase 1 - Sub-view shell (refactor, no new features)

1. Add `LearnTabs` state (`'tabs' | 'player' | 'theory'`) to `MediaCenter`, persisted
   in localStorage as `openaxe:learn:subview` (existing key convention).
2. Render the `ButtonGroup` above the stage. Mobile: same group, compact.
3. Route the stage by sub-view: TABS shows `TabWorkspace` or an empty state;
   PLAYER shows `AudioView` or an empty state; THEORY shows the new view
   (placeholder in this phase).
4. Library filter follows the sub-view (D2); per-sub-view remembered item (D3).
5. Extract the large `MediaCenter` body into `LearnShell` + `LibraryDrawer` only if
   needed to keep the file under control. Keep `MediaCenter` as the export so
   `App.tsx` and `appViews.ts` do not change. Update the `title` in `appViews.ts`.
6. Keep `useMediaShortcuts`, the tour anchors (`data-tour="media-*"`) and the
   `MediaDock` behaviour intact; update `MediaCenter.test.tsx`.

Done when: all current LEARN behaviour still works, the switcher persists, and
`pnpm test:run` plus the e2e media spec pass.

### Phase 2 - Theory engine (pure, fully unit-tested)

New folder `apps/web/src/media/theory/`:

- `pitch.ts`: pitch-class maths and spelling (sharps vs. flats by key, so a
  D♭ major scale spells D♭ E♭ F G♭ A♭ B♭ C, not C♯...). Reuse `noteName`/`ROOTS`
  from `fretboard.ts` and `chords.ts`; add key-aware spelling only.
- `scales.ts`: catalog (D6), `scaleNotes(root, scale)`, degrees and interval
  formula text.
- `neck.ts`: for a scale and a tuning, every fretboard position (via
  `openPitches`); position boxes: the 5 pentatonic/CAGED boxes and 3-notes-per-string
  positions (7 for diatonic scales), each as `{ string, fret, degree }[]`.
- `harmony.ts`: diatonic triads/sevenths of a key (Roman numerals), relative
  and parallel keys, common progressions (I-IV-V, ii-V-I, I-V-vi-IV, 12-bar
  blues...) resolved to chord names.
- `chordTones.ts`: extend `chords.ts` with more qualities (11, 13, m9, maj9,
  7sus4, 7♯9...), chord-tone formula text, inversions, and the algorithmic
  voicing generator (D5). Keep `voicings()`'s public signature.
- `generate.ts`: AlphaTex generators, built on the `newSongTex` header style:
  - scale exercise: ascending/descending, selectable position and
    rhythm (quarters, 8ths, 16ths, triplets), optional "run all positions";
  - chord sheet: a voicing per bar with `chord` annotations so chord
    diagrams and the lead sheet work; strummed or arpeggiated;
  - progression: chosen chords x bars, in a key, with the metronome tempo.

Tests: Vitest beside each file, following the existing `chords.test.ts` and
`fretboard.test.ts` style. Cover spelling edge cases, non-standard tunings,
7-string, bass, and AlphaTex round-trip (parse with `AlphaTexImporter`, assert
bars and notes).

### Phase 3 - THEORY view: generate, view, study

Layout, reusing existing parts:

- **Picker row**: root `Select`, scale/chord `Select`, tuning `Select`
  (from `tuningPresets()`), capo `Stepper`, mode toggle (Chords / Scales /
  Progressions) as `ButtonGroup`.
- **Neck**: `FretboardPanel`'s neck, extended with an optional read-only
  `highlight` prop (pitch set with root emphasised and degree labels). No
  second fretboard component.
- **Chords**: voicing cards using the existing `ChordDiagram`, via a
  presentational `ChordBrowser` extracted from `ChordLibrary` (the score-bound
  parts, `c` / `apply`, stay in the thin existing wrapper so the in-tab chord
  library is unchanged).
- **Scales**: position selector (All / box 1..5 or 1..7) re-highlights the neck,
  plus formula and notes line.
- **Generate and open**: HardwareButton "Study in tabs" writes the `.atex`
  (D4) and jumps to the TABS sub-view with it open, where playback, loop,
  speed, wait mode and scoring are the existing ones. "Add to library" does
  the same without switching.
- **Audition**: clicking a chord card or a neck note plays it. Reuse the
  alphaTab synth path in `scoreAudio.ts` on a one-bar generated score, rather
  than a new oscillator, so the sound matches the tab player.

### Phase 4 - Study aids (after v1 ships)

- Progress: reuse `LearnStatus` (wishlist / learning / learned) and `PracticeRun`
  scoring on generated items; show "scales learned" per root.
- Quiz mode: name the highlighted notes / find the root / identify the chord
  you hear. Pure logic in `theory/`, UI in THEORY.
- Chord-to-scale hints ("play A minor pentatonic over Am7") using `harmony.ts`.
- Lead-sheet link: send a progression to a song's chord strip via the existing
  `setChordStrip`/`setChord` ops.

### Phase 5 - Quality gates and docs

- `pnpm lint`, `pnpm format:check`, `pnpm build`, `pnpm test:run`.
- Playwright: switch sub-views, generate a scale, confirm it opens in TABS and
  plays (real `AudioContext`).
- Verify in a browser, including the narrow-viewport layout (the existing
  `useNarrowViewport('(max-width: 920px)')` breakpoint) and mobile.
- Update `AGENTS.md` key-decisions line for LEARN, add a short
  `apps/web/src/media/theory/README.md`, and the product tour copy.
- Commit with `git commit -s` on `feat/<n>-learn-subviews` into `dev`.

## 5. Reuse map

| Need                    | Reused as is                              | Changed                                     | New                        |
| ----------------------- | ----------------------------------------- | ------------------------------------------- | -------------------------- |
| Sub-view switcher       | `ButtonGroup`                             | -                                           | -                          |
| Pickers                 | `Select`, `Stepper`, `HardwareButton`     | -                                           | -                          |
| Fretboard               | `FretboardPanel` neck, `fretboard.ts`     | `highlight` prop                            | -                          |
| Chord diagrams          | `ChordDiagram`, `chords.ts`               | `ChordLibrary` split into browser + wrapper | `ChordBrowser` (extracted) |
| Notation, tab, playback | `TabWorkspace`, `scoreAudio.ts`, practice | -                                           | -                          |
| Score creation          | `newSongTex` pattern, `importFiles`       | -                                           | `theory/generate.ts`       |
| Library, tags, status   | `mediaStore`, `library.ts`                | filter follows sub-view                     | -                          |
| Theory                  | `noteName`, `ROOTS`, `tuningPresets`      | extend `QUALITIES`                          | `theory/*` (pure TS)       |

## 6. Risks

- `MediaCenter.tsx` and `TabWorkspace.tsx` are large and heavily tested;
  Phase 1 must be a behaviour-preserving refactor with the existing tests as
  the safety net.
- One shared transport: switching sub-view while playing must not leave audio
  playing under the wrong view. Decide whether to pause on switch (recommended)
  and test it.
- `FretboardPanel` is built around edit input; a `highlight` mode must not
  change its default behaviour or the step-input handlers.
- AlphaTex escaping and tuning names (see `escapeTex`, `Tuning.getTextForTuning`)
  for non-standard tunings: cover with round-trip tests.
- Algorithmic voicings can produce unplayable shapes; rank by span, muted
  strings and open-string use, and keep the curated tables first.

## 7. Questions to confirm before building

1. **New components**: this plan needs three, the rest is reuse. Are these OK?
   (a) a `ChordBrowser` extracted from `ChordLibrary`, (b) a read-only
   `highlight` mode on the existing `FretboardPanel` (not a new fretboard),
   (c) the THEORY view container itself. A circle-of-fifths key picker is
   optional and not in the plan unless you want it.
2. **Sub-view names**: TABS / PLAYER / THEORY, or something else (CHORDS & SCALES, STUDY)?
3. **Generated items**: saved to the library tagged `theory` (recommended), or
   ephemeral?
4. **Scope of v1**: Phases 1 to 3, with Phase 4 (quiz, progress) later?
