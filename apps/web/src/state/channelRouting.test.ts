import { describe, expect, it } from 'vitest'
import {
  buildInputChannelOptions,
  buildOutputChannelOptions,
  MAX_EXPOSED_CHANNELS,
  minRequiredChannels,
  parseChannelSelection,
} from './channelRouting'

describe('channelRouting', () => {
  it('parses legacy 2-ch and multi-channel tokens accurately', () => {
    expect(parseChannelSelection('l')).toEqual({ kind: 'mono', ch: 0 })
    expect(parseChannelSelection('r')).toEqual({ kind: 'mono', ch: 1 })
    expect(parseChannelSelection('sum')).toEqual({ kind: 'sum', chL: 0, chR: 1 })
    expect(parseChannelSelection('stereo')).toEqual({ kind: 'stereo', chL: 0, chR: 1 })
    expect(parseChannelSelection('ch3')).toEqual({ kind: 'mono', ch: 2 })
    expect(parseChannelSelection('ch4')).toEqual({ kind: 'mono', ch: 3 })
    expect(parseChannelSelection('pair3-4')).toEqual({ kind: 'stereo', chL: 2, chR: 3 })
    expect(parseChannelSelection('invalid')).toEqual({ kind: 'stereo', chL: 0, chR: 1 })
  })

  it('computes minimum required channels for a selection', () => {
    expect(minRequiredChannels('l')).toBe(2)
    expect(minRequiredChannels('stereo')).toBe(2)
    expect(minRequiredChannels('ch3')).toBe(3)
    expect(minRequiredChannels('pair3-4')).toBe(4)
    expect(minRequiredChannels('pair7-8')).toBe(8)
  })

  it('builds 2-ch options preserving existing labels', () => {
    expect(buildInputChannelOptions(2)).toEqual([
      { value: 'l', label: 'Ch 1' },
      { value: 'r', label: 'Ch 2' },
      { value: 'stereo', label: 'Stereo' },
      { value: 'sum', label: 'Ch 1+2' },
    ])
    expect(buildOutputChannelOptions(2)).toEqual([
      { value: 'stereo', label: 'Stereo (Ch 1+2)' },
      { value: 'l', label: 'Ch 1 (Mono)' },
      { value: 'r', label: 'Ch 2 (Mono)' },
      { value: 'sum', label: 'Ch 1+2 (Mono)' },
    ])
  })

  it('expands 4-ch and 8-ch options and clamps at MAX_EXPOSED_CHANNELS', () => {
    const in4 = buildInputChannelOptions(4)
    expect(in4).toContainEqual({ value: 'ch3', label: 'Ch 3' })
    expect(in4).toContainEqual({ value: 'ch4', label: 'Ch 4' })
    expect(in4).toContainEqual({ value: 'pair3-4', label: 'Stereo (Ch 3+4)' })

    const out4 = buildOutputChannelOptions(4)
    expect(out4).toContainEqual({ value: 'pair3-4', label: 'Stereo (Ch 3+4)' })
    expect(out4).toContainEqual({ value: 'ch3', label: 'Ch 3 (Mono)' })
    expect(out4).toContainEqual({ value: 'ch4', label: 'Ch 4 (Mono)' })

    const out8 = buildOutputChannelOptions(8)
    expect(out8).toContainEqual({ value: 'pair7-8', label: 'Stereo (Ch 7+8)' })
    expect(out8).toContainEqual({ value: 'ch8', label: 'Ch 8 (Mono)' })

    const clamped = buildOutputChannelOptions(64)
    expect(clamped.some((o) => o.value === `ch${MAX_EXPOSED_CHANNELS}`)).toBe(true)
    expect(clamped.some((o) => o.value === `ch${MAX_EXPOSED_CHANNELS + 1}`)).toBe(false)
  })
})
