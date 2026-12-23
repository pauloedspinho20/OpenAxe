import { describe, expect, it } from 'vitest'
import { createStereoDetector } from './stereoDetector'

describe('createStereoDetector', () => {
  it('is mono while both sides match, and stereo as soon as they differ', () => {
    const isStereo = createStereoDetector()
    expect(isStereo(0.5, 0.5, 0)).toBe(false)
    expect(isStereo(0.5, 0.49999, 50)).toBe(false)
    expect(isStereo(0.5, 0.4, 100)).toBe(true)
  })

  it('counts a centred source panned by 1% as stereo', () => {
    expect(createStereoDetector()(0.992, 1, 0)).toBe(true)
  })

  it('stays stereo through silence and short mono passages, not long ones', () => {
    const isStereo = createStereoDetector()
    isStereo(0.5, 0.1, 0)
    expect(isStereo(0, 0, 10_000)).toBe(true)
    expect(isStereo(0.5, 0.5, 10_100)).toBe(true)
    expect(isStereo(0.5, 0.5, 11_000)).toBe(true)
    expect(isStereo(0.5, 0.5, 12_100)).toBe(false)
  })
})
