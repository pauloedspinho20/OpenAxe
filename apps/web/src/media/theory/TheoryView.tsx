/**
 * THEORY sub-view (issue #519): pick a scale, chord or progression, see it on
 * the neck, and send it to the tabs engine as a generated AlphaTex song to
 * play, loop and practise.
 */
import { ButtonGroup, HardwareButton, Select, Stepper } from '@openaxe/ui'
import { useMemo, useRef, useState } from 'react'

import { STATUSES } from '../library'
import type { LearnStatus } from '../mediaDb'
import { useMediaStore } from '../mediaStore'
import { ChordDiagram } from '../tabs/ChordLibrary'
import { QUALITIES, voicings } from '../tabs/chords'
import { FretNeck, type NeckHighlight } from '../tabs/FretboardPanel'
import { INSTRUMENTS, tuningLabel, tuningPresets } from '../tabs/scoreOps'
import tab from '../tabs/TabWorkspace.module.css'
import { THEORY_TAG } from '../learnSubviews'
import {
  chordSheetTex,
  scaleExerciseTex,
  type Direction,
  type Rhythm,
  type Strum,
} from './generate'
import { backingTex, COMP_INSTRUMENTS, STYLES, type CompInstrument, type StyleId } from './backing'
import { chartText, parseChart } from './chart'
import { buildSheet, familyById, SHEET_FAMILIES, sheetFileName, sheetHtml } from './sheet'
import { QuizPanel } from './QuizPanel'
import {
  diatonicChords,
  PROGRESSIONS,
  progressionChords,
  relativeKey,
  scalesForChord,
} from './harmony'
import { allNotes, pitchSet, positionBoxes } from './neck'
import { parseRoot, pc, ROOT_NAMES } from './pitch'
import { formulaSteps, scaleById, scaleNotes, SCALES } from './scales'
import styles from './TheoryView.module.css'

type Mode = 'scales' | 'chords' | 'progressions' | 'backing' | 'sheet' | 'quiz'

const INTERVAL_LABEL = ['R', '♭2', '2', '♭3', '3', '4', '♭5', '5', '♯5', '6', '♭7', '7']
const GUITARS = INSTRUMENTS.filter((i) => i.tunings.length > 0)
const FRETS = 22
const rootPc = (name: string) => parseRoot(name)?.pc ?? 0

