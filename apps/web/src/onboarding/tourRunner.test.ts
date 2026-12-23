// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.doUnmock('./tourEngine')
  vi.resetModules()
  vi.restoreAllMocks()
})

it('starts and stops a tour once its code has loaded', async () => {
  const engine = { startTour: vi.fn(async () => true), stopActiveTour: vi.fn() }
  vi.doMock('./tourEngine', () => engine)
  const { startTour, stopActiveTour } = await import('./tourRunner')

  stopActiveTour()
  expect(engine.stopActiveTour).not.toHaveBeenCalled()
  await expect(startTour('rig')).resolves.toBe(true)
  expect(engine.startTour).toHaveBeenCalledWith('rig')
  stopActiveTour()
  expect(engine.stopActiveTour).toHaveBeenCalledOnce()
})

it('says so when the code does not load', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.doMock('./tourEngine', () => {
    throw new Error('offline')
  })
  const { startTour } = await import('./tourRunner')
  const { toast: freshToast } = await import('@openaxe/ui')
  const error = vi.spyOn(freshToast, 'error')
  await expect(startTour('rig')).resolves.toBe(false)
  expect(error).toHaveBeenCalledOnce()
})
