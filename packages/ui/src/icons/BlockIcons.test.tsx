import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { BlockIcon, type BlockKind } from './BlockIcons'

// A record, so that a new kind fails the typecheck until it is listed here.
const KINDS: Record<BlockKind, true> = {
  amp: true,
  'amp-cab': true,
  cab: true,
  pedal: true,
  outboard: true,
  space: true,
  mixer: true,
  send: true,
  return: true,
  'noise-gate': true,
  compressor: true,
  'multiband-compressor': true,
  eq: true,
  chorus: true,
  flanger: true,
  phaser: true,
  tremolo: true,
  delay: true,
  reverb: true,
  'ring-mod': true,
  filter: true,
  'pitch-shifter': true,
  'granular-delay': true,
  rotary: true,
  synth: true,
  'fm-synth': true,
  'poly-synth': true,
  looper: true,
}

// How many numbers each SVG path command takes, or a multiple of it.
const ARITY: Record<string, number> = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 }

/** The first malformed command of a path, or null. jsdom draws nothing, so it accepts any path. */
function badCommand(d: string): string | null {
  for (const [command, letter, args] of d.matchAll(/([a-z])([^a-z]*)/gi)) {
    const count = args.match(/[+-]?(?:\d+\.?\d*|\.\d+)/g)?.length ?? 0
    const arity = ARITY[letter.toLowerCase()]
    const ok = arity === 0 ? count === 0 : arity > 0 && count > 0 && count % arity === 0
    if (!ok) return command
  }
  return null
}

describe('BlockIcon', () => {
  it.each(Object.keys(KINDS) as BlockKind[])('draws %s with well-formed paths', (kind) => {
    const { container } = render(<BlockIcon kind={kind} />)
    const svg = container.querySelector('svg')
    expect(svg?.childElementCount).toBeGreaterThan(0)
    for (const path of container.querySelectorAll('path')) {
      expect(badCommand(path.getAttribute('d') ?? '')).toBeNull()
    }
  })

  it('catches a move with no coordinates (#400)', () => {
    expect(badCommand('M1 12h22M12 v13')).toBe('M12 ')
  })
})
