// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { exporter, importer, midi, model, Settings } from '@coderline/alphatab'

import {
  clampCursor,
  insertBar,
  moveRightMutates,
  startCursor,
  toggleNoteEffect,
} from './scoreEdit'
import { autoFinger } from './fingering'
import {
  addGraceNote,
  addTrack,
  drumId,
  duplicateTrack,
  moveTrack,
  setTrackMix,
  copyRange,
  deleteRange,
  DRUM_KIT,
  ensureVoice,
  INSTRUMENTS,
  moveRangeString,
  newSongTex,
  paste,
  rangeBeats,
  removeTrack,
  setBarGrid,
  setBend,
  setCapo,
  setChord,
  setDynamics,
  setSection,
  setSlide,
  setTremolo,
  setTrill,
  setTuning,
  toggleDrumHit,
  transposeRange,
  barSpan,
  deleteBars,
  insertBars,
  moveBars,
  setRepeat,
  setTimeSignatureFrom,
  insertVoicing,
  setFade,
  setFinger,
  setHarmonic,
  setRasgueado,
  setWhammy,
  findNotes,
  replaceNotes,
  autoFingerRange,
} from './scoreOps'

function load(tex: string) {
  const settings = new Settings()
  const imp = new importer.AlphaTexImporter()
  imp.initFromString(tex, settings)
  return { score: imp.readScore(), settings }
}
const GTR = '\\track "G"\n\\staff {tabs}\n\\tuning (E4 B3 G3 D3 A2 E2)\n'
const roundTrip = (score: model.Score, settings: Settings) =>
  importer.ScoreLoader.loadScoreFromBytes(
    new exporter.Gp7Exporter().export(score, settings),
    settings,
  )
const frets = (score: model.Score, bar: number, track = 0, voice = 0) =>
  score.tracks[track]!.staves[0]!.bars[bar]!.voices[voice]!.beats.map((b) =>
    b.isRest ? 'r' : b.notes.map((n) => `${n.string}:${n.fret}`).join(','),
  )

describe('scoreOps: ranges and clipboard', () => {
  it('copies and pastes beats, replacing an empty bar', () => {
    const { score, settings } = load(GTR + '3.6.4 5.6.4 7.6.4 8.6.4 | r.1')
    const c = startCursor()
    const refs = rangeBeats(score, c, { bar: 0, beat: 2 }, { bar: 0, beat: 1 })
    expect(refs).toEqual([
      { bar: 0, beat: 1 },
      { bar: 0, beat: 2 },
    ])
    const clip = copyRange(score, c, refs)!
    expect(clip.kind).toBe('beats')
    paste(score, { ...c, bar: 1, beat: 0 }, clip, settings)
    expect(frets(score, 1)).toEqual(['1:5', '1:7'])
  })

  it('copies whole bars and pastes them as new bars in every track', () => {
    const { score, settings } = load(
      GTR + '3.6.2 5.6.2 | 7.6.1\n\\track "B"\n\\staff {tabs}\n0.4.1 | 2.4.1',
    )
    const c = startCursor()
    const clip = copyRange(
      score,
      c,
      rangeBeats(score, c, { bar: 0, beat: 0 }, { bar: 0, beat: 1 }),
    )!
    expect(clip.kind).toBe('bars')
    paste(score, c, clip, settings)
    expect(score.masterBars.length).toBe(3)
    expect(frets(score, 1)).toEqual(['1:3', '1:5'])
    expect(frets(score, 1, 1)).toEqual(['r'])
    expect(frets(roundTrip(score, settings), 1)).toEqual(['1:3', '1:5'])
  })

  it('deletes a range across bars, leaving rests in emptied bars', () => {
    const { score, settings } = load(GTR + '3.6.2 5.6.2 | 7.6.2 8.6.2')
    const c = startCursor()
    const next = deleteRange(
      score,
      c,
      rangeBeats(score, c, { bar: 0, beat: 1 }, { bar: 1, beat: 1 }),
      settings,
    )
    expect(frets(score, 0)).toEqual(['1:3'])
    expect(frets(score, 1)).toEqual(['r'])
    // Bar 1 now has one beat, so the cursor clamps onto it.
    expect(next).toMatchObject({ bar: 0, beat: 0 })
  })

  it('transposes and moves a range between strings keeping pitch', () => {
    const { score, settings } = load(GTR + '5.6.4 7.5.4 r.2')
    const c = startCursor()
    const refs = rangeBeats(score, c, { bar: 0, beat: 0 }, { bar: 0, beat: 1 })
    transposeRange(score, c, refs, 2, settings)
    expect(frets(score, 0)).toEqual(['1:7', '2:9', 'r'])
    // low E fret 7 (B) -> A string fret 2; A fret 9 (F#) -> D string fret 4
    moveRangeString(score, c, refs, 1, settings)
    expect(frets(score, 0)).toEqual(['2:2', '3:4', 'r'])
  })
})

