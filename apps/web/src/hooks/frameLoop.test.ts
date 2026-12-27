// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { onFrame } from './frameLoop'

let now = 0
let pending: FrameRequestCallback | null = null
const cancel = vi.fn(() => {
  pending = null
})

function frameAt(time: number) {
  now = time
  const run = pending!
  pending = null
  run(time)
}

beforeEach(() => {
  now = 0
  pending = null
  cancel.mockClear()
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    expect(pending).toBeNull() // never two loops
    pending = cb
    return 1
  })
  vi.stubGlobal('cancelAnimationFrame', cancel)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('runs every listener from one loop, at 60 Hz on a 120 Hz display', () => {
  const a = vi.fn()
  const b = vi.fn()
  const stopA = onFrame(a)
  const stopB = onFrame(b)
  for (let i = 0; i < 12; i++) frameAt((i * 1000) / 120)
  expect(a).toHaveBeenCalledTimes(6)
  expect(b).toHaveBeenCalledTimes(6)
  stopA()
  stopB()
})

it('keeps every frame of a 60 Hz display', () => {
  const run = vi.fn()
  const stop = onFrame(run)
  for (let i = 0; i < 6; i++) frameAt((i * 1000) / 60)
  expect(run).toHaveBeenCalledTimes(6)
  stop()
})

it('stops the loop with the last listener', () => {
  const stopA = onFrame(() => {})
  const stopB = onFrame(() => {})
  stopA()
  expect(cancel).not.toHaveBeenCalled()
  stopB()
  expect(cancel).toHaveBeenCalledOnce()
})
