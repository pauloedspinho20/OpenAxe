/**
 * Tab viewer + editor (issues #205/#206). alphaTab renders the score and
 * follows the playhead; playback is the core backing-track player playing a
 * synthesized render of the score (see scoreAudio.ts), so tabs share the
 * speed/transpose/loop controls with backing tracks and play through the
 * rig's output on every shell.
 *
 * Editing is keyboard-first, Guitar-Pro style: digits enter frets, arrows
 * move between beats/strings, +/- change duration, R makes a rest, Del
 * removes a note, Ctrl/Cmd+Z/Y undo/redo. Every edit is a pure model
 * transform (scoreEdit.ts) followed by a re-render; the file autosaves as .gp.
 */
import {
  AlphaTabApi,
  exporter,
  importer,
  LayoutMode,
  midi,
  model,
  PlayerMode,
  ScrollMode,
  TabRhythmMode,
  Settings,
  StaveProfile,
  type synth,
} from '@coderline/alphatab'
import { ButtonGroup, Dialog, HardwareButton, Select, Stepper } from '@openaxe/ui'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import { useRegisterViewHistory } from '../../hooks/useRegisterViewHistory'
import { useIsMobile } from '../../hooks/useViewport'
import { LazyUndoStack } from '../../state/undoStack'
import styles from '../MediaCenter.module.css'
import { keyName } from '../library'
import { loadMediaFile, saveMedia, saveMediaFile, type MediaItem } from '../mediaDb'
import { useMediaStore } from '../mediaStore'
import { PracticeControls, TransportButtons } from '../TransportBar'
import { useNarrowViewport } from '../useMediaQuery'
import { DrumLane } from './DrumLane'
import { beatPositions, type FretPos, pitchAt as pitchOf, placePitch } from './fretboard'
import { FretboardPanel, type StepInput } from './FretboardPanel'
import { PrintOptions, type PrintSettings } from './PrintOptions'
import { buildLeadSheet } from './leadSheet'
import { LeadSheetView } from './LeadSheetView'
import { VideoExportDialog, type VideoDialogChoice } from './VideoExportDialog'
import { recordVideo, sliceAudio, type TimeSegment, VIDEO_SIZES, withCountIn } from './videoExport'
import { ChordCollector, midiFromFrequency, placeChord, StepDetector } from './stepEntry'
import { importMidiToScore } from './midiImport'
import * as rhythm from './rhythm'
import { computeTrackVolumes, renderScoreAudio } from './scoreAudio'
import * as edit from './scoreEdit'
import * as ops from './scoreOps'
import { matches, nextTarget, targetFor, type WaitTarget } from './waitMode'
import { appendRun, barHeat, ListenTracker, RunScorer, type ListenBeat } from './practiceScore'
import { PracticePanel } from './PracticePanel'
import { routineSections, sectionDone, type RoutineSection } from './routine'
import { ToneLink, useToneFollower } from '../ToneLink'
import { START_KEY, type ToneSection } from '../tone'
import type { PracticeRun } from '../mediaDb'
import { audioToScore, extractScoreSections, mixGuide, scoreToAudio, upsertPoint } from './sync'
import { RecordingPanel } from './RecordingPanel'
import { decodeAudio } from '../decode'
import type { DecodedTrack } from '../transport'
import { onMidiNote, requestMidiAccess } from '../../midi/midiAccess'
import { useMidiStore } from '../../state/midiStore'
import { useSettingsStore } from '../../state/settingsStore'
import { detectPitch } from '../../tuner/pitchDetect'
import { MidiSoundEnginePanel } from './MidiSoundEnginePanel'
import { extractCoreSynthSong } from './scoreMidi'
import { resolveSoundFont } from './soundfonts'
import { TrackSidebar, type ApplyOptions, type InspectorTab } from './TrackSidebar'
import { selectTrackView, toggleTrackShown } from './trackSelection'
import * as I from './tabIcons'
import { TabToolbox, type ToolGroup } from './TabToolbox'
import { WorkspacePopover, useRovingToolbar } from './WorkspaceControls'
import tabStyles from './TabWorkspace.module.css'

type Score = model.Score
type Profile = 'tab' | 'both' | 'score'

const PROFILE: Record<Profile, StaveProfile> = {
  tab: StaveProfile.Tab,
  both: StaveProfile.ScoreTab,
  score: StaveProfile.Score,
}

const UNDO_LIMIT = 100

/** Shared across open tabs, so a passage can be copied from one song into another. */
let clipboard: ops.Clipboard | null = null

interface TrackInfo {
  name: string
  strings: number
  percussion: boolean
}

/** Render the shown tracks (plus the active one), in score order. */
function renderView(api: AlphaTabApi, score: Score, active: number, shown: Set<number>): void {
  const indices = [...new Set([...shown, active])]
    .filter((i) => i >= 0 && i < score.tracks.length)
    .sort((a, b) => a - b)
  const tracks = indices.map((i) => score.tracks[i]!)
  if (tracks.length) api.renderTracks(tracks)
}

function trackList(score: Score): TrackInfo[] {
  return score.tracks.map((t) => ({
    name: t.name || `Track ${t.index + 1}`,
    strings: t.staves[0]?.stringTuning.tunings.length ?? 0,
    percussion: !!t.staves[0]?.isPercussion,
  }))
}

/** Error text, with AlphaTex diagnostics (line:col message) when present. */
function describeError(err: unknown): string {
  const e = err as {
    message?: string
    iterateDiagnostics?: () => Iterable<{ message: string; start?: { line: number; col: number } }>
  }
  const lines: string[] = []
  if (typeof e?.iterateDiagnostics === 'function') {
    for (const d of e.iterateDiagnostics()) {
      lines.push(d.start ? `Line ${d.start.line}:${d.start.col} — ${d.message}` : d.message)
    }
  }
  if (lines.length) return lines.slice(0, 5).join('\n')
  return e?.message ?? String(err)
}

interface CursorBox {
  x: number
  y: number
  w: number
  h: number
  stringY: number
}

/** alphaTab's own colours, kept to restore the light sheet. */
const PAPER = new Settings().display.resources
const INK: Record<string, string> = {
  staffLineColor: '#8C877C',
  barSeparatorColor: '#B9B3A6',
  barNumberColor: '#E8836A',
  mainGlyphColor: '#ECE8DE',
  secondaryGlyphColor: '#ECE8DE99',
  scoreInfoColor: '#ECE8DE',
}

/** Light-on-dark sheet colours (or alphaTab's defaults). */
function applySheetColors(settings: Settings, dark: boolean): void {
  const r = settings.display.resources as unknown as Record<string, model.Color>
  const paper = PAPER as unknown as Record<string, model.Color>
  for (const key of Object.keys(INK))
    r[key] = dark ? (model.Color.fromJson(INK[key]) ?? paper[key]!) : paper[key]!
}

export type WorkspaceMode = 'play' | 'edit'

export interface TabWorkspaceProps {
  item: MediaItem
  libraryOpen?: boolean
  onToggleLibrary?: () => void
  /** Optional library sidebar node rendered below the full-width top toolbar. */
  librarySidebar?: ReactNode
  /** Whether the library sidebar is docked as a left card (vs overlay drawer). */
  libraryDocked?: boolean
  /** Whether the parent Media Center view is active (gates window Escape listeners). */
  viewActive?: boolean | undefined
  /** Open straight into edit mode (a blank song made for an empty library). */
  initialMode?: WorkspaceMode | undefined
  /** Optional action to send the active tab score to STUDIO as a MIDI track. */
  onSendToStudio?: (() => void) | undefined
}

/**
 * How long a bar plays and the tempo it ends on. A bar can change tempo part-way
 * (`ratioPosition`) more than once, exactly as `renderScoreAudio` renders it.
 */
function barMillis(
  lk: { start: number; end: number; masterBar: { tempoAutomations: readonly TempoAuto[] } },
  tempo: number,
): { ms: number; tempo: number } {
  const ticks = lk.end - lk.start
  const autos = [...lk.masterBar.tempoAutomations].sort((a, b) => a.ratioPosition - b.ratioPosition)
  let pos = 0
  let cur = tempo
  let ms = 0
  for (const a of autos) {
    const at = Math.min(1, Math.max(0, a.ratioPosition))
    ms += ((at - pos) * ticks * 60_000) / (cur * 960)
    pos = at
    cur = a.value
  }
  ms += ((1 - pos) * ticks * 60_000) / (cur * 960)
  return { ms, tempo: cur }
}
type TempoAuto = { ratioPosition: number; value: number }

/**
 * alphaTab turns a drag selection into a player playback range, which then
 * stops and rewinds playback at its end. Looping is owned by the media store,
 * so the player's own range must stay empty.
 */
function clearAlphaTabRange(api: AlphaTabApi) {
  const player = api.player as { playbackRange: unknown } | null
  if (player?.playbackRange) player.playbackRange = null
}