export function TheoryView({ onStudy }: { onStudy: (itemId: string) => void }) {
  const [mode, setMode] = useState<Mode>('scales')
  const [instrumentId, setInstrumentId] = useState(GUITARS[0]!.id)
  const instrument = GUITARS.find((i) => i.id === instrumentId)!
  const presets = useMemo(() => tuningPresets(instrument.tunings.length), [instrument])
  const [tuningKey, setTuningKey] = useState('')
  const tunings =
    presets.find((p) => tuningLabel(p.tunings) === tuningKey)?.tunings ?? instrument.tunings
  const [capo, setCapo] = useState(0)
  const [root, setRoot] = useState('A')
  const [scaleId, setScaleId] = useState('minor-pentatonic')
  const [position, setPosition] = useState(0) // 0 = all notes, n = box n
  const [rhythm, setRhythm] = useState<Rhythm>(8)
  const [direction, setDirection] = useState<Direction>('updown')
  const [quality, setQuality] = useState('m7')
  const [voicingKey, setVoicingKey] = useState('')
  const [progressionId, setProgressionId] = useState(PROGRESSIONS[0]!.id)
  const [style, setStyle] = useState<Strum>('strum')
  const [tempo, setTempo] = useState(90)
  const [busy, setBusy] = useState(false)
  const [chart, setChart] = useState('Am7 | D7 | Gmaj7 | Cmaj7 | F#m7b5 | B7 | Em7 | Em7')
  const [backStyle, setBackStyle] = useState<StyleId>('swing')
  const [comp, setComp] = useState<CompInstrument>('piano')
  const [choruses, setChoruses] = useState(4)
  const [familyId, setFamilyId] = useState('sevenths')
  const sheetFrame = useRef<HTMLIFrameElement>(null)

  // Frets are written from the capo, so fold it into the tuning for the maths.
  const sounding = useMemo(() => tunings.map((p) => p + capo), [tunings, capo])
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

  // Triads built on each degree of a seven-note scale, with a first fingering each.
  const keyChords = useMemo(
    () =>
      diatonicChords(root, scale.id).flatMap((c) => {
        const rootName = ROOT_NAMES.find((r) => parseRoot(r)?.pc === c.root)
        const known = QUALITIES.some((q) => q.id === c.quality)
        if (!rootName) return []
        const frets = known ? voicings(tunings, pc(c.root - capo), c.quality)[0]?.frets : undefined
        return [{ ...c, rootName, playable: known && !!frets, frets }]
      }),
    [root, scale.id, tunings, capo],
  )

  const fitScales = useMemo(() => scalesForChord(root, chordIntervals), [root, chordIntervals])

  const progression = PROGRESSIONS.find((p) => p.id === progressionId)!
  const progChords = useMemo(() => progressionChords(root, progression), [root, progression])
  const parsed = useMemo(() => parseChart(chart), [chart])
  const backStyleDef = STYLES.find((x) => x.id === backStyle)!
  const sheet = useMemo(
    () =>
      mode === 'sheet'
        ? buildSheet({
            familyId,
            root,
            tunings: sounding,
            capo,
            tuningLabel: tuningLabel(tunings),
          })
        : null,
    [mode, familyId, root, sounding, capo, tunings],
  )
  const sheetDoc = useMemo(() => (sheet ? sheetHtml(sheet) : ''), [sheet])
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
    if (mode === 'scales') return chosenBox ?? allNotes(sounding, set, FRETS)
    if (mode === 'chords' && voicing)
      return voicing.frets.flatMap((f, i) => {
        if (f < 0) return []
        const semis = pc(sounding[sounding.length - 1 - i]! + f - rootNumber)
        return [{ string: i + 1, fret: f, degree: INTERVAL_LABEL[semis]!, root: semis === 0 }]
      })
    return []
  }, [mode, chosenBox, sounding, set, voicing, rootNumber])

  const header = (title: string) => ({
    title,
    tempo,
    tunings,
    capo,
    program: instrument.program,
  })

  /** What "Study in tabs" would write: the song title and a settings-specific file name. */
  const plan = (() => {
    const bits: string[] = [`${tempo}bpm`]
    if (capo > 0) bits.push(`capo ${capo}`)
    if (tuningKey) bits.push(tuningKey.replace(/\s+/g, ''))
    let title = ''
    if (mode === 'scales') {
      if (!(chosenBox ?? boxes[0])) return null
      title = `${root} ${scale.label.replace(/ \(.*\)/, '').toLowerCase()} · ${chosenBox ? `position ${position}` : 'all positions'}`
      bits.unshift(`${rhythm === 4 ? '4ths' : rhythm === 8 ? '8ths' : '16ths'} ${direction}`)
    } else if (mode === 'chords') {
      if (!voicing) return null
      title = `${chordLabel} chord · ${voicing.shape}`
      bits.unshift(style)
    } else if (mode === 'progressions') {
      title = `${root} ${progression.label.replace(/ \(.*\)/, '')}`
      bits.unshift(style)
    } else if (mode === 'backing') {
      if (!parsed.bars.length) return null
      const first = parsed.bars
        .slice(0, 3)
        .map((b) => b.chords[0]!.symbol)
        .join(' ')
      title = `${backStyleDef.label.replace(/ \(.*\)/, '')} backing · ${first}`
      let h = 0
      for (const ch of `${chart}|${comp}`) h = (h * 31 + ch.charCodeAt(0)) >>> 0
      bits.unshift(`${choruses}x`, comp, h.toString(36))
    } else return null
    return { title, fileName: `${title} · ${bits.join(' ')}.atex` }
  })()
  const items = useMediaStore((st) => st.items)
  const existing = plan ? items.find((i) => i.fileName === plan.fileName) : undefined

  const study = async () => {
    if (!plan) return
    const { title, fileName: name } = plan
    let tex = ''
    if (mode === 'scales') {
      tex = scaleExerciseTex({
        ...header(title),
        boxes: chosenBox ? [chosenBox] : boxes,
        rhythm,
        direction,
      })
    } else if (mode === 'chords') {
      tex = chordSheetTex({
        ...header(title),
        chords: Array.from({ length: 4 }, () => ({
          root: rootNumber,
          quality,
          voicing: voicing!,
          name: chordLabel,
        })),
        style,
      })
    } else if (mode === 'backing') {
      tex = backingTex({
        title,
        tempo,
        style: backStyle,
        bars: parsed.bars,
        choruses,
        comp,
      })
    } else {
      tex = chordSheetTex({
        ...header(title),
        chords: progChords.map((c) => ({ root: c.root, quality: c.quality, name: c.name })),
        style,
      })
    }
    setBusy(true)
    try {
      const s = useMediaStore.getState()
      const added = await s.importFiles([new File([tex], name, { type: 'text/plain' })])
      const item = added[0] ?? useMediaStore.getState().items.find((i) => i.fileName === name)
      if (!item) return
      if (!(item.tags ?? []).includes(THEORY_TAG))
        await s.updateItem(item.id, {
          tags: [...(item.tags ?? []), THEORY_TAG, ...(mode === 'backing' ? ['backing'] : [])],
        })
      await s.open(item.id)
      onStudy(item.id)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={styles.theory} data-tour="theory-view">
      <div className={styles.layout}>
        <aside className={styles.controls} aria-label="Theory controls">
          <div className={styles.controlCol}>
            <ButtonGroup
              mode="radiogroup"
              label="Theory mode"
              value={mode}
              onChange={(m) => {
                if (m === 'backing' && mode !== 'backing') setTempo(backStyleDef.tempo)
                setMode(m)
              }}
              items={[
                { value: 'scales', label: 'Scales' },
                { value: 'chords', label: 'Chords' },
                { value: 'progressions', label: 'Progressions' },
                { value: 'backing', label: 'Backing' },
                { value: 'sheet', label: 'Sheet' },
                { value: 'quiz', label: 'Quiz' },
              ]}
            />
            {mode !== 'quiz' && (
              <Select value={root} onChange={(e) => setRoot(e.target.value)} aria-label="Root note">
                {ROOT_NAMES.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </Select>
            )}
            {mode === 'scales' && (
              <Select
                value={scaleId}
                onChange={(e) => {
                  setScaleId(e.target.value)
                  setPosition(0)
                }}
                aria-label="Scale"
              >
                {SCALES.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </Select>
            )}
            {mode === 'chords' && (
              <Select
                value={quality}
                onChange={(e) => {
                  setQuality(e.target.value)
                  setVoicingKey('')
                }}
                aria-label="Chord quality"
              >
                {QUALITIES.map((q) => (
                  <option key={q.id} value={q.id}>
                    {q.label}
                  </option>
                ))}
              </Select>
            )}
            {mode === 'progressions' && (
              <Select
                value={progressionId}
                onChange={(e) => setProgressionId(e.target.value)}
                aria-label="Progression"
              >
                {PROGRESSIONS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </Select>
            )}
            {mode === 'sheet' && (
              <Select
                value={familyId}
                onChange={(e) => setFamilyId(e.target.value)}
                aria-label="Family"
              >
                {SHEET_FAMILIES.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </Select>
            )}
            {mode === 'backing' && (
              <Select
                value=""
                onChange={(e) => {
                  const p = PROGRESSIONS.find((x) => x.id === e.target.value)
                  if (p) setChart(chartText(progressionChords(root, p).map((c) => c.name)))
                }}
                aria-label="Load progression"
              >
                <option value="">Load progression…</option>
                {PROGRESSIONS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </Select>
            )}
            {mode !== 'backing' && (
              <>
                <Select
                  value={instrumentId}
                  onChange={(e) => {
                    setInstrumentId(e.target.value)
                    setTuningKey('')
                    setPosition(0)
                    setVoicingKey('')
                  }}
                  aria-label="Instrument"
                >
                  {GUITARS.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.label}
                    </option>
                  ))}
                </Select>
                <Select
                  value={tuningKey || tuningLabel(instrument.tunings)}
                  onChange={(e) => {
                    setTuningKey(e.target.value)
                    setPosition(0)
                    setVoicingKey('')
                  }}
                  aria-label="Tuning"
                >
                  {presets.map((p) => (
                    <option key={p.name + p.tunings.join()} value={tuningLabel(p.tunings)}>
                      {p.name} ({tuningLabel(p.tunings)})
                    </option>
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
          </div>
          {mode === 'sheet' && (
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
          )}
          {mode !== 'quiz' && mode !== 'sheet' && (
            <div className={styles.controlCol}>
              {mode === 'backing' ? (
                <>
                  <Select
                    value={backStyle}
                    onChange={(e) => {
                      const id = e.target.value as StyleId
                      setBackStyle(id)
                      setTempo(STYLES.find((x) => x.id === id)!.tempo)
                    }}
                    aria-label="Style"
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
                    aria-label="Chords instrument"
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
                </>
              ) : mode === 'scales' ? (
                <>
                  <Select
                    value={String(rhythm)}
                    onChange={(e) => setRhythm(Number(e.target.value) as Rhythm)}
                    aria-label="Note length"
                  >
                    <option value="4">Quarter notes</option>
                    <option value="8">Eighth notes</option>
                    <option value="16">Sixteenth notes</option>
                  </Select>
                  <Select
                    value={direction}
                    onChange={(e) => setDirection(e.target.value as Direction)}
                    aria-label="Direction"
                  >
                    <option value="up">Ascending</option>
                    <option value="down">Descending</option>
                    <option value="updown">Up and down</option>
                  </Select>
                </>
              ) : (
                <Select
                  value={style}
                  onChange={(e) => setStyle(e.target.value as Strum)}
                  aria-label="Playing style"
                >
                  <option value="strum">Strummed</option>
                  <option value="arpeggio">Arpeggiated</option>
                  <option value="whole">Sustained</option>
                </Select>
              )}
              <Stepper
                label="Tempo"
                value={`${tempo} bpm`}
                onDecrement={() => setTempo((t) => Math.max(40, t - 5))}
                onIncrement={() => setTempo((t) => Math.min(240, t + 5))}
                decrementLabel="Slower"
                incrementLabel="Faster"
              />
              {existing && (
                <Select
                  value={existing.status ?? ''}
                  onChange={(e) =>
                    void useMediaStore.getState().updateItem(existing.id, {
                      status: (e.target.value || null) as LearnStatus | null,
                    })
                  }
                  aria-label="Learning status of this exercise"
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
                    : mode === 'backing'
                      ? 'Generate backing track'
                      : 'Study in tabs'
                }
                disabled={
                  busy ||
                  !plan ||
                  (mode === 'chords' && !voicing) ||
                  (mode === 'scales' && !boxes.length)
                }
                title="Write this as a tab, open it in the Tabs view to play, loop and practise"
                onClick={() => void study()}
              />
            </div>
          )}
        </aside>
        <section className={styles.stage}>
          {mode === 'quiz' ? (
            <QuizPanel tunings={sounding} />
          ) : (
            <>
              <div className={styles.summary} aria-live="polite">
                {mode === 'scales' && (
                  <>
                    <strong>
                      {root} {scale.label}
                    </strong>
                    <span>{notes.map((n) => n.name).join(' ')}</span>
                    <span className={styles.dim}>
                      {scale.degrees.join(' ')} · {formulaSteps(scale)}
                      {scale.degrees.length === 7 &&
                        (scale.id === 'major' || scale.id === 'minor') &&
                        ` · relative ${relativeKey(root, minorKey)}${minorKey ? '' : ' minor'}`}
                    </span>
                  </>
                )}
                {mode === 'chords' && (
                  <>
                    <strong>{chordLabel}</strong>
                    <span className={styles.dim}>
                      {chordIntervals.map((i) => INTERVAL_LABEL[i % 12]).join(' ')}
                    </span>
                  </>
                )}
                {mode === 'sheet' && sheet && (
                  <>
                    <strong>{sheet.title}</strong>
                    <span className={styles.dim}>
                      {sheet.cells.length}{' '}
                      {familyById(familyId)?.kind === 'chords' ? 'chords' : 'scales'}
                    </span>
                  </>
                )}
                {mode === 'backing' && (
                  <>
                    <strong>Backing track</strong>
                    <span>
                      {parsed.bars.length} bars × {choruses} · {tempo} bpm
                    </span>
                  </>
                )}
                {mode === 'progressions' && (
                  <>
                    <strong>
                      {root} {progression.mode}
                    </strong>
                    <span>{progChords.map((c) => c.name).join(' | ')}</span>
                    <span className={styles.dim}>{progression.label}</span>
                  </>
                )}
              </div>

              {mode === 'scales' && (
                <ButtonGroup
                  mode="radiogroup"
                  label="Position"
                  value={String(position)}
                  onChange={(v) => setPosition(Number(v))}
                  items={[
                    { value: '0', label: 'All notes' },
                    ...boxes.map((_, i) => ({ value: String(i + 1), label: `Position ${i + 1}` })),
                  ]}
                />
              )}

              {mode === 'sheet' && (
                <iframe
                  ref={sheetFrame}
                  className={styles.sheetFrame}
                  title="Reference sheet preview"
                  srcDoc={sheetDoc}
                />
              )}

              {mode === 'backing' && (
                <div className={styles.backing}>
                  <textarea
                    className={styles.chart}
                    value={chart}
                    onChange={(e) => setChart(e.target.value)}
                    aria-label="Chord chart"
                    spellCheck={false}
                    rows={5}
                  />
                  <p className={tab.hint}>
                    One bar between bars (|), up to 4 chords per bar, % repeats the last bar.{' '}
                    {backStyleDef.hint}.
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
                      <li key={i}>
                        <span className={styles.roman}>{i + 1}</span>
                        <strong>{b.chords.map((c) => c.symbol).join('  ')}</strong>
                      </li>
                    ))}
                  </ol>
                </div>
              )}

              {mode !== 'progressions' && mode !== 'backing' && mode !== 'sheet' && (
                <FretNeck tunings={sounding} capo={0} frets={FRETS} highlight={highlight} large />
              )}

              {mode === 'scales' && keyChords.length > 0 && (
                <div className={styles.keyChords}>
                  <h3 className={styles.heading}>
                    Chords in {root} {scale.label.replace(/ \(.*\)/, '')}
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
                          setMode('chords')
                        }}
                      >
                        <span className={styles.roman}>{c.roman}</span>
                        {c.frets ? <ChordDiagram frets={c.frets} width={96} /> : null}
                        <strong>{c.name}</strong>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {mode === 'chords' && fitScales.length > 0 && (
                <div className={styles.bar} role="group" aria-label="Scales that fit this chord">
                  <span className={styles.dim}>Plays over</span>
                  {fitScales.map((s) => (
                    <HardwareButton
                      key={s.id}
                      size="small"
                      label={`${root} ${s.label.replace(/ \(.*\)/, '')}`}
                      title={`Show ${root} ${s.label} on the neck`}
                      onClick={() => {
                        setScaleId(s.id)
                        setPosition(0)
                        setMode('scales')
                      }}
                    />
                  ))}
                </div>
              )}

              {mode === 'chords' &&
                (list.length === 0 ? (
                  <p className={tab.hint}>No fingerings found for this chord in this tuning.</p>
                ) : (
                  <div
                    className={styles.voicings}
                    role="list"
                    aria-label={`${chordLabel} voicings`}
                  >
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
                          onClick={() => setVoicingKey(key)}
                        >
                          <ChordDiagram frets={v.frets} width={120} />
                          <span>{v.shape}</span>
                        </button>
                      )
                    })}
                  </div>
                ))}

              {mode === 'progressions' && (
                <ol className={styles.progression} aria-label="Progression bars">
                  {progression.degrees.map((_, i) => (
                    <li key={i}>
                      <span className={styles.roman}>
                        {progChords[i] ? progressionRoman(progression, i) : ''}
                      </span>
                      <strong>{progChords[i]?.name}</strong>
                    </li>
                  ))}
                </ol>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  )
}

function progressionRoman(p: (typeof PROGRESSIONS)[number], i: number): string {
  const chords = progressionChords('C', p)
  return chords[i]?.roman ?? ''
}
