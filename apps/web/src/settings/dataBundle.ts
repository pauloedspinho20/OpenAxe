/**
 * Whole-app backup: bundles every locally-persisted store (presets, scene
 * bank, MIDI config, Tone3000 library metadata, cached model/IR blobs) plus
 * the small localStorage-backed preferences into one downloadable JSON file,
 * and restores it. Deliberately written against storage/kv.ts's low-level
 * put/clear rather than each module's own store-syncing wrappers (e.g.
 * Tone3000Library.importAsset) - those exist to keep a live zustand cache in
 * sync with the store, but a bundle import is always followed by a full page
 * reload (see SettingsDialog), so writing straight through and letting the
 * next boot re-hydrate everything is simpler and avoids a bundle import
 * triggering a network re-download.
 *
 * The Tone3000 OAuth refresh token is deliberately excluded - it's a live
 * credential, not app data.
 */
import {
  LEGACY_STORES,
  STORE_DI_RECORDINGS,
  STORE_LIBRARY,
  STORE_LOOPS,
  STORE_MEDIA,
  STORE_RIG_LIST,
  STORE_RIG_MIDI,
  STORE_RIGS,
  STORE_SETLISTS,
} from '../storage/db'
import {
  clearCachedAssets,
  deleteCachedAsset,
  getCachedAsset,
  getCachedAssetStats,
  listCachedAssetIds,
  putCachedAsset,
} from '../engine/assetCache'
import { isDIRecordingAssetId } from '../diRecordings'
import { isLoopAssetId } from '../looper/loopLibrary'
import { isMediaAssetId } from '../media/mediaDb'
import { isSoundFontAssetId } from '../media/tabs/soundfonts'
import { base64ToBlob, blobToBase64 } from '../storage/base64'
import { clearAiModelData } from '../ai/modelCache'
import { kvClear, kvPut } from '../storage/kv'
import { listPresets, savePreset } from '../presets/presetStore'
import { clearTokensAsync } from '../tone3000/client'
import type { Preset } from '../presets/types'
import {
  createEmptyPresetBank,
  loadPresetBank,
  normalizePresetBank,
  savePresetBank,
} from '../presets/presetBankStore'
import type { PresetBank } from '../presets/presetBank'
import {
  loadMidiConfig,
  migrateMidiConfig,
  saveMidiConfig,
  type StoredMidiConfig,
} from '../midi/midiConfigStore'
import type { MidiConfig } from '../midi/midiConfigStore'
import { Tone3000Library } from '../tone3000/library'
import type { Tone3000LibraryEntry } from '../tone3000/library'
import { FACTORY_SETUP_KEY } from '../factory/factorySetup'
import { clearFactoryMediaSeedState } from '../media/factoryMedia'
import { clearFactorySetsSeedState } from '../media/factorySets'
import { clearFactoryTheorySeedState } from '../media/theory/factoryExercises'
import {
  useIOStore,
  type InputChannelMode,
  type LatencyHint,
  type OutputChannelMode,
} from '../state/ioStore'
import { usePresetBankStore } from '../state/presetBankStore'
import { useSettingsStore, type MidiEngineId, type StoredSoundFont } from '../state/settingsStore'
import { useTempoStore } from '../state/tempoStore'
import {
  clearOnboardingProgress,
  LEGACY_ONBOARDING_KEY,
  normalizeOnboardingProgress,
  ONBOARDING_PROGRESS_KEY,
  readOnboardingProgress,
  writeOnboardingProgress,
} from '../onboarding/progress'
import type { OnboardingProgress } from '../onboarding/types'

/** 3 = presets hold eight scenes, and their model and cab blocks have channels. Older ones are refused. */
const BUNDLE_VERSION = 3
const THEME_KEY = 'openaxe:theme'
/** The VISUALS view's persisted state (zustand `persist` entry, version included). */
const VISUALS_KEY = 'openaxe-visuals'
const ONBOARDING_KEY = LEGACY_ONBOARDING_KEY

export interface DataBundleAsset {
  id: string
  type: string
  base64: string
}

