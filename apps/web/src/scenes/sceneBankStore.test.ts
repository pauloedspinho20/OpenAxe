import { beforeEach, describe, expect, it } from 'vitest'
import { clearStore, STORE_SCENES } from '../storage/db'
import { kvPut } from '../storage/kv'
import { loadSceneBank, normalizeBank } from './sceneBankStore'
import { SCENE_COUNT, SLOTS_PER_SCENE } from './types'

beforeEach(async () => {
  await clearStore(STORE_SCENES)
})

describe('sceneBankStore', () => {
  it('returns null when nothing has been saved', async () => {
    expect(await loadSceneBank()).toBeNull()
  })

  it('reads what an older version saved', async () => {
    const bank = normalizeBank({})!
    bank.scenes[0]!.name = 'Default'
    bank.scenes[0]!.slots[0] = 5
    await kvPut(STORE_SCENES, bank)
    expect(await loadSceneBank()).toEqual(bank)
  })
})

describe('normalizeBank', () => {
  it('returns null for non-object input', () => {
    expect(normalizeBank(null)).toBeNull()
    expect(normalizeBank('nope')).toBeNull()
  })

  it('pads a short scenes/slots array out to the full fixed size', () => {
    const result = normalizeBank({
      id: 'default',
      version: 1,
      scenes: [{ index: 0, name: 'Only One', slots: [3, 8] }],
      activeScene: 0,
      activeSlot: 0,
      updatedAt: 0,
    })
    expect(result?.scenes).toHaveLength(SCENE_COUNT)
    expect(result?.scenes[0]?.slots).toHaveLength(SLOTS_PER_SCENE)
    expect(result?.scenes[0]?.slots[0]).toBe(3)
    expect(result?.scenes[0]?.slots[1]).toBe(8)
    expect(result?.scenes[0]?.slots[2]).toBeNull()
    expect(result?.scenes[1]?.name).toBe('')
  })

  it('drops non-integer and out-of-range slot values and clamps active indices', () => {
    const result = normalizeBank({
      scenes: [{ index: 0, name: 'X', slots: [42, null, {}, 'ok', -1, 512] }],
      activeScene: 999,
      activeSlot: -1,
    })
    expect(result?.scenes[0]?.slots[0]).toBe(42)
    expect(result?.scenes[0]?.slots[1]).toBeNull()
    expect(result?.scenes[0]?.slots[2]).toBeNull()
    expect(result?.scenes[0]?.slots[3]).toBeNull()
    expect(result?.scenes[0]?.slots[4]).toBeNull()
    expect(result?.scenes[0]?.slots[5]).toBeNull()
    expect(result?.activeScene).toBe(0)
    expect(result?.activeSlot).toBe(0)
  })
})
