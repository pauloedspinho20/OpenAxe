// @vitest-environment node
import 'fake-indexeddb/auto'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { setPresetScenesForTests } from '../../config/presetScenes'
import {
  bootstrapFactorySetup,
  installOfflineFactorySetup,
  setFactorySetupDone,
} from '../../factory/factorySetup'
import { STARTER_RIGS } from '../../factory/factoryRigs'
import { listMedia, saveMedia, type MediaItem } from '../../media/mediaDb'
import { DEFAULT_MIDI_CONFIG, loadMidiConfig, saveMidiConfig } from '../../midi/midiConfigStore'
import { createEmptyBank, loadSceneBank, saveSceneBank } from '../../scenes/sceneBankStore'
import {
  buildDataBundle,
  deleteAllData,
  importDataBundle,
  readDataBundleFromFile,
} from '../../settings/dataBundle'
import { flushPresetBank, usePresetBankStore } from '../../state/presetBankStore'
import { flushSceneBank, useSceneStore } from '../../state/sceneStore'
import { STORE_MEDIA, STORE_RIG_LIST } from '../../storage/db'
import * as kv from '../../storage/kv'
import { createEmptyPresetBank, loadPresetBank, savePresetBank } from '../presetBankStore'
import { getPreset, listPresets, savePreset } from '../presetStore'
import type { Preset } from '../types'
import {
  deleteOldPresets,
  hasOldPresets,
  loadMoveReport,
  markMoveReportSeen,
  movePresetsOnce,
  readOldStores,
  restoreOldPresets,
} from './movePresets'

const preset = (id: string, threshold: number): Preset => ({
  id,
  name: id,
  tags: [],
  favorite: false,
  createdAt: 1,
  updatedAt: 1,
  blocks: [{ id: `${id}-c`, kind: 'compressor', row: 0, col: 0, params: { threshold } }],
  edges: [],
  masterLevel: 1,
  masterMuted: false,
})

const song = (id: string): MediaItem =>
  ({
    id,
    name: id,
    addedAt: 1,
    tone: { scene: 0, sections: { start: 1 }, follow: true },
  }) as unknown as MediaItem

async function seedOld() {
  setPresetScenesForTests(false)
  await savePreset(preset('verse', -10))
  await savePreset(preset('solo', -20))
  const bank = createEmptyPresetBank()
  bank.slots[4] = 'verse'
  bank.slots[9] = 'solo'
  await savePresetBank(bank)
  const scenes = createEmptyBank()
  scenes.scenes[0]!.name = 'Song'
  scenes.scenes[0]!.slots = [4, 9, null, null, null, null, null, null]
  await saveSceneBank(scenes)
  await saveMidiConfig({
    ...DEFAULT_MIDI_CONFIG,
    mappings: [
      {
        id: 'm',
        match: { type: 'cc', channel: 0, number: 1 },
        action: { kind: 'scene', scene: 0 },
      },
    ],
  })
  await saveMedia(song('tune'))
  setPresetScenesForTests(true)
}

/** Everything the app reads after the move. */
const current = async () => ({
  presets: (await listPresets()).sort((a, b) => (a.id < b.id ? -1 : 1)),
  slots: (await loadPresetBank())?.slots,
  midi: (await loadMidiConfig()).mappings,
  songs: (await listMedia()).map((m) => m.tone),
})

beforeEach(async () => {
  vi.restoreAllMocks()
  localStorage.clear()
  setPresetScenesForTests(true)
  await deleteAllData({ signOutTone3000: false })
  await kv.kvClear(STORE_MEDIA)
})
afterAll(() => setPresetScenesForTests(false))

describe('moving presets on start', () => {
  it('moves them once, leaves the old data as it was and reports it', async () => {
    await seedOld()
    const before = await readOldStores()
    expect(await bootstrapFactorySetup()).toBe('done')

    const after = await current()
    expect(after.presets).toHaveLength(1)
    expect(after.presets[0]).toMatchObject({ id: 'verse', name: 'Song' })
    expect(after.slots?.[0]).toBe('verse')
    expect(after.songs[0]!.rig).toEqual({ start: { presetId: 'verse', scene: 1 } })
    expect(await readOldStores()).toEqual(before)
    expect(usePresetBankStore.getState().slots[0]).toBe('verse')
    expect(await loadMoveReport()).toMatchObject({
      seen: false,
      report: { presetsBefore: 2, presetsAfter: 1, songs: ['tune'] },
    })
    await markMoveReportSeen()
    expect((await loadMoveReport())!.seen).toBe(true)

    // The next start must not bring back what the player has changed.
    await savePreset({ ...after.presets[0]!, name: 'Renamed' })
    await bootstrapFactorySetup()
    expect((await getPreset('verse'))!.name).toBe('Renamed')
  })

  it('gives the same result when it is interrupted at any write', async () => {
    await seedOld()
    await movePresetsOnce()
    const whole = await current()

    const put = kv.kvPut
    for (let stopAt = 0; stopAt < 6; stopAt++) {
      await deleteAllData({ signOutTone3000: false })
      await seedOld()
      let writes = 0
      const spy = vi.spyOn(kv, 'kvPut').mockImplementation(async (...args) => {
        if (writes++ === stopAt) throw new Error('interrupted')
        return put(...args)
      })
      const finished = await movePresetsOnce().then(
        () => true,
        () => false,
      )
      spy.mockRestore()
      expect(finished, `write ${stopAt}`).toBe(stopAt >= 5)
      if (!finished) expect(await loadPresetBank()).toBeNull()
      await movePresetsOnce()
      expect(await current()).toEqual(whole)
    }
  })

  it('does not take a failed move for an empty app', async () => {
    await seedOld()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(kv, 'kvPut').mockRejectedValue(new Error('disk full'))
    usePresetBankStore.getState().reset()
    await bootstrapFactorySetup()
    expect(usePresetBankStore.getState().hydrated).toBe(false)
    vi.restoreAllMocks()
    await bootstrapFactorySetup()
    expect(usePresetBankStore.getState().slots[0]).toBe('verse')
  })

  it('never writes the old scenes again', async () => {
    await seedOld()
    await bootstrapFactorySetup()
    const before = await loadSceneBank()
    useSceneStore.getState().renameScene(0, 'Changed')
    flushSceneBank()
    usePresetBankStore.getState().setActive(3)
    flushPresetBank()
    await new Promise((r) => setTimeout(r, 300))
    expect(await loadSceneBank()).toEqual(before)
    expect((await readOldStores()).presetBank!.active).toBeUndefined()
  })
})

