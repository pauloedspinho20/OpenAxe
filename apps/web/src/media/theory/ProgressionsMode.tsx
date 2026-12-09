/**
 * THEORY → Progressions: an iReal-style chord chart (typed, loaded or built
 * by clicking) turned into a drums / bass / chords backing track.
 */
import { HardwareButton, Select, Stepper } from '@openaxe/ui'
import { useMemo } from 'react'

import tab from '../tabs/TabWorkspace.module.css'
import { THEORY_TAG } from '../mediaViews'
import {
  backingTex,
  barLengths,
  barQuarters,
  chorusTempo,
  COMP_INSTRUMENTS,
  KEY_STEPS,
  MIX_LEVELS,
  STYLES,
  TEMPO_STEPS,
  type CompInstrument,
  type MixTrack,
  type StyleId,
} from './backing'
import { ChartBuilder } from './ChartBuilder'
import { chartText, parseChart, parseChord, transposeChart } from './chart'
import { PROGRESSIONS, progressionChords } from './harmony'
import { CopyLinkButton, PlayButton, StudyActions, TempoStepper, TheoryFrame } from './TheoryFrame'
import { useTheory } from './theoryContext'
import { mmss, plain, type StudyPlan } from './theoryShared'
import styles from './TheoryView.module.css'
import type { LitStep } from './useAudition'
import { useStored } from './useStored'

