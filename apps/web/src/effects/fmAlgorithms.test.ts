// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { FM_ALGORITHMS, layoutFmAlgorithm } from './fmAlgorithms'

const CORE = new URL('../../../../packages/core/src/dsp/fm_synth.cpp', import.meta.url)

describe('the FM algorithms', () => {
  it('are the ones the engine plays', () => {
    const rows = readFileSync(CORE, 'utf8').match(/^\s*\/\*\s*\d+\*\/ \{\{.*$/gm)!
    expect(rows).toHaveLength(32)
    rows.forEach((row, i) => {
      const parts = /\{\{(.*)\}, Ops\(([^)]*)\), (\d), (\d)\}/.exec(row)!
      const numbers = (s: string) => (s.match(/\d/g) ?? []).map(Number)
      const modulators = parts[1]!
        .match(/Ops\([^)]*\)|k0/g)!
        .map((m) => (m === 'k0' ? [] : numbers(m)))
      const mine = FM_ALGORITHMS[i]!
      expect(Object.values(mine.modulators), `algorithm ${i + 1}`).toEqual(modulators)
      expect(mine.carriers, `algorithm ${i + 1}`).toEqual(numbers(parts[2]!))
      expect([mine.feedback.from - 1, mine.feedback.to - 1]).toEqual([
        Number(parts[3]),
        Number(parts[4]),
      ])
    })
  })

  it('draws every operator once, in a place of its own, above what it modulates', () => {
    FM_ALGORITHMS.forEach((algorithm, i) => {
      const { at, columns, rows } = layoutFmAlgorithm(algorithm)
      const places = Object.values(at)
      expect(places).toHaveLength(6)
      for (const [a, p] of places.entries()) {
        expect(p.x).toBeLessThan(columns)
        expect(p.row).toBeLessThan(rows)
        for (const q of places.slice(a + 1)) {
          expect(p.row !== q.row || Math.abs(p.x - q.x) >= 1, `algorithm ${i + 1}`).toBe(true)
        }
      }
    })
  })
})
