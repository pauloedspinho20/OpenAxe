/**
 * THEORY → Circle (issue #522): the circle of fifths. Click a key to choose
 * it; its seven chords light up in one wedge with their numerals, the key
 * signature and the closest keys are listed, and the chords can be heard.
 */
import { ButtonGroup, HardwareButton } from '@openaxe/ui'
import { useMemo, type KeyboardEvent } from 'react'

import { QUALITIES } from '../tabs/chords'
import { STYLES } from './backing'
import { chartText } from './chart'
import {
  keyName,
  keySignature,
  MAJOR_KEYS,
  MINOR_KEYS,
  pcOf,
  placedChords,
  relatedKeys,
  slotOf,
  type Ring,
} from './circle'
import { jamFor, PROGRESSIONS, progressionChords } from './harmony'
import { pc, ROOT_NAMES } from './pitch'
import { PlayButton, TheoryFrame } from './TheoryFrame'
import { useTheory } from './theoryContext'
import styles from './TheoryView.module.css'
import type { LitStep } from './useAudition'
import { useStored } from './useStored'

const SIZE = 400
const C = SIZE / 2
const R_OUT = 192
const R_MID = 134
const R_IN = 84

/** Point at `r` from the centre, `deg` clockwise from the top. */
const at = (r: number, deg: number) => {
  const a = ((deg - 90) * Math.PI) / 180
  return [C + r * Math.cos(a), C + r * Math.sin(a)] as const
}

/** One ring slot as an annular wedge. */
function wedge(slot: number, r0: number, r1: number) {
  const a0 = slot * 30 - 15
  const a1 = slot * 30 + 15
  const [x0, y0] = at(r1, a0)
  const [x1, y1] = at(r1, a1)
  const [x2, y2] = at(r0, a1)
  const [x3, y3] = at(r0, a0)
  return `M${x0} ${y0} A${r1} ${r1} 0 0 1 ${x1} ${y1} L${x2} ${y2} A${r0} ${r0} 0 0 0 ${x3} ${y3}Z`
}

