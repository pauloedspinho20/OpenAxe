/**
 * THEORY → Scales: a scale on the neck (all notes or one position) or the
 * keyboard, its exercise generator, the chords in the key, and "Jam over this".
 */
import { ButtonGroup, HardwareButton, Select } from '@openaxe/ui'
import { useMemo, useState } from 'react'

import { ChordDiagram } from '../tabs/ChordLibrary'
import { QUALITIES, standardShift, voicings } from '../tabs/chords'
import type { NeckHighlight } from '../tabs/FretboardPanel'
import tab from '../tabs/TabWorkspace.module.css'
import { THEORY_TAG } from '../mediaViews'
import { runSteps } from './audition'
import { STYLES } from './backing'
import { chartText } from './chart'
import {
  PATTERNS,
  pianoScaleTex,
  practiceOrder,
  scaleExerciseTex,
  type Direction,
  type Pattern,
  type Rhythm,
} from './generate'
import { diatonicChords, jamFor, PROGRESSIONS, progressionChords, relativeKey } from './harmony'
import { allNotes, cagedBoxes, pitchSet, positionBoxes } from './neck'
import { NeckStage, type Preview } from './NeckStage'
import { parseRoot, pc, ROOT_NAMES } from './pitch'
import { formulaSteps, scaleById, scaleNotes, SCALES_BY_GROUP } from './scales'
import { StudyActions, TempoStepper, TheoryFrame } from './TheoryFrame'
import { useTheory } from './theoryContext'
import { FRETS, keysRoot, plain, posId, type StudyPlan } from './theoryShared'
import styles from './TheoryView.module.css'
import { useStored } from './useStored'
import { useTheoryCameraNav } from './useTheoryCameraNav'

/**
 * The major key a scale belongs to, for naming CAGED shapes: the key itself
 * when the scale fits it, else its relative major (A minor gives C, D Dorian
 * gives C), else a minor third up for minor-sounding scales.
 */
function parentMajor(root: number, pcs: readonly number[]): number {
  const fits = (t: number) => pcs.every((p) => [0, 2, 4, 5, 7, 9, 11].includes(pc(p - t)))
  for (const t of [root, root + 3]) if (fits(t)) return pc(t)
  for (let t = 0; t < 12; t++) if (fits(t)) return t
  return pcs.some((p) => pc(p - root) === 3) ? pc(root + 3) : pc(root)
}

