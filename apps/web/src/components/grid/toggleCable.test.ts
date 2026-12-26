// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import { OUT_RAIL, jack } from '../../engine/gridConfig'
import { useGraphStore, type BlockInstance } from '../../state/graphStore'
import { canCableTo, toggleCable } from './toggleCable'

const block = (id: string, kind: BlockInstance['kind'], row: number, col: number) => ({
  id,
  kind,
  row,
  col,
  params: {},
})
const cables = () =>
  useGraphStore
    .getState()
    .edges.map((e) => `${e.from.blockId}->${e.to.blockId}:${e.to.port}`)
    .sort()

describe('toggleCable', () => {
  beforeEach(() => {
    useGraphStore
      .getState()
      .loadGraph(
        [block('a', 'eq', 0, 0), block('b', 'eq', 1, 0), block('m', 'mixer', 0, 2)],
        [],
        1,
        false,
      )
  })

  it('connects, and disconnects on a second tap', () => {
    toggleCable(jack('a'), jack(OUT_RAIL))
    expect(cables()).toEqual(['a->OUT:0'])
    toggleCable(jack('a'), jack(OUT_RAIL))
    expect(cables()).toEqual([])
  })

  it('replaces the cable of an input that is taken', () => {
    toggleCable(jack('a'), jack(OUT_RAIL))
    toggleCable(jack('m'), jack(OUT_RAIL))
    expect(cables()).toEqual(['m->OUT:0'])
  })

  it('uses the next free input of a Mixer', () => {
    toggleCable(jack('a'), jack('m'))
    toggleCable(jack('b'), jack('m'))
    expect(cables()).toEqual(['a->m:0', 'b->m:1'])
  })

  it('never runs a cable back up the grid', () => {
    expect(canCableTo(useGraphStore.getState(), jack('m'), 'a')).toBe(false)
    toggleCable(jack('m'), jack('a'))
    expect(cables()).toEqual([])
  })
})
