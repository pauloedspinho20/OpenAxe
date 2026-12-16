/**
 * Chord library (issue #459): pick a root and quality, click a voicing to
 * write it into the beat at the cursor with its diagram; and the name of the
 * chord the beat already holds (capo-aware), one click to label it.
 */
import { model, type Settings } from '@coderline/alphatab'
import { HardwareButton, Select } from '@openaxe/ui'
import { useState } from 'react'

import styles from '../MediaCenter.module.css'
import { nameChord, QUALITIES, ROOTS, voicings } from './chords'
import { openPitches } from './fretboard'
import * as edit from './scoreEdit'
import * as ops from './scoreOps'
import t from './TabWorkspace.module.css'

type Apply = (fn: (score: model.Score, s: Settings) => edit.EditCursor | void) => void

interface ChordLibraryProps {
  score: model.Score
  c: edit.EditCursor
  apply: Apply
}

const pc = (n: number) => ((n % 12) + 12) % 12

export function ChordLibrary({ score, c, apply }: ChordLibraryProps) {
  const staff = score.tracks[c.track]?.staves[c.staff]
  const [root, setRoot] = useState(0)
  const [quality, setQuality] = useState('')
  if (!staff || staff.isPercussion) return null
  const tunings = staff.stringTuning.tunings
  const capo = staff.capo
  const open = openPitches(tunings)
  const beat = edit.beatAt(score, c)
  // Sounding pitches of the beat (the capo raises every string).
  // Piano notes have no string/fret: use the note's own pitch there.
  const sounding = (beat?.notes ?? []).map((n) =>
    n.isStringed && n.string > 0 ? open[n.string]! + n.fret + capo : n.realValue,
  )
  const detected = nameChord(sounding)
  const shapeName = capo ? nameChord(sounding.map((p) => p - capo)) : null
  const name = `${ROOTS[root]}${quality}`
  // With a capo, finger the shape a capo's worth lower so it sounds as named.
  const list = voicings(tunings, pc(root - capo), quality)
  const shapeOf = capo ? `${ROOTS[pc(root - capo)]}${quality}` : null
  return (
    <div className={t.chordLib}>
      <div className={t.tapRow}>
        <span>
          This beat: <strong>{detected ?? (sounding.length ? 'no chord found' : '—')}</strong>
          {shapeName && detected && (
            <span className={styles.dim}>
              {' '}
              ({shapeName} shape, capo {capo})
            </span>
          )}
        </span>
        {detected && (
          <HardwareButton
            size="small"
            label="Label it"
            title={`Name this beat's chord ${detected}`}
            onClick={() => apply((sc, s) => ops.setChord(sc, c, detected, s))}
          />
        )}
      </div>
      <div className={t.tapRow}>
        <Select value={root} onChange={(e) => setRoot(Number(e.target.value))} aria-label="Root">
          {ROOTS.map((r, i) => (
            <option key={r} value={i}>
              {r}
            </option>
          ))}
        </Select>
        <Select
          value={quality}
          onChange={(e) => setQuality(e.target.value)}
          aria-label="Chord quality"
        >
          {QUALITIES.map((q) => (
            <option key={q.id} value={q.id}>
              {q.label}
            </option>
          ))}
        </Select>
        {shapeOf && (
          <span className={styles.dim}>
            {shapeOf} shapes (capo {capo})
          </span>
        )}
      </div>
      {list.length === 0 ? (
        <p className={t.hint}>
          The library has shapes for 6-string standard tuning (or one tuned evenly up or down).
        </p>
      ) : (
        <div className={t.chordGrid} role="list" aria-label={`${name} voicings`}>
          {list.map((v) => (
            <button
              key={v.frets.join(',')}
              type="button"
              role="listitem"
              className={t.chordCard}
              title={`Write ${name} (${v.shape}) at the cursor`}
              aria-label={`${name}, ${v.shape}: ${v.frets.map((f) => (f < 0 ? 'x' : f)).join(' ')}`}
              onClick={() => apply((sc, s) => ops.insertVoicing(sc, c, v.frets, name, s))}
            >
              <ChordDiagram frets={v.frets} />
              <span>{v.shape}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * A small chord box turned a quarter turn left so it reads like the neck:
 * nut on the left, frets running right, the lowest string at the bottom.
 */
export function ChordDiagram({
  frets,
  width,
}: {
  frets: readonly number[]
  /** Rendered width in px (the box scales); defaults to the compact 64. */
  width?: number
}) {
  const played = frets.filter((f) => f > 0)
  const top = played.length && Math.max(...played) > 4 ? Math.min(...played) : 1
  const W = 64
  const H = 58
  const n = frets.length
  // Along the neck (fret axis) and across it (string axis, low string at the bottom).
  const fx = (k: number) => 14 + k * 11
  const sy = (i: number) => 43 - (i * 37) / (n - 1)
  const x = (f: number) => fx(f - top + 0.5)
  return (
    <svg
      width={width ?? W}
      height={((width ?? W) * H) / W}
      viewBox={`0 0 ${W} ${H}`}
      aria-hidden
      className={t.chordSvg}
    >
      {top === 1 ? (
        <line y1={sy(0)} y2={sy(n - 1)} x1={14} x2={14} strokeWidth={3} />
      ) : (
        <text x={x(top)} y={55} textAnchor="middle" fontSize={8}>
          {top}
        </text>
      )}
      {Array.from({ length: 5 }, (_, i) => (
        <line key={`f${i}`} y1={sy(0)} y2={sy(n - 1)} x1={fx(i)} x2={fx(i)} />
      ))}
      {Array.from({ length: n }, (_, i) => (
        <line key={`s${i}`} y1={sy(i)} y2={sy(i)} x1={14} x2={58} />
      ))}
      {frets.map((f, i) =>
        f < 0 ? (
          <text key={i} x={8} y={sy(i) + 3} textAnchor="middle" fontSize={8}>
            ×
          </text>
        ) : f === 0 ? (
          <circle key={i} cy={sy(i)} cx={8} r={2.5} fill="none" />
        ) : (
          <circle key={i} cy={sy(i)} cx={x(f)} r={3.6} className={t.chordDot} />
        ),
      )}
    </svg>
  )
}
