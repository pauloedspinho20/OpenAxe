/**
 * Media center state (issue #205): the library, the loaded track and the
 * practice controls, all driving the core backing-track player through a
 * BackingTransport. One player serves both backing tracks (audio files) and
 * tabs (the score is rendered to audio first - see tabs/scoreAudio.ts), so
 * speed/transpose/loop behave identically for both.
 */
import { create } from 'zustand'

import { findDuplicate, hashFile } from './library'
import { defaultEmbedTitle, fetchEmbedMetadata, parseEmbedUrl } from './embeds'
import { buildPack, packItem, parsePack, type PackItem, PACK_EXTENSION } from './practicePack'
import { deleteSetList, listSetLists, liveEntries, saveSetList, type SetList } from './setlists'
import {
  computeDetailPeaks,
  computePeaks,
  decodeAudio,
  MAX_AUDIO_BYTES,
  type DetailPeaks,
} from './decode'
import {
  DEFAULT_PRACTICE,
  deleteMedia,
  isScoreFile,
  listMedia,
  loadMediaFile,
  newMediaId,
  saveMedia,
  saveMediaFile,
  titleFromFileName,
  type MediaItem,
  type PracticeSettings,
} from './mediaDb'
import type { CoreSynthSong } from './tabs/scoreMidi'
import { seedFactoryBackingTracks } from './factoryMedia'
import { seedFactorySets } from './factorySets'
import { seedFactoryTheoryExercises } from './theory/factoryExercises'
import type { PlayerBus, BackingTransport, DecodedTrack, PlayerStatus } from './transport'

export type LoadState = 'idle' | 'loading' | 'ready' | 'error'

/** The slice of AnalyserNode (or the desktop's NativeAnalyser) wait mode reads. */
export interface AnalyserLike {
  fftSize: number
  context: { sampleRate: number }
  getFloatTimeDomainData(buffer: Float32Array<ArrayBuffer>): void
}

/** What is in the core player right now. */
export interface LoadedSource {
  itemId: string
  /** Bumped by score edits so a stale render is never mistaken for current. */
  revision: number
}

/** Options for loading already-decoded audio (used for seamless live mix hot-swaps). */
export interface LoadDecodedOptions {
  seekTo?: number | undefined
  resumePlaying?: boolean | undefined
}

export interface SynthInitialState {
  metronomeEnabled?: boolean | undefined
  metronomeVolume?: number | undefined
  reverbMix?: number | undefined
  chorusMix?: number | undefined
  trackMutes?: boolean[] | undefined
  trackSolos?: boolean[] | undefined
  trackVolumes?: number[] | undefined
  trackPans?: number[] | undefined
  trackPrograms?: number[] | undefined
}

export interface LoadSynthOptions extends LoadDecodedOptions {
  initialState?: SynthInitialState | undefined
}

interface MediaState {
  items: MediaItem[]
  /** Set lists, newest first, and the one playing (with the song it's on). */
  setLists: SetList[]
  activeSet: { id: string; index: number } | null
  libraryLoaded: boolean
  transport: BackingTransport | null
  /** Which core engine is active for the currently loaded item. */
  playbackBackend: 'player' | 'synth'
  /** Preferred decode rate (the engine's), so the core can skip rate conversion. */
  engineRate: number

  activeId: string | null
  loaded: LoadedSource | null
  loadState: LoadState
  loadProgress: number
  error: string | null
  /** A non-error message for the library (e.g. duplicates skipped on import). */
  notice: string | null

  position: number
  duration: number
  playing: boolean
  /** True while an embedded YouTube/Spotify player reports active playback. */
  embedPlaying: boolean
  /** True while THEORY audition is playing a scale, chord, or ear prompt. */
  theoryPlaying: boolean
  meter: number
  /** High-resolution min/max peaks of the loaded audio track, for the zoomed waveform. */
  detail: DetailPeaks | null
  practice: PracticeSettings
  /** Speed trainer: raise the speed by `step` every `every` loop passes, up to `target`. */
  trainer: SpeedTrainer
  loopCount: number
  /** Accuracy of the last scored pass (Listen mode), for display. */
  lastPass: number | null
  /** The speed that pass was played at (the trainer may have raised it since). */
  lastPassSpeed: number
  cleanStreak: number
  /** Increments on every scored pass (lets views react to each one). */
  passCount: number
  /** A count-in is sounding. */
  counting: boolean
  /** Tempo/meter at the play position, set by the tab workspace (overrides the item's). */
  tempoHint: { bpm: number; beatsPerBar: number; beatUnit?: number } | null
  /** The guitar input (the tuner's analyser), for wait mode. */
  inputAnalyser: AnalyserLike | null
  /**
   * Set by the tab workspace: makes sure the open score's current revision
   * is rendered and loaded before play. Resolves false to abort playing.
   */
  prepare: ((opts?: { forPlay?: boolean }) => Promise<boolean>) | null
}

export interface SpeedTrainer {
  enabled: boolean
  /** Only count passes scored at >= 90% (needs Listen mode). */
  clean: boolean
  step: number
  every: number
  target: number
}

