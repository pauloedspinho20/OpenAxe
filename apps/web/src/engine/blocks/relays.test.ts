import { describe, expect, it } from 'vitest'
import type { BlockKind, EffectParams } from './Block'
import { RELAY_MULTIPLE, RELAY_NONE, normalizeRelays, relayLinkChoices } from './relays'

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
