import { describe, expect, it } from 'vitest'
import type { BlockKind, EffectParams } from './Block'
import {
  RELAY_MULTIPLE,
  RELAY_NONE,
  autoLinkBus,
  channelsUsedBy,
  decodeRelayHardware,
  keyChoices,
  normalizeRelays,
  parseRelayHardwareValue,
  relayHardwareLabel,
  relayHardwareValue,
  relayLinkChoices,
  usesRelayHardware,
} from './relays'

const b = (id: string, kind: string, params: EffectParams = {}) => ({
  id,
  kind: kind as BlockKind,
  params,
})

describe('normalizeRelays', () => {
  it('returns modern, well-numbered blocks unchanged (same objects)', () => {
    const blocks = [
      b('s', 'send', { relayLink: 1 }),
      b('r', 'return', { relayLink: 1, relayIndex: 1 }),
      b('e', 'eq', { gain: 1 }),
    ]
    const out = normalizeRelays(blocks)
    out.forEach((block, i) => expect(block).toBe(blocks[i]))
  })

  it('renumbers duplicate or missing Send buses above the highest in use', () => {
    const out = normalizeRelays([
      b('a', 'send', { relayLink: 3 }),
      b('b', 'send', { relayLink: 3 }),
      b('c', 'send'),
    ])
    expect(out.map((x) => x.params.relayLink)).toEqual([3, 4, 5])
  })

  it('unlinks a Return whose bus no Send owns and repairs its index', () => {
    const out = normalizeRelays([
      b('s', 'send', { relayLink: 1 }),
      b('r1', 'return', { relayLink: 7, relayIndex: 2 }),
      b('r2', 'return', { relayLink: 1, relayIndex: 2 }),
    ])
    expect(out[1]!.params).toEqual({ relayLink: 0, relayIndex: 2 })
    expect(out[2]!.params).toEqual({ relayLink: 1, relayIndex: 3 })
  })
})

describe('relayLinkChoices', () => {
  const s1 = b('s1', 'send', { relayLink: 1 })
  const s2 = b('s2', 'send', { relayLink: 2 })
  const r1 = b('r1', 'return', { relayLink: 2, relayIndex: 1 })
  const r2 = b('r2', 'return', { relayLink: 0, relayIndex: 2 })

  it('lists the Sends a Return can read, numbered, with None first', () => {
    const { value, options } = relayLinkChoices(r1, [s1, s2, r1, r2])
    expect(value).toBe('s2')
    expect(options.map((o) => o.label)).toEqual(['None', 'Send 1', 'Send 2'])
    expect(relayLinkChoices(r2, [s1, s2, r1, r2]).value).toBe(RELAY_NONE)
  })

  it('lists the Returns a Send can feed and shows its current one', () => {
    const { value, options } = relayLinkChoices(s2, [s1, s2, r1, r2])
    expect(value).toBe('r1')
    expect(options.map((o) => o.label)).toEqual(['None', 'Return 1', 'Return 2'])
    expect(relayLinkChoices(s1, [s1, s2, r1, r2]).value).toBe(RELAY_NONE)
  })

  it('summarises a fan-out as a disabled entry', () => {
    const fan = b('r2', 'return', { relayLink: 2, relayIndex: 2 })
    const { value, options } = relayLinkChoices(s2, [s1, s2, r1, fan])
    expect(value).toBe(RELAY_MULTIPLE)
    expect(options.at(-1)).toEqual({
      value: RELAY_MULTIPLE,
      label: 'Return 1, Return 2',
      disabled: true,
    })
  })
})