describe('scoreOps: tracks and songs', () => {
  it('adds guitar, bass and drum tracks with distinct channels, then removes one', () => {
    const { score, settings } = load(GTR + '3.6.1 | r.1')
    addTrack(
      score,
      INSTRUMENTS.find((i) => i.id === 'bass-4')!,
      'Bass',
      settings,
    )
    addTrack(
      score,
      INSTRUMENTS.find((i) => i.id === 'drums')!,
      'Drums',
      settings,
    )
    const ch = score.tracks.map((t) => t.playbackInfo.primaryChannel)
    expect(ch[2]).toBe(9)
    expect(new Set(ch).size).toBe(3)
    expect(score.tracks[1]!.staves[0]!.bars.length).toBe(2)
    const back = roundTrip(score, settings)
    expect(back.tracks.map((t) => t.name)).toEqual(['G', 'Bass', 'Drums'])
    expect(back.tracks[2]!.staves[0]!.isPercussion).toBe(true)
    removeTrack(score, 1, settings)
    expect(score.tracks.map((t) => [t.name, t.index])).toEqual([
      ['G', 0],
      ['Drums', 1],
    ])
  })

  it('retunes (dropping notes on removed strings) and sets the capo', () => {
    const { score, settings } = load(GTR + '(3.1 5.6).1')
    setTuning(score, 0, [43, 38, 33, 28], settings)
    expect(frets(score, 0)).toEqual(['1:5'])
    setCapo(score, 0, 3, settings)
    expect(roundTrip(score, settings).tracks[0]!.staves[0]!.capo).toBe(3)
  })

  it('builds a parseable new song', () => {
    for (const inst of INSTRUMENTS) {
      const { score } = load(
        newSongTex({
          title: 'New "One"',
          artist: 'Me',
          tempo: 90,
          numerator: 3,
          denominator: 4,
          bars: 8,
          instrument: inst,
        }),
      )
      expect(score.title).toBe('New "One"')
      expect(score.masterBars.length).toBe(8)
      expect(score.masterBars[0]!.timeSignatureNumerator).toBe(3)
      expect(score.tracks[0]!.staves[0]!.isPercussion).toBe(!!inst.percussion)
    }
  })
})

describe('scoreOps: notation tools', () => {
  it('applies bends, slides, tremolo, trill, grace, chord, section, dynamics and survives export', () => {
    const { score, settings } = load(GTR + '(3.6 2.5 0.4 0.3 0.2 3.1).4 7.3.4 7.3.4 7.3.4')
    const c = startCursor()
    setChord(score, c, 'G', settings)
    const b1 = { ...c, beat: 1, string: 4 }
    setBend(score, b1, 'bendRelease', settings)
    setSlide(score, b1, 'inBelow', settings)
    setTrill(score, { ...c, beat: 2, string: 4 }, 9, settings)
    setTremolo(score, { ...c, beat: 3 }, 2, settings)
    setDynamics(score, { ...c, beat: 3 }, 'FF', settings)
    const after = addGraceNote(score, { ...c, beat: 3, string: 4 }, 5, settings)
    expect(after.beat).toBe(4)
    setSection(score, 0, 'Intro', settings)

    const back = roundTrip(score, settings)
    const staff = back.tracks[0]!.staves[0]!
    const beats = staff.bars[0]!.voices[0]!.beats
    expect(staff.getChord(beats[0]!.chordId!)?.name).toBe('G')
    expect(staff.getChord(beats[0]!.chordId!)?.strings).toEqual([3, 0, 0, 0, 2, 3])
    expect(beats[1]!.notes[0]!.bendType).toBe(model.BendType.BendRelease)
    expect(beats[1]!.notes[0]!.slideInType).toBe(model.SlideInType.IntoFromBelow)
    expect(beats[2]!.notes[0]!.isTrill).toBe(true)
    expect(beats[3]!.graceType).toBe(model.GraceType.BeforeBeat)
    expect(beats[4]!.tremoloPicking?.marks).toBe(2)
    expect(beats[4]!.dynamics).toBe(model.DynamicValue.FF)
    expect(back.masterBars[0]!.section?.text).toBe('Intro')
    // SMF1 export copes with the bend/trill events.
    const file = new midi.MidiFile()
    new midi.MidiFileGenerator(
      back,
      settings,
      new midi.AlphaSynthMidiFileHandler(file, true),
    ).generate()
    expect(file.toBinary().length).toBeGreaterThan(100)
  })
})

