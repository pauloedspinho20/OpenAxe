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
  STORE_LIBRARY,
  STORE_MEDIA,
  STORE_SETLISTS,
  STORE_MIDI,
  STORE_PRESETS,
  STORE_PRESET_BANK,
  STORE_SCENES,
} from '../storage/db'
import {
  clearCachedAssets,
  deleteCachedAsset,
  getCachedAsset,
  getCachedAssetStats,
  listCachedAssetIds,
  putCachedAsset,
} from '../engine/assetCache'
import { isMediaAssetId } from '../media/mediaDb'
import { isSoundFontAssetId } from '../media/tabs/soundfonts'
import { base64ToBlob, blobToBase64 } from '../storage/base64'
import { kvClear, kvPut } from '../storage/kv'
import { listPresets, savePreset } from '../presets/presetStore'
import type { Preset } from '../presets/types'
import { loadPresetBank, savePresetBank } from '../presets/presetBankStore'
import type { PresetBank } from '../presets/presetBank'
import { loadSceneBank, saveSceneBank } from '../scenes/sceneBankStore'
import type { SceneBank } from '../scenes/types'
import { DEFAULT_MIDI_CONFIG, loadMidiConfig, saveMidiConfig } from '../midi/midiConfigStore'
import type { MidiConfig } from '../midi/midiConfigStore'
import { Tone3000Library } from '../tone3000/library'
import type { Tone3000LibraryEntry } from '../tone3000/library'
import { FACTORY_SETUP_KEY } from '../factory/factorySetup'
import { useIOStore, type InputChannelMode, type LatencyHint } from '../state/ioStore'
import { useSettingsStore } from '../state/settingsStore'
import {
  clearOnboardingProgress,
  LEGACY_ONBOARDING_KEY,
  normalizeOnboardingProgress,
  ONBOARDING_PROGRESS_KEY,
  readOnboardingProgress,
  writeOnboardingProgress,
} from '../onboarding/progress'
import type { OnboardingProgress } from '../onboarding/types'

const BUNDLE_VERSION = 1
const THEME_KEY = 'openaxe:theme'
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
  sceneBank: SceneBank | null
  /** Scene slots reference preset-bank slots, so the bank must ride along or a restore breaks scenes. */
  presetBank: PresetBank | null
  midiConfig: MidiConfig
  library: Tone3000LibraryEntry[]
  assets: DataBundleAsset[]
  theme: string | null
  onboardingDismissed: boolean
  onboardingProgress?: OnboardingProgress | null
  io: { inputGain: number; inputChannel: InputChannelMode; latencyHint: LatencyHint } | null
  namQuality: number
  /** Absent in backups made before the option existed; restores as on. */
  warnUnsavedPreset?: boolean
}

