import { describe, expect, it } from 'vitest'
import { FramingMonitor, framingHint, meanBrightness } from './framing'
import type { Point3D, VisionFrame } from './types'

const pt = (x: number, y = 0.4): Point3D => ({ x, y, z: 0 })
const face = (width: number) => ({
  landmarks: [pt(0.5 - width / 2), pt(0.5 + width / 2)],
  blendshapes: {},
  yaw: 0,
  pitch: 0,
  roll: 0,
  score: 1,
})
const pose = (width: number) => ({
  landmarks: Array.from({ length: 33 }, (_, i) =>
    pt(i === 11 ? 0.5 + width / 2 : i === 12 ? 0.5 - width / 2 : 0.5),
  ),
  score: 1,
})
const hand = { landmarks: [pt(0.5)], handedness: 'Left' as const, score: 1 }
const frame = (f: Partial<VisionFrame>): VisionFrame => ({
  timestampMs: 0,
  hands: [hand],
  face: null,
  pose: null,
  ...f,
})

describe('camera position help', () => {
  it('is quiet for a seated player', () => {
    expect(framingHint(frame({ face: face(0.12), pose: pose(0.35) }), 110, ['hands'])).toBe('good')
  })

  it('names what is wrong', () => {
    const all = ['hands', 'face', 'pose'] as const
    expect(framingHint(frame({ face: face(0.12) }), 15, all)).toBe('tooDark')
    expect(framingHint(frame({ hands: [] }), 50, all)).toBe('tooDark')
    expect(framingHint(frame({ hands: [] }), 110, all)).toBe('notSeen')
    expect(framingHint(frame({ face: face(0.5) }), 110, all)).toBe('tooClose')
    expect(framingHint(frame({ face: face(0.03) }), 110, all)).toBe('tooFar')
    expect(framingHint(frame({ pose: pose(0.8) }), 110, all)).toBe('tooClose')
    expect(framingHint(frame({ pose: pose(0.1) }), 110, all)).toBe('tooFar')
    expect(framingHint(frame({ face: face(0.12), hands: [] }), null, all)).toBe('handsHidden')
  })

  it('does not ask for hands when nothing uses them', () => {
    expect(framingHint(frame({ face: face(0.12), hands: [] }), 110, ['face'])).toBe('good')
  })

  it('ignores a moment, and shows what lasts', () => {
    const m = new FramingMonitor()
    expect(m.update('handsHidden')).toBeNull()
    expect(m.update('good')).toBeNull()
    for (let i = 0; i < 3; i++) expect(m.update('handsHidden')).toBeNull()
    expect(m.update('handsHidden')).toBe('handsHidden')
    expect(m.update('good')).toBe('handsHidden')
  })

  it('measures brightness', () => {
    expect(meanBrightness([255, 255, 255, 255, 0, 0, 0, 255])).toBeCloseTo(127.5)
  })
})