describe('scoreOps: voices and drums', () => {
  it('adds a second voice to every bar', () => {
    const { score, settings } = load(GTR + '3.6.1 | 5.6.1')
    const c = ensureVoice(score, startCursor(), 1, settings)
    expect(c.voice).toBe(1)
    expect(score.tracks[0]!.staves[0]!.bars.every((b) => b.voices.length === 2)).toBe(true)
    expect(roundTrip(score, settings).tracks[0]!.staves[0]!.bars[1]!.voices.length).toBe(2)
  })

  it('grids a drum bar and toggles hits', () => {
    const { score, settings } = load(GTR + 'r.1')
    const t = addTrack(
      score,
      INSTRUMENTS.find((i) => i.id === 'drums')!,
      'Drums',
      settings,
    )
    const c = { ...startCursor(t) }
    setBarGrid(score, c, model.Duration.Eighth, settings)
    expect(score.tracks[t]!.staves[0]!.bars[0]!.voices[0]!.beats.length).toBe(8)
    const kick = DRUM_KIT.find((d) => d.label === 'Kick')!.id
    expect(toggleDrumHit(score, c, 0, kick, settings)).toBe(true)
    toggleDrumHit(score, c, 0, 42, settings)
    toggleDrumHit(score, c, 4, 38, settings)
    expect(toggleDrumHit(score, c, 0, 42, settings)).toBe(false)
    setBarGrid(score, c, model.Duration.Sixteenth, settings)
    const beats = score.tracks[t]!.staves[0]!.bars[0]!.voices[0]!.beats
    expect(beats.length).toBe(16)
    const drums = score.tracks[t]!
    expect(beats[0]!.notes.map((n) => drumId(drums, n))).toEqual([kick])
    expect(beats[8]!.notes.map((n) => drumId(drums, n))).toEqual([38])
    // After a .gp save the hits must still sound as kick/snare (GM 36/38), not
    // whatever sits at that index of the default articulation table.
    const back = roundTrip(score, settings)
    const backDrums = back.tracks[t]!
    const backBeats = backDrums.staves[0]!.bars[0]!.voices[0]!.beats
    expect(drumId(backDrums, backBeats[8]!.notes[0]!)).toBe(38)
    const file = new midi.MidiFile()
    new midi.MidiFileGenerator(
      back,
      settings,
      new midi.AlphaSynthMidiFileHandler(file, true),
    ).generate()
    const keys = file.tracks
      .flatMap((tr) => tr.events)
      .filter((e) => e.type === 0x90 && (e as unknown as { channel: number }).channel === 9)
      .map((e) => (e as unknown as { noteKey: number }).noteKey)
    expect(keys).toEqual([36, 38])
  })
})

describe('scoreOps: track list', () => {
  it('reorders, duplicates and mixes tracks, all surviving a .gp save', () => {
    const { score, settings } = load(
      '\\track "A"\n\\staff {tabs}\n3.6.1 | 5.6.1\n\\track "B"\n\\staff {tabs}\n7.6.1 | 9.6.1',
    )
    moveTrack(score, 1, 0, settings)
    expect(score.tracks.map((t) => [t.name, t.index])).toEqual([
      ['B', 0],
      ['A', 1],
    ])
    const copy = duplicateTrack(score, 0, settings)
    expect(copy).toBe(1)
    expect(score.tracks.map((t) => t.name)).toEqual(['B', 'B (copy)', 'A'])
    expect(frets(score, 1, 1)).toEqual(['1:9'])
    const channels = score.tracks.map((t) => t.playbackInfo.primaryChannel)
    expect(new Set(channels).size).toBe(3)
    setTrackMix(score, 2, { volume: 9, balance: 3 }, settings)
    const back = roundTrip(score, settings)
    expect(back.tracks.map((t) => t.name)).toEqual(['B', 'B (copy)', 'A'])
    expect(frets(back, 0, 1)).toEqual(['1:7'])
    expect([back.tracks[2]!.playbackInfo.volume, back.tracks[2]!.playbackInfo.balance]).toEqual([
      9, 3,
    ])
  })
})

