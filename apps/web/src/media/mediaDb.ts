/**
 * Media-center library persistence (issue #205). Metadata rows live in the
 * `media` kv store; the original file bytes live in the asset store under
 * `media:<id>` - both have an IndexedDB backend on the web and an on-disk one
 * in the desktop shell (storage/kv.ts, engine/assetCache.ts).
 */
import { deleteCachedAsset, getCachedAsset, putCachedAsset } from '../engine/assetCache'
import { STORE_MEDIA } from '../storage/db'
import { kvDelete, kvGetAll, kvPut } from '../storage/kv'
import type { RecordingSync } from './tabs/sync'
import type { MediaEmbed } from './embeds'

export type MediaKind = 'audio' | 'score'

export interface PracticeSettings {
  /** Playback rate, pitch preserved (0.25..2). */
  speed: number
  /** Transposition in semitones (-12..12). */
  semitones: number
  /** Linear volume (0..2). */
  volume: number
  /** A-B loop in seconds; null when unset. */
  loopStart: number | null
  loopEnd: number | null
  loopEnabled: boolean
  /** Count-in bars before playback (0 = off). */
  countInBars: number
  /** Tempo and meter for an audio track's count-in (tabs use the score's). */
  bpm: number
  beatsPerBar: number
}

export interface MediaMarker {
  id: string
  label: string
  time: number
}

export interface ScoreSection {
  /** 0-based masterBar index. */
  bar: number
  /** Display label, e.g. "A Intro" or "Chorus". */
  label: string
  /** First-playthrough start time (seconds on the score's own timeline). */
  time: number
}

export interface MediaItem {
  id: string
  kind: MediaKind
  name: string
  artist: string
  fileName: string
  mime: string
  size: number
  addedAt: number
  /** Seconds; audio only (scores derive it from the rendered audio). */
  duration: number
  /** Waveform overview (min/max pairs), audio only. */
  peaks: number[]
  practice: PracticeSettings
  markers: MediaMarker[]
  /** Tabs only: a recording of the song paired with the score, and its sync points. */
  sync?: RecordingSync | null
  /** Tabs only: cached section markers (bar, label, first-playthrough seconds) for waveform display. */
  sections?: ScoreSection[]
  /** Where playback was left (seconds; score time for tabs). */
  resume?: number
  /** Tabs only: how the workspace was left (zoom, tracks, panels...). */
  view?: TabViewState | null
  /** Scored practice runs, oldest first (capped). */
  runs?: PracticeRun[]
  /** The rig tone linked to this song: a scene, and a slot per section. */
  tone?: SongTone | null
  /** Personal practice notes on bars (bar index -> text); not part of the tab file. */
  barNotes?: Record<number, string>
  /** Library organisation (issue #459). */
  favorite?: boolean
  status?: LearnStatus | null
  /** Free tags: genre, difficulty, a folder name... (lower-cased, trimmed). */
  tags?: string[]
  /** What the file says about the song, for search: tempo (BPM) and key. */
  info?: { tempo?: number; key?: string } | null
  /** SHA-256 of the file's bytes (hex), to spot duplicates on import. */
  hash?: string
  /** External YouTube or Spotify iframe embed metadata (no local audio blob). */
  embed?: MediaEmbed | null
}

export type LearnStatus = 'wishlist' | 'learning' | 'learned'

/**
 * Song -> rig tone link. `scene` is a scene index (0-63); `sections` maps a
 * section key - "start", a tab's section bar ("bar:12") or a backing track's
 * marker id - to a slot (0-7) of that scene.
 */
export interface SongTone {
  /** From before presets held scenes; kept, but only read by the move (presets/move/). */
  scene: number | null
  sections: Record<string, number>
  /** Switch slots automatically at sections during playback. */
  follow: boolean
  /** The preset and scene of each section, by the same keys (issue #712). */
  rig?: Record<string, RigTone>
}

/** One of a preset's eight scenes. The preset is a presetStore id, so moving it in the list is safe. */
export interface RigTone {
  presetId: string
  /** 0-7 */
  scene: number
}

export interface TabViewState {
  zoom: number
  profile: 'tab' | 'both' | 'score'
  horizontal: boolean
  trackIndex: number
  shown: number[]
  sidebarOpen: boolean
  source: 'synth' | 'recording'
  /** Guide-track level over the paired recording (0 = off). */
  guide?: number
  /** Fretboard / piano input panel open. */
  fretboard?: boolean
  /** Rhythm (stems) on the tab staff: alphaTab's automatic choice, always, or never. */
  tabRhythm?: 'auto' | 'on' | 'off'
  /** Render the sheet light-on-dark. */
  sheetDark?: boolean
  /** Horizontal layout: keep the playing beat in the middle of the screen. */
  centerCursor?: boolean
  /** Chord chart view, its transposition (semitones) and text size (px). */
  chart?: boolean
  chartTranspose?: number
  chartSize?: number
}

/** One scored practice run (a wait-mode run, or a listened pass/play-through). */
export interface PracticeRun {
  /** Epoch ms when it finished. */
  at: number
  mode: 'wait' | 'listen'
  speed: number
  notes: number
  hits: number
  /** Per bar: [bar index, hits, misses]. */
  bars: [number, number, number][]
  seconds: number
}