interface MediaActions {
  loadLibrary(): Promise<void>
  saveSet(set: SetList): Promise<void>
  /** One file with the song, its paired recording and its practice set-up. */
  exportPack(id: string, toneNames?: string[]): Promise<Blob>
  /** Add a practice pack's songs to the library; returns the main item. */
  importPack(file: Blob): Promise<MediaItem | null>
  removeSet(id: string): Promise<void>
  /** Open song `index` of a set with the set's speed and transpose. */
  playSet(id: string, index?: number): Promise<void>
  /** Next (+1) or previous (-1) song in the playing set. */
  stepSet(delta: 1 | -1): Promise<void>
  stopSet(): void
  importFiles(files: FileList | File[]): Promise<MediaItem[]>
  addEmbed(input: {
    url: string
    name?: string | undefined
    artist?: string | undefined
  }): Promise<MediaItem>
  removeItem(id: string): Promise<void>
  updateItem(
    id: string,
    patch: Partial<
      Pick<
        MediaItem,
        | 'name'
        | 'artist'
        | 'markers'
        | 'sync'
        | 'sections'
        | 'resume'
        | 'view'
        | 'runs'
        | 'tone'
        | 'barNotes'
        | 'favorite'
        | 'status'
        | 'tags'
        | 'info'
      >
    >,
  ): Promise<void>
  setTransport(transport: BackingTransport | null, engineRate?: number): void

  /** Select a library item; audio items load into the player immediately. */
  open(id: string): Promise<void>
  /** Load already-decoded audio (a rendered score) as `itemId`'s audio. */
  loadDecoded(
    itemId: string,
    track: DecodedTrack,
    revision: number,
    opts?: LoadDecodedOptions,
  ): Promise<void>
  /** Load extracted MIDI + SoundFont2 into OpenAxeMidiSynth as `itemId`'s score playback. */
  loadSynthSong(
    itemId: string,
    song: CoreSynthSong,
    revision: number,
    soundFont: { id: string; bytes: Uint8Array },
    opts?: LoadSynthOptions,
  ): Promise<void>
  close(): Promise<void>

  /** `countIn: false` skips the practice count-in for this start only (wait mode). */
  play(opts?: { countIn?: boolean }): Promise<void>
  pause(): Promise<void>
  toggle(): Promise<void>
  setEmbedPlaying(playing: boolean): void
  setTheoryPlaying(playing: boolean): void
  seek(seconds: number): Promise<void>
  skip(deltaSeconds: number): Promise<void>
  setSpeed(speed: number): void
  setSemitones(semitones: number): void
  setVolume(volume: number): void
  setLoopPoint(which: 'start' | 'end', seconds: number | null): void
  setLoop(start: number | null, end: number | null, enabled?: boolean): void
  toggleLoop(): void
  setTrainer(patch: Partial<SpeedTrainer>): void
  /** Listen mode reports each scored loop pass; the clean-pass trainer acts on it. */
  reportPass(accuracy: number, speed?: number): void
  setCountIn(patch: Partial<Pick<PracticeSettings, 'countInBars' | 'bpm' | 'beatsPerBar'>>): void
  /** Called by the poller with the core's report. */
  applyStatus(status: PlayerStatus): void
}

export type MediaStore = MediaState & MediaActions

const SPEED_MIN = 0.25
const SPEED_MAX = 2
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

let persistTimer: ReturnType<typeof setTimeout> | null = null
let pollTimer: ReturnType<typeof setInterval> | null = null
let loadToken = 0
/** The user pressed Pause while a hot-swap was still loading: don't resume afterwards. */
let pauseIntent = false