describe('scoreOps: multi-bar operations', () => {
  const four = GTR + '1.6.1 | 2.6.1 | 3.6.1 | 4.6.1'
  const firsts = (score: model.Score) => score.masterBars.map((_, i) => frets(score, i)[0])

  it('inserts and deletes several bars', () => {
    const { score, settings } = load(four)
    expect(insertBars(score, 1, 3, settings)).toBe(2)
    expect(firsts(score)).toEqual(['1:1', '1:2', 'r', 'r', 'r', '1:3', '1:4'])
    deleteBars(score, 4, 2, settings)
    expect(firsts(score)).toEqual(['1:1', '1:2', '1:3', '1:4'])
    deleteBars(score, 0, 10, settings)
    expect(score.masterBars.length).toBe(1)
  })

  it('moves a block of bars, keeping their settings', () => {
    const { score, settings } = load(four)
    score.masterBars[1]!.isRepeatStart = true
    expect(moveBars(score, 1, 2, 1, settings)).toBe(2)
    expect(firsts(score)).toEqual(['1:1', '1:4', '1:2', '1:3'])
    expect(score.masterBars[2]!.isRepeatStart).toBe(true)
    expect(moveBars(score, 2, 3, -5, settings)).toBe(0)
    expect(firsts(score)).toEqual(['1:2', '1:3', '1:1', '1:4'])
    // Still a valid, linked score.
    expect(score.masterBars.map((m) => m.index)).toEqual([0, 1, 2, 3])
    expect(score.masterBars[1]!.previousMasterBar).toBe(score.masterBars[0])
  })

  it('changes the time signature up to the next change', () => {
    const { score, settings } = load(four)
    score.masterBars[3]!.timeSignatureNumerator = 3
    setTimeSignatureFrom(score, 1, 6, 8, settings)
    expect(
      score.masterBars.map((m) => `${m.timeSignatureNumerator}/${m.timeSignatureDenominator}`),
    ).toEqual(['4/4', '6/8', '6/8', '3/4'])
  })

  it('repeats a span N times and spans a selection', () => {
    const { score, settings } = load(four)
    setRepeat(score, 2, 1, 3, settings)
    expect(score.masterBars[1]!.isRepeatStart).toBe(true)
    expect(score.masterBars[2]!.repeatCount).toBe(3)
    setRepeat(score, 1, 2, 1, settings)
    expect(score.masterBars[1]!.isRepeatStart).toBe(false)
    expect(score.masterBars[2]!.repeatCount).toBe(0)
    const c = startCursor()
    expect(barSpan({ ...c, bar: 2 }, [])).toEqual([2, 2])
    expect(
      barSpan(c, [
        { bar: 3, beat: 0 },
        { bar: 1, beat: 2 },
      ]),
    ).toEqual([1, 3])
  })
})

describe('scoreOps: chord voicings', () => {
  it('writes a voicing into the beat with a named diagram', () => {
    const { score, settings } = load(GTR + '3.6.4 5.6.4 7.6.4 8.6.4')
    const c = startCursor()
    insertVoicing(score, c, [-1, 0, 2, 2, 1, 0], 'Am', settings)
    expect(frets(score, 0)[0]).toBe('2:0,3:2,4:2,5:1,6:0')
    const beat = score.tracks[0]!.staves[0]!.bars[0]!.voices[0]!.beats[0]!
    const chord = score.tracks[0]!.staves[0]!.getChord(beat.chordId!)
    expect(chord?.name).toBe('Am')
    expect(chord?.strings).toEqual([0, 1, 2, 2, 0, -1])
    // Survives a save.
    const back = roundTrip(score, settings)
    expect(frets(back, 0)[0]).toBe('2:0,3:2,4:2,5:1,6:0')
  })
})