export default function TabWorkspace({
  item,
  libraryOpen,
  onToggleLibrary,
  librarySidebar,
  libraryDocked,
  viewActive = true,
  initialMode,
  onSendToStudio,
}: TabWorkspaceProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const hostRef = useRef<HTMLDivElement | null>(null)
  const apiRef = useRef<AlphaTabApi | null>(null)
  const scoreRef = useRef<Score | null>(null)
  const [historyStack] = useState(() => new LazyUndoStack<string>(UNDO_LIMIT))
  const revisionRef = useRef(0)
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastRenderedViewRef = useRef<{ score: Score; key: string } | null>(null)
  const lastCoalesceRef = useRef<{ key: string; at: number } | null>(null)
  const typedRef = useRef<{ digits: string; at: number }>({ digits: '', at: 0 })
  const topbarRef = useRef<HTMLDivElement | null>(null)
  const footerRef = useRef<HTMLDivElement | null>(null)
  const topbarRoving = useRovingToolbar(topbarRef, 'horizontal')
  const footerRoving = useRovingToolbar(footerRef, 'horizontal')
  const isNarrow = useNarrowViewport('(max-width: 920px)')
  const isPhone = useIsMobile()

  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState<string | null>(null)
  const [tracks, setTracks] = useState<TrackInfo[]>([])
  const [trackIndex, setTrackIndex] = useState(item.view?.trackIndex ?? 0)
  const [muted, setMuted] = useState<Set<number>>(new Set())
  const [solo, setSolo] = useState<Set<number>>(new Set())
  const mutedRef = useRef(muted)
  mutedRef.current = muted
  const soloRef = useRef(solo)
  soloRef.current = solo
  const [profile, setProfile] = useState<Profile>(item.view?.profile ?? 'both')
  const [zoom, setZoom] = useState(item.view?.zoom ?? 1)
  const [tabRhythm, setTabRhythm] = useState(item.view?.tabRhythm ?? 'auto')
  const [sheetDark, setSheetDark] = useState(item.view?.sheetDark ?? false)
  const [centerCursor, setCenterCursor] = useState(item.view?.centerCursor ?? true)
  const [chart, setChart] = useState(item.view?.chart ?? false)
  const [chartTranspose, setChartTranspose] = useState(item.view?.chartTranspose ?? 0)
  const [chartSize, setChartSize] = useState(item.view?.chartSize ?? 18)
  // Practice view: just the music, bigger, and the transport (Esc leaves).
  const [reading, setReading] = useState(false)
  const viewZoom = reading ? Math.min(2.5, Math.max(1.4, zoom * 1.4)) : zoom
  const [horizontal, setHorizontal] = useState(item.view?.horizontal ?? false)
  const [metronome, setMetronome] = useState(false)
  const metronomeRef = useRef(metronome)
  metronomeRef.current = metronome
  const mixChangeModeRef = useRef<'immediate' | 'debounced'>('immediate')
  const initialMixLoadedRef = useRef(false)
  const renderAbortRef = useRef<AbortController | null>(null)
  const renderPromiseRef = useRef<{ revision: number; promise: Promise<boolean> } | null>(null)
  const [mode, setMode] = useState<WorkspaceMode>('play')
  const editing = mode === 'edit'
  const setEditing = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    setMode((cur) => {
      const was = cur === 'edit'
      const target = typeof next === 'function' ? next(was) : next
      return target ? 'edit' : 'play'
    })
  }, [])
  const [keepRhythm, setKeepRhythm] = useState(true)
  const [padAdvance, setPadAdvance] = useState(true)
  const [dockCollapsed, setDockCollapsed] = useState(false)
  const midiBytesRef = useRef<Uint8Array | null>(null)
  const itemNameRef = useRef(item.name)
  itemNameRef.current = item.name
  const [isMidiSource, setIsMidiSource] = useState(false)
  const [midiGrid, setMidiGrid] = useState<rhythm.QuantizeGrid>('1/16')
  // Fretboard / piano input panel, and the notes of the beat playing now on it.
  const [fretOpen, setFretOpen] = useState(item.view?.fretboard ?? false)
  const [playingNotes, setPlayingNotes] = useState<FretPos[]>([])

  const midiEngine = useSettingsStore((s) => s.midiEngine)
  const activeSoundFontId = useSettingsStore((s) => s.activeSoundFontId)
  const soundFonts = useSettingsStore((s) => s.soundFonts)
  const coreSynthReverb = useSettingsStore((s) => s.coreSynthReverb)
  const coreSynthChorus = useSettingsStore((s) => s.coreSynthChorus)
  const soundSettingsRef = useRef({
    midiEngine,
    activeSoundFontId,
    soundFonts,
    coreSynthReverb,
    coreSynthChorus,
  })
  soundSettingsRef.current = {
    midiEngine,
    activeSoundFontId,
    soundFonts,
    coreSynthReverb,
    coreSynthChorus,
  }
  const soundConfigKey = `${midiEngine}:${activeSoundFontId ?? ''}:${soundFonts.map((f) => f.id).join(',')}`
  const fretTrackRef = useRef(0)
  // Step entry: notes played on a MIDI controller or the guitar are written at the cursor.
  const [stepInput, setStepInput] = useState<StepInput>('off')
  const [stepAdvance, setStepAdvance] = useState(true)
  const [cursor, setCursor] = useState<edit.EditCursor>(
    edit.startCursor(item.view?.trackIndex ?? 0),
  )
  const [box, setBox] = useState<CursorBox | null>(null)
  const [tick, setTick] = useState(0) // re-render after in-place model edits
  // The live score (alphaTab mutates it in place; `tick` re-renders after edits).
  const [score, setScore] = useState<Score | null>(null)
  const [revision, setRevision] = useState(0)
  const [history, setHistory] = useState({ canUndo: false, canRedo: false })
  const [renderProgress, setRenderProgress] = useState<number | null>(null)
  const [texOpen, setTexOpen] = useState(false)
  const [printOpen, setPrintOpen] = useState(false)
  const [videoOpen, setVideoOpen] = useState(false)
  const [texText, setTexText] = useState('')
  const [texError, setTexError] = useState<string | null>(null)
  const [savedAt, setSavedAt] = useState<number | null>(null)
  const [title, setTitle] = useState({ title: '', artist: '' })
  /** Selection anchor: the range runs from here to the cursor (same track/voice). */
  const [anchor, setAnchor] = useState<ops.BeatRef | null>(null)
  const [sidebarOpen, setSidebarOpen] = useState(item.view?.sidebarOpen ?? true)
  const [narrowInspectorOpen, setNarrowInspectorOpen] = useState(false)
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('tracks')
  const inspectorOpen = isNarrow ? narrowInspectorOpen : sidebarOpen
  const toggleInspector = () => {
    if (isNarrow) setNarrowInspectorOpen((v) => !v)
    else setSidebarOpen((v) => !v)
  }
  const closeInspector = () => {
    if (isNarrow) setNarrowInspectorOpen(false)
    else setSidebarOpen(false)
  }
  // Recording sync: the tab's paired recording (live from the library) and
  // whether playback uses it instead of the synth.
  const liveItem = useMediaStore((st) => st.items.find((i) => i.id === item.id)) ?? item
  const sync = liveItem.sync ?? null
  const [source, setSource] = useState<'synth' | 'recording'>(
    item.view?.source ?? (item.sync ? 'recording' : 'synth'),
  )
  const useRec = source === 'recording' && !!sync
  // Guide: the selected track's synth mixed over the recording ("isolate your part").
  const [guide, setGuide] = useState(item.view?.guide ?? 0)
  const guideSig =
    useRec && guide > 0 ? `${trackIndex}|${guide}|${JSON.stringify(sync?.points ?? [])}` : ''
  const recRef = useRef({
    on: useRec,
    points: sync?.points ?? [],
    key: 1,
    audioId: sync?.audioId ?? '',
    guideSig,
    guide,
    track: trackIndex,
  })
  if (
    recRef.current.audioId !== (sync?.audioId ?? '') ||
    recRef.current.on !== useRec ||
    recRef.current.guideSig !== guideSig
  ) {
    recRef.current.key++
    recRef.current.audioId = sync?.audioId ?? ''
    recRef.current.guideSig = guideSig
  }
  recRef.current.guide = useRec ? guide : 0
  recRef.current.track = trackIndex
  recRef.current.on = useRec
  recRef.current.points = sync?.points ?? []
  /** Score seconds -> the player's timeline (identity for the synth). */
  /**
   * Whether the player's timeline is the recording's. Right after a source switch
   * `recRef` already says recording while the player still holds the synth (or the
   * reverse), and mapping through the wrong one skews every position.
   */
  const playerIsRecording = () => {
    if (!recRef.current.on) return false
    const l = useMediaStore.getState().loaded
    return !l || l.itemId !== item.id || l.revision < 0
  }
  const toPlayer = (sec: number) =>
    playerIsRecording() ? scoreToAudio(recRef.current.points, sec) : sec
  /** The player's timeline -> score seconds. */
  const fromPlayer = (sec: number) =>
    playerIsRecording() ? audioToScore(recRef.current.points, sec) : sec
  /** What `loaded.revision` must be for the player to hold the right audio. */
  const expectedRevision = () =>
    recRef.current.on
      ? // The guide mixes the score's synth in, so edits/mix/SoundFont changes matter too.
        -(recRef.current.key * 1_000_000 + (recRef.current.guide > 0 ? revisionRef.current : 0))
      : revisionRef.current
  /** Score time playback is at (or was left at - restored from the library item). */
  const lastScorePos = useRef(item.resume ?? 0)
  const [tapBar, setTapBar] = useState(0)

  /** Listen mode: scores your playing against the tab while the song plays. */
  const [listenOn, setListenOn] = useState(false)
  const [heatOn, setHeatOn] = useState(true)
  const trackIndexRef = useRef(0)
  const liveItemRef = useRef(liveItem)
  liveItemRef.current = liveItem
  /** Save a finished run to the song's history; returns its accuracy. */
  const saveRun = (run: PracticeRun): number => {
    const runs = appendRun(liveItemRef.current.runs, run)
    liveItemRef.current = { ...liveItemRef.current, runs }
    void useMediaStore.getState().updateItem(item.id, { runs })
    return run.notes ? run.hits / run.notes : 0
  }

  /** Wait mode: the cursor holds on each note until the guitar plays it. */
  const [waitOn, setWaitOn] = useState(false)
  const [waitInfo, setWaitInfo] = useState<{
    label: string
    hits: number
    hit: boolean
    done: boolean
  }>({
    label: '',
    hits: 0,
    hit: false,
    done: false,
  })
  /** Tracks shown in the score (Guitar Pro's multi-track view); the active one always is. */
  const [shown, setShown] = useState<Set<number>>(
    new Set(item.view?.shown?.length ? item.view.shown : [item.view?.trackIndex ?? 0]),
  )
  const shownRef = useRef(shown)
  shownRef.current = shown
  const [toolGroup, setToolGroup] = useState<ToolGroup | null>('note')
  const [practiceOpen, setPracticeOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const wsRef = useRef<HTMLDivElement | null>(null)
  const [hasClip, setHasClip] = useState(clipboard !== null)
  const highlightingRef = useRef(false)
  const mirroringPlayerRef = useRef(false)
  const tapBusyRef = useRef(false)
  const routineActiveRef = useRef(false)
  const saveDirtyRef = useRef(false)
  const saveNowRef = useRef<(() => void) | null>(null)
  /** A play() render was superseded by a mix change: the new render must start playback. */
  const playIntentRef = useRef(false)
  /** The in-flight render was started by Play (directly, or a live swap carrying its intent). */
  const renderForPlayRef = useRef(false)

  const position = useMediaStore((s) => s.position)
  const loaded = useMediaStore((s) => s.loaded)
  const playing = useMediaStore((s) => s.playing)

  const settings = (): Settings => apiRef.current!.settings

  // ── alphaTab lifecycle ────────────────────────────────────────────────
  useEffect(() => {
    const host = hostRef.current
    const viewport = viewportRef.current
    if (!host || !viewport) return
    let disposed = false
    initialMixLoadedRef.current = false
    const api = new AlphaTabApi(host, {
      core: { fontDirectory: '/font/', useWorkers: true, includeNoteBounds: true },
      display: { layoutMode: LayoutMode.Page, staveProfile: PROFILE.both, scale: 1 },
      player: {
        playerMode: PlayerMode.EnabledExternalMedia,
        enableCursor: true,
        enableAnimatedBeatCursor: true,
        enableUserInteraction: true,
        scrollElement: viewport,
        scrollOffsetY: -60,
      },
    })
    apiRef.current = api

    api.scoreLoaded.on((score) => {
      if (disposed) return
      scoreRef.current = score
      lastRenderedViewRef.current = null
      lastCoalesceRef.current = null
      setScore(score)
      setTracks(trackList(score))
      setTitle({ title: score.title, artist: score.artist })
      setCursor((c) => edit.clampCursor(score, c))
      if (!initialMixLoadedRef.current) {
        initialMixLoadedRef.current = true
        const nextMuted = new Set<number>()
        const nextSolo = new Set<number>()
        score.tracks.forEach((tr, i) => {
          if (tr.playbackInfo.isMute) nextMuted.add(i)
          if (tr.playbackInfo.isSolo) nextSolo.add(i)
        })
        mutedRef.current = nextMuted
        soloRef.current = nextSolo
        setMuted(nextMuted)
        setSolo(nextSolo)
      }
      // Remember the song's tempo and key so the library can search them.
      const bar = score.tracks[0]?.staves[0]?.bars[0]
      const info = {
        tempo: Math.round(score.tempo),
        ...(bar
          ? {
              key: keyName(bar.keySignature, bar.keySignatureType === model.KeySignatureType.Minor),
            }
          : {}),
      }
      const prev = useMediaStore.getState().items.find((i) => i.id === item.id)?.info
      if (prev?.tempo !== info.tempo || prev?.key !== info.key)
        void useMediaStore.getState().updateItem(item.id, { info })
    })
    api.midiLoaded.on(() => {
      // Embedded GP7/8 backing-track sync points can warp alphaTab's external-media clock
      // away from the exact score timeline our synthesized audio uses.
      api.player?.updateSyncPoints([])
    })
    api.renderFinished.on(() => {
      if (!disposed) setStatus('ready')
      setTick((t) => t + 1)
    })
    api.error.on((e) => {
      if (disposed) return
      setError(describeError(e))
      setStatus('error')
    })
    // Clicking a note/beat moves the edit cursor there (and the playhead).
    // alphaTab preventDefault()s canvas mousedown, so focus has to be moved by hand or
    // the next keystroke goes to whatever toolbar button was last clicked.
    api.noteMouseDown.on((note) => {
      setCursor(edit.cursorForBeat(note.beat, note.string))
      viewport.focus({ preventScroll: true })
    })
    api.beatMouseDown.on((beat) => {
      setCursor((c) => edit.cursorForBeat(beat, c.string))
      viewport.focus({ preventScroll: true })
    })
    // alphaTab's own drag-to-select becomes the edit selection.
    api.beatMouseUp.on(() => {
      clearAlphaTabRange(api)
    })
    api.playbackRangeHighlightChanged.on((e) => {
      if (highlightingRef.current) return
      if (!e.startBeat || !e.endBeat) {
        setAnchor(null)
        return
      }
      const a = edit.cursorForBeat(e.startBeat)
      const b = edit.cursorForBeat(e.endBeat)
      setAnchor({ bar: a.bar, beat: a.beat })
      setCursor((c) => ({
        ...c,
        track: b.track,
        staff: b.staff,
        voice: b.voice,
        bar: b.bar,
        beat: b.beat,
      }))
    })

    void (async () => {
      try {
        const blob = await loadMediaFile(item.id)
        if (disposed) return
        if (!blob) throw new Error('The file for this tab is missing')
        const lower = liveItemRef.current.fileName.toLowerCase()
        if (lower.endsWith('.atex') || lower.endsWith('.tex')) {
          midiBytesRef.current = null
          setIsMidiSource(false)
          const text = await blob.text()
          if (disposed) return
          const imp = new importer.AlphaTexImporter()
          imp.initFromString(text, api.settings)
          api.renderScore(imp.readScore())
        } else if (lower.endsWith('.mid') || lower.endsWith('.midi')) {
          const bytes = new Uint8Array(await blob.arrayBuffer())
          if (disposed) return
          midiBytesRef.current = bytes
          setIsMidiSource(true)
          setMidiGrid('1/16')
          api.renderScore(
            importMidiToScore(bytes, api.settings, { grid: '1/16', title: itemNameRef.current }),
          )
        } else {
          midiBytesRef.current = null
          setIsMidiSource(false)
          const buf = new Uint8Array(await blob.arrayBuffer())
          if (disposed) return
          api.load(buf)
        }
      } catch (err) {
        if (disposed) return
        setError(describeError(err))
        setStatus('error')
      }
    })()

    return () => {
      // Edits inside the autosave debounce would otherwise be dropped with the api.
      saveNowRef.current?.()
      disposed = true
      renderAbortRef.current?.abort()
      api.destroy()
      apiRef.current = null
      scoreRef.current = null
      lastRenderedViewRef.current = null
    }
  }, [item.id])

  // External-media bridge: alphaTab asks us to play/pause/seek; we feed it time.
  useEffect(() => {
    const api = apiRef.current
    const output = api?.player?.output as synth.IExternalMediaSynthOutput | undefined
    if (!output) return
    output.handler = {
      get backingTrackDuration() {
        return useMediaStore.getState().duration * 1000
      },
      playbackRate: 1,
      masterVolume: 1,
      seekTo(ms: number) {
        const sec = Math.max(0, ms / 1000)
        lastScorePos.current = sec
        const s = useMediaStore.getState()
        if (s.loaded?.itemId === item.id) void s.seek(toPlayer(sec))
        else output.updatePosition(ms)
      },
      play() {
        if (!mirroringPlayerRef.current) void useMediaStore.getState().play()
      },
      pause() {
        if (!mirroringPlayerRef.current) void useMediaStore.getState().pause()
      },
    }
  }, [item.id, status])

  // alphaTab only scrolls, animates the beat cursor and highlights active notes
  // while its own player state is Playing: mirror the store's transport onto it.
  useEffect(() => {
    const api = apiRef.current
    const player = api?.player
    if (!api || !player) return
    const isMine = loaded?.itemId === item.id
    const wantPlaying = playing && isMine
    const isPlaying = player.state === 1
    if (wantPlaying === isPlaying) return
    mirroringPlayerRef.current = true
    try {
      if (wantPlaying) api.play()
      else api.pause()
    } finally {
      mirroringPlayerRef.current = false
    }
  }, [playing, loaded, item.id, status])

  useEffect(() => {
    const output = apiRef.current?.player?.output as synth.IExternalMediaSynthOutput | undefined
    if (output && loaded?.itemId === item.id) {
      lastScorePos.current = fromPlayer(position)
      // A paired recording can outlast the score (outro): alphaTab would treat
      // the overshoot as the end of the song and stop + rewind.
      if (recRef.current.on) {
        const bars = playbackBars()
        const end = bars.length ? bars[bars.length - 1]!.end : Infinity
        if (lastScorePos.current >= end) return
      }
      output.updatePosition(lastScorePos.current * 1000)
    }
  }, [position, loaded, item.id])

  // Display settings.
  useEffect(() => {
    const api = apiRef.current
    if (!api) return
    api.settings.display.staveProfile = PROFILE[profile]
    api.settings.display.scale = viewZoom
    api.settings.display.layoutMode = horizontal ? LayoutMode.Horizontal : LayoutMode.Page
    api.settings.notation.rhythmMode =
      tabRhythm === 'on'
        ? TabRhythmMode.ShowWithBars
        : tabRhythm === 'off'
          ? TabRhythmMode.Hidden
          : TabRhythmMode.Automatic
    applySheetColors(api.settings, sheetDark)
    api.updateSettings()
    if (api.score) api.render()
  }, [profile, viewZoom, horizontal, tabRhythm, sheetDark])

  useEffect(() => {
    if (!reading || !viewActive) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      setReading(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [reading, viewActive])

  const renderViewTracked = useCallback(
    (api: AlphaTabApi, score: Score, active: number, shownSet: Set<number>, force = true) => {
      const indices = [...new Set([...shownSet, active])]
        .filter((i) => i >= 0 && i < score.tracks.length)
        .sort((a, b) => a - b)
      const key = indices.join(',')
      if (
        !force &&
        lastRenderedViewRef.current?.score === score &&
        lastRenderedViewRef.current.key === key
      ) {
        return
      }
      lastRenderedViewRef.current = { score, key }
      renderView(api, score, active, shownSet)
    },
    [],
  )

  useEffect(() => {
    const api = apiRef.current
    const score = scoreRef.current
    if (!api || !score) return
    renderViewTracked(api, score, trackIndex, shown, false)
    setCursor((c) =>
      c.track === trackIndex
        ? c
        : edit.clampCursor(score, { ...c, track: trackIndex, bar: c.bar, beat: 0 }),
    )
  }, [trackIndex, shown, status === 'ready' && tracks.length > 0]) // eslint-disable-line react-hooks/exhaustive-deps

  // Clicking a beat of another shown track makes it the active one.
  useEffect(() => {
    if (cursor.track !== trackIndex) setTrackIndex(cursor.track)
  }, [cursor.track]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Playback preparation ──────────────────────────────────────────────
  const renderVolumes = useCallback(
    () =>
      computeTrackVolumes(
        apiRef.current?.score?.tracks.length ?? tracks.length,
        mutedRef.current,
        soloRef.current,
      ),
    [tracks.length],
  )

  /** Tell the user when a chosen SoundFont couldn't load and Sonivox is playing instead. */
  const noteSoundFontFallback = (resolved: { fallbackReason?: string | undefined }) => {
    if (resolved.fallbackReason) useMediaStore.setState({ notice: resolved.fallbackReason })
  }

  const takePlayIntent = () => {
    const v = playIntentRef.current
    playIntentRef.current = false
    return v
  }

  const prepare = useCallback(
    async (opts?: { liveSwap?: boolean; forPlay?: boolean }): Promise<boolean> => {
      const api = apiRef.current
      if (!api?.score) return false
      const s = useMediaStore.getState()
      const revision = expectedRevision()
      if (
        s.loaded?.itemId === item.id &&
        s.loaded.revision === revision &&
        s.loadState === 'ready'
      ) {
        return true
      }
      if (renderPromiseRef.current?.revision === revision) {
        if (opts?.forPlay) renderForPlayRef.current = true
        return renderPromiseRef.current.promise
      }
      // A live swap (mute/solo/mix) that cancels a render Play is waiting on must start
      // playback itself: Play's own prepare() resolves false. Any other render (seek, bar
      // click) carries no intent, and a newer non-live render drops a pending one.
      if (opts?.liveSwap) {
        if (renderAbortRef.current && renderForPlayRef.current) playIntentRef.current = true
      } else {
        playIntentRef.current = false
      }
      // Supersede any older in-flight render immediately so rapid mute/solo clicks don't stack.
      renderAbortRef.current?.abort()
      const ac = new AbortController()
      renderAbortRef.current = ac
      renderForPlayRef.current = !!opts?.forPlay || (!!opts?.liveSwap && playIntentRef.current)

      // Resume at the same place in the song, whichever audio was loaded before.
      const atScore = lastScorePos.current
      const rec = recRef.current
      const promise = (async (): Promise<boolean> => {
        try {
          if (rec.on) {
            const blob = await loadMediaFile(rec.audioId)
            if (!blob) throw new Error('The paired recording is missing from the library')
            const audio = await decodeAudio(
              await blob.arrayBuffer(),
              useMediaStore.getState().engineRate,
            )
            if (ac.signal.aborted || renderAbortRef.current !== ac) return false
            let mixed = audio
            if (rec.guide > 0 && rec.points.length) {
              setRenderProgress(0)
              const vol = new Map<number, number>()
              api.score?.tracks.forEach((_, i) => vol.set(i, i === rec.track ? 1 : 0))
              const {
                midiEngine: eng,
                activeSoundFontId: sfId,
                soundFonts: sfs,
              } = soundSettingsRef.current
              const resolved = await resolveSoundFont(eng, sfId, sfs)
              noteSoundFontFallback(resolved)
              if (ac.signal.aborted || renderAbortRef.current !== ac) return false
              const synthPart = await renderScoreAudio(api, {
                sampleRate: audio.sampleRate,
                trackVolume: vol,
                soundFont: resolved.bytes,
                onProgress: setRenderProgress,
                signal: ac.signal,
              })
              if (ac.signal.aborted || renderAbortRef.current !== ac) return false
              mixed = {
                ...audio,
                channels: mixGuide(audio, synthPart, playbackBars(), rec.points, rec.guide),
              }
            }
            if (
              ac.signal.aborted ||
              renderAbortRef.current !== ac ||
              useMediaStore.getState().activeId !== item.id ||
              expectedRevision() !== revision
            ) {
              return false
            }
            const at = scoreToAudio(rec.points, atScore)
            const maxAt = audio.frames / audio.sampleRate
            await useMediaStore.getState().loadDecoded(item.id, mixed, revision, {
              seekTo: at > 0 ? Math.min(at, maxAt) : undefined,
            })
            return useMediaStore.getState().loadState === 'ready'
          }
          setRenderProgress(0)
          const {
            midiEngine: eng,
            activeSoundFontId: sfId,
            soundFonts: sfs,
            coreSynthReverb: rev,
            coreSynthChorus: cho,
          } = soundSettingsRef.current
          const resolved = await resolveSoundFont(eng, sfId, sfs)
          if (
            ac.signal.aborted ||
            renderAbortRef.current !== ac ||
            useMediaStore.getState().activeId !== item.id ||
            expectedRevision() !== revision
          ) {
            return false
          }
          noteSoundFontFallback(resolved)
          if (eng === 'core' && useMediaStore.getState().transport?.synth) {
            const currentScore = api.score
            if (!currentScore) return false
            const song = extractCoreSynthSong(currentScore, api.settings)
            const nowStore = useMediaStore.getState()
            const liveLoaded = opts?.liveSwap && nowStore.loaded?.itemId === item.id
            const wasPlaying =
              !!(liveLoaded && nowStore.playing) || (!!opts?.liveSwap && takePlayIntent())
            const targetPos = Math.min(
              liveLoaded ? nowStore.position : lastScorePos.current,
              song.durationSeconds,
            )
            await nowStore.loadSynthSong(
              item.id,
              song,
              revision,
              { id: resolved.id, bytes: resolved.bytes },
              {
                seekTo: targetPos > 0 ? targetPos : undefined,
                resumePlaying: wasPlaying,
                initialState: {
                  metronomeEnabled: metronomeRef.current,
                  metronomeVolume: 0.7,
                  reverbMix: rev,
                  chorusMix: cho,
                  trackMutes: currentScore.tracks.map((_, i) => mutedRef.current.has(i)),
                  trackSolos: currentScore.tracks.map((_, i) => soloRef.current.has(i)),
                  trackVolumes: currentScore.tracks.map((t) => t.playbackInfo.volume / 16),
                  trackPans: currentScore.tracks.map((t) => (t.playbackInfo.balance - 8) / 8),
                  trackPrograms: currentScore.tracks.map((t) =>
                    t.staves[0]?.isPercussion ? -1 : t.playbackInfo.program,
                  ),
                },
              },
            )
            return useMediaStore.getState().loadState === 'ready'
          }
          const track = await renderScoreAudio(api, {
            sampleRate: useMediaStore.getState().engineRate || 48_000,
            trackVolume: computeTrackVolumes(
              api.score?.tracks.length ?? 0,
              mutedRef.current,
              soloRef.current,
            ),
            metronome: metronomeRef.current,
            soundFont: resolved.bytes,
            onProgress: setRenderProgress,
            signal: ac.signal,
          })
          if (
            ac.signal.aborted ||
            renderAbortRef.current !== ac ||
            useMediaStore.getState().activeId !== item.id ||
            expectedRevision() !== revision
          ) {
            return false
          }
          const nowStore = useMediaStore.getState()
          const liveLoaded = opts?.liveSwap && nowStore.loaded?.itemId === item.id
          const wasPlaying =
            !!(liveLoaded && nowStore.playing) || (!!opts?.liveSwap && takePlayIntent())
          const targetPos = Math.min(
            liveLoaded ? nowStore.position : lastScorePos.current,
            track.frames / track.sampleRate,
          )
          await nowStore.loadDecoded(item.id, track, revision, {
            seekTo: targetPos > 0 ? targetPos : undefined,
            resumePlaying: wasPlaying,
          })
          return useMediaStore.getState().loadState === 'ready'
        } catch (err) {
          if ((err as { name?: string })?.name === 'AbortError') return false
          useMediaStore.setState({
            error: `Could not render the tab: ${err instanceof Error ? err.message : String(err)}`,
          })
          return false
        } finally {
          if (renderAbortRef.current === ac) {
            setRenderProgress(null)
            renderAbortRef.current = null
            renderPromiseRef.current = null
            renderForPlayRef.current = false
            // Nothing newer took over: an intent this render didn't consume has lapsed.
            playIntentRef.current = false
          }
        }
      })()
      renderPromiseRef.current = { revision, promise }
      return promise
    },
    [item.id, useRec, sync?.audioId], // eslint-disable-line react-hooks/exhaustive-deps
  )

  useEffect(() => {
    useMediaStore.setState({ prepare })
    return () => {
      if (useMediaStore.getState().prepare === prepare) useMediaStore.setState({ prepare: null })
    }
  }, [prepare])

  // Live hot-swap: re-render and swap seamlessly when mute/solo/mix/metronome/engine changes mid-playback.
  useEffect(() => {
    if (useRec) return
    const st = useMediaStore.getState()
    const isLoaded = st.loaded?.itemId === item.id && st.loaded.revision !== revision
    const shouldSwap = isLoaded && (st.playing || renderAbortRef.current !== null)
    if (!shouldSwap) return
    const delay = mixChangeModeRef.current === 'debounced' ? 180 : 0
    if (delay === 0) {
      void prepare({ liveSwap: true })
      return
    }
    const timer = setTimeout(() => {
      const now = useMediaStore.getState()
      if (now.playing || renderAbortRef.current !== null) void prepare({ liveSwap: true })
    }, delay)
    return () => clearTimeout(timer)
  }, [revision, useRec, item.id, prepare])

  const prevSoundKeyRef = useRef(soundConfigKey)
  useEffect(() => {
    if (prevSoundKeyRef.current === soundConfigKey) return
    prevSoundKeyRef.current = soundConfigKey
    mixChangeModeRef.current = 'immediate'
    bumpRevision()
  }, [soundConfigKey])

  const isLiveCoreSynth = useCallback(() => {
    if (recRef.current.on || soundSettingsRef.current.midiEngine !== 'core') return false
    const st = useMediaStore.getState()
    return (
      st.loaded?.itemId === item.id &&
      st.playbackBackend === 'synth' &&
      st.loadState === 'ready' &&
      !!st.transport?.synth
    )
  }, [item.id])

  // A stale render keeps playing until the user presses play again; flag it.
  const stale = loaded?.itemId === item.id && loaded.revision !== expectedRevision()

  // ── Editing ───────────────────────────────────────────────────────────
  const snapshot = (score: Score) => model.JsonConverter.scoreToJson(score)
  const bumpRevision = () => {
    revisionRef.current++
    setRevision(revisionRef.current)
  }
  const syncHistory = useCallback(() => {
    const canUndo = historyStack.canUndo()
    const canRedo = historyStack.canRedo()
    setHistory((prev) =>
      prev.canUndo === canUndo && prev.canRedo === canRedo ? prev : { canUndo, canRedo },
    )
  }, [historyStack])

  /** Export the open score to the library now (autosave body, also run on unmount). */
  const saveNow = useCallback(() => {
    if (saveTimer.current) clearTimeout(saveTimer.current)
    saveTimer.current = null
    if (!saveDirtyRef.current) return
    const api = apiRef.current
    const score = scoreRef.current
    if (!api || !score) return
    saveDirtyRef.current = false
    const currentItem = liveItemRef.current
    try {
      const bytes = new exporter.Gp7Exporter().export(score, api.settings)
      const fileName = currentItem.fileName.replace(/\.[^.]+$/, '') + '.gp'
      void saveMediaFile(
        currentItem.id,
        new Blob([bytes as BlobPart], { type: 'application/octet-stream' }),
      )
        .then(() => {
          const latest =
            useMediaStore.getState().items.find((i) => i.id === currentItem.id) ?? currentItem
          const next = {
            ...latest,
            fileName,
            mime: 'application/octet-stream',
            size: bytes.length,
          }
          useMediaStore.setState({
            items: useMediaStore.getState().items.map((i) => (i.id === currentItem.id ? next : i)),
          })
          return saveMedia(next)
        })
        .then(() => {
          // Newer edits made while this write was in flight are not saved yet.
          if (!saveDirtyRef.current) setSavedAt(Date.now())
        })
        .catch((err) => {
          saveDirtyRef.current = true
          setSavedAt(null)
          setError(`Autosave failed: ${err instanceof Error ? err.message : String(err)}`)
        })
    } catch (err) {
      saveDirtyRef.current = true
      setSavedAt(null)
      setError(`Autosave failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }, [])
  saveNowRef.current = saveNow

  const scheduleSave = useCallback(() => {
    saveDirtyRef.current = true
    setSavedAt(null)
    if (saveTimer.current) clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => saveNowRef.current?.(), 1200)
  }, [])

  /** Run an edit: snapshot for undo, mutate, re-render, autosave. */
  const apply = useCallback(
    (fn: (score: Score, s: Settings) => edit.EditCursor | void, opts?: ApplyOptions) => {
      const api = apiRef.current
      const score = scoreRef.current
      if (!api || !score) return
      const now = Date.now()
      const key = opts?.coalesceKey
      const coalesced =
        !!key && lastCoalesceRef.current?.key === key && now - lastCoalesceRef.current.at < 1000
      if (!coalesced) historyStack.recordBefore(snapshot(score))
      lastCoalesceRef.current = key ? { key, at: now } : null
      const next = fn(score, api.settings)
      const coreMixLive = opts?.render === false && isLiveCoreSynth()
      if (coreMixLive) {
        const synth = useMediaStore.getState().transport!.synth!
        score.tracks.forEach((tr, idx) => {
          void synth.setTrackVolume(idx, tr.playbackInfo.volume / 16).catch(() => {})
          void synth.setTrackPan(idx, (tr.playbackInfo.balance - 8) / 8).catch(() => {})
          if (!tr.staves[0]?.isPercussion) {
            void synth.setTrackProgram(idx, tr.playbackInfo.program).catch(() => {})
          }
        })
      } else {
        mixChangeModeRef.current =
          opts?.coalesceKey || opts?.render !== false ? 'debounced' : 'immediate'
        bumpRevision()
      }
      syncHistory()
      if (opts?.render !== false) {
        setTracks(trackList(score))
        setTitle({ title: score.title, artist: score.artist })
        renderViewTracked(
          api,
          score,
          Math.min(trackIndex, score.tracks.length - 1),
          shownRef.current,
          true,
        )
      }
      if (next) setCursor(edit.clampCursor(score, next))
      setAnchor((a) => (a && a.bar < score.masterBars.length ? a : null))
      setTick((x) => x + 1)
      scheduleSave()
    },
    [historyStack, syncHistory, trackIndex, scheduleSave, renderViewTracked, isLiveCoreSynth],
  )

  /** Drop mute/solo/shown/anchor state that points past the end of a (shorter) score. */
  const pruneTrackState = useCallback((score: Score) => {
    const max = score.tracks.length - 1
    const keep = (set: Set<number>) => new Set([...set].filter((i) => i >= 0 && i <= max))
    const nextMuted = keep(mutedRef.current)
    const nextSolo = keep(soloRef.current)
    mutedRef.current = nextMuted
    soloRef.current = nextSolo
    setMuted(nextMuted)
    setSolo(nextSolo)
    setAnchor(null)
    const active = Math.min(trackIndexRef.current, Math.max(0, max))
    setTrackIndex(active)
    setShown((prev) => {
      const next = keep(prev)
      next.add(active)
      return next
    })
    return active
  }, [])

  const restore = useCallback(
    (json: string) => {
      const api = apiRef.current
      if (!api) return
      const score = model.JsonConverter.jsonToScore(json, api.settings)
      scoreRef.current = score
      lastRenderedViewRef.current = null
      lastCoalesceRef.current = null
      setScore(score)
      bumpRevision()
      syncHistory()
      setTracks(trackList(score))
      const active = pruneTrackState(score)
      api.renderScore(score, [active])
      setCursor((c) => edit.clampCursor(score, c))
      scheduleSave()
    },
    [syncHistory, scheduleSave, pruneTrackState],
  )

  const undo = useCallback(() => {
    const score = scoreRef.current
    if (!score) return
    const prev = historyStack.undo(() => snapshot(score))
    if (!prev) return
    restore(prev)
  }, [historyStack, restore])

  const redo = useCallback(() => {
    const score = scoreRef.current
    if (!score) return
    const next = historyStack.redo(() => snapshot(score))
    if (!next) return
    restore(next)
  }, [historyStack, restore])

  useRegisterViewHistory(
    'tabs',
    score
      ? {
          label: 'tab edit',
          canUndo: history.canUndo,
          canRedo: history.canRedo,
          undo,
          redo,
        }
      : null,
  )

  // Cursor overlay: locate the beat (and string) in the rendered score.
  useEffect(() => {
    const api = apiRef.current
    const score = scoreRef.current
    if (!api || !score || !(editing || waitOn)) {
      setBox(null)
      return
    }
    const beat = edit.beatAt(score, cursor)
    const bounds = beat ? api.boundsLookup?.findBeat(beat) : null
    if (!beat || !bounds) {
      setBox(null)
      return
    }
    const bar = bounds.barBounds.visualBounds
    const strings = edit.stringCount(score, cursor)
    const scale = api.settings.display.scale
    // Tab lines are evenly spaced at the bottom of the bar's bounds; calibrate
    // against a rendered note when the beat has one.
    const spacing = 10 * scale
    let bottom = bar.y + bar.h - 2 * scale
    const noteB = bounds.notes?.[0]
    if (noteB) {
      const nb = noteB.noteHeadBounds
      bottom = nb.y + nb.h / 2 + (noteB.note.string - 1) * spacing
    }
    const stringY = bottom - (cursor.string - 1) * spacing
    const vb = bounds.visualBounds
    setBox({
      x: vb.x - 4,
      y: Math.min(bar.y, stringY - (strings - cursor.string) * spacing),
      w: Math.max(vb.w, 14) + 8,
      h: bar.h,
      stringY,
    })
  }, [
    cursor,
    editing,
    waitOn,
    status,
    viewZoom,
    profile,
    horizontal,
    score,
    revision,
    tick,
    shown,
    tabRhythm,
  ])

  // ── Selection ─────────────────────────────────────────────────────────
  const selection = useMemo(
    () => (score && anchor ? ops.rangeBeats(score, cursor, anchor, cursor) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [score, anchor, cursor, revision],
  )
  /** The selection, or just the cursor's beat when nothing is selected. */
  const targets = (): ops.BeatRef[] =>
    selection.length ? selection : [{ bar: cursor.bar, beat: cursor.beat }]

  useEffect(() => {
    const api = apiRef.current
    if (!api || !score) return
    highlightingRef.current = true
    try {
      if (selection.length > 1) {
        const first = edit.beatAt(score, { ...cursor, ...selection[0]! })
        const last = edit.beatAt(score, { ...cursor, ...selection[selection.length - 1]! })
        if (first && last) api.highlightPlaybackRange(first, last)
      } else {
        api.clearPlaybackRangeHighlight()
        clearAlphaTabRange(api)
      }
    } finally {
      highlightingRef.current = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection, status])

  const copySelection = (cut: boolean) => {
    const sc = scoreRef.current
    if (!sc) return
    const clip = ops.copyRange(sc, cursor, targets())
    if (!clip) return
    clipboard = clip
    setHasClip(true)
    if (cut) {
      const refs = targets()
      apply((x, s) => ops.deleteRange(x, cursor, refs, s))
      setAnchor(null)
    }
  }

  const pasteClipboard = () => {
    const clip = clipboard
    if (!clip) return
    apply((x, s) =>
      keepRhythm ? rhythm.pasteKeepRhythm(x, cursor, clip, s) : ops.paste(x, cursor, clip, s),
    )
    setAnchor(null)
  }

  const reimportMidi = (grid: rhythm.QuantizeGrid) => {
    const api = apiRef.current
    const bytes = midiBytesRef.current
    if (!api || !bytes) return
    setMidiGrid(grid)
    const next = importMidiToScore(bytes, api.settings, { grid, title: item.name })
    historyStack.clear()
    syncHistory()
    scoreRef.current = next
    setScore(next)
    setTracks(trackList(next))
    setTitle({ title: next.title, artist: next.artist })
    const nextTrack = pruneTrackState(next)
    setCursor(edit.startCursor(nextTrack))
    bumpRevision()
    lastRenderedViewRef.current = null
    lastCoalesceRef.current = null
    api.renderScore(next, [nextTrack])
    setTick((t) => t + 1)
  }

  /** Seconds at the start of a beat (first playthrough). */
  const beatTime = (ref: ops.BeatRef, end = false): number | null => {
    const sc = scoreRef.current
    const bar = barTimes(ref.bar)
    const beat = sc ? edit.beatAt(sc, { ...cursor, ...ref }) : null
    if (!sc || !bar || !beat) return null
    const tempo = edit.tempoAt(sc, ref.bar)
    const ticks = beat.playbackStart + (end ? beat.playbackDuration : 0)
    return bar.start + (ticks * 60) / (tempo * 960)
  }

  // ── Wait mode ─────────────────────────────────────────────────────────
  const cursorRef = useRef(cursor)
  cursorRef.current = cursor
  useEffect(() => {
    if (!waitOn) return
    const st = useMediaStore.getState()
    const analyser = st.inputAnalyser
    const sc = scoreRef.current
    if (!analyser || !sc) {
      setWaitOn(false)
      setError(
        'Wait mode listens to your guitar: power on with an input device (the tuner must see a signal).',
      )
      return
    }
    let at = nextTarget(sc, cursorRef.current, true)
    let cancelled = false
    let busy = false
    let stable = 0
    let wrong = 0
    let missedHere = false
    let prevTarget: WaitTarget | null = null
    let hits = 0
    const scorer = new RunScorer('wait', st.practice.speed)
    let saved = false
    const save = () => {
      if (saved) return
      saved = true
      const run = scorer.finish()
      if (run) saveRun(run)
    }
    let flashTimer: ReturnType<typeof setTimeout> | null = null
    let pauseTimer: ReturnType<typeof setTimeout> | null = null
    const buffer = new Float32Array(analyser.fftSize) as Float32Array<ArrayBuffer>
    const show = (hit: boolean) => {
      const target = at ? targetFor(sc, at) : null
      setWaitInfo({ label: target?.label ?? '', hits, hit, done: !at })
    }
    if (at) setCursor(at)
    show(false)
    void prepare()

    const timer = setInterval(() => {
      if (busy || !at) return
      const target = targetFor(sc, at)
      if (!target) {
        at = nextTarget(sc, at)
        show(false)
        return
      }
      analyser.getFloatTimeDomainData(buffer)
      const pitch = detectPitch(buffer, analyser.context.sampleRate)
      const clear = !!pitch && pitch.clarity > 0.85
      stable = clear && matches(pitch.frequency, target) ? stable + 1 : 0
      // A clear, steady wrong note counts once as a miss for this note (the
      // previous note still ringing doesn't).
      wrong =
        clear &&
        !matches(pitch.frequency, target) &&
        !(prevTarget && matches(pitch.frequency, prevTarget))
          ? wrong + 1
          : 0
      if (wrong >= 4 && !missedHere) {
        missedHere = true
        scorer.miss(at.bar)
      }
      if (stable < 2) return
      // Hit: play this beat (up to the next note) so it's heard in time, then wait again.
      stable = 0
      wrong = 0
      if (!missedHere) scorer.hit(at.bar)
      missedHere = false
      prevTarget = target
      hits++
      busy = true
      const from = at
      const next = nextTarget(sc, from)
      const t0 = beatTime({ bar: from.bar, beat: from.beat })
      const t1 = next
        ? beatTime({ bar: next.bar, beat: next.beat })
        : beatTime({ bar: from.bar, beat: from.beat }, true)
      at = next
      if (!next) save()
      show(true)
      if (flashTimer) clearTimeout(flashTimer)
      flashTimer = setTimeout(() => show(false), 400)
      void (async () => {
        try {
          const store = useMediaStore.getState()
          const transport = store.transport
          if (transport && t0 !== null && t1 !== null && (await prepare())) {
            if (cancelled) return
            await store.seek(toPlayer(t0))
            if (cancelled) return
            // Through the store so the synth/player backend and count-in are respected.
            await store.play({ countIn: false })
            if (cancelled) {
              void useMediaStore.getState().pause()
              return
            }
            const ms =
              (Math.max(0.05, toPlayer(t1) - toPlayer(t0)) /
                useMediaStore.getState().practice.speed) *
              1000
            pauseTimer = setTimeout(() => {
              void useMediaStore.getState().pause()
              busy = false
            }, ms)
          } else {
            busy = false
          }
          if (next && !cancelled) setCursor(next)
        } catch (err) {
          busy = false
          if (!cancelled) setError(describeError(err))
        }
      })()
    }, 40)

    return () => {
      cancelled = true
      clearInterval(timer)
      if (flashTimer) clearTimeout(flashTimer)
      if (pauseTimer) clearTimeout(pauseTimer)
      save()
      void useMediaStore.getState().pause()
    }
    // The loop owns its position once started; restart it to re-anchor at the cursor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitOn, revision])

  // ── Listen mode ───────────────────────────────────────────────────────
  trackIndexRef.current = trackIndex
  useEffect(() => {
    if (!listenOn) return
    const analyser = useMediaStore.getState().inputAnalyser
    if (!analyser) {
      setListenOn(false)
      setError(
        'Listen mode needs your guitar: power on with an input device (the tuner must see a signal).',
      )
      return
    }
    const buffer = new Float32Array(analyser.fftSize) as Float32Array<ArrayBuffer>
    const targets = new Map<string, WaitTarget>()
    let scorer: RunScorer | null = null
    let tracker: ListenTracker | null = null
    let lastPos = -1
    let lastBounds = ''
    // A pass ends on pause, at the end, or when a loop wraps / the user seeks back.
    // `completed` is true only for a real wrap: pausing must not count as a finished pass.
    const finish = (completed = false) => {
      if (!scorer || !tracker) return
      tracker.flush(performance.now())
      const inRoutine = routineActiveRef.current
      const run = scorer.finish(Date.now(), inRoutine ? 1 : 3)
      const noScorable = scorer.noteCount === 0
      scorer = null
      tracker = null
      targets.clear()
      if (run) useMediaStore.getState().reportPass(saveRun(run), run.speed)
      // A routine section with nothing to score (percussion, rests) is skipped rather
      // than looping forever.
      else if (inRoutine && completed && noScorable) {
        useMediaStore.getState().reportPass(1)
      }
    }
    const timer = setInterval(() => {
      const st = useMediaStore.getState()
      const api = apiRef.current
      const sc = scoreRef.current
      if (!api || !sc || !st.playing || st.counting || st.loaded?.itemId !== item.id) {
        finish()
        lastPos = -1
        return
      }
      // A new loop (e.g. the next routine section) invalidates the pass in progress.
      const bounds = `${st.practice.loopStart}:${st.practice.loopEnd}`
      if (bounds !== lastBounds) {
        if (lastBounds !== '') {
          scorer = null
          tracker = null
          targets.clear()
        }
        lastBounds = bounds
      }
      if (lastPos >= 0 && st.position < lastPos - 0.25) finish(true)
      lastPos = st.position
      if (!scorer) {
        // Re-read the speed: finish() may just have stepped it up (speed trainer).
        scorer = new RunScorer('listen', useMediaStore.getState().practice.speed)
        tracker = new ListenTracker(scorer)
      }
      const found = api.tickCache?.findBeat(new Set([trackIndexRef.current]), api.tickPosition)
      let beat: ListenBeat | null = null
      if (found) {
        const c = edit.cursorForBeat(found.beat)
        const key = `${c.track}:${c.bar}:${c.voice}:${c.beat}`
        const target = targetFor(sc, c)
        if (target) targets.set(key, target)
        beat = {
          key,
          bar: c.bar,
          scored: !!target,
          tooShort: found.duration / st.practice.speed < 90,
        }
      }
      analyser.getFloatTimeDomainData(buffer)
      const pitch = detectPitch(buffer, analyser.context.sampleRate)
      const freq = pitch && pitch.clarity > 0.8 ? pitch.frequency : 0
      tracker!.step(beat, performance.now(), (k) => {
        const t = targets.get(k)
        return !!t && freq > 0 && matches(freq, t)
      })
    }, 30)
    return () => {
      clearInterval(timer)
      finish()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listenOn])

  // Practice notes on bars: pinned on the sheet, shown with the bar.
  const barNotes = liveItem.barNotes ?? {}
  const setBarNote = (bar: number, text: string) => {
    const next = { ...(liveItem.barNotes ?? {}) }
    if (text.trim()) next[bar] = text.trim()
    else delete next[bar]
    void useMediaStore.getState().updateItem(item.id, { barNotes: next })
  }
  const [notePins, setNotePins] = useState<{ bar: number; x: number; y: number; text: string }[]>(
    [],
  )
  useEffect(() => {
    const lookup = apiRef.current?.boundsLookup
    const notes = Object.entries(liveItem.barNotes ?? {})
    if (!lookup || !notes.length) {
      setNotePins([])
      return
    }
    const pins: { bar: number; x: number; y: number; text: string }[] = []
    for (const [k, text] of notes) {
      const r = lookup.findMasterBarByIndex(Number(k))?.realBounds
      if (r) pins.push({ bar: Number(k), x: r.x + r.w - 18, y: r.y + 2, text })
    }
    setNotePins(pins)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveItem.barNotes, status, viewZoom, profile, horizontal, revision, shown, tick, tabRhythm])

  // Heat map: colour each scored bar of the recent runs on the sheet.
  const heat = useMemo(() => (heatOn ? barHeat(liveItem.runs) : new Map()), [heatOn, liveItem.runs])
  const [heatBoxes, setHeatBoxes] = useState<
    { x: number; y: number; w: number; h: number; acc: number }[]
  >([])
  useEffect(() => {
    const api = apiRef.current
    if (!api || !heatOn || heat.size === 0) {
      setHeatBoxes([])
      return
    }
    const boxes: { x: number; y: number; w: number; h: number; acc: number }[] = []
    for (const [bar, v] of heat) {
      const mb = api.boundsLookup?.findMasterBarByIndex(bar)
      if (!mb) continue
      const r = mb.realBounds
      boxes.push({ x: r.x, y: r.y, w: r.w, h: r.h, acc: v.accuracy })
    }
    setHeatBoxes(boxes)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [heat, heatOn, status, viewZoom, profile, horizontal, revision, shown, tick])

  const loopSelection = () => {
    const refs = targets()
    const a = beatTime(refs[0]!)
    const b = beatTime(refs[refs.length - 1]!, true)
    if (a === null || b === null) return
    useMediaStore.getState().setLoop(toPlayer(a), toPlayer(b), true)
    void prepare().then(async (ok) => {
      if (ok) await useMediaStore.getState().seek(toPlayer(a))
    })
  }

  /** Step to the next beat: only a real edit (new beat/bar) goes through apply(). */
  const stepRight = (c: edit.EditCursor, s: Settings) => {
    const sc = scoreRef.current
    if (!sc) return
    if (edit.moveRightMutates(sc, c)) apply((x) => edit.moveRight(x, c, s))
    else setCursor(edit.moveRight(sc, c, s))
  }
  /** Toggle a note effect; resting beats have no note, so nothing is recorded. */
  const noteEffect = (c: edit.EditCursor, effect: Parameters<typeof edit.toggleNoteEffect>[2]) => {
    const sc = scoreRef.current
    if (!sc || !edit.noteAt(sc, c)) return
    apply((x, s) => void edit.toggleNoteEffect(x, c, effect, s))
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const score = scoreRef.current
    if (!score) return
    const mod = e.metaKey || e.ctrlKey
    if (e.key === ' ') {
      e.preventDefault()
      e.stopPropagation()
      void useMediaStore.getState().toggle()
      return
    }
    if (e.key === 'Enter' && useRec && !editing) {
      e.preventDefault()
      e.stopPropagation()
      void tapSync()
      return
    }
    if (e.key === '?') {
      e.preventDefault()
      e.stopPropagation()
      setHelpOpen((v) => !v)
      return
    }
    if (!editing) return
    const s = settings()
    const c = cursor
    if (mod && ['c', 'x', 'v', 'a'].includes(e.key.toLowerCase())) {
      e.preventDefault()
      e.stopPropagation()
      const k = e.key.toLowerCase()
      if (k === 'c') copySelection(false)
      if (k === 'x') copySelection(true)
      if (k === 'v') pasteClipboard()
      if (k === 'a') {
        const last = score.masterBars.length - 1
        const lastVoice = edit.voiceAt(score, { ...c, bar: last })
        setAnchor({ bar: 0, beat: 0 })
        setCursor({ ...c, bar: last, beat: Math.max(0, (lastVoice?.beats.length ?? 1) - 1) })
      }
      return
    }
    // Shift+arrows extend the selection; plain moves drop it.
    if (e.shiftKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      e.preventDefault()
      e.stopPropagation()
      if (!anchor) setAnchor({ bar: c.bar, beat: c.beat })
      setCursor(
        e.key === 'ArrowRight' ? edit.moveRight(score, c, s, false) : edit.moveLeft(score, c),
      )
      return
    }
    // Alt+Up/Down transposes; Alt+Shift+Up/Down moves notes across strings.
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault()
      e.stopPropagation()
      const dir = e.key === 'ArrowUp' ? 1 : -1
      const refs = targets()
      if (e.shiftKey) apply((x) => ops.moveRangeString(x, c, refs, dir, s))
      else apply((x) => ops.transposeRange(x, c, refs, dir, s))
      return
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && selection.length > 1) {
      e.preventDefault()
      e.stopPropagation()
      const refs = selection
      apply((x) => ops.deleteRange(x, c, refs, s))
      setAnchor(null)
      return
    }
    // Browser/OS shortcuts (reload, save, print, find...) must not edit the score;
    // Mod+Arrow (bar navigation) is the one editor chord that remains.
    if ((mod || e.altKey) && !(mod && !e.altKey && e.key.startsWith('Arrow'))) return
    if (anchor && e.key.startsWith('Arrow')) setAnchor(null)
    if (ops.isPercussion(score, c) && /^\d$/.test(e.key)) return
    let handled = true
    if (/^\d$/.test(e.key)) {
      // Two quick digits make a two-digit fret (e.g. 1 then 2 -> 12).
      const now = e.timeStamp
      const prev = typedRef.current
      const digits = now - prev.at < 700 && prev.digits.length === 1 ? prev.digits + e.key : e.key
      typedRef.current = { digits, at: now }
      const fret = Number(digits) > 30 ? Number(e.key) : Number(digits)
      apply((sc) => edit.setFret(sc, c, fret, s))
    } else {
      typedRef.current = { digits: '', at: 0 }
      switch (e.key) {
        case 'ArrowRight':
          if (mod) setCursor(edit.moveBar(score, c, 1))
          else stepRight(c, s)
          break
        case 'ArrowLeft':
          setCursor(mod ? edit.moveBar(score, c, -1) : edit.moveLeft(score, c))
          break
        case 'ArrowUp':
          setCursor(edit.moveString(score, c, 1))
          break
        case 'ArrowDown':
          setCursor(edit.moveString(score, c, -1))
          break
        case '+':
        case '=':
          apply((sc) =>
            keepRhythm
              ? rhythm.stepDurationKeepRhythm(sc, c, -1, s)
              : edit.stepDuration(sc, c, -1, s),
          )
          break
        case '-':
        case '_':
          apply((sc) =>
            keepRhythm
              ? rhythm.stepDurationKeepRhythm(sc, c, 1, s)
              : edit.stepDuration(sc, c, 1, s),
          )
          break
        case '.':
          apply((sc) =>
            keepRhythm ? rhythm.toggleDotKeepRhythm(sc, c, s) : edit.toggleDot(sc, c, s),
          )
          break
        case 'r':
        case 'R':
          apply((sc) => (keepRhythm ? rhythm.makeRestAndMerge(sc, c, s) : edit.makeRest(sc, c, s)))
          break
        case 'Delete':
        case 'Backspace':
          if (e.shiftKey || !edit.noteAt(score, c)) apply((sc) => edit.deleteBeat(sc, c, s))
          else apply((sc) => edit.deleteNote(sc, c, s))
          break
        case 'Insert':
        case 'i':
        case 'I':
          apply((sc) => edit.insertBeatBefore(sc, c, s))
          break
        case 'p':
        case 'P':
          noteEffect(c, 'palmMute')
          break
        case 'h':
        case 'H':
          noteEffect(c, 'hammer')
          break
        case 's':
        case 'S':
          noteEffect(c, 'slide')
          break
        case 'v':
        case 'V':
          noteEffect(c, 'vibrato')
          break
        case 'b':
        case 'B':
          noteEffect(c, 'bend')
          break
        case 'x':
        case 'X':
          noteEffect(c, 'dead')
          break
        case 'l':
        case 'L':
          noteEffect(c, 'letRing')
          break
        case 't':
        case 'T':
          noteEffect(c, 'tie')
          break
        case 'Home':
          setCursor({ ...c, beat: 0 })
          break
        case 'Escape':
          if (anchor) setAnchor(null)
          else setEditing(false)
          break
        default:
          handled = false
      }
    }
    if (handled) {
      e.preventDefault()
      e.stopPropagation()
    }
  }

  // ── Loops from bars ───────────────────────────────────────────────────
  /** Playback time (s) of the first occurrence of bar `index`'s start and end. */
  const barTimes = (index: number): { start: number; end: number } | null => {
    const api = apiRef.current
    const score = scoreRef.current
    const lookups = api?.tickCache?.masterBars
    if (!api || !score || !lookups) return null
    let ms = 0
    let tempo = score.tempo || 120
    for (const lk of lookups) {
      const { ms: dur, tempo: endTempo } = barMillis(lk, tempo)
      tempo = endTempo
      if (lk.masterBar.index === index) return { start: ms / 1000, end: (ms + dur) / 1000 }
      ms += dur
    }
    return null
  }

  /** Every bar in playback order (repeats included) with its score-time span. */
  function playbackBars(): TimeSegment[] {
    const score = scoreRef.current
    const lookups = apiRef.current?.tickCache?.masterBars
    if (!score || !lookups) return []
    const out: TimeSegment[] = []
    let ms = 0
    let tempo = score.tempo || 120
    for (const lk of lookups) {
      const { ms: dur, tempo: endTempo } = barMillis(lk, tempo)
      tempo = endTempo
      out.push({ start: ms / 1000, end: (ms + dur) / 1000, tickStart: lk.start, tickEnd: lk.end })
      ms += dur
    }
    return out
  }

  /** The bar (first playthrough) that playback at `sec` is in. */
  const barAtTime = (sec: number): number => {
    const api = apiRef.current
    const sc = scoreRef.current
    const lookups = api?.tickCache?.masterBars
    if (!sc || !lookups) return 0
    let ms = 0
    let tempo = sc.tempo || 120
    for (const lk of lookups) {
      const { ms: dur, tempo: endTempo } = barMillis(lk, tempo)
      tempo = endTempo
      if (sec * 1000 < ms + dur) return lk.masterBar.index
      ms += dur
    }
    return Math.max(0, sc.masterBars.length - 1)
  }

  // Count-in follows the score: tempo and beats of the bar playback starts in.
  const hintBar = loaded?.itemId === item.id ? barAtTime(fromPlayer(position)) : cursor.bar
  useEffect(() => {
    if (!score) return
    const mb = score.masterBars[Math.min(hintBar, score.masterBars.length - 1)]
    if (!mb) return
    const next = {
      bpm: edit.tempoAt(score, hintBar),
      beatsPerBar: mb.timeSignatureNumerator,
      beatUnit: mb.timeSignatureDenominator,
    }
    const cur = useMediaStore.getState().tempoHint
    if (
      !cur ||
      cur.bpm !== next.bpm ||
      cur.beatsPerBar !== next.beatsPerBar ||
      cur.beatUnit !== next.beatUnit
    )
      useMediaStore.setState({ tempoHint: next })
  }, [score, hintBar, revision])
  useEffect(() => () => useMediaStore.setState({ tempoHint: null }), [])

  const loopBars = (from: number, to: number) => {
    const a = barTimes(Math.min(from, to))
    const b = barTimes(Math.max(from, to))
    if (!a || !b) return
    useMediaStore.getState().setLoop(toPlayer(a.start), toPlayer(b.end), true)
    return prepare().then(async (ok) => {
      if (ok) await useMediaStore.getState().seek(toPlayer(a.start))
      return ok
    })
  }

  // ── Section practice routine ──────────────────────────────────────────
  const [routine, setRoutine] = useState<{
    idx: number
    sections: RoutineSection[]
    start: number
    target: number
  } | null>(null)
  const [routineDone, setRoutineDone] = useState(false)
  routineActiveRef.current = !!routine
  const passCount = useMediaStore((st) => st.passCount)

  const playSection = (sec: RoutineSection) => {
    void loopBars(sec.from, sec.to)?.then(async (ok) => {
      if (ok && !useMediaStore.getState().playing) await useMediaStore.getState().play()
    })
  }

  const startRoutine = (start: number, target: number) => {
    const sc = scoreRef.current
    if (!sc) return
    const sections = routineSections(sc)
    const st = useMediaStore.getState()
    // Listen mode scores the guitar: without an input signal source it switches itself
    // off and the routine would loop section 1 forever with nothing scoring.
    if (!st.inputAnalyser) {
      setError(
        'Section practice listens to your guitar: power on with an input device (the tuner must see a signal).',
      )
      return
    }
    st.setTrainer({ enabled: true, clean: true, step: 0.05, every: 1, target })
    st.setSpeed(start)
    setWaitOn(false)
    setListenOn(true)
    setRoutineDone(false)
    setRoutine({ idx: 0, sections, start, target })
    playSection(sections[0]!)
  }

  const stopRoutine = () => {
    setRoutine(null)
    void useMediaStore.getState().pause()
  }

  // Each scored pass: move to the next section once this one is clean at the target speed.
  useEffect(() => {
    if (!routine) return
    const st = useMediaStore.getState()
    if (st.lastPass === null || !sectionDone(st.lastPass, st.lastPassSpeed, routine.target)) return
    const idx = routine.idx + 1
    if (idx >= routine.sections.length) {
      setRoutine(null)
      setRoutineDone(true)
      st.setLoop(null, null, false)
      void st.pause()
      return
    }
    st.setSpeed(routine.start)
    setRoutine({ ...routine, idx })
    playSection(routine.sections[idx]!)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [passCount])

  // ── Export ────────────────────────────────────────────────────────────
  const download = (bytes: Uint8Array | string, ext: string, type: string) => {
    const blob = new Blob([bytes as BlobPart], { type })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${item.name}.${ext}`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 2000)
  }

  /** Render the audio and record the video (see videoExport.ts), then download it. */
  const exportVideo = async (
    ch: VideoDialogChoice,
    onProgress: (f: number) => void,
    signal: AbortSignal,
  ): Promise<void> => {
    const api = apiRef.current
    const score = scoreRef.current
    if (!api?.tickCache || !score) throw new Error('The tab is still loading')
    await useMediaStore.getState().pause()
    const size = VIDEO_SIZES.find((v) => v.id === ch.sizeId) ?? VIDEO_SIZES[0]!
    const segments = playbackBars()
    const scoreLength = segments.at(-1)?.end ?? 0
    const rate = 48_000
    // The part to record, on the score's timeline.
    let s0 = 0
    let s1 = scoreLength
    const pr = useMediaStore.getState().practice
    if (ch.range === 'loop' && pr.loopStart !== null && pr.loopEnd !== null) {
      s0 = fromPlayer(pr.loopStart)
      s1 = fromPlayer(pr.loopEnd)
    } else if (ch.range === 'bars') {
      const a = barTimes(Math.min(ch.fromBar, ch.toBar) - 1)
      const b = barTimes(Math.max(ch.fromBar, ch.toBar) - 1)
      if (a && b) {
        s0 = a.start
        s1 = b.end
      }
    }
    const speed = ch.audio === 'recording' ? 1 : ch.speed
    let audio: DecodedTrack | null = null
    let toScore = (sec: number) => s0 + sec * speed
    let duration = (s1 - s0) / speed
    if (ch.audio === 'synth') {
      const { midiEngine: eng, activeSoundFontId: sfId, soundFonts: sfs } = soundSettingsRef.current
      const resolved = await resolveSoundFont(eng, sfId, sfs)
      noteSoundFontFallback(resolved)
      const full = await renderScoreAudio(api, {
        sampleRate: rate,
        trackVolume: renderVolumes(),
        metronome,
        soundFont: resolved.bytes,
        signal,
        tempoScale: speed,
      })
      audio = sliceAudio(full, s0 / speed, s1 / speed)
    } else if (ch.audio === 'recording' && sync) {
      const blob = await loadMediaFile(sync.audioId)
      if (!blob) throw new Error('The paired recording is missing from the library')
      const rec = await decodeAudio(await blob.arrayBuffer(), rate)
      const points = sync.points
      const length = rec.frames / rec.sampleRate
      const a0 = ch.range === 'song' ? 0 : Math.min(length, Math.max(0, scoreToAudio(points, s0)))
      const a1 =
        ch.range === 'song'
          ? Math.min(length, scoreToAudio(points, scoreLength) + 1.5)
          : Math.min(length, scoreToAudio(points, s1))
      if (!(a1 > a0)) throw new Error('That part of the song lies past the end of the recording')
      audio = sliceAudio(rec, a0, a1)
      toScore = (sec) => audioToScore(points, a0 + sec)
      duration = a1 - a0
    }
    if (ch.countIn) {
      // One bar of clicks at the tempo the part starts in.
      const bar = barAtTime(s0)
      const mb = score.masterBars[bar]
      const beats = mb?.timeSignatureNumerator ?? 4
      const interval =
        (60 / (edit.tempoAt(score, bar) * speed)) * (4 / (mb?.timeSignatureDenominator ?? 4))
      const lead = beats * interval
      if (audio) audio = withCountIn(audio, beats, interval)
      const inner = toScore
      toScore = (sec) => (sec < lead ? s0 : inner(sec - lead))
      duration += lead
    }
    const staff = score.tracks[ch.tracks[0] ?? 0]?.staves[0]
    const bits = [
      title.artist || item.artist,
      staff && !staff.isPercussion ? ops.tuningLabel(staff.stringTuning.tunings) : '',
      staff?.capo ? `capo ${staff.capo}` : '',
      `♩ = ${score.tempo}`,
    ].filter(Boolean)
    const bitmap = ch.backgroundImage ? await createImageBitmap(ch.backgroundImage) : null
    let recorded: Awaited<ReturnType<typeof recordVideo>>
    try {
      recorded = await recordVideo(
        {
          score,
          tracks: ch.tracks.map((i) => score.tracks[i]!).filter(Boolean),
          tickCache: api.tickCache,
          segments,
          audio,
          toScore,
          duration,
        },
        {
          width: size.width,
          height: size.height,
          fps: ch.fps,
          background: ch.background,
          paper: ch.paper,
          dark: ch.dark,
          accent: ch.accent,
          // The zoom is relative to a 720-pixel frame, so every size looks alike.
          scale: (ch.scale * Math.min(size.width, size.height)) / 720,
          layout: ch.layout,
          profile: PROFILE[ch.profile],
          titleCard: ch.titleCard,
          title: title.title || item.name,
          subtitle: bits.join(' · '),
          titleSeconds: 3,
          backgroundImage: bitmap,
          paperOpacity: ch.paperOpacity,
          format: ch.format,
          fretboard: (() => {
            if (!ch.fretboard) return null
            const ti = ch.tracks.find((i) => {
              const st = score.tracks[i]?.staves[0]
              return st && !st.isPercussion && st.stringTuning.tunings.length > 0
            })
            const st = ti === undefined ? null : score.tracks[ti]!.staves[0]!
            if (ti === undefined || !st) return null
            let top = 0
            for (const bar of st.bars)
              for (const v of bar.voices)
                for (const b of v.beats) for (const n of b.notes) top = Math.max(top, n.fret)
            return {
              track: ti,
              tunings: [...st.stringTuning.tunings],
              capo: st.capo,
              maxFret: top > 15 ? 24 : 15,
            }
          })(),
        },
        onProgress,
        signal,
      )
    } finally {
      bitmap?.close()
    }
    const { blob, ext } = recorded
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${item.name}.${ext}`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }

  const exportAs = (kind: 'gp' | 'atex' | 'mid' | 'print') => {
    const api = apiRef.current
    const score = scoreRef.current
    if (!api || !score) return
    if (kind === 'gp')
      download(
        new exporter.Gp7Exporter().export(score, api.settings),
        'gp',
        'application/octet-stream',
      )
    if (kind === 'atex')
      download(
        new exporter.AlphaTexExporter().exportToString(score, api.settings),
        'atex',
        'text/plain',
      )
    if (kind === 'mid') {
      const file = new midi.MidiFile()
      const gen = new midi.MidiFileGenerator(
        score,
        api.settings,
        // SMF1: Midi 2.0 per-note bends (bends/trills) can't be written to a .mid file.
        new midi.AlphaSynthMidiFileHandler(file, true),
      )
      gen.generate()
      download(file.toBinary(), 'mid', 'audio/midi')
    }
    if (kind === 'print') setPrintOpen(true)
  }

  /** Print the chosen tracks with the chosen layout (always black on paper). */
  const printWith = (o: PrintSettings) => {
    const api = apiRef.current
    const score = scoreRef.current
    if (!api || !score || !o.tracks.length) return
    renderView(api, score, o.tracks[0]!, new Set(o.tracks))
    applySheetColors(api.settings, false)
    try {
      api.print(o.width, {
        display: {
          scale: o.scale,
          barsPerRow: o.barsPerRow,
          padding: [o.margin, o.margin],
          staveProfile: PROFILE[o.profile],
          layoutMode: LayoutMode.Page,
        },
      })
    } catch {
      // alphaTab prints from a pop-up window; a blocker leaves it null.
      setError('Printing opens a new window - allow pop-ups for this site and try again.')
    } finally {
      applySheetColors(api.settings, sheetDark)
    }
    renderView(api, score, trackIndex, shownRef.current)
    setPrintOpen(false)
  }

  const openTex = () => {
    const api = apiRef.current
    const score = scoreRef.current
    if (!api || !score) return
    setTexText(new exporter.AlphaTexExporter().exportToString(score, api.settings))
    setTexError(null)
    setTexOpen(true)
  }

  const applyTex = () => {
    const api = apiRef.current
    const score = scoreRef.current
    if (!api || !score) return
    try {
      const imp = new importer.AlphaTexImporter()
      imp.initFromString(texText, api.settings)
      const next = imp.readScore()
      if (!next.tracks.length || !next.masterBars.length || !next.tracks[0]!.staves.length) {
        throw new Error('The AlphaTex needs at least one track with one bar')
      }
      historyStack.recordBefore(snapshot(score))
      scoreRef.current = next
      lastRenderedViewRef.current = null
      lastCoalesceRef.current = null
      setScore(next)
      bumpRevision()
      syncHistory()
      const active = pruneTrackState(next)
      setCursor((c) => edit.clampCursor(next, c))
      api.renderScore(next, [active])
      setTexError(null)
      scheduleSave()
    } catch (err) {
      setTexError(describeError(err))
    }
  }

  // Full screen hands the whole display to the sheet (Esc or the button exits).
  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === wsRef.current)
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])
  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    else void wsRef.current?.requestFullscreen?.().catch(() => {})
  }

  // ── Track list (sidebar) ──────────────────────────────────────────────
  /** Re-index per-track UI state after the track list changes. */
  const remapTracks = (map: (i: number) => number | null, nextActive: number) => {
    const remap = (set: Set<number>) =>
      new Set([...set].map(map).filter((i): i is number => i !== null))
    const nextMuted = remap(mutedRef.current)
    const nextSolo = remap(soloRef.current)
    mutedRef.current = nextMuted
    soloRef.current = nextSolo
    setMuted(nextMuted)
    setSolo(nextSolo)
    setShown((m) => {
      const next = remap(m)
      next.add(nextActive)
      return next
    })
    setTrackIndex(nextActive)
    mixChangeModeRef.current = 'immediate'
    bumpRevision()
  }

  const selectTrack = (i: number) => {
    const next = selectTrackView(shownRef.current, i)
    setShown(next.shown)
    setTrackIndex(next.trackIndex)
  }

  const toggleShown = (i: number) => {
    const next = toggleTrackShown(shownRef.current, trackIndex, i)
    setShown(next.shown)
    if (next.trackIndex !== trackIndex) setTrackIndex(next.trackIndex)
  }

  const moveTrackTo = (from: number, to: number) => {
    apply((sc, st) => ops.moveTrack(sc, from, to, st))
    const map = (i: number) =>
      i === from
        ? to
        : from < to && i > from && i <= to
          ? i - 1
          : from > to && i >= to && i < from
            ? i + 1
            : i
    remapTracks(map, map(trackIndex))
  }

  const duplicateTrackAt = (i: number) => {
    let at = i + 1
    apply((sc, st) => {
      at = ops.duplicateTrack(sc, i, st)
    })
    remapTracks((x) => (x > i ? x + 1 : x), at)
  }

  const removeTrackAt = (i: number) => {
    apply((sc, st) => ops.removeTrack(sc, i, st))
    const next =
      trackIndex > i ? trackIndex - 1 : trackIndex === i ? Math.max(0, i - 1) : trackIndex
    remapTracks((x) => (x === i ? null : x > i ? x - 1 : x), next)
  }

  const addTrackFrom = (preset: ops.InstrumentPreset) => {
    let at = 0
    apply((sc, st) => {
      at = ops.addTrack(sc, preset, preset.label, st)
    })
    remapTracks((x) => x, at)
  }

  // ── Song tone (rig scene + slot per section) ──────────────────────────
  const toneSections = useMemo<ToneSection[]>(() => {
    const out: ToneSection[] = [{ key: START_KEY, label: 'Start', at: 0 }]
    score?.masterBars.forEach((mb, i) => {
      if (mb.section && i > 0)
        out.push({
          key: `bar:${i}`,
          label: `${mb.section.marker ? `${mb.section.marker} ` : ''}${mb.section.text || `Bar ${i + 1}`}`,
          at: i,
        })
    })
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [score, revision])
  // Look a little ahead so the preset is in place on the section's downbeat.
  const speedNow = useMediaStore((st) => st.practice.speed)
  const toneBar =
    loaded?.itemId === item.id ? barAtTime(fromPlayer(position) + 0.15 * speedNow) : cursor.bar
  useToneFollower(liveItem.tone, toneSections, toneBar, playing && loaded?.itemId === item.id)

  // Cache score section markers + times on the library item so synced audio
  // waveforms can display them without loading alphaTab.
  useEffect(() => {
    if (!score || !apiRef.current?.tickCache) return
    const next = extractScoreSections(score.masterBars, (i) => barTimes(i)?.start ?? null)
    const prev = useMediaStore.getState().items.find((i) => i.id === item.id)?.sections ?? []
    const same =
      prev.length === next.length &&
      prev.every(
        (p, i) => p.bar === next[i]!.bar && p.label === next[i]!.label && p.time === next[i]!.time,
      )
    if (!same) void useMediaStore.getState().updateItem(item.id, { sections: next })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [score, status, revision, tick, item.id])

  // Practice view: only the current system and the next one are shown; the
  // rest of the sheet is veiled and the view turns the page a system at a time.
  const readingBar = loaded?.itemId === item.id ? barAtTime(fromPlayer(position)) : cursor.bar
  const leadSheet = useMemo(
    () => (chart && score ? buildLeadSheet(score, trackIndex) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chart, score, trackIndex, revision, tick],
  )
  const [readingWindow, setReadingWindow] = useState<{
    first: number
    top: number
    bottom: number
  } | null>(null)
  useEffect(() => {
    const api = apiRef.current
    if (!api) return
    const centred = horizontal && centerCursor
    api.settings.player.scrollMode = reading || centred ? ScrollMode.Off : ScrollMode.Continuous
    api.updateSettings()
  }, [reading, horizontal, centerCursor])
  // Horizontal + centred: follow alphaTab's beat cursor so it stays mid-screen.
  useEffect(() => {
    if (!horizontal || !centerCursor || !playing) return
    let raf = 0
    const tick = () => {
      const vp = viewportRef.current
      const cur = hostRef.current?.querySelector<HTMLElement>('.at-cursor-beat')
      if (vp && cur) {
        const x = cur.getBoundingClientRect().left - vp.getBoundingClientRect().left + vp.scrollLeft
        const target = Math.max(0, x - vp.clientWidth / 2)
        // Ease toward the target so small jumps between beats look smooth.
        const next = vp.scrollLeft + (target - vp.scrollLeft) * 0.35
        if (Math.abs(next - vp.scrollLeft) > 0.5) vp.scrollLeft = next
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [horizontal, centerCursor, playing])
  useEffect(() => {
    const lookup = apiRef.current?.boundsLookup
    if (!reading || horizontal || !lookup) {
      setReadingWindow(null)
      return
    }
    const sys = lookup.findMasterBarByIndex(readingBar)?.staffSystemBounds
    if (!sys) return
    const i = lookup.staffSystems.indexOf(sys)
    const next = lookup.staffSystems[i + 1]
    const top = sys.realBounds.y
    const bottom = (next ?? sys).realBounds.y + (next ?? sys).realBounds.h
    // The veil never covers the header or the first system: alphaTab's
    // attribution is drawn in that band and must stay visible.
    const head = lookup.staffSystems[0]!.realBounds
    const first = head.y + head.h + 8
    setReadingWindow((w) =>
      w && w.top === top && w.bottom === bottom ? w : { first, top, bottom },
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reading, horizontal, readingBar, tick, viewZoom, profile, shown])
  useEffect(() => {
    if (readingWindow)
      viewportRef.current?.scrollTo({
        top: Math.max(0, readingWindow.top - 16),
        behavior: 'smooth',
      })
  }, [readingWindow])

  // ── Recording sync ────────────────────────────────────────────────────
  const recordings = useMediaStore((st) => st.items).filter((i) => i.kind === 'audio' && !i.embed)
  const saveSync = (next: typeof sync) =>
    void useMediaStore.getState().updateItem(item.id, { sync: next })

  const pairRecording = (audioId: string | null) => {
    void useMediaStore.getState().pause()
    saveSync(audioId ? { audioId, points: sync?.audioId === audioId ? sync.points : [] } : null)
    setSource(audioId ? 'recording' : 'synth')
    setTapBar(cursor.bar)
  }

  const tapSync = async () => {
    const st = useMediaStore.getState()
    if (!useRec || !st.transport || st.loadState !== 'ready') return
    // The player must actually hold the recording, not the synth we just left.
    if (st.loaded?.itemId !== item.id || st.loaded.revision >= 0) return
    if (tapBusyRef.current) return
    tapBusyRef.current = true
    try {
      const bar = barTimes(tapBar)
      if (!bar) return
      // Ask the player now rather than using the last poll (up to 50 ms old).
      const status = await st.transport.status()
      const latest = useMediaStore.getState().items.find((i) => i.id === item.id)?.sync
      if (!latest) return
      const audio = status.position / (status.sampleRate || 48_000)
      const points = upsertPoint(latest.points, bar.start, audio)
      if (points === latest.points) {
        setError(
          "That tap is earlier than a later bar's sync point - clear or re-tap from the start.",
        )
        return
      }
      saveSync({ ...latest, points })
      setTapBar((b) => Math.min(b + 1, (scoreRef.current?.masterBars.length ?? 1) - 1))
    } finally {
      tapBusyRef.current = false
    }
  }

  // ── Remembered workspace ──────────────────────────────────────────────
  // How the tab was left (view, tracks, panels, sound) and where playback was.
  useEffect(() => {
    const timer = setTimeout(() => {
      const view = {
        zoom,
        profile,
        horizontal,
        trackIndex,
        shown: [...shown],
        sidebarOpen,
        fretboard: fretOpen,
        tabRhythm,
        sheetDark,
        centerCursor,
        chart,
        chartTranspose,
        chartSize,
        source,
        guide,
      }
      const prev = liveItemRef.current.view
      if (JSON.stringify(prev) !== JSON.stringify(view))
        void useMediaStore.getState().updateItem(item.id, { view })
    }, 800)
    return () => clearTimeout(timer)
  }, [
    zoom,
    profile,
    horizontal,
    trackIndex,
    shown,
    sidebarOpen,
    source,
    guide,
    fretOpen,
    tabRhythm,
    sheetDark,
    centerCursor,
    chart,
    chartTranspose,
    chartSize,
    item.id,
  ])

  const saveResume = () => {
    const at = Math.round(lastScorePos.current * 10) / 10
    if (at !== (liveItemRef.current.resume ?? 0))
      void useMediaStore.getState().updateItem(item.id, { resume: at })
  }
  const wasPlaying = useRef(false)
  useEffect(() => {
    if (wasPlaying.current && !playing && loaded?.itemId === item.id) saveResume()
    wasPlaying.current = playing
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing])
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => () => saveResume(), [])

  // On first render, put the cursors where the song was left.
  const resumedRef = useRef(false)
  useEffect(() => {
    if (resumedRef.current || status !== 'ready' || !score) return
    resumedRef.current = true
    const at = item.resume ?? 0
    if (at <= 0) return
    const bar = barAtTime(at)
    setCursor((c) => edit.clampCursor(score, { ...c, bar, beat: 0 }))
    const output = apiRef.current?.player?.output as synth.IExternalMediaSynthOutput | undefined
    output?.updatePosition(at * 1000)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, score])

  // Re-fit alphaTab page width when container size or narrow drawer layout changes.
  useEffect(() => {
    const vp = viewportRef.current
    if (!vp || typeof ResizeObserver === 'undefined') return
    let timer: ReturnType<typeof setTimeout> | null = null
    let lastW = vp.clientWidth
    const ro = new ResizeObserver((entries) => {
      const nextW = Math.round(entries[0]?.contentRect.width ?? vp.clientWidth)
      if (nextW < 40 || Math.abs(nextW - lastW) < 4) return
      lastW = nextW
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        const api = apiRef.current
        if (api?.score) api.render()
      }, 120)
    })
    ro.observe(vp)
    return () => {
      if (timer) clearTimeout(timer)
      ro.disconnect()
    }
  }, [item.id])

  // ── Render ────────────────────────────────────────────────────────────
  const beat = score ? edit.beatAt(score, cursor) : null
  const fill = score ? edit.barFill(score, cursor) : { used: 0, capacity: 0 }
  const current = tracks[trackIndex]
  const staffTunings = score?.tracks[cursor.track]?.staves[cursor.staff]?.stringTuning.tunings ?? []
  fretTrackRef.current = cursor.track
  // The beat playing now, from alphaTab's tick position (it follows our player).
  useEffect(() => {
    const api = apiRef.current
    const found =
      fretOpen && playing && api
        ? api.tickCache?.findBeat(new Set([fretTrackRef.current]), api.tickPosition)
        : null
    const next = beatPositions(found?.beat ?? null)
    setPlayingNotes((prev) =>
      prev.length === next.length &&
      prev.every((p, i) => p.string === next[i]!.string && p.fret === next[i]!.fret)
        ? prev
        : next,
    )
  }, [fretOpen, playing, position])
  const fretCapo = score?.tracks[cursor.track]?.staves[cursor.staff]?.capo ?? 0
  const cursorNotes = score ? beatPositions(edit.beatAt(score, cursor)) : []
  /** Fretboard click: add the note to the cursor's beat, or remove it if it's there. */
  const enterFret = (pos: FretPos) => {
    const c = { ...cursor, string: pos.string }
    const there = cursorNotes.some((n) => n.string === pos.string && n.fret === pos.fret)
    apply((sc, st) => {
      if (there) edit.deleteNote(sc, c, st)
      else edit.setFret(sc, c, pos.fret, st)
      return c
    })
    setEditing(true)
  }
  // ── Step entry (MIDI / guitar) ──
  const applyRef = useRef(apply)
  applyRef.current = apply
  const handFretRef = useRef<number | null>(null)
  const advanceRef = useRef(stepAdvance)
  advanceRef.current = stepAdvance
  /** Write a played note or chord at the cursor (replacing the beat's notes), then move on. */
  const writePlayed = useCallback(
    (pitches: number[]) => {
      applyRef.current((sc, st) => {
        const c = cursorRef.current
        const staff = sc.tracks[c.track]?.staves[c.staff]
        if (!staff || staff.isPercussion) return
        // Frets are written relative to the capo; the played pitches are sounding ones.
        const placed = placeChord(
          staff.stringTuning.tunings,
          pitches.map((p) => p - staff.capo),
          c.string,
          24,
          handFretRef.current,
        )
        if (!placed.length) return
        // Where the hand is now: the chord's highest fret, or the note's fret.
        handFretRef.current = Math.max(...placed.map((p) => p.fret))
        const beat = edit.beatAt(sc, c)
        for (const n of [...(beat?.notes ?? [])])
          edit.deleteNote(sc, { ...c, string: n.string }, st)
        for (const p of placed) edit.setFret(sc, { ...c, string: p.string }, p.fret, st)
        const at = { ...c, string: placed[placed.length - 1]!.string }
        return advanceRef.current ? edit.moveRight(sc, at, st) : at
      })
      setEditing(true)
    },
    [setEditing],
  )
  const chooseStepInput = (mode: StepInput) => {
    if (mode === 'midi' && useMidiStore.getState().permission !== 'granted')
      void requestMidiAccess()
    if (mode === 'guitar' && !useMediaStore.getState().inputAnalyser) {
      setError('Guitar step entry listens to your input: power on with an input device first.')
      return
    }
    setStepInput(mode)
  }
  // On narrow viewports in Edit mode the input panel lives in the bottom dock, not behind `fretOpen`.
  const inputPanelVisible = isNarrow && editing ? toolGroup === 'entry' && !dockCollapsed : fretOpen
  useEffect(() => {
    if (stepInput !== 'midi' || !inputPanelVisible) return
    const chords = new ChordCollector()
    const off = onMidiNote((note) => {
      chords.add(note, performance.now())
      return true
    })
    const timer = setInterval(() => {
      const chord = chords.poll(performance.now())
      if (chord) writePlayed(chord)
    }, 20)
    return () => {
      off()
      clearInterval(timer)
    }
  }, [stepInput, inputPanelVisible, writePlayed])
  useEffect(() => {
    if (stepInput !== 'guitar' || !inputPanelVisible) return
    const analyser = useMediaStore.getState().inputAnalyser
    if (!analyser) return
    const detector = new StepDetector()
    const buffer = new Float32Array(analyser.fftSize) as Float32Array<ArrayBuffer>
    const timer = setInterval(() => {
      if (useMediaStore.getState().playing) return
      analyser.getFloatTimeDomainData(buffer)
      const pitch = detectPitch(buffer, analyser.context.sampleRate)
      const note = pitch && pitch.clarity > 0.9 ? midiFromFrequency(pitch.frequency) : null
      const played = detector.feed(note, performance.now())
      if (played !== null) writePlayed([played])
    }, 30)
    return () => clearInterval(timer)
  }, [stepInput, inputPanelVisible, writePlayed])

  const enterPitch = (pitch: number) => {
    const tunings = staffTunings
    // The keyboard shows sounding pitches; a capo'd neck's frets are relative to the capo.
    const written = pitch - fretCapo
    const existing = cursorNotes.find((n) => tunings.length && pitchOf(tunings, n) === written)
    if (existing) return enterFret(existing)
    const pos = placePitch(
      tunings,
      written,
      cursor.string,
      24,
      cursorNotes.map((n) => n.string),
    )
    if (pos) enterFret(pos)
  }
  const stringName =
    staffTunings.length && !current?.percussion
      ? model.Tuning.getTextForTuning(staffTunings[staffTunings.length - cursor.string] ?? 0, false)
      : ''

  const toggleIn = (set: Set<number>, i: number) => {
    const next = new Set(set)
    if (next.has(i)) next.delete(i)
    else next.add(i)
    return next
  }

  const toggleMute = (i: number) => {
    const next = toggleIn(mutedRef.current, i)
    mutedRef.current = next
    setMuted(next)
    if (isLiveCoreSynth()) {
      void useMediaStore
        .getState()
        .transport!.synth!.setTrackMute(i, next.has(i))
        .catch(() => {})
      return
    }
    mixChangeModeRef.current = 'immediate'
    bumpRevision()
  }

  const toggleSolo = (i: number) => {
    const next = toggleIn(soloRef.current, i)
    soloRef.current = next
    setSolo(next)
    if (isLiveCoreSynth()) {
      void useMediaStore
        .getState()
        .transport!.synth!.setTrackSolo(i, next.has(i))
        .catch(() => {})
      return
    }
    mixChangeModeRef.current = 'immediate'
    bumpRevision()
  }

  const toggleMetronome = () => {
    const next = !metronomeRef.current
    metronomeRef.current = next
    setMetronome(next)
    if (isLiveCoreSynth()) {
      void useMediaStore
        .getState()
        .transport!.synth!.setMetronome(next, 0.7)
        .catch(() => {})
      return
    }
    mixChangeModeRef.current = 'immediate'
    bumpRevision()
  }

  const practice = useMediaStore((st) => st.practice)
  useEffect(() => {
    const api = apiRef.current
    if (api) api.playbackSpeed = practice.speed
  }, [practice.speed, status])
  const trainerEnabled = useMediaStore((st) => st.trainer.enabled)
  const countInBars = practice.countInBars
  const loopOn = practice.loopEnabled && practice.loopStart !== null
  const ms = useMediaStore.getState()

  const selectMode = (next: WorkspaceMode) => {
    if (next === 'edit') {
      if (isNarrow) {
        setToolGroup('entry')
        setDockCollapsed(false)
      } else if (!toolGroup || toolGroup === 'entry') {
        setToolGroup('note')
      }
    }
    setMode(next)
    setTimeout(() => viewportRef.current?.focus(), 0)
  }

  // A blank song starts in edit mode, with the same tool setup as the Edit button.
  const initialModeRef = useRef(initialMode)
  useEffect(() => {
    if (initialModeRef.current === 'edit') selectMode('edit')
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const enterFretFromPad = (fret: number) => {
    const s = settings()
    const c = cursor
    apply((sc, st) => {
      edit.setFret(sc, c, fret, st)
      return padAdvance ? edit.moveRight(sc, c, s) : c
    })
  }

  const touchPadProps = score
    ? {
        barIndex: cursor.bar,
        barCount: score.masterBars.length,
        beatIndex: cursor.beat,
        beatDuration: beat?.duration ?? model.Duration.Quarter,
        beatDotted: !!beat?.dots,
        beatIsRest: !!beat?.isRest,
        autoAdvance: padAdvance,
        onAutoAdvance: setPadAdvance,
        onSelectString: (str: number) => setCursor((c) => ({ ...c, string: str })),
        onEnterFret: enterFretFromPad,
        onClearNote: () => apply((sc, st) => edit.deleteNote(sc, cursor, st)),
        onRest: () =>
          apply((sc, st) =>
            keepRhythm ? rhythm.makeRestAndMerge(sc, cursor, st) : edit.makeRest(sc, cursor, st),
          ),
        onDeadNote: () => apply((sc, st) => void edit.toggleNoteEffect(sc, cursor, 'dead', st)),
        onMoveBeat: (dir: -1 | 1) => {
          const s = settings()
          if (dir < 0) setCursor((c) => edit.moveLeft(score, c))
          else stepRight(cursor, s)
        },
        onMoveBar: (dir: -1 | 1) => setCursor((c) => edit.moveBar(score, c, dir)),
        onDuration: (d: model.Duration) =>
          apply((sc, st) =>
            keepRhythm
              ? rhythm.setDurationKeepRhythm(sc, cursor, d, st)
              : edit.setDuration(sc, cursor, d, st),
          ),
        onToggleDot: () =>
          apply((sc, st) =>
            keepRhythm
              ? rhythm.toggleDotKeepRhythm(sc, cursor, st)
              : edit.toggleDot(sc, cursor, st),
          ),
      }
    : undefined

  const inputPanelNode =
    score && !current?.percussion && staffTunings.length > 0 ? (
      <FretboardPanel
        tunings={staffTunings}
        capo={fretCapo}
        cursorString={cursor.string}
        cursorNotes={cursorNotes}
        playingNotes={playingNotes}
        onFret={enterFret}
        onPitch={enterPitch}
        stepInput={stepInput}
        onStepInput={chooseStepInput}
        stepAdvance={stepAdvance}
        onStepAdvance={setStepAdvance}
        defaultMode={isNarrow ? 'keypad' : 'neck'}
        touchPadProps={touchPadProps}
        embedded={isNarrow && editing}
      />
    ) : score && current?.percussion ? (
      <DrumLane score={score} cursor={cursor} apply={apply} onCursor={setCursor} />
    ) : null

  return (
    <div
      ref={wsRef}
      className={`${tabStyles.ws} ${fullscreen ? tabStyles.wsFull : ''} ${reading ? tabStyles.wsReading : ''} ${sheetDark ? tabStyles.sheetDark : ''}`}
    >
      {/* ── Top bar ── */}
      <header
        ref={topbarRef}
        className={tabStyles.topbar}
        hidden={reading}
        role="toolbar"
        aria-label="Tab workspace controls"
        {...topbarRoving}
      >
        <div className={tabStyles.topLeft}>
          {onToggleLibrary && (
            <HardwareButton
              size="small"
              focusableWhenDisabled
              label="Library"
              ariaLabel={libraryOpen ? 'Hide library' : 'Show library'}
              hideLabelBelow="md"
              icon={<I.LibraryIcon size={15} />}
              active={!!libraryOpen}
              onClick={onToggleLibrary}
            />
          )}
          <div
            className={tabStyles.songTitle}
            title={`${title.title || item.name}${title.artist ? ` — ${title.artist}` : ''}`}
          >
            <strong>{title.title || item.name}</strong>
            {(title.artist || item.artist) && <span>{title.artist || item.artist}</span>}
            {savedAt && <i className={tabStyles.savedDot} title="All changes saved" />}
          </div>
        </div>

        <ButtonGroup
          label="Workspace mode"
          className={tabStyles.modeSwitch}
          focusableWhenDisabled
          value={mode}
          onChange={selectMode}
          items={[
            { value: 'play', label: 'Play', icon: <I.PlayTabIcon size={14} /> },
            { value: 'edit', label: 'Edit', icon: <I.EditIcon size={14} /> },
          ]}
        />

        <div className={tabStyles.topRight}>
          <WorkspacePopover
            label="Sound"
            hideLabelBelow="sm"
            icon={<I.VolumeIcon size={15} />}
            badge={midiEngine !== 'builtin' ? 'HD' : undefined}
            placement="bottom-end"
            sheetOnMobile
            width="wide"
            title="MIDI sound engine & SoundFonts"
          >
            <MidiSoundEnginePanel compact />
          </WorkspacePopover>

          {!reading && (
            <WorkspacePopover
              label="Practice controls"
              triggerText="Practice"
              hideLabelBelow="sm"
              icon={<I.TempoIcon size={15} />}
              badge={!isPhone && trainerEnabled ? 'ON' : undefined}
              active={practiceOpen || trainerEnabled}
              tone={trainerEnabled ? 'on' : 'selected'}
              placement="bottom-end"
              sheetOnMobile
              width="wide"
              open={practiceOpen}
              onOpenChange={setPracticeOpen}
              title="Speed presets, trainer, count-in, A-B loop, transpose & volume"
            >
              <PracticeControls />
            </WorkspacePopover>
          )}

          <WorkspacePopover
            label="View"
            hideLabelBelow="sm"
            icon={<I.ViewIcon size={15} />}
            sheetOnMobile
            width="wide"
          >
            {(close) => (
              <div className={tabStyles.popPanel}>
                <div className={tabStyles.popRow}>
                  <span className={tabStyles.popLabel}>Staves</span>
                  <ButtonGroup
                    label="Stave profile"
                    value={profile}
                    onChange={setProfile}
                    items={[
                      { value: 'tab', label: 'Tab', icon: <I.TabIcon size={13} /> },
                      { value: 'both', label: 'Both', icon: <I.NotationTabIcon size={13} /> },
                      { value: 'score', label: 'Notation', icon: <I.NotationIcon size={13} /> },
                    ]}
                  />
                </div>

                <div className={tabStyles.popRow}>
                  <span className={tabStyles.popLabel}>Zoom</span>
                  <Stepper
                    label="Zoom"
                    value={`${Math.round(zoom * 100)}%`}
                    decrementIcon={<I.ZoomOutIcon size={14} />}
                    incrementIcon={<I.ZoomInIcon size={14} />}
                    decrementLabel="Zoom out"
                    incrementLabel="Zoom in"
                    resetLabel="Reset zoom to 100%"
                    resetTitle="Reset zoom to 100%"
                    onDecrement={() => setZoom((z) => Math.max(0.5, +(z - 0.1).toFixed(2)))}
                    onIncrement={() => setZoom((z) => Math.min(2, +(z + 0.1).toFixed(2)))}
                    onReset={() => setZoom(1)}
                  />
                </div>

                <div className={tabStyles.popRow}>
                  <span className={tabStyles.popLabel}>Layout</span>
                  <ButtonGroup
                    label="Sheet layout"
                    value={horizontal ? 'line' : 'page'}
                    onChange={(v) => setHorizontal(v === 'line')}
                    items={[
                      { value: 'page', label: 'Page', icon: <I.PageLayoutIcon size={13} /> },
                      {
                        value: 'line',
                        label: 'Line',
                        icon: <I.HorizontalLayoutIcon size={13} />,
                      },
                    ]}
                  />
                </div>

                <div className={tabStyles.popRow}>
                  <span className={tabStyles.popLabel}>Tab stems</span>
                  <ButtonGroup
                    label="Rhythm on tab staff"
                    value={tabRhythm}
                    onChange={setTabRhythm}
                    items={[
                      { value: 'auto', label: 'Auto' },
                      { value: 'on', label: 'Show' },
                      { value: 'off', label: 'Hide' },
                    ]}
                  />
                </div>

                <div className={tabStyles.popToggles}>
                  <HardwareButton
                    size="small"
                    label="Dark sheet"
                    icon={<I.SheetThemeIcon size={14} />}
                    active={sheetDark}
                    onClick={() => setSheetDark((v) => !v)}
                  />
                  <HardwareButton
                    size="small"
                    label="Chord strip"
                    ariaLabel="Chord diagrams on top"
                    icon={<I.ChordIcon size={14} />}
                    active={score?.stylesheet.globalDisplayChordDiagramsOnTop ?? false}
                    onClick={() =>
                      apply((sc, st) =>
                        ops.setChordStrip(sc, !sc.stylesheet.globalDisplayChordDiagramsOnTop, st),
                      )
                    }
                  />
                  <HardwareButton
                    size="small"
                    label="Lead sheet"
                    icon={<I.LeadSheetIcon size={14} />}
                    active={chart}
                    onClick={() => setChart((v) => !v)}
                  />
                  {horizontal && (
                    <HardwareButton
                      size="small"
                      label="Center cursor"
                      icon={<I.CenterCursorIcon size={14} />}
                      active={centerCursor}
                      onClick={() => setCenterCursor((v) => !v)}
                    />
                  )}
                  <HardwareButton
                    size="small"
                    label="Focus view"
                    ariaLabel="Practice view (Esc to exit)"
                    icon={<I.ReadingIcon size={14} />}
                    active={reading}
                    onClick={() => {
                      close()
                      setEditing(false)
                      setReading(true)
                      setTimeout(() => viewportRef.current?.focus(), 0)
                    }}
                  />
                  <HardwareButton
                    size="small"
                    label={fullscreen ? 'Exit full screen' : 'Full screen'}
                    icon={
                      fullscreen ? (
                        <I.ExitFullscreenIcon size={14} />
                      ) : (
                        <I.FullscreenIcon size={14} />
                      )
                    }
                    active={fullscreen}
                    onClick={() => {
                      close()
                      toggleFullscreen()
                    }}
                  />
                </div>
              </div>
            )}
          </WorkspacePopover>

          <WorkspacePopover
            label="File"
            hideLabelBelow="md"
            icon={<I.FileIcon size={15} />}
            sheetOnMobile
          >
            {(close) => (
              <div className={tabStyles.popMenuList}>
                <button
                  type="button"
                  onClick={() => {
                    close()
                    exportAs('gp')
                  }}
                >
                  <I.DownloadIcon size={14} /> Export Guitar Pro (.gp)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    close()
                    exportAs('atex')
                  }}
                >
                  <I.DownloadIcon size={14} /> Export AlphaTex (.atex)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    close()
                    exportAs('mid')
                  }}
                >
                  <I.DownloadIcon size={14} /> Export MIDI (.mid)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    close()
                    setVideoOpen(true)
                  }}
                >
                  <I.DownloadIcon size={14} /> Export Video
                </button>
                <button
                  type="button"
                  onClick={() => {
                    close()
                    exportAs('print')
                  }}
                >
                  <I.PageLayoutIcon size={14} /> Print / PDF
                </button>
                <hr className={tabStyles.popDivider} />
                <button
                  type="button"
                  onClick={() => {
                    close()
                    openTex()
                  }}
                >
                  <I.CodeIcon size={14} /> Edit as AlphaTex
                </button>
                <button
                  type="button"
                  onClick={() => {
                    close()
                    setHelpOpen((v) => !v)
                  }}
                >
                  <I.KeyboardIcon size={14} /> Keyboard shortcuts (?)
                </button>
              </div>
            )}
          </WorkspacePopover>

          <HardwareButton
            size="small"
            focusableWhenDisabled
            label="Input"
            ariaLabel={fretOpen ? 'Hide fretboard / keypad' : 'Show fretboard / keypad'}
            hideLabelBelow="md"
            icon={<I.FretboardIcon size={15} />}
            active={isNarrow && editing ? toolGroup === 'entry' && !dockCollapsed : fretOpen}
            onClick={() => {
              if (isNarrow && editing) {
                setToolGroup('entry')
                setDockCollapsed(false)
              } else {
                setFretOpen((v) => !v)
              }
            }}
          />

          {onSendToStudio && (
            <HardwareButton
              size="small"
              focusableWhenDisabled
              label="Send to STUDIO"
              title="Import this tab score into STUDIO as a MIDI track"
              onClick={onSendToStudio}
            />
          )}

          <HardwareButton
            size="small"
            focusableWhenDisabled
            label="Inspector"
            ariaLabel={inspectorOpen ? 'Hide inspector panel' : 'Show inspector panel'}
            hideLabelBelow="sm"
            icon={<I.SidebarIcon size={15} />}
            active={inspectorOpen}
            onClick={toggleInspector}
          />
        </div>
      </header>

      {error && <div className={`${styles.errorNotice} ${tabStyles.pre}`}>{error}</div>}
      {isMidiSource && !reading && (
        <div className={tabStyles.midiBanner}>
          <span>Imported MIDI · Quantize grid:</span>
          <Select
            value={midiGrid}
            onChange={(e) => reimportMidi(e.target.value as rhythm.QuantizeGrid)}
            aria-label="MIDI quantize grid"
          >
            {rhythm.QUANTIZE_GRIDS.map((g) => (
              <option key={g.id} value={g.id}>
                {g.label}
              </option>
            ))}
          </Select>
          <HardwareButton
            size="small"
            label="Save as tab"
            title="Convert and save the quantized score as a Guitar Pro tab"
            onClick={() => scheduleSave()}
          />
        </div>
      )}

      {/* ── Body: library (desktop) · toolbox rail (desktop) · sheet · inspector ── */}
      <div className={tabStyles.body}>
        {librarySidebar &&
          (libraryDocked ? (
            <div className={tabStyles.libraryDock} data-tour="media-library">
              {librarySidebar}
            </div>
          ) : (
            <div data-tour="media-library" style={{ display: 'contents' }}>
              {librarySidebar}
            </div>
          ))}
        {editing && !reading && score && !isNarrow && (
          <TabToolbox
            layout="rail"
            score={score}
            cursor={cursor}
            apply={apply}
            group={toolGroup}
            onGroup={setToolGroup}
            selectionSize={selection.length}
            hasClip={hasClip}
            onCopy={copySelection}
            onPaste={pasteClipboard}
            onLoopSelection={loopSelection}
            targets={targets}
            onShiftSelection={(n) => setAnchor((an) => (an ? { ...an, bar: an.bar + n } : an))}
            barNote={barNotes[cursor.bar] ?? ''}
            onBarNote={(text) => setBarNote(cursor.bar, text)}
            onCursor={setCursor}
            onVoice={(v) => setCursor((c) => edit.clampCursor(score, { ...c, voice: v, beat: 0 }))}
            keepRhythm={keepRhythm}
            onKeepRhythm={setKeepRhythm}
          />
        )}

        <div className={tabStyles.main}>
          {/* The lead sheet overlays only the sheet area, never the drum lane or status bar. */}
          <div className={tabStyles.stage}>
            {chart && score && !reading && (
              <LeadSheetView
                title={title.title || item.name}
                sections={leadSheet}
                currentBar={readingBar}
                transpose={chartTranspose}
                onTranspose={setChartTranspose}
                size={chartSize}
                onSize={setChartSize}
                onBar={(bar) => {
                  setCursor((c) => edit.clampCursor(score, { ...c, bar, beat: 0 }))
                  const at = barTimes(bar)
                  if (at)
                    void prepare().then(async (ok) => {
                      if (ok) await useMediaStore.getState().seek(toPlayer(at.start))
                    })
                }}
              />
            )}
            <div
              ref={viewportRef}
              className={`${tabStyles.viewport} ${editing ? tabStyles.editing : ''}`}
              // Under the chord chart: hidden, but laid out so alphaTab keeps its width.
              style={chart && !reading ? { visibility: 'hidden' } : undefined}
              tabIndex={0}
              onKeyDown={onKeyDown}
              data-tab-editor={editing ? '' : undefined}
              aria-label={editing ? 'Tab editor: digits enter frets, arrows move' : 'Tab'}
            >
              {status === 'loading' && !error && (
                <div className={tabStyles.sheetMsg}>Rendering</div>
              )}
              <div className={tabStyles.sheet}>
                <div ref={hostRef} className={tabStyles.host} />
                {readingWindow && (
                  <>
                    <div
                      className={tabStyles.readingVeil}
                      style={{
                        top: readingWindow.first,
                        height: Math.max(0, readingWindow.top - 8 - readingWindow.first),
                      }}
                    />
                    <div
                      className={tabStyles.readingVeil}
                      style={{ top: readingWindow.bottom + 8, bottom: 0 }}
                    />
                  </>
                )}
                {notePins.map((n) => (
                  <button
                    key={n.bar}
                    type="button"
                    className={tabStyles.notePin}
                    style={{ left: n.x, top: n.y }}
                    title={`Bar ${n.bar + 1}: ${n.text}`}
                    aria-label={`Practice note on bar ${n.bar + 1}: ${n.text}`}
                    onClick={() =>
                      setCursor((c) => edit.clampCursor(score!, { ...c, bar: n.bar, beat: 0 }))
                    }
                  >
                    <I.EditIcon size={11} />
                  </button>
                ))}
                {heatBoxes.map((b, i) => (
                  <div
                    key={i}
                    className={`${tabStyles.heat} ${b.acc >= 0.9 ? tabStyles.heatGood : b.acc >= 0.7 ? tabStyles.heatOk : tabStyles.heatBad}`}
                    style={{ left: b.x, top: b.y, width: b.w, height: b.h }}
                    title={`${Math.round(b.acc * 100)}% in recent runs`}
                  />
                ))}
                {box && (
                  <>
                    <div
                      className={tabStyles.beatBox}
                      style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
                    />
                    {!current?.percussion && (
                      <div
                        className={tabStyles.stringMark}
                        style={{ left: box.x, top: box.stringY - 7, width: box.w }}
                      />
                    )}
                  </>
                )}
              </div>
            </div>
          </div>

          {editing && !isNarrow && score && current?.percussion && (
            <details className={tabStyles.drawerBottom} open>
              <summary>Drum lane — bar {cursor.bar + 1}</summary>
              <DrumLane score={score} cursor={cursor} apply={apply} onCursor={setCursor} />
            </details>
          )}

          <div className={tabStyles.status} aria-live="polite">
            {score && (
              <>
                <span>
                  Bar {cursor.bar + 1}/{score.masterBars.length}
                </span>
                <span>Beat {cursor.beat + 1}</span>
                {stringName && (
                  <span>
                    Str {staffTunings.length - cursor.string + 1} ({stringName})
                  </span>
                )}
                {beat && (
                  <span>
                    {edit.DURATION_LABEL[beat.duration]}
                    {beat.dots ? '.' : ''}
                    {beat.tupletNumerator > 0
                      ? ` (${beat.tupletNumerator}:${beat.tupletDenominator})`
                      : ''}
                  </span>
                )}
                <span>V{cursor.voice + 1}</span>
                {barNotes[readingBar] && (
                  <span className={tabStyles.statusNote} title="Your practice note on this bar">
                    <I.EditIcon size={11} /> {barNotes[readingBar]}
                  </span>
                )}
                {routine && (
                  <span className={tabStyles.waitStatus}>
                    Routine: {routine.sections[routine.idx]!.label} ({routine.idx + 1}/
                    {routine.sections.length}) · {Math.round(speedNow * 100)}% →{' '}
                    {Math.round(routine.target * 100)}%
                  </span>
                )}
                {waitOn && (
                  <span
                    className={`${tabStyles.waitStatus} ${waitInfo.hit ? tabStyles.waitHit : ''}`}
                  >
                    {waitInfo.done
                      ? `Done — ${waitInfo.hits} notes`
                      : `Play ${waitInfo.label} · ${waitInfo.hits} ✓`}
                  </span>
                )}
                {selection.length > 1 && (
                  <span className={tabStyles.statusAccent}>{selection.length} beats selected</span>
                )}
                {fill.capacity > 0 && fill.used !== fill.capacity && (
                  <span className={tabStyles.over}>
                    {fill.used > fill.capacity ? 'bar too long' : 'bar incomplete'}
                  </span>
                )}
                {stale && !playing && renderProgress === null && (
                  <span>edited — play to hear changes</span>
                )}
              </>
            )}
          </div>
        </div>

        {inspectorOpen && !reading && score && (
          <TrackSidebar
            score={score}
            trackIndex={trackIndex}
            shown={shown}
            muted={muted}
            solo={solo}
            apply={apply}
            onSelect={selectTrack}
            onToggleShown={toggleShown}
            onMute={toggleMute}
            onSolo={toggleSolo}
            onMove={moveTrackTo}
            onDuplicate={duplicateTrackAt}
            onRemove={removeTrackAt}
            onAdd={addTrackFrom}
            onClose={closeInspector}
            asDrawer={isNarrow}
            viewActive={viewActive}
            activeTab={inspectorTab}
            onTabChange={setInspectorTab}
            practiceBadge={
              routine
                ? '●'
                : liveItem.runs?.length
                  ? `${Math.round((liveItem.runs[liveItem.runs.length - 1]!.hits / Math.max(1, liveItem.runs[liveItem.runs.length - 1]!.notes)) * 100)}%`
                  : undefined
            }
            syncBadge={sync ? `${sync.points.length}` : undefined}
            toneBadge={liveItem.tone?.scene != null ? `S${liveItem.tone.scene + 1}` : undefined}
            practiceTab={
              <PracticePanel
                bare
                runs={liveItem.runs ?? []}
                heatOn={heatOn}
                onHeat={setHeatOn}
                onLoopBars={(a, b) => loopBars(a, b)}
                routine={
                  routine
                    ? `${routine.sections[routine.idx]!.label} (${routine.idx + 1}/${routine.sections.length})`
                    : null
                }
                routineDone={routineDone}
                onStartRoutine={startRoutine}
                onStopRoutine={stopRoutine}
                onClear={() => void useMediaStore.getState().updateItem(item.id, { runs: [] })}
              />
            }
            syncTab={
              <RecordingPanel
                bare
                recordings={recordings}
                sync={sync}
                source={source}
                tapBar={tapBar}
                barCount={score.masterBars.length}
                barOf={barAtTime}
                onPair={pairRecording}
                onSource={(s) => {
                  void useMediaStore.getState().pause()
                  setSource(s)
                }}
                onTapBar={setTapBar}
                guide={guide}
                guideTrack={tracks[trackIndex]?.name ?? `Track ${trackIndex + 1}`}
                onGuide={(v) => {
                  void useMediaStore.getState().pause()
                  setGuide(v)
                }}
                onTap={() => void tapSync()}
                onRemovePoint={(i) =>
                  sync && saveSync({ ...sync, points: sync.points.filter((_, j) => j !== i) })
                }
                onClear={() => sync && saveSync({ ...sync, points: [] })}
                onNudge={(d) =>
                  sync &&
                  saveSync({
                    ...sync,
                    points: sync.points.map((pt) => ({
                      ...pt,
                      audio: Math.max(0, pt.audio + d),
                    })),
                  })
                }
              />
            }
            toneTab={
              <ToneLink
                tone={liveItem.tone ?? null}
                sections={toneSections}
                onChange={(tone) => void useMediaStore.getState().updateItem(item.id, { tone })}
              />
            }
          />
        )}
      </div>

      {/* ── Narrow-viewport bottom edit dock (Keypad / Fretboard / Piano + Tools) ── */}
      {editing && !reading && score && isNarrow && (
        <TabToolbox
          layout="dock"
          score={score}
          cursor={cursor}
          apply={apply}
          group={toolGroup}
          onGroup={setToolGroup}
          collapsed={dockCollapsed}
          onCollapsedChange={setDockCollapsed}
          entryContent={inputPanelNode}
          selectionSize={selection.length}
          hasClip={hasClip}
          onCopy={copySelection}
          onPaste={pasteClipboard}
          onLoopSelection={loopSelection}
          targets={targets}
          onShiftSelection={(n) => setAnchor((an) => (an ? { ...an, bar: an.bar + n } : an))}
          barNote={barNotes[cursor.bar] ?? ''}
          onBarNote={(text) => setBarNote(cursor.bar, text)}
          onCursor={setCursor}
          onVoice={(v) => setCursor((c) => edit.clampCursor(score, { ...c, voice: v, beat: 0 }))}
          keepRhythm={keepRhythm}
          onKeepRhythm={setKeepRhythm}
        />
      )}

      {/* ── Desktop or non-edit Fretboard / Piano input ── */}
      {fretOpen && !reading && !(isNarrow && editing) && inputPanelNode}

      {/* ── Transport & Mode Footer ── */}
      <footer
        ref={footerRef}
        className={tabStyles.footer}
        role="toolbar"
        aria-label="Transport and practice controls"
        {...footerRoving}
      >
        <TransportButtons compact />

        {isPhone ? (
          <HardwareButton
            size="small"
            focusableWhenDisabled
            iconOnly
            label={loopOn ? 'Loop on (L)' : 'Loop off (L)'}
            icon={<I.LoopIcon size={15} />}
            active={loopOn}
            tone="on"
            onClick={() => ms.toggleLoop()}
          />
        ) : (
          <ButtonGroup label="Loop" focusableWhenDisabled>
            <HardwareButton
              size="small"
              focusableWhenDisabled
              label="Loop"
              ariaLabel={loopOn ? 'Loop on (L)' : 'Loop off (L)'}
              icon={<I.LoopIcon size={15} />}
              active={loopOn}
              tone="on"
              onClick={() => ms.toggleLoop()}
            />
            <HardwareButton
              size="small"
              focusableWhenDisabled
              label="1 bar"
              ariaLabel={`Loop bar ${cursor.bar + 1}`}
              onClick={() => loopBars(cursor.bar, cursor.bar)}
            />
            <HardwareButton
              size="small"
              focusableWhenDisabled
              label="4 bars"
              ariaLabel="Loop 4 bars from cursor"
              onClick={() => loopBars(cursor.bar, cursor.bar + 3)}
            />
            {selection.length > 1 && (
              <HardwareButton
                size="small"
                focusableWhenDisabled
                label="Sel"
                ariaLabel="Loop selection"
                onClick={loopSelection}
              />
            )}
          </ButtonGroup>
        )}

        {!isPhone && (
          <>
            <Stepper
              label="Speed"
              value={`${Math.round(practice.speed * 100)}%`}
              decrementIcon={<I.MinusIcon size={14} />}
              incrementIcon={<I.PlusIcon size={14} />}
              decrementLabel="Slower (−5%)"
              incrementLabel="Faster (+5%)"
              resetLabel={`Speed ${Math.round(practice.speed * 100)}%, reset to 100%`}
              resetTitle="Speed — click to reset to 100%"
              focusableWhenDisabled
              onDecrement={() => ms.setSpeed(practice.speed - 0.05)}
              onIncrement={() => ms.setSpeed(practice.speed + 0.05)}
              onReset={() => ms.setSpeed(1)}
            />

            {(mode === 'play' || reading) && (
              <Stepper
                label="Transpose"
                value={`${practice.semitones > 0 ? '+' : ''}${practice.semitones} st`}
                decrementIcon={<I.FlatIcon size={14} />}
                incrementIcon={<I.SharpIcon size={14} />}
                decrementLabel="Transpose down a semitone"
                incrementLabel="Transpose up a semitone"
                resetLabel={`Transpose ${practice.semitones} semitones, reset`}
                resetTitle="Transpose — click to reset"
                focusableWhenDisabled
                onDecrement={() => ms.setSemitones(practice.semitones - 1)}
                onIncrement={() => ms.setSemitones(practice.semitones + 1)}
                onReset={() => ms.setSemitones(0)}
              />
            )}
          </>
        )}

        {(mode === 'play' || reading) && (
          <ButtonGroup label="Practice modes" focusableWhenDisabled>
            <HardwareButton
              size="small"
              focusableWhenDisabled
              label="Listen"
              ariaLabel={
                listenOn
                  ? 'Listen mode on (click to stop)'
                  : 'Listen mode: score your playing against the tab'
              }
              hideLabelBelow="sm"
              icon={<I.EarIcon size={15} />}
              active={listenOn}
              tone="on"
              onClick={() => {
                if (!listenOn) setWaitOn(false)
                setListenOn((v) => !v)
              }}
            />
            <HardwareButton
              size="small"
              focusableWhenDisabled
              label="Wait"
              ariaLabel={
                waitOn
                  ? 'Wait mode on (click to stop)'
                  : 'Wait mode: wait for each note on your guitar'
              }
              hideLabelBelow="sm"
              icon={<I.WaitIcon size={15} />}
              active={waitOn}
              tone="on"
              onClick={() => {
                if (!waitOn) {
                  void useMediaStore.getState().pause()
                  setListenOn(false)
                }
                setWaitOn((v) => !v)
              }}
            />
            {!isPhone && (
              <HardwareButton
                size="small"
                focusableWhenDisabled
                label="Count"
                ariaLabel={
                  countInBars
                    ? `Count-in: ${countInBars} bar${countInBars > 1 ? 's' : ''}`
                    : 'Count-in off (click for 1 bar)'
                }
                hideLabelBelow="md"
                badge={countInBars || undefined}
                icon={<I.CountInIcon size={15} />}
                active={countInBars > 0}
                tone="on"
                onClick={() =>
                  useMediaStore
                    .getState()
                    .setCountIn({ countInBars: countInBars >= 2 ? 0 : countInBars + 1 })
                }
              />
            )}
            {!reading && !isPhone && (
              <HardwareButton
                size="small"
                focusableWhenDisabled
                label="Report"
                ariaLabel="Open practice report"
                icon={<I.PracticeIcon size={14} />}
                onClick={() => {
                  setInspectorTab('practice')
                  if (isNarrow) setNarrowInspectorOpen(true)
                  else setSidebarOpen(true)
                }}
              />
            )}
          </ButtonGroup>
        )}

        {mode === 'edit' && !reading && !isPhone && (
          <ButtonGroup label="Edit quick toggles" focusableWhenDisabled>
            <HardwareButton
              size="small"
              focusableWhenDisabled
              label="Keep rhythm"
              active={keepRhythm}
              tone="on"
              title="Split/merge rests to keep bar length when changing durations or pasting"
              onClick={() => setKeepRhythm((v) => !v)}
            />
            {[0, 1].map((v) => (
              <HardwareButton
                key={v}
                size="small"
                focusableWhenDisabled
                label={`V${v + 1}`}
                ariaLabel={`Voice ${v + 1}`}
                icon={<I.VoiceIcon size={14} />}
                active={cursor.voice === v}
                onClick={() => {
                  const staff = score?.tracks[cursor.track]?.staves[cursor.staff]
                  const voices = staff?.bars[cursor.bar]?.voices.length ?? 1
                  if (score && v >= voices) apply((sc, s) => ops.ensureVoice(sc, cursor, v, s))
                  if (score) setCursor((c) => edit.clampCursor(score, { ...c, voice: v, beat: 0 }))
                }}
              />
            ))}
          </ButtonGroup>
        )}

        <HardwareButton
          size="small"
          focusableWhenDisabled
          iconOnly={isPhone}
          label={isPhone ? (metronome ? 'Metronome on' : 'Metronome off') : 'Click'}
          ariaLabel={metronome ? 'Metronome on' : 'Metronome off'}
          icon={<I.MetronomeIcon size={15} />}
          active={metronome}
          tone="on"
          onClick={toggleMetronome}
        />

        {renderProgress !== null && (
          <span className={tabStyles.footerNote}>
            Rendering {Math.round(renderProgress * 100)}%
          </span>
        )}

        {reading && (
          <>
            <span className={tabStyles.footerSpacer} />
            <HardwareButton
              size="small"
              focusableWhenDisabled
              label="Exit focus"
              ariaLabel="Exit practice view (Esc)"
              icon={<I.ReadingIcon size={15} />}
              active
              variant="accent"
              onClick={() => setReading(false)}
            />
            <WorkspacePopover
              label="Practice controls"
              triggerText={isPhone ? `${Math.round(practice.speed * 100)}%` : 'Practice'}
              icon={<I.TempoIcon size={15} />}
              badge={!isPhone && trainerEnabled ? 'ON' : undefined}
              active={practiceOpen || trainerEnabled}
              tone={trainerEnabled ? 'on' : 'selected'}
              placement="top-end"
              sheetOnMobile
              width="wide"
              open={practiceOpen}
              onOpenChange={setPracticeOpen}
              title="Speed presets, trainer, count-in, A-B loop, transpose & volume"
            >
              <PracticeControls />
            </WorkspacePopover>
          </>
        )}
      </footer>

      {helpOpen && <Shortcuts active={viewActive} onClose={() => setHelpOpen(false)} />}

      {videoOpen && score && (
        <VideoExportDialog
          tracks={tracks}
          shown={[...new Set([...shown, trackIndex])].sort((a, b) => a - b)}
          profile={profile}
          dark={sheetDark}
          hasRecording={!!sync?.points.length}
          barCount={score.masterBars.length}
          hasLoop={practice.loopStart !== null && practice.loopEnd !== null}
          span={(() => {
            const [a, b] = ops.barSpan(cursor, targets())
            return [a + 1, b + 1] as [number, number]
          })()}
          onExport={exportVideo}
          onClose={() => setVideoOpen(false)}
        />
      )}
      {printOpen && score && (
        <PrintOptions
          tracks={tracks}
          shown={[...new Set([...shown, trackIndex])]}
          profile={profile}
          onPrint={printWith}
          onClose={() => setPrintOpen(false)}
        />
      )}
      {texOpen && (
        <Dialog
          open
          onClose={() => setTexOpen(false)}
          title="AlphaTex"
          width="min(720px, 94vw)"
          mobilePresentation="fullscreen"
          headerContent={
            <HardwareButton size="small" variant="accent" label="Apply" onClick={applyTex} />
          }
        >
          <span className={styles.dim}>Edit the score as text, then apply.</span>
          {texError && <div className={`${styles.errorNotice} ${tabStyles.pre}`}>{texError}</div>}
          <textarea
            className={tabStyles.tex}
            value={texText}
            onChange={(e) => setTexText(e.target.value)}
            spellCheck={false}
          />
        </Dialog>
      )}
    </div>
  )
}

const SHORTCUTS: [string, string][] = [
  ['Space', 'Play / pause'],
  ['0–9', 'Enter a fret (two quick digits for 10+)'],
  ['← →', 'Previous / next beat (adds beats/bars at the end)'],
  ['↑ ↓', 'Higher / lower string'],
  ['Ctrl/Cmd + ← →', 'Previous / next bar'],
  ['+  −', 'Longer / shorter note'],
  ['.', 'Dotted'],
  ['R', 'Rest'],
  ['Del', 'Delete note (Shift+Del: beat)'],
  ['I', 'Insert beat'],
  ['P  L  H  S  V  B  X  T', 'Palm mute · let ring · hammer · slide · vibrato · bend · dead · tie'],
  ['Shift + ← →', 'Extend selection'],
  ['Ctrl/Cmd + C X V A', 'Copy · cut · paste · select all'],
  ['Alt + ↑ ↓', 'Transpose selection'],
  ['Alt + Shift + ↑ ↓', 'Move selection across strings'],
  ['Ctrl/Cmd + Z / Shift+Z', 'Undo / redo'],
  ['Esc', 'Clear selection, then leave edit mode'],
  ['?', 'This help'],
]

function Shortcuts({ active = true, onClose }: { active?: boolean; onClose: () => void }) {
  return (
    <Dialog
      open={active}
      onClose={onClose}
      title="Keyboard shortcuts"
      width="min(560px, 92vw)"
      mobilePresentation="sheet"
    >
      <dl className={tabStyles.helpList}>
        {SHORTCUTS.map(([k, v]) => (
          <div key={k}>
            <dt>
              <kbd>{k}</kbd>
            </dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </Dialog>
  )
}
