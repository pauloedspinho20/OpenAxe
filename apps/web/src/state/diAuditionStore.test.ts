// @vitest-environment jsdom
import { existsSync } from 'node:fs'
import { beforeEach, expect, it, vi } from 'vitest'

const KEY = 'openaxe-di-audition'
const load = async () => {
  vi.resetModules()
  const { useDIAuditionStore } = await import('./diAuditionStore')
  const { DEFAULT_DI_SAMPLE_ID, DI_SAMPLES } = await import('../diSamples')
  return { store: useDIAuditionStore, DEFAULT_DI_SAMPLE_ID, DI_SAMPLES }
}
const save = (selectedId: string | null) =>
  localStorage.setItem(KEY, JSON.stringify({ state: { selectedId }, version: 0 }))

beforeEach(() => localStorage.clear())

it('starts on a sample that exists', async () => {
  const { store, DI_SAMPLES } = await load()
  const sample = DI_SAMPLES.find((s) => s.id === store.getState().selectedId)
  expect(sample).toBeDefined()
  expect(existsSync(`public${sample!.url}`)).toBe(true)
})

it.each(['guitar-clean', null])('replaces a saved sample that is gone (%s)', async (saved) => {
  save(saved)
  const { store, DEFAULT_DI_SAMPLE_ID } = await load()
  expect(store.getState().selectedId).toBe(DEFAULT_DI_SAMPLE_ID)
})

it('keeps the saved sample', async () => {
  save('fender-stratocaster-bridge-pickup-rock')
  const { store } = await load()
  expect(store.getState().selectedId).toBe('fender-stratocaster-bridge-pickup-rock')
})