describe('relay hardware I/O (#566)', () => {
  it('decodes mono channels and pairs like the core', () => {
    expect(decodeRelayHardware(0)).toBeNull()
    expect(decodeRelayHardware(3)).toEqual({ left: 2, right: 2 })
    expect(decodeRelayHardware(16)).toEqual({ left: 15, right: 15 })
    expect(decodeRelayHardware(17)).toBeNull()
    expect(decodeRelayHardware(103)).toEqual({ left: 2, right: 3 })
    expect(decodeRelayHardware(115)).toEqual({ left: 14, right: 15 })
    for (const bad of [100, 116, -1, 2.5]) expect(decodeRelayHardware(bad)).toBeNull()
  })

  it('labels a code per side and round-trips select values', () => {
    expect(relayHardwareLabel(3, 'send')).toBe('Interface out 3')
    expect(relayHardwareLabel(103, 'return')).toBe('Interface in 3+4')
    expect(parseRelayHardwareValue(relayHardwareValue(105))).toBe(105)
    expect(parseRelayHardwareValue('s1')).toBeNull()
    expect(parseRelayHardwareValue('hw:999')).toBeNull()
  })

  it('knows which channels the main routing uses', () => {
    expect([...channelsUsedBy('stereo')]).toEqual([0, 1])
    expect([...channelsUsedBy('ch3')]).toEqual([2])
    expect([...channelsUsedBy('pair5-6')]).toEqual([4, 5])
  })

  const s1 = b('s1', 'send', { relayLink: 1 })
  const r1 = b('r1', 'return', { relayLink: 1, relayIndex: 1 })
  const four = { channels: 4, used: new Set([0, 1]) }

  it('lists interface channels only for a device with more than two', () => {
    expect(
      relayLinkChoices(s1, [s1, r1], { channels: 2, used: new Set([0, 1]) }).options,
    ).toHaveLength(2)
    const { options } = relayLinkChoices(s1, [s1, r1], four)
    expect(options.map((o) => o.label)).toEqual([
      'None',
      'Return',
      'Interface out 1 (main)',
      'Interface out 2 (main)',
      'Interface out 3',
      'Interface out 4',
      'Interface out 1+2 (main)',
      'Interface out 3+4',
    ])
    expect(options.filter((o) => o.disabled).length).toBe(3)
    // No interface in the plugin: no entries.
    expect(relayLinkChoices(s1, [s1, r1]).options).toHaveLength(2)
  })

  it("shows a relay's interface channel, and a fan-out to Returns plus the interface", () => {
    const hwReturn = b('r1', 'return', { relayLink: 0, relayIndex: 1, relayHardware: 103 })
    expect(relayLinkChoices(hwReturn, [s1, hwReturn], four).value).toBe('hw:103')
    const both = b('s1', 'send', { relayLink: 1, relayHardware: 3 })
    expect(relayLinkChoices(both, [both, r1], four).value).toBe(RELAY_MULTIPLE)
    const only = b('s1', 'send', { relayLink: 1, relayHardware: 3 })
    expect(relayLinkChoices(only, [only], four).value).toBe('hw:3')
  })

  it('keeps a code the device lacks, disabled', () => {
    const far = b('s1', 'send', { relayLink: 1, relayHardware: 9 })
    const { value, options } = relayLinkChoices(far, [far], four)
    expect(value).toBe('hw:9')
    expect(options.at(-1)).toEqual({
      value: 'hw:9',
      label: 'Interface out 9 (unavailable)',
      disabled: true,
    })
  })

  it('never auto-links a new Return to a Send on the interface', () => {
    const hw = b('s1', 'send', { relayLink: 1, relayHardware: 3 })
    expect(autoLinkBus([hw])).toBe(0)
    expect(usesRelayHardware([hw], 'out')).toBe(true)
    expect(usesRelayHardware([hw], 'in')).toBe(false)
  })
})

describe('keys (#723)', () => {
  it('drops a key whose Send is gone, and leaves a good one alone', () => {
    const good = b('c', 'compressor', { relayLink: 1 })
    const out = normalizeRelays([
      b('s', 'send', { relayLink: 1 }),
      good,
      b('g', 'noise-gate', { relayLink: 5, range: -80 }),
    ])
    expect(out[1]).toBe(good)
    expect(out[2]!.params).toEqual({ relayLink: 0, range: -80 })
  })

  it('never auto-links a new Return to a Send that is a key', () => {
    const blocks = [b('s', 'send', { relayLink: 1 }), b('g', 'noise-gate', { relayLink: 1 })]
    expect(autoLinkBus(blocks)).toBe(0)
  })

  it('lists the Sends, and disables those the block feeds, through a Return too', () => {
    const blocks = [
      b('g', 'noise-gate', { relayLink: 1 }),
      b('s1', 'send', { relayLink: 1 }),
      b('s2', 'send', { relayLink: 2 }),
      b('r', 'return', { relayLink: 2, relayIndex: 1 }),
      b('s3', 'send', { relayLink: 3 }),
    ]
    const cable = (from: string, to: string) => ({ from: { blockId: from }, to: { blockId: to } })
    const { value, options } = keyChoices(blocks[0]!, blocks, [cable('g', 's2'), cable('r', 's3')])
    expect(value).toBe('s1')
    expect(options).toEqual([
      { value: RELAY_NONE, label: 'Own input' },
      { value: 's1', label: 'Send 1' },
      { value: 's2', label: 'Send 2 (after this block)', disabled: true },
      { value: 's3', label: 'Send 3 (after this block)', disabled: true },
    ])
  })
})