export function ScalesMode() {
  const t = useTheory()
  const { root, rootNumber, keys, sounding, open, tunings, capo, instrument, labels, say } = t
  const [scaleId, setScaleId] = useStored('scale', 'minor-pentatonic', (v) => !!scaleById(v))
  const [rhythm, setRhythm] = useStored<Rhythm>('rhythm', 8)
  const [direction, setDirection] = useStored<Direction>('direction', 'updown')
  const [pattern, setPattern] = useStored<Pattern>('pattern', 'straight', (v) =>
    PATTERNS.some((x) => x.id === v),
  )
  const [octaves, setOctaves] = useStored('octaves', 1)
  const [tempo, setTempo] = useStored('tempo', 90)

  const scale = useMemo(() => scaleById(scaleId)!, [scaleId])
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
  const [system, setSystem] = useStored<'nps' | 'caged'>('posSystem', 'nps')
  const caged = useMemo(
    () =>
      standardShift(sounding) === null
        ? []
        : cagedBoxes(
            sounding,
            set,
            parentMajor(
              rootNumber,
              notes.map((n) => n.pc),
            ),
            FRETS,
          ),
    [sounding, set, rootNumber, notes],
  )
  const useCaged = system === 'caged' && caged.length > 0
  const boxes = useMemo(
    () => (useCaged ? caged.map((b) => b.notes) : positionBoxes(sounding, set, perString, FRETS)),
    [useCaged, caged, sounding, set, perString],
  )
  const boxName = (i: number) => (useCaged ? `${caged[i]!.shape} shape` : `Position ${i + 1}`)
  // A position belongs to one scale on one neck: a new scale or tuning starts on "All notes".
  const boxKey = `${scaleId}|${sounding.join()}|${useCaged}`
  const [pos, setPos] = useState({ key: boxKey, n: 0 })
  const position = pos.key === boxKey && pos.n <= boxes.length ? pos.n : 0
  const setPosition = (n: number) => setPos({ key: boxKey, n })
  const chosenBox = position > 0 ? boxes[position - 1] : undefined

  // Phase 5 (T5): opt-in hands-free gesture navigation in THEORY Scales.
  useTheoryCameraNav(true, {
    onNext: () => setPosition((position + 1) % (boxes.length + 1)),
    onPrev: () => setPosition((position + boxes.length) % (boxes.length + 1)),
    onTempoDelta: (delta) => setTempo((cur) => Math.max(40, Math.min(240, cur + delta))),
  })

  /** Pitch class -> what to print on a scale tone. */
  const scaleText = useMemo(
    () =>
      new Map(
        notes.map((n) => [
          n.pc,
          labels === 'notes' ? say(n.name) : n.degree.label === '1' ? 'R' : n.degree.label,
        ]),
      ),
    [notes, labels, say],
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

  const highlight: NeckHighlight[] = useMemo(() => {
    const marks = chosenBox ?? allNotes(sounding, set, FRETS)
    return marks.map((m) => ({
      ...m,
      degree: scaleText.get(pc(open[m.string]! + m.fret)) ?? m.degree,
    }))
  }, [chosenBox, sounding, set, open, scaleText])

  const preview = (): Preview | null => {
    const gap = Math.max(0.09, 60 / tempo / (rhythm / 4))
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

  const plan: StudyPlan | null = (() => {
    if (!keys && !(chosenBox ?? boxes[0])) return null
    const bits = t.fileBits(tempo)
    const where = keys
      ? `piano${octaves > 1 ? ' 2 octaves' : ''}`
      : chosenBox
        ? boxName(position - 1).toLowerCase()
        : 'all positions'
    const title = `${say(root)} ${plain(scale.label).toLowerCase()} · ${where}`
    const p = pattern === 'straight' ? '' : ` ${PATTERNS.find((x) => x.id === pattern)!.label}`
    bits.unshift(`${rhythm === 4 ? '4ths' : rhythm === 8 ? '8ths' : '16ths'} ${direction}${p}`)
    return { title, fileName: `${title} · ${bits.join(' ')}.atex` }
  })()

  const tex = (title: string) =>
    keys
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
          title,
          tempo,
          tunings,
          capo,
          program: instrument.program,
          boxes: chosenBox ? [chosenBox] : boxes,
          rhythm,
          direction,
          pattern,
        })

  /** Scales → Progressions: a backing in this key that suits the scale. */
  const jam = () => {
    const pick = jamFor(scale.id, minorKey)
    const p = PROGRESSIONS.find((x) => x.id === pick.progression)
    if (!p) return
    t.go('progressions', {
      chart: chartText(progressionChords(root, p).map((c) => say(c.name))),
      backStyle: pick.style,
      backTempo: STYLES.find((x) => x.id === pick.style)!.tempo,
    })
  }

  return (
    <TheoryFrame
      controls={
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
      }
      actions={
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
          <TempoStepper tempo={tempo} setTempo={setTempo} />
          <StudyActions plan={plan} tex={tex} tags={[THEORY_TAG]} />
        </>
      }
    >
      <div className={styles.summary} aria-live="polite">
        <strong>
          {say(root)} {scale.label}
        </strong>
        <span className={styles.tones}>
          {notes.map((n) => (
            <span key={n.name} className={styles.tone}>
              <b>{say(n.name)}</b>
              <small>{n.degree.label === '1' ? 'R' : n.degree.label}</small>
            </span>
          ))}
        </span>
        <span className="label">
          {formulaSteps(scale)}
          {scale.hint ? ` · ${scale.hint}` : ''}
          {scale.degrees.length === 7 &&
            (scale.id === 'major' || scale.id === 'minor') &&
            ` · relative ${say(relativeKey(root, minorKey) ?? '')}${minorKey ? '' : ' minor'}`}
        </span>
      </div>

      <NeckStage
        highlight={highlight}
        preview={preview}
        canPlay={keys || boxes.length > 0}
        wholeChord={false}
        piano={{
          low: 12 * Math.floor(keysRoot(rootNumber) / 12),
          octaves: octaves + 1,
          tones: scaleText,
          label: `${say(root)} ${scale.label} on piano`,
        }}
        tools={
          <HardwareButton
            size="small"
            label="Jam over this"
            title={`Make a backing track in ${say(root)} that suits this scale`}
            onClick={jam}
          />
        }
        beforeNeck={
          !keys && (
            <div className={styles.scrollRow}>
              {caged.length > 0 && (
                <ButtonGroup
                  mode="radiogroup"
                  label="Position system"
                  value={useCaged ? 'caged' : 'nps'}
                  onChange={(v: 'nps' | 'caged') => {
                    t.audition.stop()
                    setSystem(v)
                  }}
                  items={[
                    {
                      value: 'nps',
                      label: `${perString} per string`,
                      title: `${perString} notes on every string, one shape per scale note`,
                    },
                    {
                      value: 'caged',
                      label: 'CAGED',
                      title: 'Five shapes named after the open C, A, G, E and D chords',
                    },
                  ]}
                />
              )}
              <ButtonGroup
                mode="radiogroup"
                label="Position"
                value={String(position)}
                onChange={(v) => {
                  t.audition.stop()
                  setPosition(Number(v))
                }}
                items={[
                  { value: '0', label: 'All notes' },
                  ...boxes.map((_, i) => ({ value: String(i + 1), label: boxName(i) })),
                ]}
              />
            </div>
          )
        }
        onPickScale={(r, id) => {
          t.setRoot(r)
          setScaleId(id)
          setPosition(0)
        }}
      >
        {keyChords.length > 0 && (
          <div className={styles.keyChords}>
            <h3 className={styles.heading}>
              Chords in {say(root)} {plain(scale.label)}
            </h3>
            <div className={styles.voicings} role="list" aria-label="Chords in this key">
              {keyChords.map((c) => (
                <button
                  key={c.roman}
                  type="button"
                  role="listitem"
                  className={`${tab.chordCard} ${styles.voicingCard}`}
                  disabled={!c.playable}
                  title={`Open ${say(c.name)} in Chords`}
                  onClick={() => {
                    t.setRoot(c.rootName)
                    t.go('chords', { quality: c.quality, inversion: 0 })
                  }}
                >
                  <span className={styles.roman}>{c.roman}</span>
                  {c.frets && !keys ? <ChordDiagram frets={c.frets} width={96} /> : null}
                  <strong>{say(c.name)}</strong>
                </button>
              ))}
            </div>
          </div>
        )}
      </NeckStage>
    </TheoryFrame>
  )
}
