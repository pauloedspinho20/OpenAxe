// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Glide, onGlideFrame } from './glide'

describe('Glide', () => {
  let at: { x: number; y: number } | null = null
  const glide = () => new Glide((next) => (at = next))

  beforeEach(() => {
    vi.useFakeTimers()
    at = null
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('keeps up with the pointer, and takes a new target on a spring from where it is', () => {
    const g = glide()
    g.moveTo({ x: 40, y: 10 }, false)
    vi.advanceTimersByTime(20)
    expect(at).toEqual({ x: 40, y: 10 })

    g.moveTo({ x: 100, y: 10 }, true)
    vi.advanceTimersByTime(20)
    expect(at!.x).toBeGreaterThan(40)
    expect(at!.x).toBeLessThan(70)
    vi.advanceTimersByTime(1000)
    expect(at).toEqual({ x: 100, y: 10 })
  })

  it('is back in its place, and quiet, once it has come home', () => {
    const frame = vi.fn()
    const stop = onGlideFrame(frame)
    glide().comeFrom({ x: 0, y: 80 })
    expect(at).toEqual({ x: 0, y: 80 })
    vi.advanceTimersByTime(1000)
    expect(at).toBeNull()
    frame.mockClear()
    vi.advanceTimersByTime(200)
    expect(frame).not.toHaveBeenCalled()
    stop()
  })

  it('goes straight there when the system asks for less motion', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    glide().moveTo({ x: 100, y: 0 }, true)
    vi.advanceTimersByTime(20)
    expect(at).toEqual({ x: 100, y: 0 })
  })
})
