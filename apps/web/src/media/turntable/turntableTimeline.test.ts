// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  createTurntableState,
  detectSimpleDevice,
  loadStageModePref,
  saveStageModePref,
  stepTurntableState,
  type TurntableInput,
} from './turntableTimeline'

function makeInput(overrides: Partial<TurntableInput> = {}): TurntableInput {
  return {
    playing: false,
    position: 0,
    duration: 120,
    speed: 1,
    semitones: 0,
    meter: 0,
    loopStart: null,
    loopEnd: null,
    loopEnabled: false,
    ...overrides,
  }
}

describe('turntableTimeline', () => {
  const originalMatchMedia = window.matchMedia

  afterEach(() => {
    localStorage.clear()
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    })
  })

  it('spins platter with inertia, drops tonearm, tracks position, and deflects stylus when playing', () => {
    let state = createTurntableState()
    expect(state.settled).toBe(true)

    const input = makeInput({ playing: true, position: 60, duration: 120, speed: 1, meter: 0.7 })
    for (let i = 0; i < 60; i += 1) {
      state = stepTurntableState(state, input, 0.03)
    }

    expect(state.settled).toBe(false)
    expect(state.spinVelocity).toBeGreaterThan(3)
    expect(state.armDrop).toBeGreaterThan(0.9)
    expect(state.armSweep).toBeCloseTo(0.22 + 0.5 * 0.78, 1)
    expect(state.stylusDeflection).toBeGreaterThan(0.5)
    expect(state.glowEnergy).toBeGreaterThan(0.5)
  })

  it('scales platter speed with practice speed and tracks pitchHue', () => {
    let slow = createTurntableState()
    let fast = createTurntableState()
    const slowIn = makeInput({ playing: true, speed: 0.5, semitones: -6 })
    const fastIn = makeInput({ playing: true, speed: 1.5, semitones: 6 })

    for (let i = 0; i < 50; i += 1) {
      slow = stepTurntableState(slow, slowIn, 0.03)
      fast = stepTurntableState(fast, fastIn, 0.03)
    }

    expect(fast.spinVelocity).toBeGreaterThan(slow.spinVelocity * 2.5)
    expect(slow.pitchHue).toBeLessThan(-0.4)
    expect(fast.pitchHue).toBeGreaterThan(0.4)
  })

  it('settles back to idle when paused so rAF can sleep', () => {
    let state = createTurntableState()
    const playIn = makeInput({ playing: true, position: 30, duration: 120, meter: 0.8 })
    for (let i = 0; i < 40; i += 1) state = stepTurntableState(state, playIn, 0.03)
    expect(state.settled).toBe(false)

    const pauseIn = makeInput({ playing: false, position: 0, duration: 120 })
    for (let i = 0; i < 200; i += 1) {
      state = stepTurntableState(state, pauseIn, 0.05)
    }
    expect(state.settled).toBe(true)
    expect(state.spinVelocity).toBeLessThan(0.005)
    expect(state.armDrop).toBeLessThan(0.005)
    expect(state.stylusDeflection).toBeLessThan(0.005)
    expect(state.glowEnergy).toBeLessThan(0.005)
  })

  it('persists stage mode preference', () => {
    expect(loadStageModePref()).toBe('auto')
    saveStageModePref('simple')
    expect(loadStageModePref()).toBe('simple')
    saveStageModePref('3d')
    expect(loadStageModePref()).toBe('3d')
  })

  it('detects simple devices in jsdom (no WebGL) or under reduced motion', () => {
    expect(detectSimpleDevice()).toBe(true)
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn((q: string) => ({
        matches: q.includes('prefers-reduced-motion'),
        media: q,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: () => true,
      })),
    })
    expect(detectSimpleDevice()).toBe(true)
  })
})
