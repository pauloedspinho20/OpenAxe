/**
 * What every THEORY mode shares (issue #522 split): the key, instrument,
 * tuning, capo and labels, the audio preview, and the "Study in tabs" flow.
 * `TheoryView` builds it; each mode reads it with `useTheory()`.
 */
import {
  createContext,
  useContext,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react'
import type { Spelling } from './pitch'

import type { INSTRUMENTS } from '../tabs/instruments'
import type { TuningGroup, TuningPreset } from './tunings'
import type { useAudition } from './useAudition'
import type { Labels, Mode, StudyPlan, NeckRangeId } from './theoryShared'

type Setter<T> = Dispatch<SetStateAction<T>>

export interface Theory {
  mode: Mode
  /** The media library beside Theory, when the host offers a toggle for it. */
  libraryOpen?: boolean | undefined
  toggleLibrary?: (() => void) | undefined
  /** Optional library sidebar node rendered below the full-width Theory toolbar. */
  librarySidebar?: ReactNode | undefined
  /** Whether the library sidebar is docked as a left column (vs overlay drawer). */
  libraryDocked?: boolean | undefined
  switchMode: (m: Mode) => void
  /** Switch mode with some of the target's settings (written to storage first). */
  go: (m: Mode, patch?: Record<string, string | number | boolean>) => void
  root: string
  setRoot: Setter<string>
  rootNumber: number
  labels: Labels
  /** Note-name preference; `say` applies it to a note or chord name for display. */
  spelling: Spelling
  setSpelling: Setter<Spelling>
  say: (noteOrChord: string) => string
  setLabels: Setter<Labels>
  instrument: (typeof INSTRUMENTS)[number]
  instrumentId: string
  /** Picks an instrument, back on its default tuning. */
  chooseInstrument: (id: string) => void
  /** A keyboard (no strings). */
  keys: boolean
  /** Written tuning, highest string first. */
  tunings: readonly number[]
  tuningKey: string
  setTuningKey: Setter<string>
  presets: readonly TuningPreset[]
  defaultPreset: string
  tuningGroups: readonly TuningGroup[]
  capo: number
  /** Part of the neck drawn, and a mirrored (left-handed) neck. */
  neckRange: NeckRangeId
  setNeckRange: Setter<NeckRangeId>
  leftHanded: boolean
  setLeftHanded: Setter<boolean>
  setCapo: Setter<number>
  /** Tuning with the capo folded in (what the neck maths uses). */
  sounding: readonly number[]
  /** Open-string pitch by string number. */
  open: readonly number[]
  audition: ReturnType<typeof useAudition>
  error: string | null
  setError: Setter<string | null>
  busy: boolean
  /** Import the generated file into the library and open it in Tabs. */
  study: (plan: StudyPlan, tex: (title: string) => string, tags?: readonly string[]) => void
  /** The file-name bits every mode shares: tempo, capo, a non-default tuning. */
  fileBits: (tempo: number) => string[]
}

export const TheoryContext = createContext<Theory | null>(null)

export function useTheory(): Theory {
  const t = useContext(TheoryContext)
  if (!t) throw new Error('useTheory() outside TheoryView')
  return t
}