export interface DataBundle {
  version: number
  exportedAt: number
  presets: Preset[]
  presetBank: PresetBank | null
  midiConfig: MidiConfig
  library: Tone3000LibraryEntry[]
  assets: DataBundleAsset[]
  theme: string | null
  onboardingDismissed: boolean
  onboardingProgress?: OnboardingProgress | null
  io: {
    inputGain: number
    inputChannel: InputChannelMode
    latencyHint: LatencyHint
    /** Absent in older backups; restores as left alone. */
    outputChannel?: OutputChannelMode
  } | null
  namQuality: number
  /** Absent in backups made before the option existed; restores as on. */
  warnUnsavedPreset?: boolean

  // Everything below is optional: a backup made before it existed restores
  // without it and leaves the current value alone (or, for the on/off
  // switches, the default).

  /** Settings → General → Power on muted. Restores as off. */
  powerOnMuted?: boolean
  /** Settings → General → Check for updates. Restores as on. */
  checkForUpdates?: boolean
  /** Settings → Sound → Match new blocks. Restores as off. */
  matchNewBlocks?: boolean
  oversampleCaptures?: boolean
  /**
   * The MIDI sound engine for tab playback. The SoundFont files themselves are
   * cached assets and already ride in `assets`; without this list they would
   * be restored but unlisted, so unusable.
   */
  sound?: {
    midiEngine: MidiEngineId
    activeSoundFontId: string | null
    soundFonts: StoredSoundFont[]
    coreSynthReverb: number
    coreSynthChorus: number
  }
  /** Tempo and metronome. The metronome itself always starts off. */
  tempo?: {
    bpm: number
    metronomeVolume: number
    timeSignatureNumerator: number
    timeSignatureDenominator: number
  }
  /** The VISUALS view's saved state, exactly as stored (it migrates itself on load). */
  visuals?: { version: number; state: unknown }
}

/** Reads the VISUALS view's stored state, or nothing if it has never been saved. */
function readVisualsEntry(): DataBundle['visuals'] {
  try {
    const raw = localStorage.getItem(VISUALS_KEY)
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as { version?: unknown; state?: unknown }
    if (typeof parsed.version !== 'number' || typeof parsed.state !== 'object') return undefined
    return { version: parsed.version, state: parsed.state }
  } catch {
    return undefined
  }
}

const OUTPUT_CHANNEL_RE = /^(stereo|l|r|sum|ch\d+|pair\d+-\d+)$/

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function isStoredSoundFont(v: unknown): v is StoredSoundFont {
  return (
    isRecord(v) &&
    typeof v.id === 'string' &&
    typeof v.name === 'string' &&
    typeof v.fileName === 'string' &&
    (v.format === 'sf2' || v.format === 'sf3') &&
    typeof v.sizeBytes === 'number' &&
    (v.source === 'preset' || v.source === 'custom') &&
    typeof v.addedAt === 'number'
  )
}

function validateSound(v: unknown): DataBundle['sound'] {
  if (!isRecord(v)) return undefined
  const soundFonts = Array.isArray(v.soundFonts) ? v.soundFonts.filter(isStoredSoundFont) : []
  const active = typeof v.activeSoundFontId === 'string' ? v.activeSoundFontId : null
  return {
    // 'core' was an earlier name for the SoundFont engine (see settingsStore's merge).
    midiEngine: v.midiEngine === 'soundfont' || v.midiEngine === 'core' ? 'soundfont' : 'builtin',
    activeSoundFontId:
      active && soundFonts.some((sf) => sf.id === active) ? active : (soundFonts[0]?.id ?? null),
    soundFonts,
    coreSynthReverb: typeof v.coreSynthReverb === 'number' ? v.coreSynthReverb : 0.22,
    coreSynthChorus: typeof v.coreSynthChorus === 'number' ? v.coreSynthChorus : 0.1,
  }
}

function validateTempo(v: unknown): DataBundle['tempo'] {
  if (!isRecord(v)) return undefined
  const { bpm, metronomeVolume, timeSignatureNumerator, timeSignatureDenominator } = v
  if (
    typeof bpm !== 'number' ||
    typeof metronomeVolume !== 'number' ||
    typeof timeSignatureNumerator !== 'number' ||
    typeof timeSignatureDenominator !== 'number'
  ) {
    return undefined
  }
  return { bpm, metronomeVolume, timeSignatureNumerator, timeSignatureDenominator }
}

