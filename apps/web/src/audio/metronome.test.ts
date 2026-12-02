import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Metronome } from './metronome'

interface ScheduledClick {
  when: number
  freq: number
}

describe('Metronome', () => {
  const originalAudioContext = globalThis.AudioContext
  let currentTime = 0
  let clicks: ScheduledClick[] = []

  beforeEach(() => {
    vi.useFakeTimers()
    currentTime = 0
    clicks = []

    class FakeAudioContext {
      get currentTime() {
        return currentTime
      }
      destination = {} as AudioDestinationNode
      resume = vi.fn().mockResolvedValue(undefined)
      close = vi.fn().mockResolvedValue(undefined)
      createGain() {
        return {
          gain: {
            setValueAtTime: vi.fn(),
            exponentialRampToValueAtTime: vi.fn(),
          },
          connect: vi.fn().mockReturnThis(),
        }
      }
      createOscillator() {
        const osc = {
          frequency: { value: 0 },
          connect: vi.fn().mockReturnThis(),
          start: vi.fn((when: number) => {
            clicks.push({ when, freq: osc.frequency.value })
          }),
          stop: vi.fn(),
        }
        return osc
      }
    }

    vi.stubGlobal('AudioContext', FakeAudioContext)
  })

  afterEach(() => {
    vi.useRealTimers()
    if (originalAudioContext) {
      vi.stubGlobal('AudioContext', originalAudioContext)
    } else {
      vi.unstubAllGlobals()
    }
  })

  function collectBeats(beatsPerBar: number, beatUnit: number, count: number): ScheduledClick[] {
    const metronome = new Metronome({
      getBpm: () => 120,
      getVolume: () => 0.5,
      getBeatsPerBar: () => beatsPerBar,
      getBeatUnit: () => beatUnit,
    })
    metronome.start()
    while (clicks.length < count) {
      currentTime += 0.25
      vi.advanceTimersByTime(25)
    }
    metronome.dispose()
    return clicks.slice(0, count)
  }

  it('accents beat 1 of 4/4 at quarter-note intervals (0.5s at 120 BPM)', () => {
    const out = collectBeats(4, 4, 5)
    expect(out.map((c) => c.freq)).toEqual([1500, 1000, 1000, 1000, 1500])
    expect(out[1]!.when - out[0]!.when).toBeCloseTo(0.5, 5)
  })

  it('supports odd time signatures like 7/8 with eighth-note beat duration (0.25s at 120 BPM)', () => {
    const out = collectBeats(7, 8, 8)
    expect(out.map((c) => c.freq)).toEqual([1500, 1000, 1000, 1000, 1000, 1000, 1000, 1500])
    expect(out[1]!.when - out[0]!.when).toBeCloseTo(0.25, 5)
  })

  it('supports sixteenth-note signatures like 11/16 (0.125s at 120 BPM)', () => {
    const out = collectBeats(11, 16, 12)
    expect(out.map((c) => c.freq)).toEqual([
      1500, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1500,
    ])
    expect(out[1]!.when - out[0]!.when).toBeCloseTo(0.125, 5)
  })

  it('supports irrational denominators like 5/6 (1/3s at 120 BPM)', () => {
    const out = collectBeats(5, 6, 6)
    expect(out.map((c) => c.freq)).toEqual([1500, 1000, 1000, 1000, 1000, 1500])
    expect(out[1]!.when - out[0]!.when).toBeCloseTo(0.5 * (4 / 6), 5)
  })
})