/** Gathers every store into one in-memory bundle, ready to serialize. */
export async function buildDataBundle(): Promise<DataBundle> {
  const [presets, sceneBank, presetBank, midiConfig, library, assetIds] = await Promise.all([
    listPresets(),
    loadSceneBank(),
    loadPresetBank(),
    loadMidiConfig(),
    Tone3000Library.list(),
    listCachedAssetIds(),
  ])

  const assets: DataBundleAsset[] = []
  // Media-center files (backing tracks, scores) are user files of their own,
  // often hundreds of MB - they stay out of the settings backup.
  for (const id of assetIds.filter((a) => !isMediaAssetId(a))) {
    const blob = await getCachedAsset(id)
    if (!blob) continue
    assets.push({
      id,
      type: blob.type || 'application/octet-stream',
      base64: await blobToBase64(blob),
    })
  }

  const io = useIOStore.getState()
  const onboardingProgress = readOnboardingProgress()
  const hasProgressStored = localStorage.getItem(ONBOARDING_PROGRESS_KEY) !== null
  return {
    version: BUNDLE_VERSION,
    exportedAt: Date.now(),
    presets,
    sceneBank,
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
    },
    namQuality: useSettingsStore.getState().namQuality,
    warnUnsavedPreset: useSettingsStore.getState().warnUnsavedPreset,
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
  return {
    version: v.version,
    exportedAt: typeof v.exportedAt === 'number' ? v.exportedAt : Date.now(),
    presets: Array.isArray(v.presets) ? (v.presets as Preset[]) : [],
    sceneBank: (v.sceneBank as SceneBank | null | undefined) ?? null,
    presetBank: (v.presetBank as PresetBank | null | undefined) ?? null,
    midiConfig: (v.midiConfig as MidiConfig | undefined) ?? DEFAULT_MIDI_CONFIG,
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
  }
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

/**
 * Replaces every store with the bundle's contents - clears each store first,
 * so this is a full restore, not a merge. Callers should reload the page
 * immediately after (every store-backed hook/zustand cache hydrates once at
 * boot; there's no live re-hydration path for an external bulk write).
 */
export async function importDataBundle(bundle: DataBundle): Promise<void> {
  // Clear everything but the media library (see buildDataBundle).
  for (const id of await listCachedAssetIds()) {
    if (!isMediaAssetId(id)) await deleteCachedAsset(id)
  }
  await kvClear(STORE_PRESETS)
  await kvClear(STORE_LIBRARY)
  await kvClear(STORE_SCENES)
  await kvClear(STORE_MIDI)
  await kvClear(STORE_PRESET_BANK)

  for (const asset of bundle.assets) {
    await putCachedAsset(asset.id, base64ToBlob(asset.base64, asset.type))
  }
  for (const preset of bundle.presets) await savePreset(preset)
  if (bundle.sceneBank) await saveSceneBank(bundle.sceneBank)
  if (bundle.presetBank) await savePresetBank(bundle.presetBank)
  await saveMidiConfig(bundle.midiConfig)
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
    useIOStore.setState({
      inputGain: bundle.io.inputGain,
      inputChannel: bundle.io.inputChannel,
      latencyHint: bundle.io.latencyHint,
    })
  }
  useSettingsStore.getState().setNamQuality(bundle.namQuality)
  useSettingsStore.getState().setWarnUnsavedPreset(bundle.warnUnsavedPreset ?? true)
}

/** Total cached model/IR blobs, for the Settings dialog's cache section. */
export async function getAssetCacheStats(): Promise<{ count: number; bytes: number }> {
  return getCachedAssetStats()
}

/** Clears only the downloaded model/IR cache - library metadata/presets/scenes are untouched. */
export async function clearAssetCache(): Promise<void> {
  // The media library's files are the user's own, not a re-downloadable cache.
  for (const id of await listCachedAssetIds()) {
    // SoundFonts are listed in the settings store (and imports can't be re-downloaded):
    // wiping their bytes would leave them shown as installed but unloadable.
    if (!isMediaAssetId(id) && !isSoundFontAssetId(id)) await deleteCachedAsset(id)
  }
}

const REFRESH_TOKEN_KEY = 't3k_refresh_token'
const IO_STORAGE_KEY = 'openaxe-io'
const SETTINGS_STORAGE_KEY = 'openaxe-settings'

/** Wipes every store and every localStorage key this app owns - a full factory reset. */
export async function deleteAllData(options: { signOutTone3000: boolean }): Promise<void> {
  await clearCachedAssets()
  await kvClear(STORE_MEDIA)
  await kvClear(STORE_SETLISTS)
  await kvClear(STORE_PRESETS)
  await kvClear(STORE_LIBRARY)
  await kvClear(STORE_SCENES)
  await kvClear(STORE_MIDI)
  await kvClear(STORE_PRESET_BANK)

  localStorage.removeItem(THEME_KEY)
  clearOnboardingProgress()
  localStorage.removeItem(FACTORY_SETUP_KEY)
  localStorage.removeItem(IO_STORAGE_KEY)
  localStorage.removeItem(SETTINGS_STORAGE_KEY)
  if (options.signOutTone3000) {
    localStorage.removeItem(REFRESH_TOKEN_KEY)
  }
}