function validateVisuals(v: unknown): DataBundle['visuals'] {
  if (!isRecord(v) || typeof v.version !== 'number' || !isRecord(v.state)) return undefined
  return { version: v.version, state: v.state }
}

/** The user's own audio: kept out of backups, and not a cache that can be downloaded again. */
const isUserAudioId = (id: string) =>
  isMediaAssetId(id) || isLoopAssetId(id) || isDIRecordingAssetId(id)

/** Gathers every store into one in-memory bundle, ready to serialize. */
export async function buildDataBundle(): Promise<DataBundle> {
  const [presets, presetBank, midiConfig, library, assetIds] = await Promise.all([
    listPresets(),
    loadPresetBank(),
    loadMidiConfig(),
    Tone3000Library.list(),
    listCachedAssetIds(),
  ])

  const assets: DataBundleAsset[] = []
  // Media-center files (backing tracks, scores) are user files of their own,
  // often hundreds of MB - they stay out of the settings backup.
  for (const id of assetIds.filter((a) => !isUserAudioId(a))) {
    const blob = await getCachedAsset(id)
    if (!blob) continue
    assets.push({
      id,
      type: blob.type || 'application/octet-stream',
      base64: await blobToBase64(blob),
    })
  }

  const io = useIOStore.getState()
  const settings = useSettingsStore.getState()
  const tempo = useTempoStore.getState()
  const visuals = readVisualsEntry()
  const onboardingProgress = readOnboardingProgress()
  const hasProgressStored = localStorage.getItem(ONBOARDING_PROGRESS_KEY) !== null
  return {
    version: BUNDLE_VERSION,
    exportedAt: Date.now(),
    presets,
    presetBank,
    midiConfig,
    library,
    assets,
    theme: localStorage.getItem(THEME_KEY),
    onboardingDismissed:
      onboardingProgress.welcomeCompleted || localStorage.getItem(ONBOARDING_KEY) === '1',
    ...(hasProgressStored ? { onboardingProgress } : {}),
    io: {
      inputGain: io.inputGain,
      inputChannel: io.inputChannel,
      latencyHint: io.latencyHint,
      outputChannel: io.outputChannel,
    },
    namQuality: settings.namQuality,
    warnUnsavedPreset: settings.warnUnsavedPreset,
    powerOnMuted: settings.powerOnMuted,
    checkForUpdates: settings.checkForUpdates,
    matchNewBlocks: settings.matchNewBlocks,
    oversampleCaptures: settings.oversampleCaptures,
    sound: {
      midiEngine: settings.midiEngine,
      activeSoundFontId: settings.activeSoundFontId,
      soundFonts: settings.soundFonts,
      coreSynthReverb: settings.coreSynthReverb,
      coreSynthChorus: settings.coreSynthChorus,
    },
    tempo: {
      bpm: tempo.bpm,
      metronomeVolume: tempo.metronomeVolume,
      timeSignatureNumerator: tempo.timeSignatureNumerator,
      timeSignatureDenominator: tempo.timeSignatureDenominator,
    },
    ...(visuals ? { visuals } : {}),
  }
}

/** Triggers a browser download of the bundle as a `.json` file. */
export function downloadDataBundle(bundle: DataBundle): void {
  const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = `openaxe-backup-${new Date(bundle.exportedAt).toISOString().slice(0, 10)}.json`
    link.click()
  } finally {
    URL.revokeObjectURL(url)
  }
}