describe('scoreOps: more techniques', () => {
  it('sets pinch harmonics, whammy, fingering, fades and rasgueado, and saves them', () => {
    const { score, settings } = load(GTR + '5.3.4 7.3.4 | 3.6.4 5.6.4')
    const c = startCursor()
    // alphaTex counts strings from the top: "5.3" is the G string, model string 4.
    const at = { ...c, string: 4 }
    setHarmonic(score, at, model.HarmonicType.Pinch, settings)
    setWhammy(score, at, 'dip', settings)
    setFinger(score, at, model.Fingers.MiddleFinger, settings)
    setFade(score, at, model.FadeType.VolumeSwell, settings)
    const b2 = { ...c, beat: 1, string: 4 }
    setRasgueado(score, b2, model.Rasgueado.Ii, settings)
    const back = roundTrip(score, settings)
    const beats = back.tracks[0]!.staves[0]!.bars[0]!.voices[0]!.beats
    const n = beats[0]!.notes[0]!
    expect(n.harmonicType).toBe(model.HarmonicType.Pinch)
    expect(n.leftHandFinger).toBe(model.Fingers.MiddleFinger)
    expect(beats[0]!.whammyBarType).not.toBe(model.WhammyType.None)
    expect(beats[0]!.whammyBarPoints?.some((p) => p.value < 0)).toBe(true)
    expect(beats[0]!.fade).toBe(model.FadeType.VolumeSwell)
    expect(beats[1]!.rasgueado).toBe(model.Rasgueado.Ii)
    // The same again clears.
    setHarmonic(score, at, model.HarmonicType.Pinch, settings)
    setFade(score, at, model.FadeType.VolumeSwell, settings)
    setWhammy(score, at, 'none', settings)
    const b = score.tracks[0]!.staves[0]!.bars[0]!.voices[0]!.beats[0]!
    expect(b.notes[0]!.harmonicType).toBe(model.HarmonicType.None)
    expect(b.fade).toBe(model.FadeType.None)
    expect(b.whammyBarType).toBe(model.WhammyType.None)
  })
})

describe('scoreOps: find & replace', () => {
  it('finds notes by fret, string, technique and duration, and replaces them', () => {
    // Model strings: alphaTex 6 = low E (model 1), 5 = A (model 2).
    const { score, settings } = load(GTR + '3.6{pm}.4 5.6.4 3.5.8 3.6{pm}.8 5.5.4 | 3.6.4 r.4 r.2')
    const c = startCursor()
    expect(findNotes(score, c, { fret: 3 }).length).toBe(4)
    expect(findNotes(score, c, { fret: 3, string: 1 }).length).toBe(3)
    const pm = findNotes(score, c, { technique: 'palmMute' })
    expect(pm).toEqual([
      { bar: 0, voice: 0, beat: 0, string: 1, note: 0 },
      { bar: 0, voice: 0, beat: 3, string: 1, note: 0 },
    ])
    expect(findNotes(score, c, { duration: model.Duration.Eighth }).length).toBe(2)
    expect(replaceNotes(score, c, pm, { clear: 'palmMute', shift: 2 }, settings)).toBe(2)
    expect(findNotes(score, c, { technique: 'palmMute' })).toEqual([])
    expect(frets(score, 0)).toEqual(['1:5', '1:5', '2:3', '1:5', '2:5'])
    replaceNotes(
      score,
      c,
      findNotes(score, c, { string: 2 }),
      { duration: model.Duration.Half },
      settings,
    )
    expect(score.tracks[0]!.staves[0]!.bars[0]!.voices[0]!.beats[2]!.duration).toBe(
      model.Duration.Half,
    )
  })
})

describe('scoreOps: auto-fingering', () => {
  it('re-fingers a selection without changing the pitches, and saves', () => {
    // A2 C3 E3 (written at the 12th fret of the low E) D3 A3.
    const { score, settings } = load(GTR + '5.6.4 3.5.4 12.6.4 0.4.4 | 2.3.1')
    const c = startCursor()
    const refs = rangeBeats(score, c, { bar: 0, beat: 0 }, { bar: 1, beat: 0 })
    const tunings = score.tracks[0]!.staves[0]!.stringTuning.tunings
    const pitch = (sc: model.Score) =>
      [0, 1].flatMap((bar) =>
        sc.tracks[0]!.staves[0]!.bars[bar]!.voices[0]!.beats.flatMap((b) =>
          b.notes.map((n) => tunings[tunings.length - n.string]! + n.fret),
        ),
      )
    const before = pitch(score)
    expect(autoFingerRange(score, c, refs, {}, settings)).toBeGreaterThan(0)
    expect(pitch(score)).toEqual(before)
    const allFrets = [0, 1].flatMap((bar) =>
      score.tracks[0]!.staves[0]!.bars[bar]!.voices[0]!.beats.flatMap((b) =>
        b.notes.map((n) => n.fret),
      ),
    )
    expect(Math.max(...allFrets)).toBeLessThanOrEqual(7)
    expect(pitch(roundTrip(score, settings))).toEqual(before)
  })
})

