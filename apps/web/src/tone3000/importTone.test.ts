import { describe, expect, it } from 'vitest'
import { pickToneModel, toneSnapshot } from './importTone'
import type { Tone, Tone3000Model } from './types'

const model = (id: number, architecture_version: '1' | '2' | 'custom', size: string) =>
  ({ id, architecture_version, size }) as Tone3000Model

describe('pickToneModel', () => {
  it('takes Architecture 2 first, then standard size, then the first listed', () => {
    const a1 = model(1, '1', 'standard')
    const nano = model(2, '2', 'nano')
    const lite = model(3, '2', 'lite')
    const standard = model(4, '2', 'Standard')
    expect(pickToneModel([a1, nano, lite, standard])).toBe(standard)
    expect(pickToneModel([a1, nano, lite])).toBe(nano)
    expect(pickToneModel([model(5, 'custom', ''), a1])).toBe(a1)
    expect(pickToneModel([])).toBeUndefined()
  })
})

describe('toneSnapshot', () => {
  it('flattens makes and tags, and leaves a snapshot as it is', () => {
    const tone = { id: 1, makes: [{ name: 'Boss' }], tags: [{ name: 'metal' }] } as unknown as Tone
    const snapshot = toneSnapshot(tone)
    expect(snapshot).toMatchObject({ makes: ['Boss'], tags: ['metal'], images: null, sizes: [] })
    expect(toneSnapshot(snapshot)).toEqual(snapshot)
  })
})