function validateBundle(value: unknown): DataBundle {
  if (typeof value !== 'object' || value === null) {
    throw new Error('Backup file is not a valid JSON object')
  }
  const v = value as Record<string, unknown>
  if (typeof v.version !== 'number') {
    throw new Error("Backup file is missing a required number field 'version'")
  }
  if (v.version < BUNDLE_VERSION) {
    throw new Error('This backup is from an older version of OpenAxe and cannot be imported.')
  }
  if (v.version > BUNDLE_VERSION) {
    throw new Error('This backup is from a newer version of OpenAxe. Update the app to import it.')
  }
  return {
    version: v.version,
    exportedAt: typeof v.exportedAt === 'number' ? v.exportedAt : Date.now(),
    presets: Array.isArray(v.presets) ? (v.presets as Preset[]) : [],
    presetBank: (v.presetBank as PresetBank | null | undefined) ?? null,
    midiConfig: migrateMidiConfig(v.midiConfig as StoredMidiConfig | undefined),
    library: Array.isArray(v.library) ? (v.library as Tone3000LibraryEntry[]) : [],
    assets: Array.isArray(v.assets) ? (v.assets as DataBundleAsset[]) : [],
    theme: typeof v.theme === 'string' ? v.theme : null,
    onboardingDismissed: Boolean(v.onboardingDismissed),
    ...(v.onboardingProgress != null && typeof v.onboardingProgress === 'object'
      ? { onboardingProgress: normalizeOnboardingProgress(v.onboardingProgress) }
      : {}),
    io: (v.io as DataBundle['io']) ?? null,
    namQuality: typeof v.namQuality === 'number' ? v.namQuality : 1,
    warnUnsavedPreset: typeof v.warnUnsavedPreset === 'boolean' ? v.warnUnsavedPreset : true,
    powerOnMuted: typeof v.powerOnMuted === 'boolean' ? v.powerOnMuted : false,
    checkForUpdates: typeof v.checkForUpdates === 'boolean' ? v.checkForUpdates : true,
    matchNewBlocks: typeof v.matchNewBlocks === 'boolean' ? v.matchNewBlocks : false,
    oversampleCaptures: typeof v.oversampleCaptures === 'boolean' ? v.oversampleCaptures : false,
    ...optional('sound', validateSound(v.sound)),
    ...optional('tempo', validateTempo(v.tempo)),
    ...optional('visuals', validateVisuals(v.visuals)),
  }
}

/** `{ [key]: value }`, or nothing when the value is absent - keeps optional fields optional. */
function optional<K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> {
  return value === undefined ? {} : ({ [key]: value } as Record<K, V>)
}

/** Reads and lightly validates a backup file (from a file input's change event). */
export async function readDataBundleFromFile(file: File): Promise<DataBundle> {
  let parsed: unknown
  try {
    parsed = JSON.parse(await file.text())
  } catch {
    throw new Error('Backup file is not valid JSON')
  }
  return validateBundle(parsed)
}

async function clearRigStores(): Promise<void> {
  for (const store of [STORE_RIG_LIST, STORE_RIGS, STORE_RIG_MIDI]) await kvClear(store)
}

/**
 * Replaces every store with the bundle's contents - clears each store first,
 * so this is a full restore, not a merge. Callers should reload the page
 * immediately after (every store-backed hook/zustand cache hydrates once at
 * boot; there's no live re-hydration path for an external bulk write).
 */
