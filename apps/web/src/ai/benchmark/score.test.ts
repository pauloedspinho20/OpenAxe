import { describe, expect, it } from 'vitest'
import type { RigBlueprint } from '../blueprint'
import { RIG_CASES } from './cases'
import { scoreRig } from './score'

const caseOf = (id: string) => RIG_CASES.find((c) => c.id === id)!
const failed = (id: string, rig: RigBlueprint) =>
  scoreRig(caseOf(id), rig)
    .filter((c) => !c.ok)
    .map((c) => c.what)

const twoAmps = (channels: ('A' | 'B')[]): RigBlueprint => ({
  name: 'R',
  blocks: [
    {
      id: 'amp',
      kind: 'amp-cab',
      channelQueries: { A: 'Peavey 5150', B: 'Marshall JCM 900' },
    },
  ],
  scenes: channels.map((amp, i) => ({ name: `S${i}`, on: ['amp'], channels: { amp } })),
})

describe('rig benchmark', () => {
  it('has the prompts the plan asks for', () => {
    const count = (group: string) => RIG_CASES.filter((c) => c.group === group).length
    expect(
      ['chain', 'more-chain', 'paths', 'more-paths', 'refine', 'more-refine', 'misfit'].map(count),
    ).toEqual([10, 7, 12, 10, 5, 10, 3])
    expect(new Set(RIG_CASES.map((c) => c.id)).size).toBe(57)
    expect(RIG_CASES.filter((c) => c.group === 'paths' && /bass/i.test(c.prompt)).length).toBe(6)
    // Only a refine starts from a rig, and none is right before anything changed.
    for (const c of RIG_CASES) {
      expect(Boolean(c.start)).toBe(/refine/.test(c.group))
      if (c.start) expect(scoreRig(c, c.start).every((x) => x.ok)).toBe(false)
    }
  })

  it('looks at the amp each scene plays', () => {
    expect(failed('chain-2-amps', twoAmps(['A', 'B']))).toEqual([])
    expect(failed('chain-2-amps', twoAmps(['A', 'A']))).toHaveLength(4)
    expect(failed('chain-2-amps', twoAmps(['A']))).toContain('2 scenes')
  })

  it('counts amps in a row as wrong', () => {
    const rig: RigBlueprint = {
      name: 'R',
      blocks: [
        { id: 'a', kind: 'amp-cab', assetQuery: 'Peavey 5150' },
        { id: 'b', kind: 'amp-cab', assetQuery: 'Marshall JCM 900' },
      ],
      scenes: [
        { name: '1', on: ['a', 'b'] },
        { name: '2', on: ['b'] },
      ],
    }
    expect(failed('chain-2-amps', rig)).toContain('no amp into another amp')
  })

  it('knows which path a block is on, and that a muted one is not heard', () => {
    const rig = (paths: number[] | undefined): RigBlueprint => ({
      name: 'R',
      paths: [{ name: 'Ampeg' }, { name: 'Darkglass' }],
      blocks: [
        { id: 'svt', kind: 'amp-cab', path: 1, assetQuery: 'Ampeg SVT' },
        { id: 'dg', kind: 'pedal', path: 2, assetQuery: 'Darkglass B7K' },
      ],
      scenes: [
        { name: '1', on: ['svt', 'dg'] },
        { name: '2', on: ['svt', 'dg'], ...(paths && { paths }) },
      ],
    })
    expect(failed('paths-bass-scene-solo', rig([1]))).toEqual([])
    expect(failed('paths-bass-scene-solo', rig(undefined))).toHaveLength(1)
  })
})