export function CircleMode() {
  const t = useTheory()
  const { rootNumber, say, audition } = t
  const [minor, setMinor] = useStored<boolean>('circleMinor', false)
  const ring: Ring = minor ? 'minor' : 'major'
  const slot = slotOf(rootNumber, ring)
  /** The tonic as minor keys are usually spelled (G♯ minor, not A♭ minor). */
  const tonicName = ring === 'major' ? MAJOR_KEYS[slot]! : MINOR_KEYS[slot]!
  const chords = useMemo(() => placedChords(ring, tonicName), [ring, tonicName])
  const related = relatedKeys(slot, ring)
  // A minor key shares its relative major's slot, so its signature too.
  const sig = keySignature(slot, ring)
  const title = `${say(tonicName)} ${minor ? 'minor' : 'major'}`

  const choose = (s: number, r: Ring) => {
    audition.stop()
    t.setRoot(ROOT_NAMES[pcOf(s, r)]!)
    if ((r === 'minor') !== minor) setMinor(r === 'minor')
  }

  const chordNotes = (root: number, quality: string) => {
    const iv = QUALITIES.find((q) => q.id === quality)?.intervals ?? [0, 4, 7]
    const r = 48 + pc(root)
    return iv.map((i) => r + i)
  }
  const hear = (romans: string[], beat = 0.9) => {
    const steps: LitStep[] = romans.flatMap((roman, i) => {
      const c = chords.find((x) => x.roman === roman)
      return c
        ? [
            {
              notes: chordNotes(c.root, c.quality),
              at: i * beat,
              length: beat * 0.95,
              ids: [roman],
            },
          ]
        : []
    })
    audition.play(steps, 'keys')
  }
  // I–IV–V–I, or i–iv–v–i: the cadence that says "this is the key".
  const cadence = chords.length ? [0, 3, 4, 0].map((d) => chords[d]!.roman) : []

  const onKey = (e: KeyboardEvent, s: number, r: Ring) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]
    if (step) {
      e.preventDefault()
      choose(s + step, r)
      const next = (e.currentTarget.parentElement?.querySelector(
        `[data-slot="${r}:${pc(s + step)}"]`,
      ) ?? null) as SVGGElement | null
      next?.focus()
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      choose(s, r)
    }
  }

  const sector = (s: number, r: Ring) => {
    const chord = chords.find((c) => c.slot === s && c.ring === r)
    const tonic = s === slot && r === ring
    const playing = chord ? audition.lit.has(chord.roman) : false
    const [r0, r1] = r === 'major' ? [R_MID, R_OUT] : [R_IN, R_MID]
    const [lx, ly] = at((r0 + r1) / 2 + (chord ? 6 : 0), s * 30)
    const [nx, ny] = at(r1 - 11, s * 30)
    const name = keyName(s, r)
    const cls = [
      styles.sector,
      chord ? styles.sectorInKey : '',
      tonic ? styles.sectorTonic : '',
      playing ? styles.sectorPlaying : '',
    ].join(' ')
    return (
      <g
        key={`${r}${s}`}
        className={cls}
        data-slot={`${r}:${s}`}
        role="radio"
        aria-checked={tonic}
        aria-label={`${say(r === 'minor' ? name.slice(0, -1) : name)} ${r}${chord ? `, ${chord.roman} in ${title}` : ''}`}
        tabIndex={tonic ? 0 : -1}
        onClick={() => choose(s, r)}
        onKeyDown={(e) => onKey(e, s, r)}
      >
        <path d={wedge(s, r0, r1)} />
        <text x={lx} y={ly} className={styles.sectorName}>
          {say(chord ? chord.name : name)}
        </text>
        {chord && (
          <text x={nx} y={ny} className={styles.sectorRoman}>
            {chord.roman}
          </text>
        )}
      </g>
    )
  }

  /** Circle → Progressions: a backing track in this key. */
  const backing = () => {
    const pick = jamFor(minor ? 'minor' : 'major', minor)
    const p = PROGRESSIONS.find((x) => x.id === pick.progression)
    if (!p) return
    t.go('progressions', {
      chart: chartText(progressionChords(tonicName, p).map((c) => say(c.name))),
      backStyle: pick.style,
      backTempo: STYLES.find((x) => x.id === pick.style)!.tempo,
    })
  }

  return (
    <TheoryFrame
      asKey
      instrument={false}
      controls={
        <ButtonGroup
          mode="radiogroup"
          label="Key type"
          value={ring}
          // Same tonic, other mode (A major ↔ A minor).
          onChange={(r: Ring) => choose(slotOf(rootNumber, r), r)}
          items={[
            { value: 'major', label: 'Major' },
            { value: 'minor', label: 'Minor' },
          ]}
        />
      }
      actions={
        <>
          <HardwareButton
            label="Show the scale"
            title={`Open ${title} in Scales`}
            onClick={() => t.go('scales', { scale: minor ? 'minor' : 'major' })}
          />
          <HardwareButton
            variant="accent"
            label="Backing track in this key"
            title={`Make a chart in ${title} and open it in Progressions`}
            onClick={backing}
          />
        </>
      }
    >
      <div className={styles.summary} aria-live="polite">
        <strong>{title}</strong>
        <span className={styles.dim}>
          {sig.text}
          {' · relative '}
          {say(related[0]!.key.name)}
        </span>
      </div>

      <div className={styles.toolbar}>
        <PlayButton
          canPlay={cadence.length > 0}
          onPlay={() => hear(cadence)}
          label={`Play ${cadence.join('–')}`}
          title="Hear the cadence that sets up the key"
        />
      </div>

      <div className={styles.circleWrap}>
        <svg
          className={styles.circle}
          viewBox={`0 0 ${SIZE} ${SIZE}`}
          role="radiogroup"
          aria-label="Circle of fifths"
        >
          {Array.from({ length: 12 }, (_, s) => sector(s, 'major'))}
          {Array.from({ length: 12 }, (_, s) => sector(s, 'minor'))}
          <text x={C} y={C - 6} className={styles.circleCentre}>
            {say(tonicName)}
            {minor ? 'm' : ''}
          </text>
          <text x={C} y={C + 16} className={styles.circleSig}>
            {sig.count ? `${sig.count}${sig.sign}` : '♮'}
          </text>
        </svg>

        <div className={styles.circleSide}>
          <h3 className={styles.heading}>Chords in {title}</h3>
          <div className={styles.fits} role="group" aria-label="Chords in this key">
            {chords.map((c) => (
              <HardwareButton
                key={c.roman}
                size="small"
                label={`${c.roman} · ${say(c.name)}`}
                title={`Hear ${say(c.name)}`}
                onClick={() => hear([c.roman], 1.4)}
              />
            ))}
          </div>
          <h3 className={styles.heading}>Closest keys</h3>
          <div className={styles.fits} role="group" aria-label="Related keys">
            {related.map((k) => (
              <HardwareButton
                key={k.role}
                size="small"
                label={`${k.role}: ${say(k.key.name)}`}
                title={`Choose ${say(k.key.name)}`}
                onClick={() => choose(k.key.slot, k.key.ring)}
              />
            ))}
          </div>
          <p className={styles.dim}>
            Neighbours on the circle share all but one note, which is why they make the smoothest
            key changes. Arrow keys move around the circle.
          </p>
        </div>
      </div>
    </TheoryFrame>
  )
}
