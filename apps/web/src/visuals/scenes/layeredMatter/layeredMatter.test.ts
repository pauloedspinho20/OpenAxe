import { describe, expect, it } from 'vitest'

import { layeredMatter } from './definition'
import { nextScale } from '../../engine/gpuBudget'
import { LAYER_WIDTH, buildLayers } from './layers'
import { PALETTES } from './palettes'
import { SHAPES } from './shapes'

describe('layered matter definition', () => {
  it('only rebuilds for the ray step counts, so shapes can morph', () => {
    const rebuild = layeredMatter.params.filter((p) => p.rebuild).map((p) => p.key)
    expect(rebuild).toEqual(['raySteps', 'reflectionSteps'])
  })

  it('offers every shape', () => {
    const shape = layeredMatter.params.find((p) => p.key === 'shape')
    const values = shape?.type === 'select' ? shape.options.map((o) => o.value) : []
    expect(values).toEqual(Object.keys(SHAPES))
  })
})

describe('nextScale', () => {
  it('drops when the GPU is late, rises when it has room, else holds', () => {
    expect(nextScale(0.8, 20, 1)).toBeLessThan(0.8)
    expect(nextScale(0.8, 3, 1)).toBeGreaterThan(0.8)
    expect(nextScale(0.8, 10, 1)).toBe(0.8)
  })

  it('stays between the floor and the chosen scale', () => {
    expect(nextScale(0.42, 200, 1)).toBe(0.4)
    expect(nextScale(0.98, 1, 1)).toBe(1)
  })
})

describe('buildLayers', () => {
  const build = (gold: number) => {
    const out = new Uint8Array(LAYER_WIDTH * 4)
    buildLayers(Object.values(PALETTES)[0]!, 11, gold, out)
    return out
  }
  const metal = (out: Uint8Array) => out.filter((v, i) => i % 4 === 3 && v === 255).length

  it('is stable, with a metal heart', () => {
    expect(build(0.5)).toEqual(build(0.5))
    expect(build(0)[Math.floor(LAYER_WIDTH * 0.8) * 4 + 3]).toBe(255)
  })

  it('lays more metal as gold goes up', () => {
    expect(metal(build(1))).toBeGreaterThan(metal(build(0)))
  })
})
