/**
 * Implicit scratchpad Studio session store (Epic #701) with autosave persistence,
 * undo/redo history, multi-rig tracks, clip editing, MIDI editing, and
 * .openaxe-studio bundle import/export.
 */
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type {
  StudioAudioClip,
  StudioMidiCcEvent,
  StudioMidiNote,
  StudioMidiTarget,
  StudioProjectBundle,
  StudioRecordMode,
  StudioSnapDivision,
  StudioTrack,
  StudioTrackKind,
} from './types'

const TRACK_COLORS = ['#e07a38', '#3ba776', '#4a90d9', '#b86bd6', '#d6a43b', '#d9534f']
const MAX_HISTORY = 50

let idSeq = 1
function nextId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${idSeq++}`
}

export function snapBeat(beat: number, division: StudioSnapDivision): number {
  const safe = Math.max(0, Number.isFinite(beat) ? beat : 0)
  switch (division) {
    case '1/1':
      return Math.round(safe / 4) * 4
    case '1/2':
      return Math.round(safe / 2) * 2
    case '1/4':
      return Math.round(safe)
    case '1/8':
      return Math.round(safe * 2) / 2
    case '1/16':
      return Math.round(safe * 4) / 4
    case 'off':
    default:
      return Math.round(safe * 100) / 100
  }
}

function makeDefaultTracks(): StudioTrack[] {
  return [
    {
      id: 'trk-guitar-1',
      name: 'Guitar Rig 1',
      kind: 'rig',
      color: TRACK_COLORS[0]!,
      volume: 1,
      pan: 0,
      mute: false,
      solo: false,
      armed: true,
      frozen: false,
      inputPort: 0,
      outputPort: 0,
      clips: [],
      midiNotes: [],
      midiCc: [],
      midiTarget: 'soundfont',
      drumMode: false,
    },
  ]
}

interface Snapshot {
  tracks: StudioTrack[]
  projectName: string
}

export interface StudioState {
  projectName: string
  tracks: StudioTrack[]
  selectedTrackId: string | null
  selectedClipId: string | null
  /** Track currently opened in RIG view for non-destructive round-trip editing. */
  editingRigTrackId: string | null

  // Transport (ephemeral except loop settings)
  playing: boolean
  recording: boolean
  positionBeats: number
  loopEnabled: boolean
  loopStartBeat: number
  loopEndBeat: number
  recordMode: StudioRecordMode
  snapDivision: StudioSnapDivision
  pixelsPerBeat: number

  // Undo/redo stacks (ephemeral)
  past: Snapshot[]
  future: Snapshot[]
}

export interface StudioActions {
  setProjectName: (name: string) => void
  setPlaying: (playing: boolean) => void
  setRecording: (recording: boolean) => void
  setPositionBeats: (beat: number) => void
  stop: () => void
  setLoop: (startBeat: number, endBeat: number, enabled: boolean) => void
  setRecordMode: (mode: StudioRecordMode) => void
  setSnapDivision: (div: StudioSnapDivision) => void
  setPixelsPerBeat: (px: number) => void
  selectTrack: (trackId: string | null) => void
  selectClip: (clipId: string | null) => void
  setEditingRigTrackId: (trackId: string | null) => void

  addTrack: (kind: StudioTrackKind, name?: string) => string
  removeTrack: (trackId: string) => void
  updateTrack: (trackId: string, patch: Partial<Omit<StudioTrack, 'id'>>) => void
  toggleFreezeTrack: (trackId: string) => void
  setTrackRigSnapshot: (trackId: string, json: string) => void

  addAudioClip: (trackId: string, clip: Omit<StudioAudioClip, 'id'>) => string
  moveClip: (trackId: string, clipId: string, startBeat: number) => void
  trimClip: (trackId: string, clipId: string, lengthBeats: number) => void
  splitClipAtBeat: (trackId: string, clipId: string, beat: number) => void
  duplicateClip: (trackId: string, clipId: string) => void
  updateClip: (trackId: string, clipId: string, patch: Partial<Omit<StudioAudioClip, 'id'>>) => void
  deleteClip: (trackId: string, clipId: string) => void
  selectClipTake: (trackId: string, clipId: string, takeId: string) => void

  addMidiNote: (trackId: string, note: Omit<StudioMidiNote, 'id'>) => string
  updateMidiNote: (
    trackId: string,
    noteId: string,
    patch: Partial<Omit<StudioMidiNote, 'id'>>,
  ) => void
  deleteMidiNote: (trackId: string, noteId: string) => void
  quantizeTrackMidi: (trackId: string, gridBeats: number, strength?: number, swing?: number) => void
  addMidiCc: (trackId: string, ev: Omit<StudioMidiCcEvent, 'id'>) => void

  importAudioFromPlayer: (name: string, durationBeats: number, assetKey?: string) => string
  importMidiFromTabs: (name: string, notes: Omit<StudioMidiNote, 'id'>[]) => string

  undo: () => void
  redo: () => void
  canUndo: () => boolean
  canRedo: () => boolean

  exportBundle: (bpm: number, num: number, den: number) => StudioProjectBundle
  importBundle: (bundle: StudioProjectBundle) => void
  resetProject: () => void
}

type StudioStore = StudioState & StudioActions

function pushHistory(state: StudioState): { past: Snapshot[]; future: Snapshot[] } {
  const snap: Snapshot = {
    projectName: state.projectName,
    tracks: structuredClone(state.tracks),
  }
  const past = [...state.past.slice(-(MAX_HISTORY - 1)), snap]
  return { past, future: [] }
}

export const useStudioStore = create<StudioStore>()(
  persist(
    (set, get) => ({
      projectName: 'Untitled Scratchpad',
      tracks: makeDefaultTracks(),
      selectedTrackId: 'trk-guitar-1',
      selectedClipId: null,
      editingRigTrackId: null,

      playing: false,
      recording: false,
      positionBeats: 0,
      loopEnabled: false,
      loopStartBeat: 0,
      loopEndBeat: 16,
      recordMode: 'di',
      snapDivision: '1/4',
      pixelsPerBeat: 48,

      past: [],
      future: [],

      setProjectName: (projectName) => set({ projectName }),
      setPlaying: (playing) => set((s) => ({ playing, recording: playing ? s.recording : false })),
      setRecording: (recording) => set({ recording, ...(recording ? { playing: true } : {}) }),
      setPositionBeats: (positionBeats) =>
        set({ positionBeats: Math.max(0, Number.isFinite(positionBeats) ? positionBeats : 0) }),
      stop: () => set({ playing: false, recording: false, positionBeats: 0 }),
      setLoop: (startBeat, endBeat, enabled) =>
        set({
          loopStartBeat: Math.max(0, startBeat),
          loopEndBeat: Math.max(Math.max(0, startBeat) + 1, endBeat),
          loopEnabled: enabled,
        }),
      setRecordMode: (recordMode) => set({ recordMode }),
      setSnapDivision: (snapDivision) => set({ snapDivision }),
      setPixelsPerBeat: (pixelsPerBeat) =>
        set({ pixelsPerBeat: Math.min(160, Math.max(16, pixelsPerBeat)) }),
      selectTrack: (selectedTrackId) => set({ selectedTrackId }),
      selectClip: (selectedClipId) => set({ selectedClipId }),
      setEditingRigTrackId: (editingRigTrackId) => set({ editingRigTrackId }),

      addTrack: (kind, name) => {
        const id = nextId('trk')
        set((s) => {
          const hist = pushHistory(s)
          const idx = s.tracks.length
          const defaultName =
            kind === 'rig'
              ? `Guitar Rig ${idx + 1}`
              : kind === 'midi'
                ? `MIDI ${idx + 1}`
                : `Audio ${idx + 1}`
          const track: StudioTrack = {
            id,
            name: name || defaultName,
            kind,
            color: TRACK_COLORS[idx % TRACK_COLORS.length]!,
            volume: 1,
            pan: 0,
            mute: false,
            solo: false,
            armed: false,
            frozen: false,
            inputPort: 0,
            outputPort: 0,
            clips: [],
            midiNotes: [],
            midiCc: [],
            midiTarget: 'soundfont' as StudioMidiTarget,
            drumMode: false,
          }
          return { ...hist, tracks: [...s.tracks, track], selectedTrackId: id }
        })
        return id
      },

      removeTrack: (trackId) =>
        set((s) => {
          const hist = pushHistory(s)
          const tracks = s.tracks.filter((t) => t.id !== trackId)
          return {
            ...hist,
            tracks,
            selectedTrackId:
              s.selectedTrackId === trackId ? (tracks[0]?.id ?? null) : s.selectedTrackId,
            editingRigTrackId: s.editingRigTrackId === trackId ? null : s.editingRigTrackId,
          }
        }),

      updateTrack: (trackId, patch) =>
        set((s) => ({
          tracks: s.tracks.map((t) => (t.id === trackId ? { ...t, ...patch } : t)),
        })),

      toggleFreezeTrack: (trackId) =>
        set((s) => {
          const hist = pushHistory(s)
          return {
            ...hist,
            tracks: s.tracks.map((t) => (t.id === trackId ? { ...t, frozen: !t.frozen } : t)),
          }
        }),

      setTrackRigSnapshot: (trackId, json) =>
        set((s) => ({
          tracks: s.tracks.map((t) => (t.id === trackId ? { ...t, rigSnapshotJson: json } : t)),
        })),

      addAudioClip: (trackId, clip) => {
        const id = nextId('clip')
        set((s) => {
          const hist = pushHistory(s)
          const created: StudioAudioClip = { ...clip, id }
          return {
            ...hist,
            selectedClipId: id,
            tracks: s.tracks.map((t) =>
              t.id === trackId ? { ...t, clips: [...t.clips, created] } : t,
            ),
          }
        })
        return id
      },

      moveClip: (trackId, clipId, startBeat) =>
        set((s) => {
          const hist = pushHistory(s)
          const snapped = snapBeat(startBeat, s.snapDivision)
          return {
            ...hist,
            tracks: s.tracks.map((t) =>
              t.id === trackId
                ? {
                    ...t,
                    clips: t.clips.map((c) =>
                      c.id === clipId ? { ...c, startBeat: Math.max(0, snapped) } : c,
                    ),
                  }
                : t,
            ),
          }
        }),

      trimClip: (trackId, clipId, lengthBeats) =>
        set((s) => {
          const hist = pushHistory(s)
          const nextLen = Math.max(0.25, snapBeat(lengthBeats, s.snapDivision))
          return {
            ...hist,
            tracks: s.tracks.map((t) =>
              t.id === trackId
                ? {
                    ...t,
                    clips: t.clips.map((c) =>
                      c.id === clipId ? { ...c, lengthBeats: nextLen } : c,
                    ),
                  }
                : t,
            ),
          }
        }),

      splitClipAtBeat: (trackId, clipId, beat) =>
        set((s) => {
          const track = s.tracks.find((t) => t.id === trackId)
          const clip = track?.clips.find((c) => c.id === clipId)
          if (!clip) return s
          const splitPoint = snapBeat(beat, s.snapDivision)
          if (splitPoint <= clip.startBeat || splitPoint >= clip.startBeat + clip.lengthBeats) {
            return s
          }
          const hist = pushHistory(s)
          const leftLen = splitPoint - clip.startBeat
          const rightLen = clip.lengthBeats - leftLen
          const splitRatio = leftLen / clip.lengthBeats
          const peakSplit = Math.max(1, Math.round(clip.peaks.length * splitRatio))
          const leftClip: StudioAudioClip = {
            ...clip,
            lengthBeats: leftLen,
            fadeOutBeats: Math.min(clip.fadeOutBeats, leftLen * 0.5),
            peaks: clip.peaks.slice(0, peakSplit),
          }
          const rightClip: StudioAudioClip = {
            ...clip,
            id: nextId('clip'),
            name: `${clip.name} (2)`,
            startBeat: splitPoint,
            offsetBeat: clip.offsetBeat + leftLen,
            lengthBeats: rightLen,
            fadeInBeats: Math.min(clip.fadeInBeats, rightLen * 0.5),
            peaks: clip.peaks.slice(peakSplit),
          }
          return {
            ...hist,
            selectedClipId: rightClip.id,
            tracks: s.tracks.map((t) =>
              t.id === trackId
                ? {
                    ...t,
                    clips: t.clips.flatMap((c) => (c.id === clipId ? [leftClip, rightClip] : [c])),
                  }
                : t,
            ),
          }
        }),

      duplicateClip: (trackId, clipId) =>
        set((s) => {
          const track = s.tracks.find((t) => t.id === trackId)
          const clip = track?.clips.find((c) => c.id === clipId)
          if (!clip) return s
          const hist = pushHistory(s)
          const copy: StudioAudioClip = {
            ...structuredClone(clip),
            id: nextId('clip'),
            startBeat: clip.startBeat + clip.lengthBeats,
          }
          return {
            ...hist,
            selectedClipId: copy.id,
            tracks: s.tracks.map((t) =>
              t.id === trackId ? { ...t, clips: [...t.clips, copy] } : t,
            ),
          }
        }),

      updateClip: (trackId, clipId, patch) =>
        set((s) => {
          const hist = pushHistory(s)
          return {
            ...hist,
            tracks: s.tracks.map((t) =>
              t.id === trackId
                ? {
                    ...t,
                    clips: t.clips.map((c) => (c.id === clipId ? { ...c, ...patch } : c)),
                  }
                : t,
            ),
          }
        }),

      deleteClip: (trackId, clipId) =>
        set((s) => {
          const hist = pushHistory(s)
          return {
            ...hist,
            selectedClipId: s.selectedClipId === clipId ? null : s.selectedClipId,
            tracks: s.tracks.map((t) =>
              t.id === trackId ? { ...t, clips: t.clips.filter((c) => c.id !== clipId) } : t,
            ),
          }
        }),

      selectClipTake: (trackId, clipId, takeId) =>
        set((s) => ({
          tracks: s.tracks.map((t) =>
            t.id === trackId
              ? {
                  ...t,
                  clips: t.clips.map((c) => {
                    if (c.id !== clipId) return c
                    const take = c.takes?.find((tk) => tk.id === takeId)
                    if (!take) return c
                    return {
                      ...c,
                      activeTakeId: take.id,
                      ...(take.assetKey ? { assetKey: take.assetKey } : {}),
                      peaks: take.peaks,
                    }
                  }),
                }
              : t,
          ),
        })),

      addMidiNote: (trackId, note) => {
        const id = nextId('note')
        set((s) => {
          const hist = pushHistory(s)
          const created: StudioMidiNote = {
            ...note,
            id,
            startBeat: Math.max(0, note.startBeat),
            durationBeats: Math.max(0.125, note.durationBeats),
            pitch: Math.max(0, Math.min(127, Math.round(note.pitch))),
            velocity: Math.max(1, Math.min(127, Math.round(note.velocity))),
          }
          return {
            ...hist,
            tracks: s.tracks.map((t) =>
              t.id === trackId ? { ...t, midiNotes: [...t.midiNotes, created] } : t,
            ),
          }
        })
        return id
      },

      updateMidiNote: (trackId, noteId, patch) =>
        set((s) => {
          const hist = pushHistory(s)
          return {
            ...hist,
            tracks: s.tracks.map((t) =>
              t.id === trackId
                ? {
                    ...t,
                    midiNotes: t.midiNotes.map((n) => (n.id === noteId ? { ...n, ...patch } : n)),
                  }
                : t,
            ),
          }
        }),

      deleteMidiNote: (trackId, noteId) =>
        set((s) => {
          const hist = pushHistory(s)
          return {
            ...hist,
            tracks: s.tracks.map((t) =>
              t.id === trackId
                ? { ...t, midiNotes: t.midiNotes.filter((n) => n.id !== noteId) }
                : t,
            ),
          }
        }),

      quantizeTrackMidi: (trackId, gridBeats, strength = 1, swing = 0) =>
        set((s) => {
          const grid = Math.max(0.125, gridBeats)
          const str = Math.max(0, Math.min(1, strength))
          const sw = Math.max(0, Math.min(0.5, swing))
          const hist = pushHistory(s)
          return {
            ...hist,
            tracks: s.tracks.map((t) => {
              if (t.id !== trackId) return t
              return {
                ...t,
                midiNotes: t.midiNotes.map((n) => {
                  const slot = Math.round(n.startBeat / grid)
                  let target = slot * grid
                  if (slot % 2 === 1 && sw > 0) target += grid * sw
                  const quantized = n.startBeat + (target - n.startBeat) * str
                  return { ...n, startBeat: Math.max(0, Math.round(quantized * 1000) / 1000) }
                }),
              }
            }),
          }
        }),

      addMidiCc: (trackId, ev) =>
        set((s) => {
          const hist = pushHistory(s)
          const created: StudioMidiCcEvent = { ...ev, id: nextId('cc') }
          return {
            ...hist,
            tracks: s.tracks.map((t) =>
              t.id === trackId ? { ...t, midiCc: [...t.midiCc, created] } : t,
            ),
          }
        }),

      importAudioFromPlayer: (name, durationBeats, assetKey) => {
        const trackId = get().addTrack('audio', name)
        const peaks = Array.from(
          { length: 32 },
          (_, i) => Math.round((0.35 + 0.55 * Math.abs(Math.sin(i * 0.7))) * 100) / 100,
        )
        get().addAudioClip(trackId, {
          name,
          ...(assetKey ? { assetKey } : {}),
          startBeat: 0,
          offsetBeat: 0,
          lengthBeats: Math.max(4, Math.round(durationBeats * 4) / 4),
          gain: 1,
          fadeInBeats: 0,
          fadeOutBeats: 0,
          muted: false,
          peaks,
        })
        return trackId
      },

      importMidiFromTabs: (name, notes) => {
        const trackId = get().addTrack('midi', name)
        for (const n of notes) {
          get().addMidiNote(trackId, n)
        }
        return trackId
      },

      undo: () =>
        set((s) => {
          if (s.past.length === 0) return s
          const prev = s.past[s.past.length - 1]!
          const current: Snapshot = {
            projectName: s.projectName,
            tracks: structuredClone(s.tracks),
          }
          return {
            projectName: prev.projectName,
            tracks: prev.tracks,
            past: s.past.slice(0, -1),
            future: [current, ...s.future.slice(0, MAX_HISTORY - 1)],
          }
        }),

      redo: () =>
        set((s) => {
          if (s.future.length === 0) return s
          const next = s.future[0]!
          const current: Snapshot = {
            projectName: s.projectName,
            tracks: structuredClone(s.tracks),
          }
          return {
            projectName: next.projectName,
            tracks: next.tracks,
            past: [...s.past.slice(-(MAX_HISTORY - 1)), current],
            future: s.future.slice(1),
          }
        }),

      canUndo: () => get().past.length > 0,
      canRedo: () => get().future.length > 0,

      exportBundle: (bpm, num, den) => {
        const s = get()
        return {
          format: 'openaxe-studio',
          version: 1,
          exportedAt: new Date().toISOString(),
          name: s.projectName,
          bpm,
          timeSignatureNumerator: num,
          timeSignatureDenominator: den,
          loopEnabled: s.loopEnabled,
          loopStartBeat: s.loopStartBeat,
          loopEndBeat: s.loopEndBeat,
          tracks: structuredClone(s.tracks),
        }
      },

      importBundle: (bundle) =>
        set((s) => {
          if (bundle?.format !== 'openaxe-studio' || !Array.isArray(bundle.tracks)) return s
          const hist = pushHistory(s)
          return {
            ...hist,
            projectName: bundle.name || 'Imported Project',
            tracks: structuredClone(bundle.tracks),
            selectedTrackId: bundle.tracks[0]?.id ?? null,
            selectedClipId: null,
            loopEnabled: Boolean(bundle.loopEnabled),
            loopStartBeat: bundle.loopStartBeat ?? 0,
            loopEndBeat: bundle.loopEndBeat ?? 16,
          }
        }),

      resetProject: () =>
        set((s) => {
          const hist = pushHistory(s)
          const tracks = makeDefaultTracks()
          return {
            ...hist,
            projectName: 'Untitled Scratchpad',
            tracks,
            selectedTrackId: tracks[0]!.id,
            selectedClipId: null,
            editingRigTrackId: null,
            playing: false,
            recording: false,
            positionBeats: 0,
          }
        }),
    }),
    {
      name: 'openaxe:studio-project',
      partialize: (s) => ({
        projectName: s.projectName,
        tracks: s.tracks,
        loopEnabled: s.loopEnabled,
        loopStartBeat: s.loopStartBeat,
        loopEndBeat: s.loopEndBeat,
        recordMode: s.recordMode,
        snapDivision: s.snapDivision,
        pixelsPerBeat: s.pixelsPerBeat,
      }),
    },
  ),
)
