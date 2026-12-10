// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import {
  SYNTH_MIDI_SCHEDULE_MS,
  forwardSynthMidi,
  isSynthMidiMessage,
  messageAgeMs,
  scheduleOffsetFrames,
  setSynthMidiSink,
} from './synthMidi'

describe('synth MIDI scheduling (#593)', () => {
  it('places a fresh message the fixed window ahead', () => {
    expect(scheduleOffsetFrames(0, 48000)).toBe((SYNTH_MIDI_SCHEDULE_MS * 48000) / 1000)
    expect(scheduleOffsetFrames(0, 44100, 10)).toBe(441)
  })

  it('subtracts the age, so delivery jitter becomes a fixed latency', () => {
    // Two notes played 10 ms apart but delivered together keep their spacing.
    const early = scheduleOffsetFrames(4, 48000, 10)
    const late = scheduleOffsetFrames(1, 48000, 10)
    expect(early).toBe(288)
    expect(late - early).toBe(144) // 3 ms at 48 kHz
  })

  it('plays a message older than the window as soon as possible', () => {
    expect(scheduleOffsetFrames(25, 48000, 10)).toBe(0)
  })

  it('treats bad input as "now"', () => {
    expect(scheduleOffsetFrames(Number.NaN, 48000)).toBe(0)
    expect(scheduleOffsetFrames(0, 0)).toBe(0)
    expect(scheduleOffsetFrames(-5, 48000, 10)).toBe(480) // negative age clamps to 0
  })

  it('derives the age from the event timestamp', () => {
    expect(messageAgeMs(100, 104.5)).toBeCloseTo(4.5)
    expect(messageAgeMs(0, 50)).toBe(0) // missing timestamp
    expect(messageAgeMs(200, 150)).toBe(0) // clock skew: never negative
    expect(messageAgeMs(Number.NaN, 50)).toBe(0)
  })
})

describe('synth MIDI forwarding (#593)', () => {
  it('passes channel messages, stop and reset; drops clock, sensing and SysEx', () => {
    expect(isSynthMidiMessage(new Uint8Array([0x90, 60, 1]))).toBe(true)
    expect(isSynthMidiMessage(new Uint8Array([0xef, 0, 64]))).toBe(true)
    expect(isSynthMidiMessage(new Uint8Array([0xfc]))).toBe(true)
    expect(isSynthMidiMessage(new Uint8Array([0xff]))).toBe(true)
    expect(isSynthMidiMessage(new Uint8Array([0xf8]))).toBe(false)
    expect(isSynthMidiMessage(new Uint8Array([0xfe]))).toBe(false)
    expect(isSynthMidiMessage(new Uint8Array([0xf0, 1, 0xf7]))).toBe(false)
    expect(isSynthMidiMessage(new Uint8Array([]))).toBe(false)
  })

  it('delivers to the registered sink only, and unregistering is scoped', () => {
    const first = vi.fn()
    const second = vi.fn()
    const unregisterFirst = setSynthMidiSink(first)
    forwardSynthMidi(new Uint8Array([0x90, 60, 100]), 5)
    expect(first).toHaveBeenCalledWith(new Uint8Array([0x90, 60, 100]), 5)

    const unregisterSecond = setSynthMidiSink(second)
    unregisterFirst() // stale: must not clear the newer sink
    forwardSynthMidi(new Uint8Array([0x80, 60, 0]), 6)
    expect(second).toHaveBeenCalledTimes(1)
    expect(first).toHaveBeenCalledTimes(1)

    unregisterSecond()
    forwardSynthMidi(new Uint8Array([0x90, 61, 100]), 7)
    expect(second).toHaveBeenCalledTimes(1)
  })
})
