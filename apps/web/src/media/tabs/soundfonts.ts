/**
 * SoundFont catalog, validation, download/import, and offline caching
 * (IndexedDB on web, shared app_storage on desktop via assetCache.ts).
 */
import { deleteCachedAsset, getCachedAsset, putCachedAsset } from '../../engine/assetCache'
import {
  useSettingsStore,
  type MidiEngineId,
  type StoredSoundFont,
} from '../../state/settingsStore'
import { loadSoundFont } from './bundledSoundFont'

export interface SoundFontPreset {
  id: string
  name: string
  fileName: string
  format: 'sf2' | 'sf3'
  approxSizeMb: number
  license: string
  description: string
  url: string
  compatibleEngines: readonly MidiEngineId[]
}

export const SOUNDFONT_PRESETS: readonly SoundFontPreset[] = [
  {
    id: 'generaluser-gs',
    name: 'GeneralUser GS',
    fileName: 'GeneralUser-GS.sf2',
    format: 'sf2',
    approxSizeMb: 31,
    license: 'GeneralUser GS License',
    description: 'Balanced GM/GS bank (SF2, HD SoundFont).',
    url: 'https://raw.githubusercontent.com/mrbumpy409/GeneralUser-GS/main/GeneralUser-GS.sf2',
    compatibleEngines: ['soundfont', 'core'],
  },
  {
    id: 'musescore-general',
    name: 'MuseScore General',
    fileName: 'MuseScore_General.sf3',
    format: 'sf3',
    approxSizeMb: 38,
    license: 'MIT',
    description: 'MuseScore HQ orchestral + rock bank (Ogg SF3, HD SoundFont).',
    url: 'https://huggingface.co/MuScriptor/assets/resolve/main/MuseScore_General.sf3',
    compatibleEngines: ['soundfont'],
  },
  {
    id: 'fluidr3-mono',
    name: 'FluidR3 Mono GM',
    fileName: 'FluidR3Mono_GM.sf3',
    format: 'sf3',
    approxSizeMb: 14,
    license: 'MIT',
    description: 'Compact general-purpose GM bank (Ogg SF3, HD SoundFont).',
    url: 'https://cdn.jsdelivr.net/gh/musescore/MuseScore@2.1/share/sound/FluidR3Mono_GM.sf3',
    compatibleEngines: ['soundfont'],
  },
]

const ASSET_PREFIX = 'soundfont:'
const memoryCache = new Map<string, Uint8Array>()

export function soundFontAssetKey(id: string): string {
  return `${ASSET_PREFIX}${id}`
}

/** Cached-asset ids that hold SoundFonts (the user's own imports are not re-downloadable). */
export function isSoundFontAssetId(id: string): boolean {
  return id.startsWith(ASSET_PREFIX)
}

/** Verify RIFF / sfbk header shared by both .sf2 and .sf3 SoundFont containers. */
export function isValidSoundFontHeader(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false
  return (
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x73 && // s
    bytes[9] === 0x66 && // f
    bytes[10] === 0x62 && // b
    bytes[11] === 0x6b // k
  )
}

function formatFromName(fileName: string): 'sf2' | 'sf3' {
  return fileName.toLowerCase().endsWith('.sf3') ? 'sf3' : 'sf2'
}

function displayNameFromFile(fileName: string): string {
  return (
    fileName
      .replace(/\.(sf2|sf3)$/i, '')
      .replace(/[_-]+/g, ' ')
      .trim() || fileName
  )
}

export async function loadStoredSoundFontBytes(id: string): Promise<Uint8Array | null> {
  const cachedMem = memoryCache.get(id)
  if (cachedMem) return cachedMem
  const blob = await getCachedAsset(soundFontAssetKey(id))
  if (!blob) return null
  const bytes = new Uint8Array(await blob.arrayBuffer())
  if (!isValidSoundFontHeader(bytes)) return null
  memoryCache.set(id, bytes)
  return bytes
}