export function ProgressionsMode() {
  const t = useTheory()
  const { root, audition, say } = t
  const [chart, setChart] = useStored('chart', 'Am7 | D7 | Gmaj7 | Cmaj7 | F#m7b5 | B7 | Em7 | Em7')
  const [backStyle, setBackStyle] = useStored<StyleId>('backStyle', 'swing', (v) =>
    STYLES.some((x) => x.id === v),
  )
  const [comp, setComp] = useStored<CompInstrument>('comp', 'piano', (v) =>
    COMP_INSTRUMENTS.some((x) => x.id === v),
  )
  const [choruses, setChoruses] = useStored('choruses', 4)
  const [keyStep, setKeyStep] = useStored('keyStep', 0, (v) => KEY_STEPS.some((k) => k.semis === v))
  const [tempoStep, setTempoStep] = useStored('tempoStep', 0, (v) =>
    TEMPO_STEPS.some((x) => x.bpm === v),
  )
  const [countIn, setCountIn] = useStored<boolean>('countIn', false)
  const level = (v: number) => MIX_LEVELS.some((l) => l.value === v)
  const [drumsLevel, setDrumsLevel] = useStored('mixDrums', 15, level)
  const [bassLevel, setBassLevel] = useStored('mixBass', 15, level)
  const [chordsLevel, setChordsLevel] = useStored('mixChords', 15, level)
  const mixLevels: Record<MixTrack, number> = {
    drums: drumsLevel,
    bass: bassLevel,
    chords: chordsLevel,
  }
  const setLevel: Record<MixTrack, (v: number) => void> = {
    drums: setDrumsLevel,
    bass: setBassLevel,
    chords: setChordsLevel,
  }
  const [backTempo, setBackTempo] = useStored(
    'backTempo',
    STYLES.find((s) => s.id === 'swing')!.tempo,
  )

  const parsed = useMemo(() => parseChart(chart), [chart])
  const backStyleDef = STYLES.find((x) => x.id === backStyle)!
  const barQ = barQuarters(backStyle)
  /** Only the levels moved off Full, so a default mix writes the same file as before. */
  const mix = Object.fromEntries(Object.entries(mixLevels).filter(([, v]) => v !== 15)) as Partial<
    Record<MixTrack, number>
  >
  const mixed = Object.keys(mix).length > 0
  const seconds =
    (countIn ? (barQ * 60) / backTempo : 0) +
    Array.from({ length: choruses }, (_, c) => {
      const bpm = chorusTempo(backTempo, tempoStep, c)
      return (parsed.bars.length * barQ * 60) / bpm
    }).reduce((a, b) => a + b, 0)

  /** One pass of the chart as block chords. */
  const preview = () => {
    const beat = 60 / backTempo
    const steps: LitStep[] = []
    parsed.bars.forEach((bar, b) => {
      let at = b * barQ * beat
      const beats = barLengths(bar.chords.length, backStyle)
      bar.chords.slice(0, beats.length).forEach((c, k) => {
        const r = 48 + c.root
        const notesOf = c.intervals.map((i) => r + i)
        if (c.bass !== null) notesOf.unshift(36 + c.bass)
        steps.push({ notes: notesOf, at, length: beats[k]! * beat * 0.95, ids: [`bar:${b}`] })
        at += beats[k]! * beat
      })
    })
    audition.play(steps, 'keys')
  }

  const plan: StudyPlan | null = (() => {
    if (!parsed.bars.length) return null
    const bits = t.fileBits(backTempo)
    const first = parsed.bars
      .slice(0, 3)
      .map((b) => b.chords[0]!.symbol)
      .join(' ')
    const title = `${plain(backStyleDef.label)} backing · ${first}`
    let h = 0
    for (const ch of `${chart}|${comp}`) h = (h * 31 + ch.charCodeAt(0)) >>> 0
    bits.unshift(`${choruses}x`, comp, h.toString(36))
    if (keyStep && choruses > 1) bits.unshift(`key ${keyStep > 0 ? '+' : ''}${keyStep} each`)
    if (tempoStep && choruses > 1) bits.unshift(`+${tempoStep}bpm each`)
    if (countIn) bits.unshift('count-in')
    if (mixed)
      bits.unshift(
        `mix ${Object.entries(mix)
          .map(([k, v]) => `${k[0]}${v}`)
          .join('')}`,
      )
    return { title, fileName: `${title} · ${bits.join(' ')}.atex` }
  })()

  const tex = (title: string) =>
    backingTex({
      title,
      tempo: backTempo,
      style: backStyle,
      bars: parsed.bars,
      choruses,
      comp,
      keyStep,
      tempoStep,
      countIn,
      ...(mixed ? { mix } : {}),
    })

  return (
    <TheoryFrame
      asKey
      instrument={false}
      controls={
        <>
          <Select
            value=""
            onChange={(e) => {
              const p = PROGRESSIONS.find((x) => x.id === e.target.value)
              if (p) setChart(chartText(progressionChords(root, p).map((c) => say(c.name))))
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
      }
      actions={
        <>
          <Select
            value={backStyle}
            onChange={(e) => {
              const id = e.target.value as StyleId
              const def = STYLES.find((x) => x.id === id)!
              setBackStyle(id)
              setBackTempo(def.tempo)
              if (def.comp) setComp(def.comp)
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
          <TempoStepper tempo={backTempo} setTempo={setBackTempo} max={300} />
          <Select
            value={String(tempoStep)}
            onChange={(e) => setTempoStep(Number(e.target.value))}
            label="Speed up"
            title="Raise the tempo at every new chorus, to work a tune up to speed"
            disabled={choruses < 2}
          >
            {TEMPO_STEPS.map((x) => (
              <option key={x.bpm} value={x.bpm}>
                {x.label}
              </option>
            ))}
          </Select>
          <div className={styles.mix} role="group" aria-label="Mix">
            {(['drums', 'bass', 'chords'] as const).map((k) => (
              <Select
                key={k}
                value={String(mixLevels[k])}
                onChange={(e) => setLevel[k](Number(e.target.value))}
                label={`${k[0]!.toUpperCase()}${k.slice(1)} level`}
              >
                {MIX_LEVELS.map((l) => (
                  <option key={l.value} value={l.value}>
                    {l.label}
                  </option>
                ))}
              </Select>
            ))}
          </div>
          <HardwareButton
            size="small"
            label="Count-in bar"
            active={countIn}
            title="Start with one bar of drum sticks before the first chorus"
            onClick={() => setCountIn((v) => !v)}
          />
          <StudyActions
            plan={plan}
            tex={tex}
            tags={[THEORY_TAG, 'backing']}
            generateLabel="Generate backing track"
          />
        </>
      }
    >
      <div className={styles.summary} aria-live="polite">
        <strong>Backing track</strong>
        <span>
          {parsed.bars.length} bars of {backStyleDef.meter?.join('/') ?? '4/4'} × {choruses} ·{' '}
          {backTempo}
          {tempoStep && choruses > 1
            ? `–${chorusTempo(backTempo, tempoStep, choruses - 1)}`
            : ''}{' '}
          bpm · {mmss(Math.round(seconds))}
        </span>
      </div>

      <div className={styles.toolbar}>
        <PlayButton
          canPlay={parsed.bars.length > 0}
          onPlay={preview}
          label="Preview chords"
          title="Hear one pass of the chart"
        />
        <CopyLinkButton />
      </div>

      <div className={styles.backing}>
        <ChartBuilder
          rootName={root}
          say={say}
          chart={chart}
          onChange={setChart}
          onHear={(c) => {
            const r = 48 + c.root
            const q = parseChord(c.name.replace(/♭/g, 'b').replace(/♯/g, '#'))
            if (typeof q === 'string') return
            audition.play(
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
          Separate bars with |, up to 4 chords per bar; % repeats the last bar. Slash chords (C/E)
          set the bass. *A marks a section, {'{ }'} repeats the bars inside, N1 and N2 start the
          first and second endings. {backStyleDef.hint}.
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
            <li key={i} className={audition.lit.has(`bar:${i}`) ? styles.barOn : undefined}>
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
    </TheoryFrame>
  )
}
