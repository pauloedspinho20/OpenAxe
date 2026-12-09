/**
 * THEORY sub-view (issue #519): pick a scale, chord or progression, see it on
 * the neck or keyboard, hear it, and send it to the tabs engine as a generated
 * AlphaTex song to play, loop and practise. Sheet lays a whole family out on
 * one printable page.
 */
import { ButtonGroup, HardwareButton, Select, Stepper } from '@openaxe/ui'
import { useMemo, useRef, useState } from 'react'

import { STATUSES } from '../library'
import type { LearnStatus } from '../mediaDb'
import { useMediaStore } from '../mediaStore'
import { ChordDiagram } from '../tabs/ChordLibrary'
import { nameChord, QUALITIES, voicings } from '../tabs/chords'
import { FretNeck, type NeckHighlight } from '../tabs/FretboardPanel'
import { openPitches, type FretPos } from '../tabs/fretboard'
import { INSTRUMENTS, tuningLabel, tuningPresets } from '../tabs/scoreOps'
import tab from '../tabs/TabWorkspace.module.css'
import { THEORY_TAG } from '../mediaViews'
import { chordSteps, runSteps } from './audition'
import {
  backingTex,
  COMP_INSTRUMENTS,
  KEY_STEPS,
  STYLES,
  type CompInstrument,
  type StyleId,
} from './backing'
import { ChartBuilder } from './ChartBuilder'
import {
  chartSeconds,
  chartText,
  chordBeats,
  parseChart,
  parseChord,
  transposeChart,
} from './chart'
import { chordToneLabels, chordToneNames, invert, INVERSION_NAMES } from './chordTones'
import {
  chordSheetTex,
  PATTERNS,
  pianoChordTex,
  pianoScaleTex,
  practiceOrder,
  scaleExerciseTex,
  type Direction,
  type Pattern,
  type Rhythm,
  type Strum,
} from './generate'
import {
  diatonicChords,
  jamFor,
  PROGRESSIONS,
  progressionChords,
  relativeKey,
  scalesForChord,
} from './harmony'
import { allNotes, arpeggioPath, pitchSet, positionBoxes } from './neck'
import { PianoKeys } from './PianoKeys'
import { parseRoot, pc, ROOT_NAMES } from './pitch'
import { formulaSteps, scaleById, scaleNotes, SCALES_BY_GROUP, scalesContaining } from './scales'
import {
  buildSheet,
  familyById,
  memberLabel,
  SHEET_FAMILIES,
  sheetFileName,
  sheetHtml,
} from './sheet'
import styles from './TheoryView.module.css'
import { groupTunings } from './tunings'
import { useAudition, type LitStep } from './useAudition'
import { theoryLink } from './shareLink'
import { useStored } from './useStored'
import { EarTrainer } from './EarTrainer'
import type { ListenStep } from './listen'
import { useListen } from './useListen'
import { isMidiSupported, requestMidiAccess } from '../../midi/midiAccess'
import { useMidiStore } from '../../state/midiStore'

type Mode = 'scales' | 'chords' | 'progressions' | 'sheet' | 'ear'
const MODES: readonly Mode[] = ['scales', 'chords', 'progressions', 'sheet', 'ear']
type Labels = 'degrees' | 'notes'

const GUITARS = INSTRUMENTS.filter((i) => i.tunings.length > 0)
/** Everything the theory tools can show: fretted instruments and keyboards. */
const CHOICES = INSTRUMENTS.filter((i) => !i.percussion)
const FRETS = 22
const rootPc = (name: string) => parseRoot(name)?.pc ?? 0
/** Keyboard root near middle C, as the piano exercises write it. */
const keysRoot = (p: number) => 60 + (p > 6 ? p - 12 : p)
const posId = (p: FretPos) => `${p.string}:${p.fret}`
const plain = (label: string) => label.replace(/ \(.*\)/, '')
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

