/** Constants and small helpers the THEORY modes share. */
import type { FretPos } from '../tabs/fretboard'
import { INSTRUMENTS } from '../tabs/instruments'
import { parseRoot } from './pitch'

export type Mode = 'scales' | 'chords' | 'circle' | 'progressions' | 'sheet' | 'ear'
export const MODES: readonly Mode[] = ['scales', 'chords', 'circle', 'progressions', 'sheet', 'ear']
export type Labels = 'degrees' | 'notes'

export const GUITARS = INSTRUMENTS.filter((i) => i.tunings.length > 0)
/** Everything the theory tools can show: fretted instruments and keyboards. */
export const CHOICES = INSTRUMENTS.filter((i) => !i.percussion)
export const FRETS = 22

/** Which part of the neck the Scales / Chords stage draws (issue #522). */
export const NECK_RANGES = [
  { id: 'full', label: `Whole neck (0–${FRETS})`, from: 0, to: FRETS },
  { id: 'open', label: 'Open position (0–12)', from: 0, to: 12 },
  { id: 'middle', label: 'Middle (5–17)', from: 5, to: 17 },
  { id: 'high', label: `Up high (12–${FRETS})`, from: 12, to: FRETS },
] as const
export type NeckRangeId = (typeof NECK_RANGES)[number]['id']

export const rootPc = (name: string) => parseRoot(name)?.pc ?? 0
/** Keyboard root near middle C, as the piano exercises write it. */
export const keysRoot = (p: number) => 60 + (p > 6 ? p - 12 : p)
export const posId = (p: FretPos) => `${p.string}:${p.fret}`
/** "3:5" -> string 3, fret 5; null for a key id (a MIDI pitch). */
export const parsePos = (id: string): FretPos | null => {
  const m = /^(\d+):(\d+)$/.exec(id)
  return m ? { string: Number(m[1]), fret: Number(m[2]) } : null
}
export const plain = (label: string) => label.replace(/ \(.*\)/, '')
export const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`

/** What "Study in tabs" would write: the song title and a settings-specific file name. */
export interface StudyPlan {
  title: string
  fileName: string
}
