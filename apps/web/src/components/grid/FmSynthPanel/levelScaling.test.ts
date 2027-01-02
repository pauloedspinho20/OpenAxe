// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { fmLevelScaling } from './levelScaling'

const s = {
  breakPoint: 39,
  leftDepth: 99,
  rightDepth: 50,
  leftCurve: '+lin',
  rightCurve: '-exp',
} as const

describe('fmLevelScaling', () => {
  it("leaves the break point alone and follows each side's curve away from it", () => {
    expect(fmLevelScaling(56, s)).toBe(0)
    expect(fmLevelScaling(56 - 36, s)).toBe((12 * 99 * 329) >> 12)
    expect(fmLevelScaling(56 + 36, s)).toBe(-((16 * 50 * 329) >> 15))
  })

  it('uses the same exponential curve as the engine', () => {
    const core = readFileSync(
      new URL('../../../../../../packages/core/src/dsp/fm_synth.cpp', import.meta.url),
      'utf8',
    )
    const table = core
      .match(/kExpScale\b[^{]*\{([^}]*)\}/)![1]!
      .match(/\d+/g)!
      .map(Number)
    expect(table).toHaveLength(33)
    const steep = { ...s, rightDepth: 99, rightCurve: '+exp' } as const
    table.forEach((value, group) =>
      expect(fmLevelScaling(56 + group * 3, steep)).toBe((value * 99 * 329) >> 15),
    )
  })
})
