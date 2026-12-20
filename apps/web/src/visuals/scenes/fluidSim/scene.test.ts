import { describe, expect, it } from 'vitest'

import { pointerToUv } from './scene'

describe('pointerToUv', () => {
  it('maps DOM top-left to QuadMesh UV (0, 0) and bottom-right to (1, 1)', () => {
    expect(pointerToUv(0, 0, 800, 600)).toEqual([0, 0])
    expect(pointerToUv(800, 600, 800, 600)).toEqual([1, 1])
    expect(pointerToUv(200, 150, 800, 600)).toEqual([0.25, 0.25])
  })

  it('produces a positive vertical delta when dragging downward', () => {
    const [, y0] = pointerToUv(100, 100, 800, 600)
    const [, y1] = pointerToUv(100, 250, 800, 600)
    expect(y1 - y0).toBeCloseTo(0.25)
  })

  it('guards against zero canvas dimensions', () => {
    expect(pointerToUv(0, 0, 0, 0)).toEqual([0, 0])
  })
})
