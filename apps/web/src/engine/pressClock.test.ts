// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { PressClock } from './pressClock'

const RATE = 48000

/** A sound card that renders `buffer` frames at a time, seen from a page that is often busy. */
function device(buffer: number, latency = 0.012, steps = false, webkit = false) {
  const state = { now: 5000, started: 1000, odd: 0 }
  const period = buffer / RATE
  const context = {
    sampleRate: RATE,
    get currentTime() {
      return Math.ceil((state.now - state.started) / 1000 / period) * period
    },
    getOutputTimestamp: () => {
      const rendered = Math.floor((state.now - state.started) / 1000 / period) * period
      // WebKit: divided by the sample rate once too often.
      if (webkit) return { contextTime: rendered / RATE, performanceTime: Math.floor(state.now) }
      // Firefox: both times are "now", and the audio one moves a burst at a time.
      if (steps) return { contextTime: rendered + state.odd, performanceTime: state.now }
      return {
        contextTime: rendered - latency,
        performanceTime: state.started + rendered * 1000 + Math.random() * 0.6,
      }
    },
  }
  return { state, clock: new PressClock(context, () => state.now), context }
}

describe('PressClock', () => {
  it.each([
    [128, 'exact'],
    [512, 'exact'],
    [2048, 'exact'],
    [256, 'steps'],
    [128, 'webkit'],
    [1024, 'webkit'],
    [4096, 'webkit'],
    [4800, 'webkit'],
  ])('keeps the time between two presses, %i frames at a time (%s)', (buffer, stamps) => {
    const { state, clock, context } = device(
      buffer,
      undefined,
      stamps === 'steps',
      stamps === 'webkit',
    )
    const press = (at: number) => {
      state.now = at + 1 + Math.random() * 20 // the page gets to it late
      const frame = clock.frameOf(at)
      // What the worklet does with one that comes too late.
      return Math.max(frame, context.currentTime * RATE)
    }
    for (let i = 0; i < 40; i++) {
      state.now += 45 + Math.random() * 10
      clock.sample()
    }
    const off: number[] = []
    for (let i = 0; i < 200; i++) {
      const start = state.now + 10
      const length = 200 + Math.random() * 500
      const a = press(start)
      const b = press(start + length)
      off.push(Math.abs((b - a) / (RATE / 1000) - length))
    }
    off.sort((a, b) => a - b)
    expect(off[189]).toBeLessThan(2)
  })

  it('is not moved by a few readings that are too high, as Firefox has', () => {
    const { state, clock } = device(128, undefined, true)
    const read = (times: number) => {
      for (let i = 0; i < times; i++) {
        state.now += 50.3
        clock.sample()
      }
    }
    read(150)
    const start = state.now
    const before = clock.frameOf(start)
    state.odd = 0.015
    read(5)
    state.odd = 0
    const off = (clock.frameOf(state.now) - before) / (RATE / 1000) - (state.now - start)
    expect(Math.abs(off)).toBeLessThan(1)
  })

  it('starts over when the audio clock jumps, as after a suspend', () => {
    const { state, clock } = device(128)
    clock.sample()
    const before = clock.frameOf(state.now)
    state.started += 3000
    state.now += 3000
    const after = clock.frameOf(state.now)
    expect(Math.abs(after - before)).toBeLessThan(RATE * 0.01)
  })

  it('does not stay slow after the page froze once', () => {
    const { state, clock } = device(128)
    clock.sample()
    const delayOf = () => clock.frameOf(state.now) - ((state.now - state.started) / 1000) * RATE
    const before = delayOf()
    state.now += 800
    clock.frameOf(state.now - 800)
    expect(delayOf() - before).toBeLessThan(0.03 * RATE)
  })

  it('handles a fresh WebKit context starting mid-burst on 100 ms bursts', () => {
    const { state, clock, context } = device(4800, undefined, false, true)
    // Fresh AudioContext: currentTime starts at 0, first reading lands 80 ms into a 100 ms burst.
    state.started = 1000
    state.now = 1080
    const press = (at: number) => {
      state.now = at + 1 + Math.random() * 20
      const frame = clock.frameOf(at)
      // On WebKit Linux, the worklet may finish a full 100 ms burst before reading the port.
      return Math.max(frame, context.currentTime * RATE + 4800)
    }
    for (let i = 0; i < 20; i++) {
      state.now += 50
      clock.sample()
    }
    const off: number[] = []
    for (let i = 0; i < 40; i++) {
      const start = state.now + 30
      const length = 200 + Math.random() * 200
      const a = press(start)
      const b = press(start + length)
      off.push(Math.abs((b - a) / (RATE / 1000) - length))
      state.now += 360
    }
    off.sort((a, b) => a - b)
    expect(off[37]).toBeLessThan(2)
  })

  it('works without output timestamps', () => {
    const state = { now: 1000 }
    const context = { sampleRate: RATE, currentTime: 2 }
    const clock = new PressClock(context, () => state.now)
    expect(clock.frameOf(1000)).toBe(96_480)
  })
})