export async function importDataBundle(
  bundle: DataBundle,
  onProgress?: (filesDone: number, files: number) => void,
): Promise<void> {
  // Cancel any pending debounced saves and mark the in-memory banks unhydrated
  // so neither a timer firing mid-import nor the `pagehide` event on reload
  // can overwrite the imported banks with stale pre-import state.
  usePresetBankStore.getState().reset()

  // Clear everything but the media, loop and DI recording libraries (see buildDataBundle).
  for (const id of await listCachedAssetIds()) {
    if (!isUserAudioId(id)) await deleteCachedAsset(id)
  }
  await kvClear(STORE_LIBRARY)
  await clearRigStores()

  for (const [index, asset] of bundle.assets.entries()) {
    onProgress?.(index, bundle.assets.length)
    await putCachedAsset(asset.id, base64ToBlob(asset.base64, asset.type))
  }
  for (const preset of bundle.presets) await savePreset(preset)
  await saveMidiConfig(bundle.midiConfig)
  // Always writes a list: without one the next start would add the starter presets.
  await savePresetBank(normalizePresetBank(bundle.presetBank) ?? createEmptyPresetBank())
  for (const entry of bundle.library) {
    await kvPut(STORE_LIBRARY, entry)
  }

  if (bundle.theme === 'dark' || bundle.theme === 'light') {
    localStorage.setItem(THEME_KEY, bundle.theme)
  }
  if (bundle.onboardingProgress) {
    writeOnboardingProgress(bundle.onboardingProgress)
  } else if (bundle.onboardingDismissed) {
    localStorage.setItem(ONBOARDING_KEY, '1')
  }
  if (bundle.io) {
    // The setters also update the first rail, which the reload reads these back from.
    const { inputGain, inputChannel, latencyHint, outputChannel } = bundle.io
    const io = useIOStore.getState()
    io.setInputGain(inputGain)
    io.setInputChannel(inputChannel)
    useIOStore.setState({ latencyHint })
    if (typeof outputChannel === 'string' && OUTPUT_CHANNEL_RE.test(outputChannel)) {
      io.setOutputChannel(outputChannel)
    }
  }
  const settings = useSettingsStore.getState()
  settings.setNamQuality(bundle.namQuality)
  settings.setWarnUnsavedPreset(bundle.warnUnsavedPreset ?? true)
  settings.setPowerOnMuted(bundle.powerOnMuted ?? false)
  settings.setCheckForUpdates(bundle.checkForUpdates ?? true)
  settings.setMatchNewBlocks(bundle.matchNewBlocks ?? false)
  settings.setOversampleCaptures(bundle.oversampleCaptures ?? false)
  if (bundle.sound) {
    useSettingsStore.setState({
      midiEngine: bundle.sound.midiEngine,
      soundFonts: bundle.sound.soundFonts,
      activeSoundFontId: bundle.sound.activeSoundFontId,
    })
    settings.setCoreSynthReverb(bundle.sound.coreSynthReverb)
    settings.setCoreSynthChorus(bundle.sound.coreSynthChorus)
  }
  if (bundle.tempo) {
    // The setters clamp, so an out-of-range value cannot get in.
    const tempo = useTempoStore.getState()
    tempo.setBpm(bundle.tempo.bpm)
    tempo.setMetronomeVolume(bundle.tempo.metronomeVolume)
    tempo.setTimeSignature(
      bundle.tempo.timeSignatureNumerator,
      bundle.tempo.timeSignatureDenominator,
    )
  }
  if (bundle.visuals) {
    // Written as the store's own persisted entry; the page reload that
    // follows every import hydrates (and, if older, migrates) it.
    localStorage.setItem(VISUALS_KEY, JSON.stringify(bundle.visuals))
  }
}

/** Total cached model/IR blobs, for the Settings dialog's cache section. */
export async function getAssetCacheStats(): Promise<{ count: number; bytes: number }> {
  return getCachedAssetStats()
}

/** Clears only the downloaded model/IR cache - library metadata/presets/scenes are untouched. */
export async function clearAssetCache(): Promise<void> {
  for (const id of await listCachedAssetIds()) {
    // SoundFonts are listed in the settings store (and imports can't be re-downloaded):
    // wiping their bytes would leave them shown as installed but unloadable.
    if (!isUserAudioId(id) && !isSoundFontAssetId(id)) {
      await deleteCachedAsset(id)
    }
  }
}

const REFRESH_TOKEN_KEY = 't3k_refresh_token'
const IO_STORAGE_KEY = 'openaxe-io'
const SETTINGS_STORAGE_KEY = 'openaxe-settings'

/** Wipes every store and every localStorage key this app owns - a full factory reset. */
export async function deleteAllData(options: { signOutTone3000: boolean }): Promise<void> {
  // Prevent pending autosaves or `pagehide` on reload from re-writing deleted banks.
  usePresetBankStore.getState().reset()

  await clearCachedAssets()
  await clearAiModelData()
  await kvClear(STORE_MEDIA)
  await kvClear(STORE_LOOPS)
  await kvClear(STORE_DI_RECORDINGS)
  await kvClear(STORE_SETLISTS)
  await kvClear(STORE_LIBRARY)
  for (const store of LEGACY_STORES) await kvClear(store)
  await clearRigStores()

  localStorage.removeItem(THEME_KEY)
  clearOnboardingProgress()
  localStorage.removeItem(FACTORY_SETUP_KEY)
  clearFactoryTheorySeedState()
  clearFactoryMediaSeedState()
  clearFactorySetsSeedState()
  localStorage.removeItem(IO_STORAGE_KEY)
  localStorage.removeItem(SETTINGS_STORAGE_KEY)
  if (options.signOutTone3000) {
    localStorage.removeItem(REFRESH_TOKEN_KEY)
    await clearTokensAsync()
  }
}