/** Runs kept per song. */
export const MAX_RUNS = 200

export const DEFAULT_PRACTICE: PracticeSettings = {
  speed: 1,
  semitones: 0,
  volume: 1,
  loopStart: null,
  loopEnd: null,
  loopEnabled: false,
  countInBars: 0,
  bpm: 120,
  beatsPerBar: 4,
}

const ASSET_PREFIX = 'media:'

export function isMediaAssetId(id: string): boolean {
  return id.startsWith(ASSET_PREFIX)
}

export function mediaAssetId(id: string): string {
  return ASSET_PREFIX + id
}

function normalizeEmbed(raw: unknown): MediaEmbed | null {
  if (!raw || typeof raw !== 'object') return null
  const e = raw as Record<string, unknown>
  if (
    (e.provider === 'youtube' || e.provider === 'spotify') &&
    typeof e.url === 'string' &&
    typeof e.embedUrl === 'string' &&
    typeof e.externalId === 'string'
  ) {
    return {
      provider: e.provider,
      url: e.url,
      embedUrl: e.embedUrl,
      externalId: e.externalId,
    }
  }
  return null
}

function normalize(row: Partial<MediaItem> & { id: string }): MediaItem {
  const sections = Array.isArray(row.sections)
    ? row.sections.filter(
        (s): s is ScoreSection =>
          !!s &&
          typeof s === 'object' &&
          typeof s.bar === 'number' &&
          typeof s.label === 'string' &&
          typeof s.time === 'number' &&
          Number.isFinite(s.time),
      )
    : []
  return {
    id: row.id,
    kind: row.kind === 'score' ? 'score' : 'audio',
    name: row.name ?? 'Untitled',
    artist: row.artist ?? '',
    fileName: row.fileName ?? '',
    mime: row.mime ?? '',
    size: row.size ?? 0,
    addedAt: row.addedAt ?? 0,
    duration: row.duration ?? 0,
    peaks: Array.isArray(row.peaks) ? row.peaks : [],
    practice: { ...DEFAULT_PRACTICE, ...(row.practice ?? {}) },
    markers: Array.isArray(row.markers) ? row.markers : [],
    sync: row.sync && typeof row.sync.audioId === 'string' ? row.sync : null,
    ...(sections.length ? { sections } : {}),
    resume: typeof row.resume === 'number' && row.resume > 0 ? row.resume : 0,
    view: row.view ?? null,
    runs: Array.isArray(row.runs) ? row.runs : [],
    tone: row.tone && typeof row.tone === 'object' ? row.tone : null,
    barNotes: row.barNotes && typeof row.barNotes === 'object' ? row.barNotes : {},
    favorite: row.favorite === true,
    status:
      row.status === 'wishlist' || row.status === 'learning' || row.status === 'learned'
        ? row.status
        : null,
    tags: Array.isArray(row.tags) ? row.tags.filter((t) => typeof t === 'string') : [],
    info: row.info && typeof row.info === 'object' ? row.info : null,
    ...(typeof row.hash === 'string' ? { hash: row.hash } : {}),
    ...(normalizeEmbed(row.embed) ? { embed: normalizeEmbed(row.embed) } : {}),
  }
}

export async function listMedia(): Promise<MediaItem[]> {
  const rows = await kvGetAll<Partial<MediaItem> & { id: string }>(STORE_MEDIA)
  return rows
    .filter((r) => r && typeof r.id === 'string')
    .map(normalize)
    .sort((a, b) => b.addedAt - a.addedAt)
}

export async function saveMedia(item: MediaItem): Promise<void> {
  await kvPut(STORE_MEDIA, item)
}

export async function saveMediaFile(id: string, blob: Blob): Promise<void> {
  await putCachedAsset(mediaAssetId(id), blob)
}

export async function loadMediaFile(id: string): Promise<Blob | null> {
  return getCachedAsset(mediaAssetId(id))
}

export async function deleteMedia(id: string): Promise<void> {
  await deleteCachedAsset(mediaAssetId(id))
  await kvDelete(STORE_MEDIA, id)
}

export function newMediaId(): string {
  const rand =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  return rand
}

/** "Artist - Title.mp3" -> { artist, name }; otherwise the bare file name. */
export function titleFromFileName(fileName: string): { name: string; artist: string } {
  const base = fileName
    .replace(/\.[^.]+$/, '')
    .replace(/_/g, ' ')
    .trim()
  const dash = base.split(/\s+[-–]\s+/)
  if (dash.length >= 2) return { artist: dash[0]!.trim(), name: dash.slice(1).join(' - ').trim() }
  return { name: base || fileName, artist: '' }
}

export const SCORE_EXTENSIONS = [
  '.gp',
  '.gp3',
  '.gp4',
  '.gp5',
  '.gpx',
  '.musicxml',
  '.xml',
  '.mxl',
  '.atex',
  '.tex',
  '.cap',
  '.mid',
  '.midi',
]

export function isScoreFile(fileName: string): boolean {
  const lower = fileName.toLowerCase()
  return SCORE_EXTENSIONS.some((ext) => lower.endsWith(ext))
}
