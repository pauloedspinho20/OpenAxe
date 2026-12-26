/**
 * THEORY sub-view (issue #519): pick a scale, chord or progression, see it on
 * the neck or keyboard, hear it, and send it to the tabs engine as a generated
 * AlphaTex song to play, loop and practise. Sheet lays a whole family out on
 * one printable page; Ear trains the ear.
 *
 * This is the shell (issue #522 split): the settings every mode shares, the
 * audio preview and the Study-in-tabs flow, handed to the mode components
 * (`ScalesMode`, `ChordsMode`, `ProgressionsMode`, `SheetMode`, `EarTrainer`)
 * through `TheoryContext`.
 */
import { useMemo, useState, type ReactNode } from 'react'

import { useMediaStore } from '../mediaStore'
import { openPitches } from '../tabs/fretboard'
import { tuningPresets } from '../tabs/scoreOps'
import { ChordsMode } from './ChordsMode'
import { CircleMode } from './CircleMode'
import { EarTrainer } from './EarTrainer'
import { respell, ROOT_NAMES, SPELLINGS, type Spelling } from './pitch'
import { ProgressionsMode } from './ProgressionsMode'
import { ScalesMode } from './ScalesMode'
import { SheetMode } from './SheetMode'
import { TheoryFrame } from './TheoryFrame'
import { TheoryContext, type Theory } from './theoryContext'
import {
  CHOICES,
  GUITARS,
  MODES,
  NECK_RANGES,
  rootPc,
  type Labels,
  type Mode,
  type NeckRangeId,
  type StudyPlan,
} from './theoryShared'
import { groupTunings } from './tunings'
import { useAudition } from './useAudition'
import { useStored, writeStored } from './useStored'
import { useTheoryCameraNav } from './useTheoryCameraNav'

export function TheoryView({
  onStudy,
  libraryOpen,
  onToggleLibrary,
  librarySidebar,
  libraryDocked,
}: {
  onStudy: (itemId: string) => void
  libraryOpen?: boolean
  onToggleLibrary?: () => void
  librarySidebar?: ReactNode
  libraryDocked?: boolean
}) {
  const [mode, setMode] = useStored<Mode>('mode', 'scales', (v) => MODES.includes(v))
  // No actions of its own: keeps gestures from reaching the rig in every mode.
  useTheoryCameraNav({})
  const [instrumentId, setInstrumentId] = useStored('instrument', GUITARS[0]!.id, (v) =>
    CHOICES.some((i) => i.id === v),
  )
  const instrument = CHOICES.find((i) => i.id === instrumentId)!
  const keys = instrument.tunings.length === 0
  // A keyboard has no strings; the guitar maths keeps a standard neck so hooks stay valid.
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
  const [neckRange, setNeckRange] = useStored<NeckRangeId>('neckRange', 'full', (v) =>
    NECK_RANGES.some((r) => r.id === v),
  )
  const [leftHanded, setLeftHanded] = useStored<boolean>('leftHanded', false)
  const [root, setRoot] = useStored('root', 'A', (v) =>
    (ROOT_NAMES as readonly string[]).includes(v),
  )
  const [labels, setLabels] = useStored<Labels>('labels', 'degrees')
  const [spelling, setSpelling] = useStored<Spelling>('spelling', 'key', (v) =>
    SPELLINGS.some((x) => x.id === v),
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const audition = useAudition()

  // Frets are written from the capo, so fold it into the tuning for the maths.
  const sounding = useMemo(() => tunings.map((p) => p + capo), [tunings, capo])
  const open = useMemo(() => openPitches(sounding), [sounding])

  const switchMode = (m: Mode) => {
    audition.stop()
    setError(null)
    setMode(m)
  }

  const study = async (
    plan: StudyPlan,
    tex: (title: string) => string,
    tags: readonly string[] = [],
  ) => {
    const { title, fileName: name } = plan
    audition.stop()
    setError(null)
    setBusy(true)
    try {
      const text = tex(title)
      if (!text) throw new Error('Nothing to write for these settings.')
      const s = useMediaStore.getState()
      const added = await s.importFiles([new File([text], name, { type: 'text/plain' })])
      const item = added[0] ?? useMediaStore.getState().items.find((i) => i.fileName === name)
      if (!item) throw new Error('The library did not accept the generated file.')
      const have = item.tags ?? []
      if (tags.some((t) => !have.includes(t)))
        await s.updateItem(item.id, { tags: [...new Set([...have, ...tags])] })
      await s.open(item.id)
      onStudy(item.id)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const theory: Theory = {
    mode,
    libraryOpen,
    toggleLibrary: onToggleLibrary,
    librarySidebar,
    libraryDocked,
    switchMode,
    go: (m, patch) => {
      if (patch) writeStored(patch)
      switchMode(m)
    },
    root,
    setRoot,
    rootNumber: rootPc(root),
    labels,
    setLabels,
    spelling,
    setSpelling,
    say: (n) => respell(n, spelling),
    instrument,
    instrumentId,
    chooseInstrument: (id) => {
      setInstrumentId(id)
      setTuningKey('')
    },
    keys,
    tunings,
    tuningKey,
    setTuningKey,
    presets,
    defaultPreset,
    tuningGroups,
    capo,
    setCapo,
    neckRange,
    setNeckRange,
    leftHanded,
    setLeftHanded,
    sounding,
    open,
    audition,
    error,
    setError,
    busy,
    study: (plan, tex, tags) => void study(plan, tex, tags),
    fileBits: (tempo) => {
      const bits = [`${tempo}bpm`]
      if (!keys && capo > 0) bits.push(`capo ${capo}`)
      if (!keys && tuningKey && tuningKey !== defaultPreset)
        bits.push(tuningKey.replace(/^(Guitar|Bass) | Tuning$/g, '').replace(/\s+/g, ''))
      return bits
    },
  }

  return (
    <TheoryContext.Provider value={theory}>
      {mode === 'scales' && <ScalesMode />}
      {mode === 'chords' && <ChordsMode />}
      {mode === 'circle' && <CircleMode />}
      {mode === 'progressions' && <ProgressionsMode />}
      {mode === 'sheet' && <SheetMode />}
      {mode === 'ear' && (
        <TheoryFrame noRoots instrument={false}>
          <EarTrainer />
        </TheoryFrame>
      )}
    </TheoryContext.Provider>
  )
}