describe('the copy of the old data', () => {
  it('can be restored, replacing the presets in use', async () => {
    await seedOld()
    await movePresetsOnce()
    const moved = await current()
    await savePreset({ ...moved.presets[0]!, name: 'Edited' })
    await savePreset(preset('new', 0))
    await restoreOldPresets()
    expect(await current()).toEqual(moved)
  })

  it('can be deleted without touching the presets in use', async () => {
    await seedOld()
    await movePresetsOnce()
    const moved = await current()
    await deleteOldPresets()
    expect(await hasOldPresets()).toBe(false)
    await expect(restoreOldPresets()).rejects.toThrow('no old presets')
    expect(await current()).toEqual(moved)
    await bootstrapFactorySetup()
    expect(await current()).toEqual(moved)
  })

  it('exports as a file an older version reads, and imports by the same rules', async () => {
    await seedOld()
    await movePresetsOnce()
    const moved = await current()
    const file = JSON.stringify(await buildDataBundle({ old: true }))
    setPresetScenesForTests(false)
    const inOld = await readDataBundleFromFile(new File([file], 'old.json'))
    expect(inOld).toMatchObject({ version: 1, presets: [{ id: 'solo' }, { id: 'verse' }] })
    expect(inOld.sceneBank!.scenes[0]!.name).toBe('Song')

    setPresetScenesForTests(true)
    await savePreset(preset('new', 0))
    await importDataBundle(await readDataBundleFromFile(new File([file], 'old.json')))
    expect(await current()).toEqual(moved)
  })
})

describe('backups of presets with scenes', () => {
  it('come back the same, and the old copy does not replace them', async () => {
    await seedOld()
    await movePresetsOnce()
    await savePreset({ ...(await getPreset('verse'))!, name: 'Edited' })
    const before = await current()
    const file = new File([JSON.stringify(await buildDataBundle())], 'new.json')
    await kv.kvClear(STORE_RIG_LIST)
    await importDataBundle(await readDataBundleFromFile(file))
    await bootstrapFactorySetup()
    expect(await current()).toEqual(before)
    expect(await hasOldPresets()).toBe(true)
  })

  it('are refused by a version that would lose the scenes', async () => {
    const file = new File([JSON.stringify(await buildDataBundle())], 'new.json')
    setPresetScenesForTests(false)
    await expect(readDataBundleFromFile(file)).rejects.toThrow('newer version')
  })
})

describe('a new user', () => {
  it('gets the first-run choices, and nothing is taken for moved', async () => {
    expect(await bootstrapFactorySetup()).toBe('pending')
    expect(await loadMoveReport()).toBeNull()
  })

  it('gets starter presets whose scenes are different sounds', async () => {
    setFactorySetupDone()
    await bootstrapFactorySetup()
    const slots = (await loadPresetBank())!.slots
    expect(slots.slice(0, STARTER_RIGS.length)).toEqual(STARTER_RIGS.map((r) => r.id))
    for (const rig of STARTER_RIGS) {
      const { scenes } = (await getPreset(rig.id))!
      const sounds = scenes!.map((s) => JSON.stringify([s.level, s.blocks]))
      expect(new Set(sounds).size, rig.name).toBe(rig.scenes.length)
    }
    // Again changes nothing, and keeps an edited one.
    await savePreset({
      ...(await getPreset(STARTER_RIGS[0]!.id))!,
      name: 'Mine',
      updatedAt: Date.now() + 1,
    })
    await installOfflineFactorySetup()
    expect((await getPreset(STARTER_RIGS[0]!.id))!.name).toBe('Mine')
    expect((await loadPresetBank())!.slots).toEqual(slots)
  })
})
