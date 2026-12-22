import { beforeEach, describe, expect, it } from 'vitest'
import { useGraphStore } from '../../state/graphStore'
import type { Preset } from '../../presets/types'
import { dropExtraLoopers, whyNotAdd } from './onePerRig'

describe('one Looper per rig', () => {
  beforeEach(() => useGraphStore.getState().loadGraph([], [], 1, false))

  it('the store keeps the first and hands back its id', () => {
    const { addBlock } = useGraphStore.getState()
    const first = addBlock('looper', 0, 0)
    const { edges } = useGraphStore.getState()
    expect(addBlock('looper', 0, 1)).toBe(first)
    expect(useGraphStore.getState().blocks).toHaveLength(1)
    expect(useGraphStore.getState().edges).toEqual(edges)
  })

  it('is on in every scene, so that a scene change never mutes the loop', () => {
    const id = useGraphStore.getState().addBlock('looper', 0, 0)
    for (const scene of useGraphStore.getState().scenes) {
      expect(scene.blocks[id]?.bypass ?? false).toBe(false)
    }
  })

  it('says why a second cannot be added, and only for the Looper', () => {
    expect(whyNotAdd('looper', [])).toBeNull()
    expect(whyNotAdd('looper', [{ kind: 'looper' }])).toMatch(/can hold one/)
    expect(whyNotAdd('delay', [{ kind: 'delay' }])).toBeNull()
  })

  it('an imported preset with two keeps the first, and its signal path', () => {
    const block = (id: string, kind: string, col: number) => ({ id, kind, row: 0, col, params: {} })
    const edge = (id: string, from: string, to: string) => ({
      id,
      from: { blockId: from, port: 0 },
      to: { blockId: to, port: 0 },
    })
    const preset = {
      blocks: [block('a', 'looper', 0), block('b', 'looper', 1), block('c', 'delay', 2)],
      edges: [edge('1', 'a', 'b'), edge('2', 'b', 'c')],
    } as unknown as Preset
    const kept = dropExtraLoopers(preset)
    expect(kept.blocks.map((b) => b.id)).toEqual(['a', 'c'])
    expect(kept.edges).toEqual([edge('2', 'a', 'c')])
    const fine = { ...preset, blocks: [preset.blocks[0]!, preset.blocks[2]!] }
    expect(dropExtraLoopers(fine)).toBe(fine)
  })
})
