// @vitest-environment node
import { addDIRecording } from '../diRecordings'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { Tone3000Library, useTone3000Library } from '../tone3000/library'
import { clearTokens, setTokens } from '../tone3000/client'
import {
  clearStore,
  LEGACY_STORES,
  STORE_ASSETS,
  STORE_LIBRARY,
  STORE_DI_RECORDINGS,
  STORE_LOOPS,
  STORE_RIGS,
  STORE_RIG_LIST,
  STORE_RIG_MIDI,
} from '../storage/db'
import { kvGetAll, kvPut } from '../storage/kv'
import { putCachedAsset, getCachedAsset } from '../engine/assetCache'
import { listPresets, savePreset } from '../presets/presetStore'
import type { Preset } from '../presets/types'
import { createEmptyPresetBank, loadPresetBank, savePresetBank } from '../presets/presetBankStore'
import { DEFAULT_MIDI_CONFIG, loadMidiConfig, saveMidiConfig } from '../midi/midiConfigStore'
import type { MidiConfig } from '../midi/midiConfigStore'
import { flushPresetBank, usePresetBankStore } from '../state/presetBankStore'
import { useIOStore } from '../state/ioStore'
import { useSettingsStore, type StoredSoundFont } from '../state/settingsStore'
import { useTempoStore } from '../state/tempoStore'
import {
  buildDataBundle,
  clearAssetCache,
  deleteAllData,
  downloadDataBundle,
  getAssetCacheStats,
  importDataBundle,
  readDataBundleFromFile,
  type DataBundle,
} from './dataBundle'

const THEME_KEY = 'openaxe:theme'

const SOUNDFONT: StoredSoundFont = {
  id: 'soundfont:abc',
  name: 'Grand',
  fileName: 'grand.sf2',
  format: 'sf2',
  sizeBytes: 1024,
  source: 'custom',
  addedAt: 5,
}
const ONBOARDING_KEY = 'openaxe:onboarding-dismissed'

function makePreset(id = 'p1', name = 'Clean'): Preset {
  return {
    id,
    name,
    tags: ['clean'],
    favorite: false,
    createdAt: 1000,
    updatedAt: 1000,
    blocks: [],
    edges: [],
    masterLevel: 0.8,
    masterMuted: false,
  }
}

function makeMidiConfig(): MidiConfig {
  return { ...DEFAULT_MIDI_CONFIG, selectedInputId: 'input-1' }
}

async function seed() {
  await savePreset(makePreset())
  const presetBank = createEmptyPresetBank()
  presetBank.slots[0] = 'p1'
  await savePresetBank(presetBank)
  await saveMidiConfig(makeMidiConfig())
  setTokens({ access_token: 'a', refresh_token: 'r', expires_at: Date.now() + 120_000 })
  await Tone3000Library.importAsset({
    id: 'tone3000:model:1',
    kind: 'model',
    name: 'Deluxe',
    creator: 'c',
    sourceUrl: 'https://www.tone3000.com/tones/1',
    toneTitle: 'T',
    modelUrl: 'https://www.tone3000.com/models/1/download',
  })
  await putCachedAsset('asset-a', new Blob([new Uint8Array([9, 8, 7])], { type: 'audio/wav' }))
  localStorage.setItem(THEME_KEY, 'dark')
  localStorage.setItem(ONBOARDING_KEY, '1')
  useIOStore.setState({ inputGain: 0.5, inputChannel: 'stereo', latencyHint: 'balanced' })
  useSettingsStore.setState({ namQuality: 0.75 })
}

