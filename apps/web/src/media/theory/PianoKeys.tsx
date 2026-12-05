/**
 * Clickable keyboard for THEORY (issue #519): marks the tones of a scale or
 * chord with their degree or note name, highlights what is sounding, and
 * reports clicks so the caller can audition the key.
 */
import { noteName } from '../tabs/fretboard'
import { pc } from './pitch'
import styles from './PianoKeys.module.css'

const WHITE = [0, 2, 4, 5, 7, 9, 11]
const BLACK_AFTER: Record<number, number> = { 1: 0, 3: 1, 6: 3, 8: 4, 10: 5 }

export interface PianoKeysProps {
  /** Lowest key, a C (MIDI). */
  low: number
  octaves: number
  /** Pitch class -> label to print on the key. */
  tones: ReadonlyMap<number, string>
  rootPc: number
  /** Exact MIDI pitches to mark instead of whole pitch classes (a chord voicing). */
  pitches?: ReadonlySet<number> | undefined
  /** MIDI pitches sounding now. */
  active?: ReadonlySet<number>
  onKey?: (midi: number) => void
  label: string
}

export function PianoKeys({
  low,
  octaves,
  tones,
  rootPc,
  pitches,
  active,
  onKey,
  label,
}: PianoKeysProps) {
  const whites = WHITE.length * octaves
  const key = (midi: number, black: boolean, style: React.CSSProperties) => {
    const p = pc(midi)
    const marked = pitches ? pitches.has(midi) : tones.has(p)
    const text = marked ? tones.get(p) : undefined
    return (
      <button
        key={midi}
        type="button"
        className={`${black ? styles.black : styles.white} ${marked ? styles.marked : ''} ${
          marked && p === rootPc ? styles.root : ''
        } ${active?.has(midi) ? styles.active : ''}`}
        style={style}
        aria-label={`${noteName(midi)}${text ? ` (${text})` : ''}`}
        title={noteName(midi)}
        onClick={() => onKey?.(midi)}
      >
        {text && <span className={styles.mark}>{text}</span>}
      </button>
    )
  }
  const keys: React.ReactNode[] = []
  for (let o = 0; o < octaves; o++) {
    WHITE.forEach((w, i) => {
      const idx = o * 7 + i
      keys.push(
        key(low + o * 12 + w, false, {
          left: `${(idx / whites) * 100}%`,
          width: `${100 / whites}%`,
        }),
      )
    })
  }
  for (let o = 0; o < octaves; o++) {
    for (const [semi, after] of Object.entries(BLACK_AFTER)) {
      const idx = o * 7 + after + 1
      keys.push(
        key(low + o * 12 + Number(semi), true, {
          left: `${(idx / whites) * 100}%`,
          width: `${(100 / whites) * 0.62}%`,
        }),
      )
    }
  }
  return (
    <div className={styles.keyboard} role="group" aria-label={label}>
      {keys}
    </div>
  )
}
