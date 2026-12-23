// @vitest-environment node
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { deletePreset, listPresets } from '../presets/presetStore'
import { createEmptyPresetBank, loadPresetBank, savePresetBank } from '../presets/presetBankStore'
import { clearStore, STORE_RIG_LIST } from '../storage/db'
import { kvPut } from '../storage/kv'
import { STARTER_RIGS } from './factoryRigs'
import {
  bootstrapFactorySetup,
  getFactorySetupDone,
  hasExistingSession,
  installOfflineFactorySetup,
  setFactorySetupDone,
} from './factorySetup'

beforeEach(async () => {
  for (const preset of await listPresets()) await deletePreset(preset.id)
  await clearStore(STORE_RIG_LIST)
  localStorage.removeItem('openaxe:factory-setup-dismissed')
})

describe('hasExistingSession', () => {
  it('is false on a truly fresh browser and true once a preset list exists', async () => {
    expect(await hasExistingSession()).toBe(false)
    await savePresetBank(createEmptyPresetBank())
    expect(await hasExistingSession()).toBe(true)
  })
})

describe('getFactorySetupDone / setFactorySetupDone', () => {
  it('round-trips the persisted flag', () => {
    expect(getFactorySetupDone()).toBe(false)
    setFactorySetupDone()
    expect(getFactorySetupDone()).toBe(true)
  })
})

describe('installOfflineFactorySetup', () => {
  it('puts the starters in the first places of the list', async () => {
    await installOfflineFactorySetup()

    const presetBank = await loadPresetBank()
    expect(presetBank?.slots.filter(Boolean)).toEqual(STARTER_RIGS.map((r) => r.id))
    expect(presetBank?.slots[0]).toBe(STARTER_RIGS[0]!.id)
  })
})

describe('bootstrapFactorySetup', () => {
  it('returns pending on a fresh browser', async () => {
    expect(await bootstrapFactorySetup()).toBe('pending')
  })

  it('seeds + hydrates once the flag is set', async () => {
    setFactorySetupDone()
    expect(await bootstrapFactorySetup()).toBe('done')
    expect(await loadPresetBank()).not.toBeNull()
  })

  it('starts fresh after an update from before presets had scenes', async () => {
    await kvPut('presets', { id: 'old', name: 'Old' })
    setFactorySetupDone()
    expect(await bootstrapFactorySetup()).toBe('done')
    expect((await listPresets()).map((p) => p.id).sort()).toEqual(
      STARTER_RIGS.map((r) => r.id).sort(),
    )
  })

  it('returns done when a session already exists, regardless of the flag', async () => {
    await savePresetBank({ ...createEmptyPresetBank(), active: 3 })
    expect(await bootstrapFactorySetup()).toBe('done')
    expect((await loadPresetBank())?.active).toBe(3)
  })
})