export function TheoryView({ onStudy }: { onStudy: (itemId: string) => void }) {
  const [mode, setMode] = useStored<Mode>('mode', 'scales', (v) => MODES.includes(v))
  const [instrumentId, setInstrumentId] = useStored('instrument', GUITARS[0]!.id, (v) =>
    CHOICES.some((i) => i.id === v),
  )
  const instrument = CHOICES.find((i) => i.id === instrumentId)!
  const keys = instrument.tunings.length === 0
  // A keyboard has no strings; the guitar maths below keeps a standard neck so hooks stay valid.
  const baseTunings = keys ? GUITARS[0]!.tunings : instrument.tunings
  const presets = useMemo(() => tuningPresets(baseTunings.length), [baseTunings])
  const tuningGroups = useMemo(
    () => groupTunings(presets, /bass/i.test(instrument.label) ? 'Bass' : 'Guitar'),
    [presets, instrument.label],
  )
  const [tuningKey, setTuningKey] = useStored('tuning', '')
  // Presets are keyed by name: two can share notes (Standard and Nashville).
  const tunings = presets.find((p) => p.name === tuningKey)?.tunings ?? baseTunings
  const defaultPreset =
    presets.find((p) => p.tunings.join() === baseTunings.join())?.name ?? presets[0]?.name ?? ''
  const [capo, setCapo] = useStored('capo', 0)
  const [root, setRoot] = useStored('root', 'A', (v) =>
    (ROOT_NAMES as readonly string[]).includes(v),
  )
  const [labels, setLabels] = useStored<Labels>('labels', 'degrees')
  // Scales
  const [scaleId, setScaleId] = useStored('scale', 'minor-pentatonic', (v) => !!scaleById(v))
  const [position, setPosition] = useState(0) // 0 = all notes, n = box n
  const [rhythm, setRhythm] = useStored<Rhythm>('rhythm', 8)
  const [direction, setDirection] = useStored<Direction>('direction', 'updown')
  const [pattern, setPattern] = useStored<Pattern>('pattern', 'straight', (v) =>
    PATTERNS.some((x) => x.id === v),
  )
  const [octaves, setOctaves] = useStored('octaves', 1)
  // Chords
  const [quality, setQuality] = useStored('quality', 'm7', (v) => QUALITIES.some((q) => q.id === v))
  const [voicingKey, setVoicingKey] = useState('')
  const [inversion, setInversion] = useStored('inversion', 0)
  const [chordView, setChordView] = useStored<'shape' | 'arpeggio'>('chordView', 'shape')
  const [style, setStyle] = useStored<Strum>('strum', 'strum')
  const [tempo, setTempo] = useStored('tempo', 90)
  // Progressions
  const [chart, setChart] = useStored('chart', 'Am7 | D7 | Gmaj7 | Cmaj7 | F#m7b5 | B7 | Em7 | Em7')
  const [backStyle, setBackStyle] = useStored<StyleId>('backStyle', 'swing', (v) =>
    STYLES.some((x) => x.id === v),
  )
  const [comp, setComp] = useStored<CompInstrument>('comp', 'piano', (v) =>
    COMP_INSTRUMENTS.some((x) => x.id === v),
  )
  const [choruses, setChoruses] = useStored('choruses', 4)
  const [keyStep, setKeyStep] = useStored('keyStep', 0, (v) => KEY_STEPS.some((k) => k.semis === v))
  const [backTempo, setBackTempo] = useStored(
    'backTempo',
    STYLES.find((s) => s.id === 'swing')!.tempo,
  )
  // Sheet
  const [familyId, setFamilyId] = useStored('family', 'sevenths', (v) => !!familyById(v))
  const [sheetLayout, setSheetLayout] = useStored<'family' | 'keys'>('sheetLayout', 'family')
  const [sheetMember, setSheetMember] = useState('')
  const sheetFrame = useRef<HTMLIFrameElement>(null)

  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { play, stop, lit, playing } = useAudition()

  // Frets are written from the capo, so fold it into the tuning for the maths.
  const sounding = useMemo(() => tunings.map((p) => p + capo), [tunings, capo])
  const open = useMemo(() => openPitches(sounding), [sounding])
  const scale = useMemo(() => scaleById(scaleId)!, [scaleId])
  const rootNumber = rootPc(root)
  const minorKey = scale.id === 'minor' || scale.id.includes('minor')

  const notes = useMemo(() => scaleNotes(root, scale), [root, scale])
  const set = useMemo(
    () =>
      pitchSet(
        rootNumber,
        notes.map((n) => ({ pc: n.pc, label: n.degree.label })),
      ),
    [notes, rootNumber],
  )
  const perString = scale.degrees.length <= 6 ? 2 : 3
  const boxes = useMemo(
    () => positionBoxes(sounding, set, perString, FRETS),
    [sounding, set, perString],
  )
  const chosenBox = position > 0 ? boxes[position - 1] : undefined

  const list = useMemo(
    () => voicings(tunings, pc(rootNumber - capo), quality),
    [tunings, rootNumber, capo, quality],
  )
  const voicing = list.find((v) => v.frets.join(',') === voicingKey) ?? list[0]
  const chordLabel = `${root}${quality}`
  const chordIntervals = useMemo(
    () => QUALITIES.find((q) => q.id === quality)?.intervals ?? [],
    [quality],
  )
  const toneLabels = useMemo(() => chordToneLabels(chordIntervals), [chordIntervals])
  const toneNames = useMemo(() => chordToneNames(root, chordIntervals), [root, chordIntervals])
  const keyVoicing = useMemo(
    () => invert(chordIntervals, inversion).map((i) => keysRoot(rootNumber) + i),
    [chordIntervals, inversion, rootNumber],
  )

  /** Pitch class -> what to print on a scale or chord tone. */
  const scaleText = useMemo(
    () =>
      new Map(
        notes.map((n) => [
          n.pc,
          labels === 'notes' ? n.name : n.degree.label === '1' ? 'R' : n.degree.label,
        ]),
      ),
    [notes, labels],
  )
  const chordText = useMemo(
    () =>
      new Map(
        chordIntervals.map((i, k) => [
          pc(rootNumber + i),
          labels === 'notes' ? toneNames[k]! : toneLabels[k]!,
        ]),
      ),
    [chordIntervals, rootNumber, labels, toneNames, toneLabels],
  )

  // Triads built on each degree of a seven-note scale, with a first fingering each.
  const keyChords = useMemo(
    () =>
      diatonicChords(root, scale.id).flatMap((c) => {
        const rootName = ROOT_NAMES.find((r) => parseRoot(r)?.pc === c.root)
        const known = QUALITIES.some((q) => q.id === c.quality)
        if (!rootName) return []
        const frets = known ? voicings(tunings, pc(c.root - capo), c.quality)[0]?.frets : undefined
        return [{ ...c, rootName, playable: known && (keys || !!frets), frets }]
      }),
    [root, scale.id, tunings, capo, keys],
  )

  const fitScales = useMemo(() => scalesForChord(root, chordIntervals), [root, chordIntervals])

  const parsed = useMemo(() => parseChart(chart), [chart])
  const backStyleDef = STYLES.find((x) => x.id === backStyle)!
  const family = familyById(familyId)!
  const member = family.members.includes(sheetMember) ? sheetMember : family.members[0]!
  const sheet =
    mode === 'sheet'
      ? buildSheet({
          familyId,
          root,
          tunings: sounding,
          capo,
          tuningLabel: tuningLabel(tunings),
          display: keys ? 'piano' : 'guitar',
          member: sheetLayout === 'keys' ? member : undefined,
        })
      : null
  const sheetDoc = sheet ? sheetHtml(sheet) : ''
  const printSheet = () => {
    const w = sheetFrame.current?.contentWindow
    w?.focus()
    w?.print()
  }
  const downloadSheet = () => {
    if (!sheet) return
    const url = URL.createObjectURL(new Blob([sheetDoc], { type: 'text/html' }))
    const a = document.createElement('a')
    a.href = url
    a.download = sheetFileName(sheet)
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const highlight: NeckHighlight[] = useMemo(() => {
    if (mode === 'scales') {
      const marks = chosenBox ?? allNotes(sounding, set, FRETS)
      return marks.map((m) => ({
        ...m,
        degree: scaleText.get(pc(open[m.string]! + m.fret)) ?? m.degree,
      }))
    }
    if (mode === 'chords' && chordView === 'arpeggio') {
      const tones = pitchSet(
        rootNumber,
        [...chordText].map(([p, label]) => ({ pc: p, label })),
      )
      return allNotes(sounding, tones, FRETS)
    }
    if (mode === 'chords' && voicing)
      return voicing.frets.flatMap((f, i) => {
        if (f < 0) return []
        const string = i + 1
        const p = pc(open[string]! + f)
        return [{ string, fret: f, degree: chordText.get(p) ?? '?', root: p === rootNumber }]
      })
    return []
  }, [mode, chosenBox, sounding, set, voicing, rootNumber, open, scaleText, chordText, chordView])

  const litPositions = useMemo(
    () =>
      [...lit].flatMap((id) => {
        const m = /^(\d+):(\d+)$/.exec(id)
        return m ? [{ string: Number(m[1]), fret: Number(m[2]) }] : []
      }),
    [lit],
  )
  // Name a chord: the notes clicked on the neck ("string:fret") or keys (MIDI).
  const [picked, setPicked] = useState<string[]>([])
  const pickedPositions = picked.flatMap((id) => {
    const m = /^(\d+):(\d+)$/.exec(id)
    return !keys && m ? [{ string: Number(m[1]), fret: Number(m[2]) }] : []
  })
  const pickedPitches = keys
    ? picked.filter((id) => /^\d+$/.test(id)).map(Number)
    : pickedPositions.map((p) => open[p.string]! + p.fret)
  const pickedName = nameChord(pickedPitches)
  const pickedScales =
    pickedPitches.length > 1
      ? scalesContaining(pickedPitches, pc(pickedPitches[0]!)).slice(0, 6)
      : []
  const pickedNotes = [...pickedPitches]
    .sort((a, b) => a - b)
    .map((m) => ROOT_NAMES[pc(m)])
    .join(' ')
  const litKeys = useMemo(
    () => new Set([...lit].flatMap((id) => (/^\d+$/.test(id) ? [Number(id)] : []))),
    [lit],
  )

  /** What "Play" sounds: the exercise as written, or the chord, or one chorus of the chart. */
  const preview = (): { steps: LitStep[]; timbre: 'pluck' | 'keys' } | null => {
    const gap = Math.max(0.09, 60 / tempo / (rhythm / 4))
    if (mode === 'scales') {
      if (keys) {
        const r = keysRoot(rootNumber)
        const up: number[] = []
        for (let k = 0; k < octaves; k++)
          up.push(r + 12 * k, ...notes.slice(1).map((n) => r + 12 * k + pc(n.pc - rootNumber)))
        up.push(r + 12 * octaves)
        const run = practiceOrder(up, direction, pattern)
        return {
          steps: runSteps(run, gap).map((s) => ({ ...s, ids: s.notes.map(String) })),
          timbre: 'keys',
        }
      }
      const box = chosenBox ?? boxes[0]
      if (!box) return null
      const up = [...box].sort((a, b) => open[a.string]! + a.fret - (open[b.string]! + b.fret))
      const run = practiceOrder(up, direction, pattern)
      return {
        steps: runSteps(
          run.map((n) => open[n.string]! + n.fret),
          gap,
        ).map((s, i) => ({ ...s, ids: [posId(run[i]!)] })),
        timbre: 'pluck',
      }
    }
    if (mode === 'chords') {
      if (keys) {
        const steps = chordSteps(keyVoicing, 0).map((s) => ({ ...s, ids: s.notes.map(String) }))
        return { steps, timbre: 'keys' }
      }
      if (chordView === 'arpeggio') {
        const gap = Math.max(0.12, 60 / tempo / 2)
        const path = arpeggioPath(sounding, new Set(chordText.keys()), rootNumber)
        const steps = path.map((p, i) => ({
          notes: [open[p.string]! + p.fret],
          at: i * gap,
          length: gap * 1.6,
          ids: [posId(p)],
        }))
        return steps.length ? { steps, timbre: 'pluck' } : null
      }
      if (!voicing) return null
      const pos = voicing.frets.flatMap((f, i) => (f < 0 ? [] : [{ string: i + 1, fret: f }]))
      const steps = chordSteps(pos.map((p) => open[p.string]! + p.fret)).map((s, i) => ({
        ...s,
        ids: [posId(pos[i]!)],
      }))
      return { steps, timbre: 'pluck' }
    }
    if (mode === 'progressions' && parsed.bars.length) {
      const beat = 60 / backTempo
      const steps: LitStep[] = []
      parsed.bars.forEach((bar, b) => {
        let at = b * 4 * beat
        const beats = chordBeats(bar.chords.length)
        bar.chords.forEach((c, k) => {
          const r = 48 + c.root
          const notesOf = c.intervals.map((i) => r + i)
          if (c.bass !== null) notesOf.unshift(36 + c.bass)
          steps.push({ notes: notesOf, at, length: beats[k]! * beat * 0.95, ids: [`bar:${b}`] })
          at += beats[k]! * beat
        })
      })
      return { steps, timbre: 'keys' }
    }
    return null
  }
  const togglePlay = () => {
    if (playing) return stop()
    const p = preview()
    if (p) play(p.steps, p.timbre)
  }
  const hearFret = (pos: FretPos) => {
    play([{ notes: [open[pos.string]! + pos.fret], at: 0, length: 1.2, ids: [posId(pos)] }])
    // One note per string, like a real chord shape; clicking it again lifts it.
    const id = posId(pos)
    setPicked((ids) =>
      ids.includes(id)
        ? ids.filter((x) => x !== id)
        : [...ids.filter((x) => !x.startsWith(`${pos.string}:`)), id],
    )
  }
  const hearKey = (midi: number) => {
    play([{ notes: [midi], at: 0, length: 1.2, ids: [String(midi)] }], 'keys')
    const id = String(midi)
    setPicked((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]))
  }

  const switchMode = (m: Mode) => {
    stop()
    setError(null)
    setMode(m)
  }

  /** What "Study in tabs" would write: the song title and a settings-specific file name. */
  const plan = (() => {
    const bits: string[] = [`${mode === 'progressions' ? backTempo : tempo}bpm`]
    if (!keys && capo > 0) bits.push(`capo ${capo}`)
    if (!keys && tuningKey && tuningKey !== defaultPreset)
      bits.push(tuningKey.replace(/^(Guitar|Bass) | Tuning$/g, '').replace(/\s+/g, ''))
    let title = ''
    if (mode === 'scales') {
      if (!keys && !(chosenBox ?? boxes[0])) return null
      const where = keys
        ? `piano${octaves > 1 ? ' 2 octaves' : ''}`
        : chosenBox
          ? `position ${position}`
          : 'all positions'
      title = `${root} ${plain(scale.label).toLowerCase()} · ${where}`
      const p = pattern === 'straight' ? '' : ` ${PATTERNS.find((x) => x.id === pattern)!.label}`
      bits.unshift(`${rhythm === 4 ? '4ths' : rhythm === 8 ? '8ths' : '16ths'} ${direction}${p}`)
    } else if (mode === 'chords') {
      if (!keys && !voicing) return null
      const how = keys
        ? `piano${inversion ? ` ${INVERSION_NAMES[inversion]!.toLowerCase()}` : ''}`
        : voicing!.shape
      title = `${chordLabel} chord · ${how}`
      bits.unshift(style)
    } else if (mode === 'progressions') {
      if (!parsed.bars.length) return null
      const first = parsed.bars
        .slice(0, 3)
        .map((b) => b.chords[0]!.symbol)
        .join(' ')
      title = `${plain(backStyleDef.label)} backing · ${first}`
      let h = 0
      for (const ch of `${chart}|${comp}`) h = (h * 31 + ch.charCodeAt(0)) >>> 0
      bits.unshift(`${choruses}x`, comp, h.toString(36))
      if (keyStep && choruses > 1) bits.unshift(`key ${keyStep > 0 ? '+' : ''}${keyStep} each`)
    } else return null
    return { title, fileName: `${title} · ${bits.join(' ')}.atex` }
  })()
  const items = useMediaStore((st) => st.items)
  const existing = plan ? items.find((i) => i.fileName === plan.fileName) : undefined

  const texFor = (title: string): string => {
    const header = { title, tempo, tunings, capo, program: instrument.program }
    if (mode === 'progressions')
      return backingTex({
        title,
        tempo: backTempo,
        style: backStyle,
        bars: parsed.bars,
        choruses,
        comp,
        keyStep,
      })
    if (mode === 'scales')
      return keys
        ? pianoScaleTex({
            title,
            tempo,
            program: instrument.program,
            rootPc: rootNumber,
            semitones: notes.slice(1).map((n) => pc(n.pc - rootNumber)),
            rhythm,
            direction,
            pattern,
            octaves,
          })
        : scaleExerciseTex({
            ...header,
            boxes: chosenBox ? [chosenBox] : boxes,
            rhythm,
            direction,
            pattern,
          })
    return keys
      ? pianoChordTex({
          title,
          tempo,
          program: instrument.program,
          chords: Array.from({ length: 4 }, () => ({
            rootPc: rootNumber,
            intervals: invert(chordIntervals, inversion),
            name: chordLabel,
          })),
          style,
        })
      : chordSheetTex({
          ...header,
          chords: Array.from({ length: 4 }, () => ({
            root: rootNumber,
            quality,
            voicing: voicing!,
            name: chordLabel,
          })),
          style,
        })
  }

  const study = async () => {
    if (!plan) return
    const { title, fileName: name } = plan
    stop()
    setError(null)
    setBusy(true)
    try {
      const tex = texFor(title)
      if (!tex) throw new Error('Nothing to write for these settings.')
      const s = useMediaStore.getState()
      const added = await s.importFiles([new File([tex], name, { type: 'text/plain' })])
      const item = added[0] ?? useMediaStore.getState().items.find((i) => i.fileName === name)
      if (!item) throw new Error('The library did not accept the generated file.')
      const want = [THEORY_TAG, ...(mode === 'progressions' ? ['backing'] : [])]
      const tags = item.tags ?? []
      if (want.some((t) => !tags.includes(t)))
        await s.updateItem(item.id, { tags: [...new Set([...tags, ...want])] })
      await s.open(item.id)
      onStudy(item.id)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const canPlay =
    (mode === 'scales' && (keys || boxes.length > 0)) ||
    (mode === 'chords' && (keys || !!voicing || chordView === 'arpeggio')) ||
    (mode === 'progressions' && parsed.bars.length > 0)
  // ── Listen: play it yourself, each note lit and checked (issue #522) ──
  const listenSteps: ListenStep[] | null = (() => {
    if (mode !== 'scales' && mode !== 'chords') return null
    const p = preview()
    if (!p) return null
    // A chord shape is one step: every tone, in any order (one string at a time is fine).
    if (mode === 'chords' && (keys || chordView !== 'arpeggio'))
      return [{ notes: p.steps.flatMap((x) => x.notes), ids: p.steps.flatMap((x) => x.ids) }]
    return p.steps.map((x) => ({ notes: x.notes, ids: x.ids }))
  })()
  const listenKey = (listenSteps ?? [])
    .map((x) => `${x.notes.join('.')}:${x.ids.join('.')}`)
    .join('|')
  const listen = useListen(listenSteps, listenKey)
  const listening = listen.on && !!listenSteps
  const checker = listening ? listen.check : null
  const idPitch = (id: string) => {
    const m = /^(\d+):(\d+)$/.exec(id)
    return m ? open[Number(m[1])]! + Number(m[2]) : Number(id)
  }
  // What to play next: the current step's notes not heard yet.
  const nextIds = checker?.current
    ? checker.current.ids.filter((id) => checker.missing.includes(pc(idPitch(id))))
    : []
  const nextPositions = keys
    ? []
    : nextIds.flatMap((id) => {
        const m = /^(\d+):(\d+)$/.exec(id)
        return m ? [{ string: Number(m[1]), fret: Number(m[2]) }] : []
      })
  // The note just heard, where it sits: in its step, else anywhere it is marked.
  const heardPositions = (() => {
    const h = listening ? listen.heard : null
    if (!h || keys) return []
    const id =
      h.stepIds.find((x) => pc(idPitch(x)) === pc(h.pitch)) ??
      highlight.map(posId).find((x) => idPitch(x) === h.pitch)
    const m = id ? /^(\d+):(\d+)$/.exec(id) : null
    return m ? [{ string: Number(m[1]), fret: Number(m[2]) }] : []
  })()
  const heardKeys = listening && listen.heard && keys ? [listen.heard.pitch] : []
  const listenButton = (mode === 'scales' || mode === 'chords') && (
    <HardwareButton
      size="small"
      label={listening ? 'Stop listening' : 'Listen'}
      active={listening}
      tone="on"
      disabled={!listenSteps}
      title="Play it yourself on a MIDI keyboard or your guitar: each note lights up and is checked"
      onClick={() => {
        if (!listening) {
          stop()
          if (isMidiSupported() && useMidiStore.getState().permission !== 'granted')
            void requestMidiAccess()
        }
        listen.toggle()
      }}
    />
  )
  const listenPanel = checker && (
    <div className={styles.listen} role="status" aria-label="Listen mode">
      {listen.sources.length === 0 ? (
        <span className={styles.warn}>
          Nothing to hear yet: connect a MIDI keyboard, or power on with your guitar&apos;s input
          device.
        </span>
      ) : (
        <span className={styles.dim}>
          Hearing{' '}
          {listen.sources.map((x) => (x === 'midi' ? 'MIDI keyboard' : 'guitar')).join(' + ')}
        </span>
      )}
      {checker.done ? (
        <>
          <strong>{checker.misses === 0 ? 'Clean run!' : 'Done'}</strong>
          <span>
            {checker.steps.length} {checker.steps.length === 1 ? 'chord' : 'notes'} ·{' '}
            {checker.misses} {checker.misses === 1 ? 'miss' : 'misses'} · {checker.accuracy}%
            {checker.seconds !== null && ` · ${checker.seconds.toFixed(1)} s`}
          </span>
          <HardwareButton size="small" label="Again" onClick={listen.again} />
        </>
      ) : (
        <>
          {checker.steps.length > 1 && (
            <span>
              {checker.index + 1} / {checker.steps.length}
            </span>
          )}
          <strong>Play {checker.missing.map((p) => ROOT_NAMES[p]).join(' ')}</strong>
          {checker.misses > 0 && (
            <span>
              {checker.misses} {checker.misses === 1 ? 'miss' : 'misses'}
            </span>
          )}
          {listen.heard?.event === 'miss' && (
            <span className={styles.warn}>
              {ROOT_NAMES[pc(listen.heard.pitch)]} isn&apos;t next
            </span>
          )}
        </>
      )}
    </div>
  )

  const playButton = (
    <HardwareButton
      size="small"
      label={playing ? 'Stop' : mode === 'progressions' ? 'Preview chords' : 'Play'}
      active={playing}
      tone="on"
      disabled={!canPlay}
      title={
        mode === 'progressions'
          ? 'Hear one pass of the chart'
          : 'Hear it (click a fret or key to hear one note)'
      }
      onClick={togglePlay}
    />
  )
  /** Scales → Progressions: a backing in this key that suits the scale. */
  const jam = () => {
    const pick = jamFor(scale.id, minorKey)
    const p = PROGRESSIONS.find((x) => x.id === pick.progression)
    if (!p) return
    setChart(chartText(progressionChords(root, p).map((c) => c.name)))
    setBackStyle(pick.style)
    setBackTempo(STYLES.find((x) => x.id === pick.style)!.tempo)
    switchMode('progressions')
  }
  const labelsToggle = (
    <ButtonGroup
      mode="radiogroup"
      label="Labels"
      size="small"
      value={labels}
      onChange={setLabels}
      items={[
        { value: 'degrees', label: 'Degrees' },
        { value: 'notes', label: 'Notes' },
      ]}
    />
  )

  const modeTabs = (
    <ButtonGroup
      mode="radiogroup"
      label="Theory mode"
      value={mode}
      onChange={switchMode}
      items={[
        { value: 'scales', label: 'Scales' },
        { value: 'chords', label: 'Chords' },
        { value: 'progressions', label: 'Progressions' },
        { value: 'sheet', label: 'Sheet' },
        { value: 'ear', label: 'Ear' },
      ]}
    />
  )

  if (mode === 'ear')
    return (
      <div className={styles.theory} data-tour="theory-view">
        <div className={styles.layout}>
          <aside className={styles.controls} aria-label="Theory controls">
            <div className={styles.controlCol}>{modeTabs}</div>
          </aside>
          <EarTrainer />
        </div>
      </div>
    )

  return (
    <div className={styles.theory} data-tour="theory-view">
      <div className={styles.layout}>
        <aside className={styles.controls} aria-label="Theory controls">
          <div className={styles.controlCol}>
            {modeTabs}
            {!(mode === 'sheet' && sheetLayout === 'keys') && (
              <div
                className={styles.roots}
                role="group"
                aria-label={mode === 'progressions' ? 'Key' : 'Root note'}
              >
                {ROOT_NAMES.map((r) => (
                  <HardwareButton
                    key={r}
                    size="small"
                    label={r}
                    active={r === root}
                    title={mode === 'progressions' ? `Key of ${r}` : `Root ${r}`}
                    onClick={() => {
                      stop()
                      setRoot(r)
                      setVoicingKey('')
                    }}
                  />
                ))}
              </div>
            )}
            {mode === 'scales' && (
              <Select
                value={scaleId}
                onChange={(e) => {
                  setScaleId(e.target.value)
                  setPosition(0)
                }}
                label="Scale"
              >
                {SCALES_BY_GROUP.map((g) => (
                  <optgroup key={g.id} label={g.label}>
                    {g.scales.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </Select>
            )}
            {mode === 'chords' && (
              <Select
                value={quality}
                onChange={(e) => {
                  setQuality(e.target.value)
                  setVoicingKey('')
                  setInversion(0)
                }}
                label="Chord"
              >
                {QUALITIES.map((q) => (
                  <option key={q.id} value={q.id}>
                    {q.label}
                  </option>
                ))}
              </Select>
            )}
            {mode === 'sheet' && (
              <>
                <Select
                  value={sheetLayout}
                  onChange={(e) => setSheetLayout(e.target.value as 'family' | 'keys')}
                  label="Layout"
                >
                  <option value="family">Whole family in one key</option>
                  <option value="keys">One chord or scale in all 12 keys</option>
                </Select>
                <Select
                  value={familyId}
                  onChange={(e) => setFamilyId(e.target.value)}
                  label="Family"
                >
                  {(['chords', 'scales'] as const).map((kind) => (
                    <optgroup key={kind} label={kind === 'chords' ? 'Chords' : 'Scales'}>
                      {SHEET_FAMILIES.filter((f) => f.kind === kind).map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.label.replace(/^\w+: /, '').replace(/^./, (c) => c.toUpperCase())}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </Select>
                {sheetLayout === 'keys' && (
                  <Select
                    value={member}
                    onChange={(e) => setSheetMember(e.target.value)}
                    label={family.kind === 'chords' ? 'Chord' : 'Scale'}
                  >
                    {family.members.map((m) => (
                      <option key={m} value={m}>
                        {memberLabel(family.kind, m)}
                      </option>
                    ))}
                  </Select>
                )}
              </>
            )}
            {mode === 'progressions' && (
              <>
                <Select
                  value=""
                  onChange={(e) => {
                    const p = PROGRESSIONS.find((x) => x.id === e.target.value)
                    if (p) setChart(chartText(progressionChords(root, p).map((c) => c.name)))
                  }}
                  label="Progression"
                >
                  <option value="">Load progression…</option>
                  {PROGRESSIONS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </Select>
                <Stepper
                  label="Transpose"
                  value="± semitone"
                  onDecrement={() => setChart((c) => transposeChart(c, -1))}
                  onIncrement={() => setChart((c) => transposeChart(c, 1))}
                  decrementLabel="Transpose down a semitone"
                  incrementLabel="Transpose up a semitone"
                  decrementDisabled={!parsed.bars.length}
                  incrementDisabled={!parsed.bars.length}
                />
              </>
            )}
            {mode !== 'progressions' && (
              <>
                <Select
                  value={instrumentId}
                  onChange={(e) => {
                    stop()
                    setInstrumentId(e.target.value)
                    setTuningKey('')
                    setPosition(0)
                    setVoicingKey('')
                  }}
                  label="Instrument"
                >
                  {CHOICES.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.label}
                    </option>
                  ))}
                </Select>
                {!keys && (
                  <>
                    <Select
                      value={tuningKey || defaultPreset}
                      onChange={(e) => {
                        setTuningKey(e.target.value)
                        setPosition(0)
                        setVoicingKey('')
                      }}
                      label="Tuning"
                    >
                      {tuningGroups.map((g) => (
                        <optgroup key={g.label} label={g.label}>
                          {g.options.map((o) => (
                            <option key={o.preset.name} value={o.preset.name}>
                              {o.label} ({tuningLabel(o.preset.tunings)})
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </Select>
                    <Stepper
                      label="Capo"
                      value={capo === 0 ? 'No capo' : `Capo ${capo}`}
                      onDecrement={() => setCapo((c) => Math.max(0, c - 1))}
                      onIncrement={() => setCapo((c) => Math.min(9, c + 1))}
                      decrementLabel="Capo down"
                      incrementLabel="Capo up"
                      decrementDisabled={capo === 0}
                      incrementDisabled={capo === 9}
                    />
                  </>
                )}
              </>
            )}
          </div>
          {mode === 'sheet' ? (
            <div className={styles.controlCol}>
              <HardwareButton
                variant="accent"
                label="Print"
                disabled={!sheet}
                title="Print this page, or save it as PDF from the print dialog"
                onClick={printSheet}
              />
              <HardwareButton
                label="Download"
                disabled={!sheet}
                title="Save this page as a standalone HTML file"
                onClick={downloadSheet}
              />
            </div>
          ) : (
            <div className={styles.controlCol}>
              {mode === 'progressions' && (
                <>
                  <Select
                    value={backStyle}
                    onChange={(e) => {
                      const id = e.target.value as StyleId
                      setBackStyle(id)
                      setBackTempo(STYLES.find((x) => x.id === id)!.tempo)
                    }}
                    label="Style"
                  >
                    {STYLES.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.label}
                      </option>
                    ))}
                  </Select>
                  <Select
                    value={comp}
                    onChange={(e) => setComp(e.target.value as CompInstrument)}
                    label="Chords instrument"
                  >
                    {COMP_INSTRUMENTS.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.label}
                      </option>
                    ))}
                  </Select>
                  <Stepper
                    label="Choruses"
                    value={`${choruses}×`}
                    onDecrement={() => setChoruses((c) => Math.max(1, c - 1))}
                    onIncrement={() => setChoruses((c) => Math.min(16, c + 1))}
                    decrementLabel="Fewer choruses"
                    incrementLabel="More choruses"
                    decrementDisabled={choruses === 1}
                    incrementDisabled={choruses === 16}
                  />
                  <Select
                    value={String(keyStep)}
                    onChange={(e) => setKeyStep(Number(e.target.value))}
                    label="Key change"
                    title="Move the key at every new chorus, as iReal Pro does"
                    disabled={choruses < 2}
                  >
                    {KEY_STEPS.map((k) => (
                      <option key={k.semis} value={k.semis}>
                        {k.label}
                      </option>
                    ))}
                  </Select>
                </>
              )}
              {mode === 'scales' && (
                <>
                  <Select
                    value={String(rhythm)}
                    onChange={(e) => setRhythm(Number(e.target.value) as Rhythm)}
                    label="Note length"
                  >
                    <option value="4">Quarter notes</option>
                    <option value="8">Eighth notes</option>
                    <option value="16">Sixteenth notes</option>
                  </Select>
                  <Select
                    value={direction}
                    onChange={(e) => setDirection(e.target.value as Direction)}
                    label="Direction"
                  >
                    <option value="up">Ascending</option>
                    <option value="down">Descending</option>
                    <option value="updown">Up and down</option>
                  </Select>
                  <Select
                    value={pattern}
                    onChange={(e) => setPattern(e.target.value as Pattern)}
                    label="Pattern"
                  >
                    {PATTERNS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </Select>
                  {keys && (
                    <Select
                      value={String(octaves)}
                      onChange={(e) => setOctaves(Number(e.target.value))}
                      label="Octaves"
                    >
                      <option value="1">One octave</option>
                      <option value="2">Two octaves</option>
                    </Select>
                  )}
                </>
              )}
              {mode === 'chords' && (
                <>
                  {keys && (
                    <Select
                      value={String(inversion)}
                      onChange={(e) => setInversion(Number(e.target.value))}
                      label="Inversion"
                    >
                      {INVERSION_NAMES.slice(0, Math.min(4, chordIntervals.length)).map((n, i) => (
                        <option key={n} value={i}>
                          {n}
                        </option>
                      ))}
                    </Select>
                  )}
                  <Select
                    value={style}
                    onChange={(e) => setStyle(e.target.value as Strum)}
                    label="Playing style"
                  >
                    <option value="strum">Strummed</option>
                    <option value="arpeggio">Arpeggiated</option>
                    <option value="whole">Sustained</option>
                  </Select>
                </>
              )}
              {mode === 'progressions' ? (
                <Stepper
                  label="Tempo"
                  value={`${backTempo} bpm`}
                  onDecrement={() => setBackTempo((t) => Math.max(40, t - 5))}
                  onIncrement={() => setBackTempo((t) => Math.min(300, t + 5))}
                  decrementLabel="Slower"
                  incrementLabel="Faster"
                  decrementDisabled={backTempo <= 40}
                  incrementDisabled={backTempo >= 300}
                />
              ) : (
                <Stepper
                  label="Tempo"
                  value={`${tempo} bpm`}
                  onDecrement={() => setTempo((t) => Math.max(40, t - 5))}
                  onIncrement={() => setTempo((t) => Math.min(240, t + 5))}
                  decrementLabel="Slower"
                  incrementLabel="Faster"
                  decrementDisabled={tempo <= 40}
                  incrementDisabled={tempo >= 240}
                />
              )}
              {existing && (
                <Select
                  value={existing.status ?? ''}
                  onChange={(e) =>
                    void useMediaStore.getState().updateItem(existing.id, {
                      status: (e.target.value || null) as LearnStatus | null,
                    })
                  }
                  label="Learning status"
                  title="Track how well you know this exercise (also filters the library)"
                >
                  <option value="">Not tracked</option>
                  {STATUSES.map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.label}
                    </option>
                  ))}
                </Select>
              )}
              <HardwareButton
                variant="accent"
                label={
                  busy
                    ? 'Creating…'
                    : mode === 'progressions'
                      ? 'Generate backing track'
                      : existing
                        ? 'Open in tabs'
                        : 'Study in tabs'
                }
                disabled={busy || !plan}
                title={
                  keys
                    ? 'Write this as a score, open it in the Tabs view to play, loop and practise'
                    : 'Write this as a tab, open it in the Tabs view to play, loop and practise'
                }
                onClick={() => void study()}
              />
              {error && (
                <p className={styles.error} role="alert">
                  {error}
                </p>
              )}
            </div>
          )}
        </aside>
        <section className={styles.stage}>
          <div className={styles.summary} aria-live="polite">
            {mode === 'scales' && (
              <>
                <strong>
                  {root} {scale.label}
                </strong>
                <span className={styles.tones}>
                  {notes.map((n) => (
                    <span key={n.name} className={styles.tone}>
                      <b>{n.name}</b>
                      <small>{n.degree.label === '1' ? 'R' : n.degree.label}</small>
                    </span>
                  ))}
                </span>
                <span className="label">
                  {formulaSteps(scale)}
                  {scale.hint ? ` · ${scale.hint}` : ''}
                  {scale.degrees.length === 7 &&
                    (scale.id === 'major' || scale.id === 'minor') &&
                    ` · relative ${relativeKey(root, minorKey)}${minorKey ? '' : ' minor'}`}
                </span>
              </>
            )}
            {mode === 'chords' && (
              <>
                <strong>{chordLabel}</strong>
                <span className={styles.tones}>
                  {toneNames.map((n, k) => (
                    <span key={n + k} className={styles.tone}>
                      <b>{n}</b>
                      <small>{toneLabels[k]}</small>
                    </span>
                  ))}
                </span>
                {keys && inversion > 0 && (
                  <span className={styles.dim}>
                    {INVERSION_NAMES[inversion]} · {toneNames[inversion]} in the bass
                  </span>
                )}
              </>
            )}
            {mode === 'sheet' && sheet && (
              <>
                <strong>{sheet.title}</strong>
                <span className={styles.dim}>
                  {sheet.cells.length} {family.kind === 'chords' ? 'chords' : 'scales'} ·{' '}
                  {keys ? 'piano' : 'guitar'}
                </span>
              </>
            )}
            {mode === 'progressions' && (
              <>
                <strong>Backing track</strong>
                <span>
                  {parsed.bars.length} bars × {choruses} · {backTempo} bpm ·{' '}
                  {mmss(chartSeconds(parsed.bars.length, choruses, backTempo))}
                </span>
              </>
            )}
          </div>

          {(mode === 'scales' || mode === 'chords' || mode === 'progressions') && (
            <div className={styles.toolbar}>
              {playButton}
              {listenButton}
              {mode === 'scales' && (
                <HardwareButton
                  size="small"
                  label="Jam over this"
                  title={`Make a backing track in ${root} that suits this scale`}
                  onClick={jam}
                />
              )}
              <HardwareButton
                size="small"
                label={copied ? 'Link copied' : 'Copy link'}
                title="Copy a link that opens THEORY with these settings"
                onClick={() => {
                  void navigator.clipboard
                    ?.writeText(theoryLink())
                    .then(() => {
                      setCopied(true)
                      window.setTimeout(() => setCopied(false), 1500)
                    })
                    .catch(() => setError('Could not copy the link'))
                }}
              />
              {mode === 'chords' && !keys && (
                <ButtonGroup
                  mode="radiogroup"
                  label="Chord view"
                  size="small"
                  value={chordView}
                  onChange={setChordView}
                  items={[
                    { value: 'shape', label: 'Shape' },
                    { value: 'arpeggio', label: 'Arpeggio' },
                  ]}
                />
              )}
              {mode !== 'progressions' && labelsToggle}
            </div>
          )}

          {mode === 'scales' && !keys && (
            <div className={styles.scrollRow}>
              <ButtonGroup
                mode="radiogroup"
                label="Position"
                value={String(position)}
                onChange={(v) => {
                  stop()
                  setPosition(Number(v))
                }}
                items={[
                  { value: '0', label: 'All notes' },
                  ...boxes.map((_, i) => ({ value: String(i + 1), label: `Position ${i + 1}` })),
                ]}
              />
            </div>
          )}

          {mode === 'sheet' && (
            <iframe
              ref={sheetFrame}
              className={styles.sheetFrame}
              title="Reference sheet preview"
              srcDoc={sheetDoc}
            />
          )}

          {mode === 'progressions' && (
            <div className={styles.backing}>
              <ChartBuilder
                rootName={root}
                chart={chart}
                onChange={setChart}
                onHear={(c) => {
                  const r = 48 + c.root
                  const q = parseChord(c.name.replace(/♭/g, 'b').replace(/♯/g, '#'))
                  if (typeof q === 'string') return
                  play(
                    [{ notes: q.intervals.map((i) => r + i), at: 0, length: 1.2, ids: [] }],
                    'keys',
                  )
                }}
              />
              <textarea
                className={styles.chart}
                value={chart}
                onChange={(e) => setChart(e.target.value)}
                aria-label="Chord chart"
                spellCheck={false}
                rows={5}
              />
              <p className={tab.hint}>
                Separate bars with |, up to 4 chords per bar; % repeats the last bar. Slash chords
                (C/E) set the bass. *A marks a section, {'{ }'} repeats the bars inside, N1 and N2
                start the first and second endings. {backStyleDef.hint}.
              </p>
              {parsed.errors.length > 0 && (
                <ul className={styles.errors} aria-label="Chart problems">
                  {parsed.errors.map((er) => (
                    <li key={er}>{er}</li>
                  ))}
                </ul>
              )}
              <ol className={styles.bars} aria-label="Bars">
                {parsed.bars.map((b, i) => (
                  <li key={i} className={lit.has(`bar:${i}`) ? styles.barOn : undefined}>
                    <span className={styles.roman}>
                      {i + 1}
                      {b.ending ? ` · ending ${b.ending}` : ''}
                    </span>
                    {b.section && <span className={styles.section}>{b.section}</span>}
                    <strong>{b.chords.map((c) => c.symbol).join('  ')}</strong>
                  </li>
                ))}
              </ol>
            </div>
          )}

          {listenPanel}

          {(mode === 'scales' || mode === 'chords') && !keys && (
            <div className={styles.neckFrame}>
              <FretNeck
                tunings={sounding}
                capo={0}
                frets={FRETS}
                highlight={highlight}
                playingNotes={[...litPositions, ...heardPositions]}
                cursorNotes={[...pickedPositions, ...nextPositions]}
                cursorString={-1}
                onFret={hearFret}
                fit
              />
            </div>
          )}

          {(mode === 'scales' || mode === 'chords') && keys && (
            <PianoKeys
              low={
                mode === 'chords'
                  ? 12 * Math.floor(Math.min(...keyVoicing) / 12)
                  : 12 * Math.floor(keysRoot(rootNumber) / 12)
              }
              octaves={
                mode === 'chords'
                  ? Math.max(
                      2,
                      Math.ceil(
                        (Math.max(...keyVoicing) +
                          1 -
                          12 * Math.floor(Math.min(...keyVoicing) / 12)) /
                          12,
                      ),
                    )
                  : octaves + 1
              }
              tones={mode === 'scales' ? scaleText : chordText}
              pitches={mode === 'chords' ? new Set(keyVoicing) : undefined}
              rootPc={rootNumber}
              active={new Set([...litKeys, ...pickedPitches, ...heardKeys])}
              onKey={hearKey}
              label={`${mode === 'scales' ? `${root} ${scale.label}` : chordLabel} on piano`}
            />
          )}

          {(mode === 'scales' || mode === 'chords') && (
            <div className={styles.namer} role="status" aria-label="Chord namer">
              {pickedPitches.length === 0 ? (
                <span className={styles.hint}>
                  Click {keys ? 'keys' : 'frets'} to name a chord.
                </span>
              ) : (
                <>
                  <span>{pickedNotes}</span>
                  <strong>{pickedName ?? (pickedPitches.length < 2 ? '…' : 'No chord')}</strong>
                  <HardwareButton
                    size="small"
                    label="Strum"
                    onClick={() =>
                      play(
                        [
                          {
                            notes: pickedPitches,
                            at: 0,
                            length: 1.6,
                            ids: keys ? pickedPitches.map(String) : picked,
                          },
                        ],
                        keys ? 'keys' : 'pluck',
                      )
                    }
                  />
                  <HardwareButton size="small" label="Clear" onClick={() => setPicked([])} />
                  {pickedScales.length > 0 && (
                    <div className={styles.fits} role="group" aria-label="Scales with these notes">
                      <span className={styles.hint}>In:</span>
                      {pickedScales.map(({ root: r, scale: sc }) => (
                        <HardwareButton
                          key={`${r} ${sc.id}`}
                          size="small"
                          label={`${r} ${plain(sc.label)}`}
                          title={`Show ${r} ${sc.label}`}
                          onClick={() => {
                            setRoot(r)
                            setScaleId(sc.id)
                            setPosition(0)
                            if (mode !== 'scales') switchMode('scales')
                          }}
                        />
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {mode === 'scales' && keyChords.length > 0 && (
            <div className={styles.keyChords}>
              <h3 className={styles.heading}>
                Chords in {root} {plain(scale.label)}
              </h3>
              <div className={styles.voicings} role="list" aria-label="Chords in this key">
                {keyChords.map((c) => (
                  <button
                    key={c.roman}
                    type="button"
                    role="listitem"
                    className={`${tab.chordCard} ${styles.voicingCard}`}
                    disabled={!c.playable}
                    title={`Open ${c.name} in Chords`}
                    onClick={() => {
                      setRoot(c.rootName)
                      setQuality(c.quality)
                      setVoicingKey('')
                      setInversion(0)
                      switchMode('chords')
                    }}
                  >
                    <span className={styles.roman}>{c.roman}</span>
                    {c.frets && !keys ? <ChordDiagram frets={c.frets} width={96} /> : null}
                    <strong>{c.name}</strong>
                  </button>
                ))}
              </div>
            </div>
          )}

          {mode === 'chords' && fitScales.length > 0 && (
            <div className={styles.bar} role="group" aria-label="Scales that fit this chord">
              <span className={styles.dim}>Plays over</span>
              {fitScales.slice(0, 8).map((s) => (
                <HardwareButton
                  key={s.id}
                  size="small"
                  label={`${root} ${plain(s.label)}`}
                  title={`Show ${root} ${s.label}`}
                  onClick={() => {
                    setScaleId(s.id)
                    setPosition(0)
                    switchMode('scales')
                  }}
                />
              ))}
            </div>
          )}

          {mode === 'chords' &&
            !keys &&
            (list.length === 0 ? (
              <p className={tab.hint}>No fingerings found for this chord in this tuning.</p>
            ) : (
              <div className={styles.voicings} role="list" aria-label={`${chordLabel} voicings`}>
                {list.map((v) => {
                  const key = v.frets.join(',')
                  return (
                    <button
                      key={key}
                      type="button"
                      role="listitem"
                      className={`${tab.chordCard} ${styles.voicingCard}`}
                      aria-pressed={v === voicing}
                      title={`Show ${chordLabel} (${v.shape}) on the neck`}
                      aria-label={`${chordLabel}, ${v.shape}: ${v.frets.map((f) => (f < 0 ? 'x' : f)).join(' ')}`}
                      onClick={() => {
                        stop()
                        setVoicingKey(key)
                      }}
                    >
                      <ChordDiagram frets={v.frets} width={120} />
                      <span>{v.shape}</span>
                    </button>
                  )
                })}
              </div>
            ))}
        </section>
      </div>
    </div>
  )
}