export async function importSoundFontFile(file: File): Promise<StoredSoundFont> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (!isValidSoundFontHeader(bytes)) {
    throw new Error(
      `"${file.name}" is not a valid SF2/SF3 SoundFont file (missing RIFF/sfbk header).`,
    )
  }
  const format = formatFromName(file.name)
  const id = `custom-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  const entry: StoredSoundFont = {
    id,
    name: displayNameFromFile(file.name),
    fileName: file.name,
    format,
    sizeBytes: bytes.byteLength,
    source: 'custom',
    addedAt: Date.now(),
  }
  await putCachedAsset(
    soundFontAssetKey(id),
    new Blob([bytes as BlobPart], { type: 'application/octet-stream' }),
  )
  memoryCache.set(id, bytes)
  const store = useSettingsStore.getState()
  store.addSoundFont(entry)
  store.setActiveSoundFontId(id)
  return entry
}

interface InflightDownload {
  promise: Promise<StoredSoundFont>
  listeners: Set<(fraction: number | null) => void>
  /** Aborts the shared fetch: only once every caller waiting on it has given up. */
  ctrl: AbortController
  waiting: number
}

const inflightDownloads = new Map<string, InflightDownload>()

/** Whether a preset is being downloaded right now (by any panel). */
export function isSoundFontDownloading(presetId: string): boolean {
  return inflightDownloads.has(presetId)
}

/**
 * Download a preset. A second call for the same preset while one is running joins
 * it (and its progress) instead of starting a duplicate 14-38 MB download. Each
 * caller's `signal` only withdraws that caller; the download itself stops when the
 * last one waiting on it aborts.
 */
export function downloadSoundFontPreset(
  presetId: string,
  onProgress?: (fraction: number | null) => void,
  signal?: AbortSignal,
): Promise<StoredSoundFont> {
  const aborted = () => new DOMException('SoundFont download cancelled', 'AbortError')
  if (signal?.aborted) return Promise.reject(aborted())
  let entry = inflightDownloads.get(presetId)
  if (!entry) {
    const ctrl = new AbortController()
    const listeners = new Set<(fraction: number | null) => void>()
    const created: InflightDownload = {
      ctrl,
      listeners,
      waiting: 0,
      promise: fetchSoundFontPreset(
        presetId,
        (f) => listeners.forEach((l) => l(f)),
        ctrl.signal,
      ).finally(() => {
        if (inflightDownloads.get(presetId) === created) inflightDownloads.delete(presetId)
      }),
    }
    // Every caller gets its own promise below: keep this one from reporting unhandled.
    created.promise.catch(() => {})
    inflightDownloads.set(presetId, created)
    entry = created
  }
  const e = entry
  e.waiting++
  if (onProgress) e.listeners.add(onProgress)
  let left = false
  const leave = () => {
    if (left) return
    left = true
    e.waiting--
    if (onProgress) e.listeners.delete(onProgress)
  }
  return new Promise<StoredSoundFont>((resolve, reject) => {
    const onAbort = () => {
      leave()
      if (e.waiting === 0) {
        // Forget it now so a new request starts afresh instead of joining a dead one.
        if (inflightDownloads.get(presetId) === e) inflightDownloads.delete(presetId)
        e.ctrl.abort()
      }
      reject(aborted())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    e.promise.then(
      (v) => {
        signal?.removeEventListener('abort', onAbort)
        leave()
        resolve(v)
      },
      (err) => {
        signal?.removeEventListener('abort', onAbort)
        leave()
        reject(err)
      },
    )
  })
}

async function fetchSoundFontPreset(
  presetId: string,
  onProgress?: (fraction: number | null) => void,
  signal?: AbortSignal,
): Promise<StoredSoundFont> {
  const preset = SOUNDFONT_PRESETS.find((p) => p.id === presetId)
  if (!preset) throw new Error(`Unknown SoundFont preset: ${presetId}`)

  const response = await fetch(preset.url, signal ? { signal } : undefined)
  if (!response.ok) {
    throw new Error(`Failed to download ${preset.name} (HTTP ${response.status})`)
  }

  let bytes: Uint8Array
  const totalHeader = Number(response.headers.get('content-length') ?? 0)
  const reader = response.body?.getReader()
  if (reader) {
    const chunks: Uint8Array[] = []
    let received = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) {
        chunks.push(value)
        received += value.byteLength
        if (totalHeader > 0) onProgress?.(Math.min(1, received / totalHeader))
        else onProgress?.(null)
      }
    }
    bytes = new Uint8Array(received)
    let offset = 0
    for (const c of chunks) {
      bytes.set(c, offset)
      offset += c.byteLength
    }
  } else {
    bytes = new Uint8Array(await response.arrayBuffer())
  }

  if (!isValidSoundFontHeader(bytes)) {
    throw new Error(`Downloaded "${preset.name}" did not contain a valid RIFF/sfbk SoundFont.`)
  }

  const entry: StoredSoundFont = {
    id: preset.id,
    name: preset.name,
    fileName: preset.fileName,
    format: preset.format,
    sizeBytes: bytes.byteLength,
    source: 'preset',
    addedAt: Date.now(),
  }
  await putCachedAsset(
    soundFontAssetKey(entry.id),
    new Blob([bytes as BlobPart], { type: 'application/octet-stream' }),
  )
  memoryCache.set(entry.id, bytes)
  const store = useSettingsStore.getState()
  store.addSoundFont(entry)
  store.setActiveSoundFontId(entry.id)
  return entry
}

export async function deleteStoredSoundFont(id: string): Promise<void> {
  memoryCache.delete(id)
  await deleteCachedAsset(soundFontAssetKey(id))
  useSettingsStore.getState().removeSoundFont(id)
}

export interface ResolvedSoundFont {
  id: string
  name: string
  format: 'sf2' | 'sf3'
  bytes: Uint8Array
  fellBackToBuiltin: boolean
  fallbackReason?: string | undefined
}

/**
 * Resolve the SoundFont bytes to use for the requested engine + active SoundFont id.
 * Automatically falls back to bundled Sonivox SF2 if no custom SoundFont is cached,
 * or if C++ Studio Synth is selected with an .sf3 SoundFont active.
 */
export async function resolveSoundFont(
  engine: MidiEngineId,
  activeId: string | null,
  soundFonts: readonly StoredSoundFont[],
): Promise<ResolvedSoundFont> {
  if (engine === 'builtin') {
    return {
      id: 'builtin:sonivox',
      name: 'Built-in Sonivox',
      format: 'sf2',
      bytes: await loadSoundFont(),
      fellBackToBuiltin: false,
    }
  }

  const selected = activeId ? soundFonts.find((s) => s.id === activeId) : undefined

  if (engine === 'core') {
    if (selected?.format === 'sf2') {
      const bytes = await loadStoredSoundFontBytes(selected.id)
      if (bytes) {
        return {
          id: selected.id,
          name: selected.name,
          format: 'sf2',
          bytes,
          fellBackToBuiltin: false,
        }
      }
    }

    if (selected?.format === 'sf3') {
      // C++ Studio Synth only supports SF2 natively: try another stored SF2 first, else Sonivox.
      for (const candidate of soundFonts) {
        if (candidate.format !== 'sf2') continue
        const bytes = await loadStoredSoundFontBytes(candidate.id)
        if (bytes) {
          return {
            id: candidate.id,
            name: candidate.name,
            format: 'sf2',
            bytes,
            fellBackToBuiltin: false,
            fallbackReason: `"${selected.name}" is .sf3; C++ Studio Synth is using "${candidate.name}" (.sf2).`,
          }
        }
      }
      return {
        id: 'builtin:sonivox',
        name: 'Built-in Sonivox',
        format: 'sf2',
        bytes: await loadSoundFont(),
        fellBackToBuiltin: true,
        fallbackReason: `"${selected.name}" is .sf3; C++ Studio Synth uses .sf2 (fell back to Built-in Sonivox).`,
      }
    }

    return {
      id: 'builtin:sonivox',
      name: 'Built-in Sonivox',
      format: 'sf2',
      bytes: await loadSoundFont(),
      fellBackToBuiltin: true,
    }
  }

  // 'soundfont' engine supports both .sf2 and .sf3 via alphaTab.
  if (selected) {
    const bytes = await loadStoredSoundFontBytes(selected.id)
    if (bytes) {
      return {
        id: selected.id,
        name: selected.name,
        format: selected.format,
        bytes,
        fellBackToBuiltin: false,
      }
    }
  }

  return {
    id: 'builtin:sonivox',
    name: 'Built-in Sonivox',
    format: 'sf2',
    bytes: await loadSoundFont(),
    fellBackToBuiltin: true,
    ...(activeId
      ? { fallbackReason: 'Selected SoundFont could not be loaded; using Built-in Sonivox.' }
      : {}),
  }
}

export function __clearSoundFontMemoryCacheForTests(): void {
  memoryCache.clear()
}
