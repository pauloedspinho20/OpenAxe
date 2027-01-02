import { describe, expect, it } from 'vitest'
import { BLOCK_OPTIONS, BLOCK_KIND_LABELS, blockInstanceLabel } from './blockOptions'

describe('blockOptions grouping (issue #274)', () => {
  it('moves the Neural Amp Modeler kinds into their own group, including Cab', () => {
    const nam = BLOCK_OPTIONS.filter((o) => o.group === 'Neural Amp Modeler').map((o) => o.kind)
    // `space` is not in ALL_BLOCK_OPTIONS in this branch (palette still compiles it,
    // but the option was removed from the presentational list), so the filtered
    // NAM group is pedal/amp/amp-cab/cab/outboard only. Keep the assertion aligned with
    // the current presentational set rather than the compiled set.
    expect(nam).toEqual(['pedal', 'amp', 'amp-cab', 'cab', 'outboard'])
  })

  it('lists the groups in order, with the synths in their own', () => {
    expect([...new Set(BLOCK_OPTIONS.map((o) => o.group))]).toEqual([
      'Neural Amp Modeler',
      'Core',
      'Synthesizers',
      'Effects',
    ])
    const synths = BLOCK_OPTIONS.filter((o) => o.group === 'Synthesizers')
    expect(synths.map((o) => o.kind)).toEqual(['synth', 'poly-synth', 'fm-synth'])
  })

  it('keeps Mixer and the Send/Return relays in Core', () => {
    const core = BLOCK_OPTIONS.filter((o) => o.group === 'Core').map((o) => o.kind)
    // EQ was moved from Effects → Core in this branch (see blockOptions.ts).
    expect(core).toEqual(['mixer', 'send', 'return', 'eq', 'looper'])
  })

  it('labels the Send/Return and Synth kinds for the palette', () => {
    expect(BLOCK_KIND_LABELS['send']).toBe('Send')
    expect(BLOCK_KIND_LABELS['return']).toBe('Return')
    expect(BLOCK_KIND_LABELS['synth']).toBe('Synth')
    expect(BLOCK_KIND_LABELS['poly-synth']).toBe('P-Synth')
    expect(BLOCK_KIND_LABELS['fm-synth']).toBe('FM Synth')
  })

  it('numbers placed relays only once two or more of a kind exist (#566)', () => {
    const s1 = { id: 'a', kind: 'send' as const, params: { relayLink: 1 } }
    const s2 = { id: 'b', kind: 'send' as const, params: { relayLink: 2 } }
    const r1 = { id: 'c', kind: 'return' as const, params: { relayLink: 1, relayIndex: 1 } }
    const eq = { id: 'd', kind: 'eq' as const, params: {} }
    expect(blockInstanceLabel(s1, [s1, r1])).toBe('Send')
    expect(blockInstanceLabel(r1, [s1, r1])).toBe('Return')
    expect(blockInstanceLabel(s2, [s1, s2, r1])).toBe('Send 2')
    expect(blockInstanceLabel(r1, [s1, s2, r1])).toBe('Return')
    expect(blockInstanceLabel(eq, [eq])).toBe('EQ')
  })
})