describe('dataBundle', () => {
  beforeEach(async () => {
    useTone3000Library.setState({ entries: [] })
    localStorage.clear()
    useIOStore.setState({ inputGain: 1, inputChannel: 'l', latencyHint: 'interactive' })
    useSettingsStore.setState({
      namQuality: 1,
      warnUnsavedPreset: true,
      powerOnMuted: false,
      checkForUpdates: true,
      matchNewBlocks: false,
      oversampleCaptures: false,
      midiEngine: 'builtin',
      activeSoundFontId: null,
      soundFonts: [],
    })
    useIOStore.setState({ outputChannel: 'stereo' })
    useTempoStore.setState({
      bpm: 120,
      metronomeVolume: 0.5,
      timeSignatureNumerator: 4,
      timeSignatureDenominator: 4,
    })
    // Tone3000Library.importAsset downloads the model blob via fetch.
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, blob: () => Promise.resolve(new Blob(['{}'])) }),
    )
    // Reset every persisted store so tests don't leak into each other.
    await clearStore(STORE_ASSETS)
    await clearStore(STORE_LIBRARY)
    await clearStore(STORE_RIGS)
    await clearStore(STORE_RIG_MIDI)
    await clearStore(STORE_RIG_LIST)
  })

  afterEach(async () => {
    vi.unstubAllGlobals()
    clearTokens()
    await clearStore(STORE_ASSETS)
    await clearStore(STORE_LIBRARY)
  })

  describe('buildDataBundle', () => {
    it('gathers every store into one bundle', async () => {
      await seed()
      const bundle = await buildDataBundle()

      expect(bundle.version).toBe(3)
      expect(bundle.presets).toHaveLength(1)
      expect(bundle.presets[0]!.name).toBe('Clean')
      expect(bundle.presetBank?.slots[0]).toBe('p1')
      expect(bundle.midiConfig.selectedInputId).toBe('input-1')
      expect(bundle.library).toHaveLength(1)
      // seed() caches 'asset-a' plus the library model blob imported via importAsset.
      expect(bundle.assets.map((a) => a.id)).toContain('asset-a')
      expect(bundle.theme).toBe('dark')
      expect(bundle.onboardingDismissed).toBe(true)
      expect(bundle.io).toEqual({
        inputGain: 0.5,
        inputChannel: 'stereo',
        latencyHint: 'balanced',
        outputChannel: 'stereo',
      })
      expect(bundle.namQuality).toBe(0.75)
    })

    it('tolerates an empty asset cache', async () => {
      const bundle = await buildDataBundle()
      expect(bundle.assets).toEqual([])
      expect(bundle.presets).toEqual([])
    })
  })

  describe('readDataBundleFromFile', () => {
    it('parses a valid bundle file', async () => {
      const bundle = await buildDataBundle()
      const file = new File([JSON.stringify(bundle)], 'backup.json', { type: 'application/json' })
      const parsed = await readDataBundleFromFile(file)
      expect(parsed.version).toBe(3)
      expect(parsed.presets).toHaveLength(bundle.presets.length)
    })

    it('throws on invalid JSON', async () => {
      const file = new File(['not json'], 'bad.json')
      await expect(readDataBundleFromFile(file)).rejects.toThrow(/not valid JSON/)
    })

    it('throws when the root is not an object', async () => {
      const file = new File(['42'], 'bad.json')
      await expect(readDataBundleFromFile(file)).rejects.toThrow(/valid JSON object/)
    })

    it('throws when version is missing', async () => {
      const file = new File([JSON.stringify({ presets: [] })], 'bad.json')
      await expect(readDataBundleFromFile(file)).rejects.toThrow(/version/)
    })

    it.each([1, 2])('refuses a backup from before channels (version %i)', async (version) => {
      const file = new File([JSON.stringify({ version, presets: [] })], 'old.json')
      await expect(readDataBundleFromFile(file)).rejects.toThrow(/older version of OpenAxe/)
    })

    it('fills defaults for optional fields', async () => {
      const file = new File([JSON.stringify({ version: 3 })], 'min.json')
      const parsed = await readDataBundleFromFile(file)
      expect(parsed.presets).toEqual([])
      expect(parsed.presetBank).toBeNull()
      expect(parsed.midiConfig).toEqual(DEFAULT_MIDI_CONFIG)
      expect(parsed.library).toEqual([])
      expect(parsed.assets).toEqual([])
      expect(parsed.theme).toBeNull()
      expect(parsed.onboardingDismissed).toBe(false)
      expect(parsed.io).toBeNull()
      expect(parsed.namQuality).toBe(1)
      // Backups from before the option existed restore the warning as on.
      expect(parsed.warnUnsavedPreset).toBe(true)
      expect(parsed.powerOnMuted).toBe(false)
      expect(parsed.checkForUpdates).toBe(true)
      expect(parsed.matchNewBlocks).toBe(false)
      expect(parsed.oversampleCaptures).toBe(false)
      // Sections an older backup never had stay absent, so a restore leaves them alone.
      expect(parsed.sound).toBeUndefined()
      expect(parsed.tempo).toBeUndefined()
      expect(parsed.visuals).toBeUndefined()
    })

    it('drops malformed optional sections and unknown SoundFont entries', async () => {
      const file = new File(
        [
          JSON.stringify({
            version: 3,
            sound: {
              midiEngine: 'core',
              activeSoundFontId: 'gone',
              soundFonts: [SOUNDFONT, { id: 'broken' }],
              coreSynthReverb: 0.5,
              coreSynthChorus: 0.2,
            },
            tempo: { bpm: 'fast' },
            visuals: { version: 1, state: 'nope' },
          }),
        ],
        'odd.json',
      )
      const parsed = await readDataBundleFromFile(file)
      // 'core' is the SoundFont engine's old name; a missing active font falls back to an installed one.
      expect(parsed.sound).toEqual({
        midiEngine: 'soundfont',
        activeSoundFontId: SOUNDFONT.id,
        soundFonts: [SOUNDFONT],
        coreSynthReverb: 0.5,
        coreSynthChorus: 0.2,
      })
      expect(parsed.tempo).toBeUndefined()
      expect(parsed.visuals).toBeUndefined()
    })

    it('coerces onboardingDismissed to a boolean and preserves a string theme', async () => {
      const file = new File(
        [JSON.stringify({ version: 3, onboardingDismissed: 'yes', theme: 'light' })],
        'min.json',
      )
      const parsed = await readDataBundleFromFile(file)
      expect(parsed.onboardingDismissed).toBe(true)
      expect(parsed.theme).toBe('light')
    })
  })

  function minimalBundle(): DataBundle {
    return {
      version: 3,
      exportedAt: Date.now(),
      presets: [],
      presetBank: null,
      midiConfig: { ...DEFAULT_MIDI_CONFIG },
      library: [],
      assets: [],
      theme: null,
      onboardingDismissed: false,
      io: null,
      namQuality: 1,
    }
  }

  describe('importDataBundle', () => {
    async function seededBundle(): Promise<DataBundle> {
      await seed()
      return buildDataBundle()
    }

    it('replaces stores with the bundle contents', async () => {
      // Start from a known-empty state, then import.
      await clearStore(STORE_ASSETS)
      await clearStore(STORE_LIBRARY)
      const bundle = await seededBundle()
      // Mutate live stores so we can confirm a full replace happens.
      await savePreset(makePreset('other', 'Dirty'))
      await importDataBundle(bundle)

      const presets = await listPresets()
      expect(presets.map((p) => p.name).sort()).toEqual(['Clean'])

      const presetBank = await loadPresetBank()
      expect(presetBank?.slots[0]).toBe('p1')

      const midi = await loadMidiConfig()
      expect(midi.selectedInputId).toBe('input-1')

      const lib = await Tone3000Library.list()
      expect(lib).toHaveLength(1)

      const asset = await getCachedAsset('asset-a')
      expect(asset).not.toBeNull()
    })

    it('resets hydrated bank stores so reload pagehide/flush cannot overwrite imported banks', async () => {
      const bundle = await seededBundle()
      // Simulate a hydrated app with a different (empty) preset list
      // plus a pending debounced edit right before importing a backup.
      usePresetBankStore.getState().hydrate(createEmptyPresetBank())
      usePresetBankStore.getState().setSlot(0, 'stale-preset')

      await importDataBundle(bundle)

      // Simulate the pagehide flush that fires on window.location.reload().
      flushPresetBank()

      expect(usePresetBankStore.getState().hydrated).toBe(false)
      expect((await loadPresetBank())?.slots[0]).toBe('p1')
    })

    it('writes theme, onboarding, io, and namQuality side state', async () => {
      const bundle = await seededBundle()
      await importDataBundle(bundle)
      expect(localStorage.getItem(THEME_KEY)).toBe('dark')
      expect(localStorage.getItem(ONBOARDING_KEY)).toBe('1')
      expect(useIOStore.getState().inputGain).toBe(0.5)
      expect(useIOStore.getState().inputChannel).toBe('stereo')
      expect(useIOStore.getState().latencyHint).toBe('balanced')
      expect(useSettingsStore.getState().namQuality).toBe(0.75)
    })

    it('writes an empty preset list, so that no starters are added on the next start', async () => {
      await importDataBundle(minimalBundle())
      expect((await loadPresetBank())?.slots.every((slot) => slot === null)).toBe(true)
    })

    it('round-trips the General tab, sound engine, output channel, tempo and VISUALS', async () => {
      useSettingsStore.setState({
        powerOnMuted: true,
        checkForUpdates: false,
        matchNewBlocks: true,
        oversampleCaptures: true,
        midiEngine: 'soundfont',
        soundFonts: [SOUNDFONT],
        activeSoundFontId: SOUNDFONT.id,
        coreSynthReverb: 0.4,
        coreSynthChorus: 0.3,
      })
      useIOStore.setState({ outputChannel: 'pair3-4' })
      useTempoStore.setState({
        bpm: 96,
        metronomeVolume: 0.8,
        timeSignatureNumerator: 7,
        timeSignatureDenominator: 8,
      })
      const visuals = { version: 1, state: { activeSceneId: 'tunnel' } }
      localStorage.setItem('openaxe-visuals', JSON.stringify(visuals))

      const bundle = await buildDataBundle()
      // Restore over a different state, through the file round trip.
      useSettingsStore.setState({
        powerOnMuted: false,
        checkForUpdates: true,
        matchNewBlocks: false,
        oversampleCaptures: false,
        midiEngine: 'builtin',
        soundFonts: [],
        activeSoundFontId: null,
        coreSynthReverb: 0.22,
        coreSynthChorus: 0.1,
      })
      useIOStore.setState({ outputChannel: 'stereo' })
      useTempoStore.setState({ bpm: 120, timeSignatureNumerator: 4, timeSignatureDenominator: 4 })
      localStorage.removeItem('openaxe-visuals')
      const file = new File([JSON.stringify(bundle)], 'backup.json')
      await importDataBundle(await readDataBundleFromFile(file))

      const settings = useSettingsStore.getState()
      expect(settings.powerOnMuted).toBe(true)
      expect(settings.checkForUpdates).toBe(false)
      expect(settings.matchNewBlocks).toBe(true)
      expect(settings.oversampleCaptures).toBe(true)
      expect(settings.midiEngine).toBe('soundfont')
      expect(settings.soundFonts).toEqual([SOUNDFONT])
      expect(settings.activeSoundFontId).toBe(SOUNDFONT.id)
      expect(settings.coreSynthReverb).toBe(0.4)
      expect(settings.coreSynthChorus).toBe(0.3)
      expect(useIOStore.getState().outputChannel).toBe('pair3-4')
      const tempo = useTempoStore.getState()
      expect([tempo.bpm, tempo.metronomeVolume]).toEqual([96, 0.8])
      expect([tempo.timeSignatureNumerator, tempo.timeSignatureDenominator]).toEqual([7, 8])
      expect(JSON.parse(localStorage.getItem('openaxe-visuals')!)).toEqual(visuals)
    })

    it('leaves sections an older backup lacks alone', async () => {
      useTempoStore.setState({ bpm: 96 })
      useIOStore.setState({ outputChannel: 'pair3-4' })
      // As an older backup: no tempo section, and io without an output channel.
      const { tempo: _tempo, ...older } = await buildDataBundle()
      await importDataBundle({
        ...older,
        io: { inputGain: 1, inputChannel: 'l', latencyHint: 'interactive' },
      })
      expect(useTempoStore.getState().bpm).toBe(96)
      expect(useIOStore.getState().outputChannel).toBe('pair3-4')
    })

    it('ignores an output channel that is not a channel mode', async () => {
      const bundle = await buildDataBundle()
      await importDataBundle({
        ...bundle,
        io: { ...bundle.io!, outputChannel: 'everything' as never },
      })
      expect(useIOStore.getState().outputChannel).toBe('stereo')
    })

    it('round-trips the unsaved-preset warning setting', async () => {
      useSettingsStore.setState({ warnUnsavedPreset: false })
      const bundle = await buildDataBundle()
      expect(bundle.warnUnsavedPreset).toBe(false)
      useSettingsStore.setState({ warnUnsavedPreset: true })
      await importDataBundle(bundle)
      expect(useSettingsStore.getState().warnUnsavedPreset).toBe(false)
    })

    it('does not write a theme that is neither dark nor light', async () => {
      const bundle = minimalBundle()
      bundle.theme = 'system'
      localStorage.clear()
      await importDataBundle(bundle)
      expect(localStorage.getItem(THEME_KEY)).toBeNull()
    })

    it('omits onboarding/localStorage writes when flags are false', async () => {
      const bundle = minimalBundle()
      bundle.onboardingDismissed = false
      localStorage.clear()
      await importDataBundle(bundle)
      expect(localStorage.getItem(ONBOARDING_KEY)).toBeNull()
    })

    it('restores structured onboardingProgress and keeps onboardingDismissed in sync', async () => {
      const bundle = minimalBundle()
      bundle.onboardingProgress = {
        version: 1,
        welcomeCompleted: true,
        completedTours: { welcome: 1000, rig: 2000 },
        seenViewHints: { visuals: true },
      }
      localStorage.clear()
      await importDataBundle(bundle)
      expect(localStorage.getItem(ONBOARDING_KEY)).toBe('1')
      expect(JSON.parse(localStorage.getItem('openaxe:onboarding-progress')!)).toEqual(
        bundle.onboardingProgress,
      )
    })
  })

  describe('asset cache stats', () => {
    it('reports count and total bytes', async () => {
      await putCachedAsset('a', new Blob([new Uint8Array([1, 2, 3])]))
      await putCachedAsset('b', new Blob([new Uint8Array([4, 5, 6, 7])]))
      const stats = await getAssetCacheStats()
      expect(stats.count).toBe(2)
      expect(stats.bytes).toBe(7)
    })

    it('saved loops stay out of a backup and survive an import and a cache clear (#717)', async () => {
      await putCachedAsset('loop:x', new Blob(['loop']))
      await kvPut(STORE_LOOPS, { id: 'x', name: 'Riff' })
      const bundle = await buildDataBundle()
      expect(bundle.assets.map((a) => a.id)).not.toContain('loop:x')
      await importDataBundle(bundle)
      await clearAssetCache()
      expect(await getCachedAsset('loop:x')).not.toBeNull()
      expect(await kvGetAll(STORE_LOOPS)).toHaveLength(1)
      await deleteAllData({ signOutTone3000: false })
      expect(await getCachedAsset('loop:x')).toBeNull()
      expect(await kvGetAll(STORE_LOOPS)).toEqual([])
    })

    it('DI recordings stay out of a backup and survive an import and a cache clear', async () => {
      const { id } = await addDIRecording('Riff', new Blob(['take']), 1)
      const asset = `di-recording:${id}`
      const bundle = await buildDataBundle()
      expect(bundle.assets.map((a) => a.id)).not.toContain(asset)
      await importDataBundle(bundle)
      await clearAssetCache()
      expect(await getCachedAsset(asset)).not.toBeNull()
      expect(await kvGetAll(STORE_DI_RECORDINGS)).toHaveLength(1)
      await deleteAllData({ signOutTone3000: false })
      expect(await getCachedAsset(asset)).toBeNull()
      expect(await kvGetAll(STORE_DI_RECORDINGS)).toEqual([])
    })

    it('clearAssetCache keeps SoundFonts, which settings still list as installed', async () => {
      await putCachedAsset('soundfont:custom-1', new Blob([new Uint8Array([1, 2])]))
      await putCachedAsset('model-1', new Blob([new Uint8Array([1])]))
      await clearAssetCache()
      const stats = await getAssetCacheStats()
      expect(stats.count).toBe(1)
    })

    it('clearAssetCache empties only the asset store', async () => {
      await putCachedAsset('a', new Blob([new Uint8Array([1])]))
      await clearAssetCache()
      const stats = await getAssetCacheStats()
      expect(stats.count).toBe(0)
    })
  })

  describe('deleteAllData', () => {
    it('wipes stores and app localStorage keys', async () => {
      await seed()
      localStorage.setItem('t3k_refresh_token', 'secret')
      localStorage.setItem('openaxe:factory-setup-dismissed', '1')
      localStorage.setItem(
        'openaxe:onboarding-progress',
        JSON.stringify({
          version: 1,
          welcomeCompleted: true,
          completedTours: { welcome: 123 },
          seenViewHints: { learn: true },
        }),
      )
      for (const store of LEGACY_STORES) await kvPut(store, { id: 'old' })
      const cacheNames = new Set(['webllm/model', 'webllm/wasm', 'other'])
      vi.stubGlobal('caches', {
        keys: async () => [...cacheNames],
        delete: async (name: string) => cacheNames.delete(name),
      })
      localStorage.setItem('openaxe:ai:modelTier', 'quality')
      await deleteAllData({ signOutTone3000: false })
      vi.unstubAllGlobals()

      expect([...cacheNames]).toEqual(['other'])
      expect(localStorage.getItem('openaxe:ai:modelTier')).toBeNull()
      expect(await listPresets()).toEqual([])
      for (const store of LEGACY_STORES) expect(await kvGetAll(store)).toEqual([])
      expect(await getAssetCacheStats()).toEqual({ count: 0, bytes: 0 })
      expect(await loadPresetBank()).toBeNull()
      expect(localStorage.getItem(THEME_KEY)).toBeNull()
      expect(localStorage.getItem(ONBOARDING_KEY)).toBeNull()
      expect(localStorage.getItem('openaxe:onboarding-progress')).toBeNull()
      expect(localStorage.getItem('openaxe:factory-setup-dismissed')).toBeNull()
      expect(localStorage.getItem('t3k_refresh_token')).toBe('secret') // not signed out
    })

    it('removes the refresh token when signOutTone3000 is set', async () => {
      localStorage.setItem('t3k_refresh_token', 'secret')
      await deleteAllData({ signOutTone3000: true })
      expect(localStorage.getItem('t3k_refresh_token')).toBeNull()
    })
  })

  describe('downloadDataBundle', () => {
    it('creates a download link with a dated filename and revokes the url', async () => {
      const createObjectURL = vi.fn().mockReturnValue('blob:fake-url')
      const revokeObjectURL = vi.fn()
      const click = vi.fn()
      vi.stubGlobal('URL', { createObjectURL, revokeObjectURL })
      vi.stubGlobal('document', {
        createElement: () => ({ click, set href(_: string) {}, set download(_: string) {} }),
      })

      const bundle = await buildDataBundle()
      downloadDataBundle(bundle)

      expect(createObjectURL).toHaveBeenCalledOnce()
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:fake-url')
      expect(click).toHaveBeenCalledOnce()
    })
  })
})