describe('score editing regressions (#541)', () => {
  it('turning Tie, Let Ring, Hammer and Slide OFF clears the derived links', () => {
    const { score, settings } = load(GTR + '5.6{h}.4 7.6.4 3.6{lr}.4 3.6{sl}.4 5.6.4')
    const at = (beat: number) => ({ ...startCursor(), beat })
    const note = (beat: number) =>
      score.tracks[0]!.staves[0]!.bars[0]!.voices[0]!.beats[beat]!.notes[0]!

    expect(toggleNoteEffect(score, at(0), 'hammer', settings)).toBe(false)
    expect(note(0).hammerPullDestination).toBeNull()
    expect(note(1).hammerPullOrigin).toBeNull()

    expect(toggleNoteEffect(score, at(2), 'letRing', settings)).toBe(false)
    expect(note(2).beat.isLetRing).toBe(false)

    expect(toggleNoteEffect(score, at(3), 'slide', settings)).toBe(false)
    expect(note(3).slideTarget).toBeNull()

    // Tie on then off: the destination keeps its own fret and is no longer linked.
    expect(toggleNoteEffect(score, at(1), 'tie', settings)).toBe(true)
    expect(toggleNoteEffect(score, at(1), 'tie', settings)).toBe(false)
    expect(note(1).tieOrigin).toBeNull()
    expect(note(0).tieDestination).toBeNull()
  })

  it('autoFinger returns nothing for an empty selection', () => {
    expect(autoFinger([64, 59, 55, 50, 45, 40], [])).toEqual([])
    const { score, settings } = load(GTR + 'r.1')
    expect(autoFingerRange(score, startCursor(), [{ bar: 0, beat: 0 }], {}, settings)).toBe(0)
  })

  it('keeps Beat.noteStringLookup consistent when moving notes across strings', () => {
    const { score, settings } = load(GTR + '(7.6 7.5).4')
    const c = startCursor()
    moveRangeString(score, c, [{ bar: 0, beat: 0 }], 1, settings)
    const beat = score.tracks[0]!.staves[0]!.bars[0]!.voices[0]!.beats[0]!
    expect(beat.notes.map((n) => n.string).sort()).toEqual([2, 3])
    expect(beat.hasNoteOnString(2)).toBe(true)
    expect(beat.hasNoteOnString(3)).toBe(true)
    expect(beat.hasNoteOnString(1)).toBe(false)
  })

  it('clamps the cursor after the drum grid shrinks and on empty scores', () => {
    const { score, settings } = load(GTR + '1.1.4 1.1.4 1.1.4 1.1.4')
    const c = { ...startCursor(), beat: 3 }
    const next = setBarGrid(score, c, model.Duration.Quarter, settings)
    expect(next.beat).toBeLessThan(score.tracks[0]!.staves[0]!.bars[0]!.voices[0]!.beats.length)
    expect(clampCursor(new model.Score(), startCursor())).toEqual(startCursor())
  })

  it('new bars match the busiest bar voice count', () => {
    const { score, settings } = load(GTR + '1.1.1 | 1.1.1')
    ensureVoice(score, startCursor(), 1, settings)
    insertBar(score, 1, settings)
    expect(score.tracks[0]!.staves[0]!.bars[2]!.voices.length).toBeGreaterThanOrEqual(2)
  })
})

describe('cursor navigation (#542)', () => {
  it('stepping onto an existing beat is not a score edit', () => {
    const { score } = load(GTR + '3.6.4 5.6.4 r.2 | 3.6.1')
    expect(moveRightMutates(score, startCursor())).toBe(false)
    // Last beat of the last bar is full, so stepping on would append a bar.
    expect(moveRightMutates(score, { ...startCursor(), bar: 1, beat: 0 })).toBe(true)
  })
})

describe('paste carries chord names across songs (PR #556 review)', () => {
  it('registers the copied chord in the destination staff', () => {
    const a = load(GTR + '0.6{ch "Em"}.4 0.6.4 0.6.4 0.6.4')
    const clip = copyRange(a.score, startCursor(), [{ bar: 0, beat: 0 }])!
    const b = load(GTR + '3.6.4 3.6.4 3.6.4 3.6.4')
    paste(b.score, startCursor(), clip, b.settings)
    const staff = b.score.tracks[0]!.staves[0]!
    const beat = staff.bars[0]!.voices[0]!.beats[0]!
    expect(beat.chordId).not.toBeNull()
    expect(staff.hasChord(beat.chordId!)).toBe(true)
    expect(beat.chord?.name).toBe('Em')
  })
})
