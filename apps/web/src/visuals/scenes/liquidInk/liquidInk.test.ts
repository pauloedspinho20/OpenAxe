import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { CUSTOM, liquidInk } from './definition'
import { PALETTES, oklchToHex, randomPalette, toOklab } from './palettes'

const HEX = /^#[0-9a-f]{6}$/

describe('liquid ink definition', () => {
  it('exposes every curated palette plus Custom', () => {
    const param = liquidInk.params.find((p) => p.key === 'palette')
    const values = param?.type === 'select' ? param.options.map((o) => o.value) : []
    expect(values).toEqual([...Object.keys(PALETTES), CUSTOM])
  })

  it('requires no scene rebuilds for any parameter', () => {
    const rebuild = liquidInk.params.filter((p) => p.rebuild).map((p) => p.key)
    expect(rebuild).toEqual([])
  })
})

describe('liquid ink palettes', () => {
  it('stores valid hex strings for every curated palette', () => {
    expect(Object.keys(PALETTES).length).toBe(20)
    for (const [name, p] of Object.entries(PALETTES)) {
      expect(p.stops, name).toHaveLength(7)
      for (const hex of [...p.stops, p.accent, p.deep, p.light]) {
        expect(hex, name).toMatch(HEX)
      }
    }
  })

  it('converts black and white to OKLab endpoints', () => {
    const black = toOklab('#000000', new THREE.Vector3())
    expect(black.x).toBeCloseTo(0, 4)
    expect(black.y).toBeCloseTo(0, 4)
    expect(black.z).toBeCloseTo(0, 4)

    const white = toOklab('#ffffff', new THREE.Vector3())
    expect(white.x).toBeCloseTo(1, 3)
    expect(Math.abs(white.y)).toBeLessThan(1e-3)
    expect(Math.abs(white.z)).toBeLessThan(1e-3)
  })

  it('clamps out-of-gamut OKLCH chroma into valid sRGB hex', () => {
    expect(oklchToHex(0.7, 0.5, 1.2)).toMatch(HEX)
    expect(oklchToHex(0.15, 0.05, 0)).toMatch(HEX)
  })

  it('generates deterministic valid random palettes', () => {
    let i = 0
    const seq = [0.2, 0.7, 0.5, 0.4, 0.6, 0.3, 0.8, 0.1, 0.9]
    const rand = () => seq[i++ % seq.length]!
    const palette = randomPalette(rand)
    expect(palette.stops).toHaveLength(7)
    for (const hex of [...palette.stops, palette.accent, palette.deep, palette.light]) {
      expect(hex).toMatch(HEX)
    }
  })
})