export const useMediaStore = create<MediaStore>()((set, get) => {
  /** Frames <-> seconds use the loaded track's own rate. */
  let trackRate = 48_000

  const report = (err: unknown) => {
    const message = err instanceof Error ? err.message : String(err)
    set({ error: message })
  }

  /** Save where the active backing track is (tabs save their own score time). */
  const rememberPosition = () => {
    const { activeId, items, position, loaded } = get()
    const item = items.find((i) => i.id === activeId)
    if (!item || item.kind !== 'audio' || item.embed || loaded?.itemId !== item.id) return
    const resume = Math.round(position * 10) / 10
    if (resume === (item.resume ?? 0)) return
    const next = { ...item, resume }
    set({ items: get().items.map((i) => (i.id === item.id ? next : i)) })
    void saveMedia(next).catch(() => {})
  }

  const persistPractice = () => {
    const { activeId } = get()
    if (!activeId) return
    if (persistTimer) clearTimeout(persistTimer)
    persistTimer = setTimeout(() => {
      persistTimer = null
      // Read fresh state: newer item updates (markers, favourites, ...) must not be
      // overwritten by a snapshot taken when the timer was armed.
      const { activeId: nowActive, practice, items } = get()
      if (nowActive !== activeId) return
      const item = items.find((i) => i.id === activeId)
      if (!item) return
      const next = { ...item, practice }
      set({ items: get().items.map((i) => (i.id === activeId ? next : i)) })
      void saveMedia(next).catch(() => {})
    }, 400)
  }

  const pushLoop = () => {
    const { transport, practice, loadState, playbackBackend } = get()
    if (!transport || loadState !== 'ready') return
    const { loopStart, loopEnd, loopEnabled } = practice
    const on = loopEnabled && loopStart !== null && loopEnd !== null && loopEnd > loopStart
    if (playbackBackend === 'synth') {
      if (transport.synth) {
        void transport.synth.setLoop(loopStart ?? 0, loopEnd ?? 0, on).catch(report)
      }
      return
    }
    void transport
      .setLoop((loopStart ?? 0) * trackRate, (loopEnd ?? 0) * trackRate, on)
      .catch(report)
  }

  // 20 Hz while playing (smooth playhead), ~4 Hz while paused (catch end of
  // track / external changes without chattering over the bridge).
  let pollSkip = 0
  const startPolling = () => {
    if (pollTimer) return
    pollTimer = setInterval(() => {
      const { transport, loadState, playing, playbackBackend } = get()
      if (!transport || loadState !== 'ready') return
      if (!playing && ++pollSkip % 5 !== 0) return
      const req = playbackBackend === 'synth' ? transport.synth?.status() : transport.status()
      req?.then((s) => get().applyStatus(s)).catch(() => {})
    }, 50)
  }

  const stopPolling = () => {
    if (pollTimer) clearInterval(pollTimer)
    pollTimer = null
  }

  const loadIntoPlayer = async (
    itemId: string,
    track: DecodedTrack,
    revision: number,
    bus: PlayerBus,
    opts?: LoadDecodedOptions,
  ) => {
    const transport = get().transport
    if (!transport) throw new Error('Power on the audio engine to play tracks')
    const token = ++loadToken
    pauseIntent = false
    const isHotSwap = !!opts?.resumePlaying
    const stale = () =>
      token !== loadToken || (get().activeId !== null && get().activeId !== itemId)
    if (get().playbackBackend === 'synth' && transport.synth) {
      await transport.synth.pause().catch(() => {})
    }
    set({
      loadState: 'loading',
      loadProgress: 0,
      error: null,
      ...(isHotSwap ? {} : { playing: false }),
    })
    const status = await transport.load(
      track,
      (p) => {
        if (token === loadToken) set({ loadProgress: p })
      },
      bus,
    )
    if (stale()) return
    trackRate = track.sampleRate
    const duration = track.frames / track.sampleRate
    const targetSec = opts?.seekTo !== undefined ? clamp(opts.seekTo, 0, duration) : 0
    // Apply speed, pitch, volume, and loop before seeking/playing so frame 0 renders with them.
    const { practice } = get()
    await transport.setSpeed(practice.speed)
    await transport.setSemitones(practice.semitones)
    await transport.setVolume(practice.volume)
    const { loopStart, loopEnd, loopEnabled } = practice
    const loopOn = loopEnabled && loopStart !== null && loopEnd !== null && loopEnd > loopStart
    await transport.setLoop((loopStart ?? 0) * trackRate, (loopEnd ?? 0) * trackRate, loopOn)
    if (stale()) return
    let finalStatus = status
    if (targetSec > 0) finalStatus = await transport.seek(targetSec * trackRate)
    if (stale()) return
    if (opts?.resumePlaying && !pauseIntent) {
      await transport.setCountIn(0, 0.5, 4)
      finalStatus = await transport.play()
      if (stale()) return
    }
    set({
      playbackBackend: 'player',
      loaded: { itemId, revision },
      loadState: 'ready',
      loadProgress: 1,
      duration,
      position: targetSec,
      ...(pauseIntent ? { playing: false } : {}),
    })
    get().applyStatus(finalStatus)
    startPolling()
  }

  return {
    items: [],
    setLists: [],
    activeSet: null,
    libraryLoaded: false,
    transport: null,
    playbackBackend: 'player',
    engineRate: 48_000,
    activeId: null,
    loaded: null,
    detail: null,
    loadState: 'idle',
    loadProgress: 0,
    error: null,
    notice: null,
    position: 0,
    duration: 0,
    playing: false,
    embedPlaying: false,
    theoryPlaying: false,
    meter: 0,
    practice: { ...DEFAULT_PRACTICE },
    trainer: { enabled: false, clean: false, step: 0.05, every: 2, target: 1 },
    lastPass: null,
    lastPassSpeed: 1,
    cleanStreak: 0,
    passCount: 0,
    loopCount: 0,
    prepare: null,
    counting: false,
    tempoHint: null,
    inputAnalyser: null,

    setCountIn(patch) {
      const p = get().practice
      set({
        practice: {
          ...p,
          ...patch,
          countInBars: Math.min(4, Math.max(0, Math.round(patch.countInBars ?? p.countInBars))),
          bpm: Math.min(400, Math.max(20, Math.round(patch.bpm ?? p.bpm))),
          beatsPerBar: Math.min(16, Math.max(1, Math.round(patch.beatsPerBar ?? p.beatsPerBar))),
        },
      })
      persistPractice()
    },

    reportPass(accuracy, speed) {
      const { trainer, practice } = get()
      set({
        lastPass: accuracy,
        lastPassSpeed: speed ?? practice.speed,
        passCount: get().passCount + 1,
      })
      if (!trainer.enabled || !trainer.clean) return
      if (accuracy < 0.9) {
        set({ cleanStreak: 0 })
        return
      }
      const cleanStreak = get().cleanStreak + 1
      set({ cleanStreak })
      if (cleanStreak % Math.max(1, trainer.every) === 0 && practice.speed < trainer.target) {
        get().setSpeed(Math.min(trainer.target, practice.speed + trainer.step))
      }
    },

    setTrainer(patch) {
      set({ trainer: { ...get().trainer, ...patch }, loopCount: 0 })
    },

    async exportPack(id, toneNames) {
      const item = get().items.find((i) => i.id === id)
      if (!item) throw new Error('That song is not in the library')
      if (item.embed) {
        throw new Error('External YouTube and Spotify links cannot be exported as practice packs.')
      }
      const main = await loadMediaFile(id)
      if (!main) throw new Error('The file for this song is missing')
      const files: { key: 'main' | 'recording'; item: PackItem; blob: Blob }[] = [
        { key: 'main', item: packItem(item), blob: main },
      ]
      const recId = item.sync?.audioId
      const rec = recId ? get().items.find((i) => i.id === recId) : null
      const recBlob = rec ? await loadMediaFile(rec.id) : null
      if (rec && recBlob) files.push({ key: 'recording', item: packItem(rec), blob: recBlob })
      return buildPack(files, toneNames?.length ? { toneNames } : {})
    },

    async importPack(file) {
      const { manifest, files } = await parsePack(file)
      const mainFile = files.find((f) => f.file.key === 'main')!
      const recFile = files.find((f) => f.file.key === 'recording')
      const create = async (
        p: PackItem,
        blob: Blob,
      ): Promise<{ item: MediaItem; isNew: boolean }> => {
        const hash = await hashFile(blob)
        const dupId = findDuplicate(get().items, { hash, size: blob.size, name: p.fileName })
        const dup = dupId ? get().items.find((i) => i.id === dupId) : null
        if (dup) return { item: dup, isNew: false }
        // Construct MediaItem from an explicit allowlist of PackItem fields
        // (never spread untrusted manifest properties such as `embed`).
        const kind = p.kind === 'score' ? 'score' : 'audio'
        const item: MediaItem = {
          id: newMediaId(),
          kind,
          name: typeof p.name === 'string' ? p.name : 'Imported Track',
          artist: typeof p.artist === 'string' ? p.artist : '',
          fileName: typeof p.fileName === 'string' ? p.fileName : 'track',
          mime: typeof p.mime === 'string' ? p.mime : 'application/octet-stream',
          size: blob.size,
          addedAt: Date.now(),
          duration: typeof p.duration === 'number' && Number.isFinite(p.duration) ? p.duration : 0,
          peaks: Array.isArray(p.peaks) ? p.peaks : [],
          practice: { ...DEFAULT_PRACTICE, ...(p.practice ?? {}) },
          markers: Array.isArray(p.markers) ? p.markers : [],
          ...(p.sync && typeof p.sync === 'object' ? { sync: p.sync } : {}),
          ...(Array.isArray(p.sections) ? { sections: p.sections } : {}),
          ...(p.view && typeof p.view === 'object' ? { view: p.view } : {}),
          ...(p.barNotes && typeof p.barNotes === 'object' ? { barNotes: p.barNotes } : {}),
          ...(Array.isArray(p.tags) ? { tags: p.tags } : {}),
          ...(hash ? { hash } : {}),
        }
        await saveMediaFile(item.id, blob)
        await saveMedia(item)
        set({ items: [item, ...get().items] })
        return { item, isNew: true }
      }
      const rec = recFile ? await create(recFile.file.item, recFile.blob) : null
      const mainPack: PackItem = { ...mainFile.file.item }
      // Point the sync at this library's copy of the recording.
      if (mainPack.sync) {
        if (rec) mainPack.sync = { ...mainPack.sync, audioId: rec.item.id }
        else delete mainPack.sync
      }
      const main = await create(mainPack, mainFile.blob)
      const parts = [
        main.isNew
          ? `Imported "${main.item.name}"`
          : `"${main.item.name}" was already in the library`,
        rec ? (rec.isNew ? 'with its recording' : 'using the recording you already had') : '',
        manifest.toneNames?.length
          ? `It was set up with the presets: ${manifest.toneNames.join(', ')} - link your own scene under Tone.`
          : '',
      ].filter(Boolean)
      set({ notice: `${parts.slice(0, 2).join(' ')}.${parts[2] ? ` ${parts[2]}` : ''}` })
      return main.item
    },

    async saveSet(list) {
      await saveSetList(list)
      const others = get().setLists.filter((x) => x.id !== list.id)
      set({ setLists: [list, ...others].sort((a, b) => b.createdAt - a.createdAt) })
    },

    async removeSet(id) {
      await deleteSetList(id)
      set({
        setLists: get().setLists.filter((x) => x.id !== id),
        activeSet: get().activeSet?.id === id ? null : get().activeSet,
      })
    },

    async playSet(id, index = 0) {
      const list = get().setLists.find((x) => x.id === id)
      if (!list) return
      const entries = liveEntries(list, new Set(get().items.map((i) => i.id)))
      const entry = entries[index]
      if (!entry) return
      set({ activeSet: { id, index } })
      await get().pause()
      await get().open(entry.itemId)
      get().setSpeed(entry.speed)
      get().setSemitones(entry.semitones)
    },

    async stepSet(delta) {
      const a = get().activeSet
      if (!a) return
      const list = get().setLists.find((x) => x.id === a.id)
      if (!list) return
      const n = liveEntries(list, new Set(get().items.map((i) => i.id))).length
      const next = a.index + delta
      if (next < 0 || next >= n) return
      await get().playSet(a.id, next)
    },

    stopSet() {
      set({ activeSet: null })
    },

    async loadLibrary() {
      try {
        let [stored, storedSets] = await Promise.all([
          listMedia(),
          listSetLists().catch((err) => {
            report(err)
            return [] as SetList[]
          }),
        ])
        const [seededTheory, seededBacking] = await Promise.all([
          seedFactoryTheoryExercises(stored),
          seedFactoryBackingTracks(stored),
        ])
        if (seededTheory.length > 0 || seededBacking.length > 0) {
          stored = [...seededTheory, ...seededBacking, ...stored]
        }
        const seededSets = await seedFactorySets(storedSets, stored)
        if (seededSets.length > 0) {
          storedSets = [...seededSets, ...storedSets].sort((a, b) => b.createdAt - a.createdAt)
        }
        // Keep anything imported while the read was in flight (a blank song made
        // for an empty TABS view, or a second overlapping load) instead of dropping it.
        const ids = new Set(stored.map((i) => i.id))
        set({
          items: [...get().items.filter((i) => !ids.has(i.id)), ...stored],
          setLists: storedSets,
          libraryLoaded: true,
        })
      } catch (err) {
        set({ libraryLoaded: true })
        report(err)
      }
    },

    async importFiles(files) {
      const added: MediaItem[] = []
      const skipped: string[] = []
      // Packs add their own items to the library; only remembered here to return.
      const fromPacks: MediaItem[] = []
      for (const file of Array.from(files)) {
        try {
          if (file.name.toLowerCase().endsWith(PACK_EXTENSION)) {
            const main = await get().importPack(file)
            if (main) fromPacks.push(main)
            continue
          }
          if (file.size > MAX_AUDIO_BYTES) throw new Error(`${file.name} is larger than 200 MB`)
          // Skip files already in the library (or earlier in this batch).
          const hash = await hashFile(file)
          if (
            findDuplicate([...get().items, ...added], { hash, size: file.size, name: file.name })
          ) {
            skipped.push(file.name)
            continue
          }
          const score = isScoreFile(file.name)
          const { name, artist } = titleFromFileName(file.name)
          const item: MediaItem = {
            id: newMediaId(),
            kind: score ? 'score' : 'audio',
            name,
            artist,
            fileName: file.name,
            mime: file.type,
            size: file.size,
            addedAt: Date.now(),
            duration: 0,
            peaks: [],
            practice: { ...DEFAULT_PRACTICE },
            markers: [],
            ...(hash ? { hash } : {}),
          }
          if (!score) {
            // Decode once up front: validates the file and gives the waveform.
            const track = await decodeAudio(await file.arrayBuffer(), get().engineRate)
            item.duration = track.frames / track.sampleRate
            item.peaks = computePeaks(track)
          }
          await saveMediaFile(item.id, file)
          await saveMedia(item)
          added.push(item)
        } catch (err) {
          report(
            new Error(
              `Could not import ${file.name}: ${err instanceof Error ? err.message : String(err)}`,
            ),
          )
        }
      }
      if (added.length) set({ items: [...added, ...get().items] })
      if (skipped.length)
        set({
          notice: `${skipped.length} file${skipped.length === 1 ? ' was' : 's were'} already in the library and skipped${skipped.length <= 3 ? `: ${skipped.join(', ')}` : ''}.`,
        })
      else if (!fromPacks.length) set({ notice: null })
      return [...added, ...fromPacks]
    },

    async addEmbed(input) {
      const embed = parseEmbedUrl(input.url)
      if (!embed) throw new Error('Enter a valid YouTube or Spotify URL.')

      const existing = get().items.find(
        (i) => i.embed?.provider === embed.provider && i.embed.externalId === embed.externalId,
      )
      if (existing) {
        set({ notice: `"${existing.name}" is already in the library.` })
        return existing
      }

      const customName = input.name?.trim() ?? ''
      const customArtist = input.artist?.trim() ?? ''
      const meta = !customName ? await fetchEmbedMetadata(embed).catch(() => null) : null
      const name = customName || meta?.name || defaultEmbedTitle(embed)
      const artist = customArtist || meta?.artist || ''

      const item: MediaItem = {
        id: newMediaId(),
        kind: 'audio',
        name,
        artist,
        fileName: embed.url,
        mime: '',
        size: 0,
        addedAt: Date.now(),
        duration: 0,
        peaks: [],
        practice: { ...DEFAULT_PRACTICE },
        markers: [],
        embed,
      }
      await saveMedia(item)
      set({ items: [item, ...get().items], notice: null, error: null })
      return item
    },

    async removeItem(id) {
      const wasActive = get().activeId === id
      // Out of the library before it closes: the media views reopen something as
      // soon as nothing is open, and must not pick the item being deleted.
      set({ items: get().items.filter((i) => i.id !== id) })
      if (wasActive) await get().close()
      await deleteMedia(id)
    },

    async updateItem(id, patch) {
      const item = get().items.find((i) => i.id === id)
      if (!item) return
      const next = { ...item, ...patch }
      set({ items: get().items.map((i) => (i.id === id ? next : i)) })
      await saveMedia(next)
    },

    setTransport(transport, engineRate) {
      const prev = get().transport
      if (prev === transport) {
        if (engineRate) set({ engineRate })
        return
      }
      // A new transport is a new (empty) core player: whatever was loaded is gone.
      loadToken++
      set({
        transport,
        playbackBackend: 'player',
        ...(engineRate ? { engineRate } : {}),
        loaded: null,
        loadState: 'idle',
        playing: false,
        meter: 0,
      })
      if (!transport) stopPolling()
    },

    async open(id) {
      const item = get().items.find((i) => i.id === id)
      if (!item) return
      if (get().activeId !== id) rememberPosition()
      if (persistTimer) clearTimeout(persistTimer)
      persistTimer = null
      loadToken++
      set({ activeId: id, practice: { ...item.practice }, error: null, embedPlaying: false })
      if (item.kind !== 'audio') {
        set({ detail: null })
        // Scores load once rendered (tabs/useScorePlayback).
        if (get().loaded?.itemId !== id) {
          set({ position: 0, duration: 0, playing: false, loadState: 'idle' })
          if (get().transport && get().loaded) {
            const t = get().transport!
            void (get().playbackBackend === 'synth' ? t.synth?.pause() : t.pause())
          }
        }
        return
      }
      if (item.embed) {
        stopPolling()
        if (get().transport && get().loaded) {
          const t = get().transport!
          void (get().playbackBackend === 'synth' ? t.synth?.pause() : t.pause())
        }
        set({
          detail: null,
          loaded: null,
          loadState: 'idle',
          position: 0,
          duration: 0,
          playing: false,
          error: null,
        })
        return
      }
      if (get().loaded?.itemId === id && get().loadState === 'ready') return
      try {
        const blob = await loadMediaFile(id)
        if (!blob) throw new Error('The file for this track is missing')
        set({ loadState: 'loading', loadProgress: 0, duration: item.duration })
        const track = await decodeAudio(await blob.arrayBuffer(), get().engineRate)
        set({ detail: computeDetailPeaks(track) })
        if (get().activeId !== id) return
        await loadIntoPlayer(id, track, 0, 'player')
        // Pick up where this track was left.
        const resume = get().items.find((i) => i.id === id)?.resume ?? 0
        if (resume > 0 && resume < track.frames / track.sampleRate - 1) await get().seek(resume)
      } catch (err) {
        set({ loadState: 'error' })
        report(err)
      }
    },

    async loadDecoded(itemId, track, revision, opts) {
      try {
        // Only TABS decodes its own audio: a rendered score or a synced recording.
        await loadIntoPlayer(itemId, track, revision, 'tabs', opts)
      } catch (err) {
        set({ loadState: 'error', playing: false })
        report(err)
      }
    },

    async loadSynthSong(itemId, song, revision, soundFont, opts) {
      const transport = get().transport
      const synth = transport?.synth
      if (!transport || !synth) {
        report(new Error('Power on the audio engine to play tabs'))
        set({ loadState: 'error', playing: false })
        return
      }
      const token = ++loadToken
      pauseIntent = false
      const isHotSwap = !!opts?.resumePlaying
      const stale = () =>
        token !== loadToken || (get().activeId !== null && get().activeId !== itemId)
      if (get().playbackBackend === 'player' && get().loaded) {
        await transport.pause().catch(() => {})
      }
      set({
        loadState: 'loading',
        loadProgress: 0,
        error: null,
        ...(isHotSwap ? {} : { playing: false }),
      })
      try {
        await synth.loadSoundFont(soundFont.id, soundFont.bytes, (p) => {
          if (token === loadToken) set({ loadProgress: p * 0.7 })
        })
        if (stale()) return
        const status = await synth.loadSong(song)
        if (stale()) return
        trackRate = 48_000
        const init = opts?.initialState
        if (init) {
          const ops: Promise<unknown>[] = []
          init.trackMutes?.forEach((muted, i) => ops.push(synth.setTrackMute(i, muted)))
          init.trackSolos?.forEach((solo, i) => ops.push(synth.setTrackSolo(i, solo)))
          init.trackVolumes?.forEach((vol, i) => ops.push(synth.setTrackVolume(i, vol)))
          init.trackPans?.forEach((pan, i) => ops.push(synth.setTrackPan(i, pan)))
          init.trackPrograms?.forEach((prog, i) => ops.push(synth.setTrackProgram(i, prog)))
          if (init.metronomeEnabled !== undefined || init.metronomeVolume !== undefined) {
            ops.push(
              synth.setMetronome(init.metronomeEnabled ?? false, init.metronomeVolume ?? 0.7),
            )
          }
          if (init.reverbMix !== undefined) ops.push(synth.setReverbMix(init.reverbMix))
          if (init.chorusMix !== undefined) ops.push(synth.setChorusMix(init.chorusMix))
          await Promise.all(ops)
          if (stale()) return
        }
        const { practice } = get()
        await synth.setSpeed(practice.speed)
        await synth.setSemitones(practice.semitones)
        await synth.setVolume(practice.volume)
        const { loopStart, loopEnd, loopEnabled } = practice
        const loopOn = loopEnabled && loopStart !== null && loopEnd !== null && loopEnd > loopStart
        await synth.setLoop(loopStart ?? 0, loopEnd ?? 0, loopOn)
        if (stale()) return
        const duration = song.durationSeconds
        const targetSec = opts?.seekTo !== undefined ? clamp(opts.seekTo, 0, duration) : 0
        let finalStatus = status
        if (targetSec > 0) finalStatus = await synth.seek(targetSec)
        if (stale()) return
        if (opts?.resumePlaying && !pauseIntent) {
          await synth.setCountIn(0, 0.5, 4)
          finalStatus = await synth.play()
          if (stale()) return
        }
        set({
          playbackBackend: 'synth',
          loaded: { itemId, revision },
          loadState: 'ready',
          loadProgress: 1,
          duration,
          position: targetSec,
          ...(pauseIntent ? { playing: false } : {}),
        })
        get().applyStatus(finalStatus)
        startPolling()
      } catch (err) {
        if (!stale()) {
          set({ loadState: 'error', playing: false })
          report(err)
        }
      }
    },

    async close() {
      rememberPosition()
      const { transport } = get()
      stopPolling()
      if (persistTimer) clearTimeout(persistTimer)
      persistTimer = null
      loadToken++
      set({
        detail: null,
        activeId: null,
        loaded: null,
        playbackBackend: 'player',
        loadState: 'idle',
        playing: false,
        embedPlaying: false,
        position: 0,
        duration: 0,
      })
      if (transport) {
        await transport.unload().catch(() => {})
        await transport.synth?.unloadSong().catch(() => {})
      }
    },

    setEmbedPlaying(playing) {
      if (get().embedPlaying !== playing) set({ embedPlaying: playing })
    },

    setTheoryPlaying(playing) {
      if (get().theoryPlaying !== playing) set({ theoryPlaying: playing })
    },

    async play(opts) {
      const current = get().items.find((i) => i.id === get().activeId)
      if (current?.embed) return
      if (!get().transport) return report(new Error('Power on the audio engine to play tracks'))
      const prepare = get().prepare
      if (prepare && !(await prepare({ forPlay: true }))) return
      const { transport, loadState, activeId, loaded, playbackBackend } = get()
      if (!transport) return
      if (loadState !== 'ready') {
        // Lost on an engine restart: reload, then play.
        if (activeId && loaded === null) {
          const item = get().items.find((i) => i.id === activeId)
          if (item?.kind === 'audio') {
            await get().open(activeId)
            if (get().loadState !== 'ready') return
          } else return
        } else return
      }
      const { practice: storedPractice, tempoHint } = get()
      const practice =
        opts?.countIn === false ? { ...storedPractice, countInBars: 0 } : storedPractice
      if (playbackBackend === 'synth') {
        const synth = transport.synth
        if (!synth) return report(new Error('Native C++ synth unavailable in this build'))
        if (practice.countInBars > 0) {
          const bpm = tempoHint?.bpm ?? practice.bpm
          const beats = tempoHint?.beatsPerBar ?? practice.beatsPerBar
          const unit = 4 / (tempoHint?.beatUnit ?? 4)
          await synth.setCountIn(
            practice.countInBars * beats,
            (60 / (bpm * practice.speed)) * unit,
            beats,
          )
        } else {
          await synth.setCountIn(0, 0.5, 4)
        }
        get().applyStatus(await synth.play())
        return
      }
      if (practice.countInBars > 0) {
        const bpm = tempoHint?.bpm ?? practice.bpm
        const beats = tempoHint?.beatsPerBar ?? practice.beatsPerBar
        // Interval in output time: the count-in follows the practice speed.
        const unit = 4 / (tempoHint?.beatUnit ?? 4)
        await transport.setCountIn(
          practice.countInBars * beats,
          (60 / (bpm * practice.speed)) * unit,
          beats,
        )
      } else {
        await transport.setCountIn(0, 0.5, 4)
      }
      get().applyStatus(await transport.play())
    },

    async pause() {
      const current = get().items.find((i) => i.id === get().activeId)
      if (current?.embed) return
      const { transport, playbackBackend } = get()
      if (transport && get().loadState === 'loading' && get().playing) {
        // Hot-swap in flight: remember the intent so the load doesn't resume playback.
        pauseIntent = true
        set({ playing: false })
        return
      }
      if (!transport || get().loadState !== 'ready') return
      if (playbackBackend === 'synth' && transport.synth) {
        get().applyStatus(await transport.synth.pause())
      } else {
        get().applyStatus(await transport.pause())
      }
      rememberPosition()
    },

    async toggle() {
      if (get().playing) await get().pause()
      else await get().play()
    },

    async seek(seconds) {
      const current = get().items.find((i) => i.id === get().activeId)
      if (current?.embed) return
      const { transport, duration, playbackBackend } = get()
      const t = clamp(seconds, 0, duration || 0)
      set({ position: t })
      if (!transport || get().loadState !== 'ready') return
      if (playbackBackend === 'synth' && transport.synth) {
        get().applyStatus(await transport.synth.seek(t))
      } else {
        get().applyStatus(await transport.seek(t * trackRate))
      }
    },

    async skip(delta) {
      await get().seek(get().position + delta)
    },

    setSpeed(speed) {
      const value = clamp(Math.round(speed * 100) / 100, SPEED_MIN, SPEED_MAX)
      set({ practice: { ...get().practice, speed: value } })
      const { transport, loadState, playbackBackend } = get()
      if (transport && loadState === 'ready') {
        const req =
          playbackBackend === 'synth' ? transport.synth?.setSpeed(value) : transport.setSpeed(value)
        void req?.catch(report)
      }
      persistPractice()
    },

    setSemitones(semitones) {
      const value = clamp(Math.round(semitones), -12, 12)
      set({ practice: { ...get().practice, semitones: value } })
      const { transport, loadState, playbackBackend } = get()
      if (transport && loadState === 'ready') {
        const req =
          playbackBackend === 'synth'
            ? transport.synth?.setSemitones(value)
            : transport.setSemitones(value)
        void req?.catch(report)
      }
      persistPractice()
    },

    setVolume(volume) {
      const value = clamp(volume, 0, 2)
      set({ practice: { ...get().practice, volume: value } })
      const { transport, loadState, playbackBackend } = get()
      if (transport && loadState === 'ready') {
        const req =
          playbackBackend === 'synth'
            ? transport.synth?.setVolume(value)
            : transport.setVolume(value)
        void req?.catch(report)
      }
      persistPractice()
    },

    setLoopPoint(which, seconds) {
      const p = get().practice
      let loopStart = which === 'start' ? seconds : p.loopStart
      let loopEnd = which === 'end' ? seconds : p.loopEnd
      if (loopStart !== null && loopEnd !== null && loopEnd < loopStart) {
        ;[loopStart, loopEnd] = [loopEnd, loopStart]
      }
      const loopEnabled =
        loopStart !== null && loopEnd !== null && loopEnd - loopStart > 0.05 ? true : p.loopEnabled
      set({ practice: { ...p, loopStart, loopEnd, loopEnabled } })
      pushLoop()
      persistPractice()
    },

    setLoop(start, end, enabled) {
      const p = get().practice
      set({
        practice: {
          ...p,
          loopStart: start,
          loopEnd: end,
          loopEnabled: enabled ?? (start !== null && end !== null),
        },
      })
      pushLoop()
      persistPractice()
    },

    toggleLoop() {
      const p = get().practice
      set({ practice: { ...p, loopEnabled: !p.loopEnabled } })
      pushLoop()
      persistPractice()
    },

    applyStatus(status) {
      const rate = status.sampleRate || trackRate
      const next = status.position / rate
      const { practice, trainer, position: prev, playing } = get()
      // A loop pass shows up as the position jumping back to the loop start.
      if (
        playing &&
        status.playing &&
        practice.loopEnabled &&
        practice.loopStart !== null &&
        next < prev - 0.25 &&
        next <= practice.loopStart + 0.5
      ) {
        const loopCount = get().loopCount + 1
        set({ loopCount })
        if (
          trainer.enabled &&
          !trainer.clean &&
          loopCount % Math.max(1, trainer.every) === 0 &&
          practice.speed < trainer.target
        ) {
          get().setSpeed(Math.min(trainer.target, practice.speed + trainer.step))
        }
      }
      set({
        position: next,
        playing: status.playing,
        meter: status.meter,
        counting: !!status.counting,
        ...(status.length > 0 ? { duration: status.length / rate } : {}),
      })
    },
  }
})

/**
 * Calls `run` with the playback position now and each time it moves (20 times a second),
 * without rendering anything. Returns the function that stops it.
 */
export function onPosition(run: (position: number) => void): () => void {
  run(useMediaStore.getState().position)
  return useMediaStore.subscribe((state, prev) => {
    if (state.position !== prev.position) run(state.position)
  })
}

/** Practice presets for the speed trainer. */
export const SPEED_PRESETS = [0.5, 0.6, 0.7, 0.75, 0.8, 0.9, 1, 1.1, 1.25]
