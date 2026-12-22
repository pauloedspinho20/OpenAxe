// @vitest-environment node
import { describe, expect, it } from 'vitest'

import { linkCount, rigAt, START_KEY, withRig, type ToneSection } from './tone'

const sections: ToneSection[] = [
  { key: START_KEY, label: 'Start', at: 0 },
  { key: 'bar:4', label: 'Verse', at: 4 },
  { key: 'bar:12', label: 'Chorus', at: 12 },
  { key: 'bar:20', label: 'Solo', at: 20 },
]

describe('song tone', () => {
  it('picks the preset and scene of the section playing, and keeps the old links', () => {
    const old = { scene: 7, sections: { [START_KEY]: 0 }, follow: true }
    const a = { presetId: 'a', scene: 0 }
    const b = { presetId: 'b', scene: 4 }
    let tone = withRig(withRig(old, START_KEY, a), 'bar:12', b)
    expect([rigAt(tone, sections, 5), rigAt(tone, sections, 25)]).toEqual([a, b])
    expect(tone).toMatchObject(old)
    tone = withRig(tone, 'bar:12', null)
    expect(rigAt(tone, sections, 25)).toEqual(a)
    expect(rigAt(old, sections, 25)).toBeNull()
    expect([linkCount(null), linkCount(old), linkCount(tone)]).toEqual([0, 0, 1])
  })
})
