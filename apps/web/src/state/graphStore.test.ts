// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useGraphStore, type BlockInstance, type EdgeInstance } from './graphStore'
import { useSettingsStore } from './settingsStore'
import { placementMark, replaceKeepingPlaced } from './placedBlocks'
import { NAM_MODEL_KINDS } from '../engine/blocks/blockRegistry'
import { jack } from '../engine/gridConfig'

function block(id: string, kind: string, row: number, col: number): BlockInstance {
  return { id, kind: kind as BlockInstance['kind'], row, col, params: {} }
}

function edge(id: string, from: string, to: string, toPort = 0): EdgeInstance {
  return { id, from: { blockId: from, port: 0 }, to: { blockId: to, port: toPort } }
}

function loadGraph(blocks: BlockInstance[], edges: EdgeInstance[]) {
  useGraphStore.getState().loadGraph(blocks, edges, 1, false)
}

/**
 * addBlock returns null only for a duplicate Send/Return kind (strictly 1:1,
 * issue #274) - these tests never add those, so the id is always present.
 */
function addBlock(kind: BlockInstance['kind'], row: number, col: number): string {
  const id = useGraphStore.getState().addBlock(kind, row, col)
  if (id === null) throw new Error(`addBlock('${kind}') refused`)
  return id
}

/** Compact projection of the current edge list, e.g. ['A->B', 'IN->A']. */
function edgeSummary(): string[] {
  return useGraphStore
    .getState()
    .edges.map((e) => `${e.from.blockId}->${e.to.blockId}`)
    .sort()
}

/** Assert the edge list equals exactly these pairs (order-insensitive - ids are random). */
function expectEdges(...pairs: string[]) {
  expect(edgeSummary()).toEqual([...pairs].sort())
}

describe('graphStore', () => {
  beforeEach(() => {
    useGraphStore.setState({
      blocks: [],
      edges: [],
      masterLevel: 1,
      masterMuted: false,
      tunerMuted: false,
    })
  })

  it('starts empty at unity master level, unmuted', () => {
    const state = useGraphStore.getState()
    expect(state.blocks).toEqual([])
    expect(state.edges).toEqual([])
    expect(state.masterLevel).toBe(1)
    expect(state.masterMuted).toBe(false)
    expect(state.tunerMuted).toBe(false)
  })

  it('addBlock appends a block with empty params at the given position', () => {
    const id = addBlock('compressor', 1, 2)
    const block = useGraphStore.getState().blocks.find((b) => b.id === id)
    expect(block).toEqual({ id, kind: 'compressor', row: 1, col: 2, params: {} })
  })

  // ── Send/Return relays (issue #274) ─────────────────────────────────────

  const relay = (id: string) => useGraphStore.getState().blocks.find((b) => b.id === id)!.params

  it('places any number of Sends, each on the next bus (#566)', () => {
    const a = addBlock('send', 0, 1)
    const b = addBlock('send', 1, 1)
    expect(relay(a)).toEqual({ relayLink: 1 })
    expect(relay(b)).toEqual({ relayLink: 2 })
  })

  it('links a new Return to the newest Send no Return reads yet', () => {
    const a = addBlock('send', 0, 1)
    const b = addBlock('send', 1, 1)
    const r1 = addBlock('return', 0, 4)
    const r2 = addBlock('return', 1, 4)
    const r3 = addBlock('return', 2, 4)
    expect(relay(r1)).toEqual({ relayLink: 2, relayIndex: 1 })
    expect(relay(r2)).toEqual({ relayLink: 1, relayIndex: 2 })
    // Every Send is taken: the third starts unlinked.
    expect(relay(r3)).toEqual({ relayLink: 0, relayIndex: 3 })
    expect([a, b]).toHaveLength(2)
  })

  it('keeps relay numbers stable when one is deleted, and unlinks orphaned Returns', () => {
    const a = addBlock('send', 0, 1)
    const b = addBlock('send', 1, 1)
    const r = addBlock('return', 0, 4) // reads b (bus 2)
    useGraphStore.getState().removeBlock(b)
    expect(relay(a)).toEqual({ relayLink: 1 })
    expect(relay(r)).toEqual({ relayLink: 0, relayIndex: 1 })
    // The next Send takes bus 2 again but does not re-attach the old Return.
    const c = addBlock('send', 2, 1)
    expect(relay(c)).toEqual({ relayLink: 2 })
    expect(relay(r).relayLink).toBe(0)
  })

  it('setSendDestination points one Return at the Send and unlinks the others', () => {
    const s = addBlock('send', 0, 1)
    const r1 = addBlock('return', 0, 4) // auto-linked to s
    const r2 = addBlock('return', 1, 4)
    useGraphStore.getState().setReturnSource(r2, s) // fan-out
    expect(relay(r1).relayLink).toBe(1)
    expect(relay(r2).relayLink).toBe(1)
    useGraphStore.getState().setSendDestination(s, r2)
    expect(relay(r1).relayLink).toBe(0)
    expect(relay(r2).relayLink).toBe(1)
    useGraphStore.getState().setSendDestination(s, null)
    expect(relay(r2).relayLink).toBe(0)
  })

  it('setReturnSource links or unlinks a Return', () => {
    const s1 = addBlock('send', 0, 1)
    const s2 = addBlock('send', 1, 1)
    const r = addBlock('return', 0, 4)
    useGraphStore.getState().setReturnSource(r, s1)
    expect(relay(r).relayLink).toBe(1)
    useGraphStore.getState().setReturnSource(r, null)
    expect(relay(r).relayLink).toBe(0)
    expect(relay(s2).relayLink).toBe(2)
  })

  it('setRelayHardware gives a relay one destination: the interface (#566)', () => {
    const s = addBlock('send', 0, 1)
    const r = addBlock('return', 0, 4) // auto-linked to s
    const store = () => useGraphStore.getState()
    store().setRelayHardware(s, 103)
    expect(relay(s).relayHardware).toBe(103)
    expect(relay(r).relayLink).toBe(0) // the Send left its Return
    store().setSendDestination(s, r) // back to the Return
    expect(relay(s).relayHardware).toBe(0)
    expect(relay(r).relayLink).toBe(1)
    store().setRelayHardware(r, 4)
    expect(relay(r)).toMatchObject({ relayLink: 0, relayHardware: 4 })
    store().setReturnSource(r, s)
    expect(relay(r)).toMatchObject({ relayLink: 1, relayHardware: 0 })
    store().setRelayHardware(r, 999) // invalid code: ignored
    expect(relay(r).relayHardware).toBe(0)
  })

  it('a Return put on an interface input starts muted; a bus unmutes it (#566)', () => {
    const s = addBlock('send', 0, 1)
    const r = addBlock('return', 0, 4)
    const store = () => useGraphStore.getState()
    store().setRelayHardware(r, 2)
    expect(relay(r).relayMuted).toBe(1)
    store().setRelayMuted(r, false)
    store().setBlockParams(r, { relayLatencyMs: 4.2 })
    store().setRelayHardware(r, 2) // same input: stays unmuted, keeps its round trip
    expect(relay(r)).toMatchObject({ relayMuted: 0, relayLatencyMs: 4.2 })
    store().setRelayHardware(r, 3) // another input: muted again, old round trip dropped
    expect(relay(r).relayMuted).toBe(1)
    expect(relay(r).relayLatencyMs).toBeUndefined()
    store().setReturnSource(r, s)
    expect(relay(r)).toMatchObject({ relayLink: 1, relayHardware: 0, relayMuted: 0 })
    store().setRelayHardware(s, 3) // a Send on the interface is never muted
    expect(relay(s).relayMuted).toBeUndefined()
  })

  it('delay compensation needs a measurement and ends with the loop (#566)', () => {
    const s = addBlock('send', 0, 1)
    const r = addBlock('return', 0, 4)
    const store = () => useGraphStore.getState()
    store().setRelayHardware(r, 2)
    store().setRelayCompensation(r, true) // nothing measured yet
    expect(relay(r).relayCompensationMs).toBe(0)
    store().setBlockParams(r, { relayLatencyMs: 3.5 })
    store().setRelayCompensation(r, true)
    expect(relay(r).relayCompensationMs).toBe(3.5)
    store().setRelayHardware(r, 4) // another input: alignment off
    expect(relay(r).relayCompensationMs).toBe(0)
    store().setBlockParams(r, { relayLatencyMs: 3.5, relayCompensationMs: 3.5 })
    store().setReturnSource(r, s) // back on a bus: off
    expect(relay(r).relayCompensationMs).toBe(0)
  })

  it('migrates legacy send-1..return-2 kinds on loadGraph', () => {
    loadGraph(
      [
        block('s2', 'send-2' as never, 0, 1),
        block('s1', 'send-1' as never, 1, 1),
        block('r1', 'return-1' as never, 1, 4),
        block('r2', 'return-2' as never, 0, 4),
      ],
      [],
    )
    const blocks = useGraphStore.getState().blocks
    expect(blocks.map((b) => [b.id, b.kind, b.params.relayLink])).toEqual([
      ['s2', 'send', 2],
      ['s1', 'send', 1],
      ['r1', 'return', 1],
      ['r2', 'return', 2],
    ])
    expect(blocks.map((b) => b.params.relayIndex)).toEqual([undefined, undefined, 1, 2])
  })

  it('does not auto-wire a Send/Return block - its single jack is placed by hand', () => {
    addBlock('send', 0, 1)
    expect(useGraphStore.getState().edges).toEqual([])
    addBlock('return', 0, 3)
    expect(useGraphStore.getState().edges).toEqual([])
  })

  // ── Semi-auto wiring (see autoWireEdges) ───────────────────────────────

  it('auto-wires the very first block to both the IN and OUT rails', () => {
    const id = addBlock('compressor', 1, 2)
    expectEdges(`IN->${id}`, `${id}->OUT`)
  })

  it('splices a new block into the middle of a cable that straddles its column', () => {
    loadGraph([block('a', 'compressor', 0, 1), block('b', 'eq', 0, 3)], [edge('ab', 'a', 'b')])
    const id = addBlock('noise-gate', 0, 2)
    expectEdges(`a->${id}`, `${id}->b`)
  })

  it('extends a chain right of the last block (OUT rail counts as an endpoint)', () => {
    loadGraph([block('a', 'compressor', 0, 2)], [edge('ao', 'a', 'OUT')])
    const id = addBlock('eq', 0, 5)
    expectEdges(`a->${id}`, `${id}->OUT`)
  })

  it('extends a chain left of the first block (IN rail counts as an endpoint)', () => {
    loadGraph([block('a', 'compressor', 0, 2)], [edge('ia', 'IN', 'a')])
    const id = addBlock('eq', 0, 0)
    expectEdges(`IN->${id}`, `${id}->a`)
  })

  it('splices the cable whose endpoints are on the row nearest the new cell', () => {
    loadGraph(
      [block('top', 'compressor', 0, 1), block('bottom', 'eq', 1, 2)],
      [edge('top-out', 'top', 'OUT'), edge('bottom-out', 'bottom', 'OUT')],
    )
    const id = addBlock('delay', 1, 4)
    expectEdges('top->OUT', `bottom->${id}`, `${id}->OUT`)
  })

  it('anchors an otherwise-orphaned block to IN when OUT is already taken', () => {
    loadGraph([block('a', 'compressor', 0, 7)], [edge('ao', 'a', 'OUT')])
    const id = addBlock('eq', 0, 2)
    expectEdges('a->OUT', `IN->${id}`)
  })

  it('connects a fresh unconnected pair by hand on a custom graph', () => {
    loadGraph([block('a', 'compressor', 0, 0), block('b', 'eq', 0, 1)], [])
    const ok = useGraphStore.getState().connect(jack('a'), jack('b'))
    expect(ok.ok).toBe(true)
    expect(useGraphStore.getState().edges).toHaveLength(1)
  })

  // ── Mutations ──────────────────────────────────────────────────────────

  it('removeBlock splices the chain: deleting a middle block reconnects prev -> next', () => {
    loadGraph(
      [block('a', 'compressor', 0, 0), block('b', 'eq', 0, 1)],
      [edge('ia', 'IN', 'a'), edge('ab', 'a', 'b'), edge('bo', 'b', 'OUT')],
    )
    useGraphStore.getState().removeBlock('a')

    const state = useGraphStore.getState()
    expect(state.blocks.map((x) => x.id)).toEqual(['b'])
    expect(edgeSummary()).toEqual(['IN->b', 'b->OUT'])
  })

  it('removeBlock splices a middle block between two real blocks', () => {
    loadGraph(
      [block('a', 'compressor', 0, 0), block('b', 'eq', 0, 1), block('c', 'delay', 0, 2)],
      [edge('ia', 'IN', 'a'), edge('ab', 'a', 'b'), edge('bc', 'b', 'c'), edge('co', 'c', 'OUT')],
    )
    useGraphStore.getState().removeBlock('b')

    const state = useGraphStore.getState()
    expect(state.blocks.map((x) => x.id)).toEqual(['a', 'c'])
    expect(edgeSummary()).toEqual(['IN->a', 'a->c', 'c->OUT'])
  })

  it('removeBlock with only one side connected drops without splicing', () => {
    loadGraph(
      [block('a', 'compressor', 0, 0), block('b', 'eq', 0, 1)],
      [edge('ia', 'IN', 'a'), edge('ab', 'a', 'b')],
    )
    useGraphStore.getState().removeBlock('b')

    const state = useGraphStore.getState()
    expect(state.blocks.map((x) => x.id)).toEqual(['a'])
    expect(edgeSummary()).toEqual(['IN->a'])
  })

  it('setBlockParams merges into existing params rather than replacing them', () => {
    const id = addBlock('compressor', 0, 0)
    useGraphStore.getState().setBlockParams(id, { drive: 0.8 })
    useGraphStore.getState().setBlockParams(id, { tone: 9000 })

    const block = useGraphStore.getState().blocks.find((b) => b.id === id)
    expect(block?.params).toEqual({ drive: 0.8, tone: 9000 })
  })

  it('setBlockParams on one block never touches another block sharing the same param key', () => {
    loadGraph([block('a', 'compressor', 0, 0), block('b', 'compressor', 0, 1)], [])
    useGraphStore.getState().setBlockParams('a', { drive: 0.9 })

    const blocks = useGraphStore.getState().blocks
    expect(blocks.find((x) => x.id === 'a')?.params).toEqual({ drive: 0.9 })
    expect(blocks.find((x) => x.id === 'b')?.params).toEqual({})
  })

  it('setBlockBypass sets the flag only on the targeted block', () => {
    loadGraph([block('a', 'compressor', 0, 0), block('b', 'eq', 0, 1)], [])
    useGraphStore.getState().setBlockBypass('a', true)

    const blocks = useGraphStore.getState().blocks
    expect(blocks.find((x) => x.id === 'a')?.bypass).toBe(true)
    expect(blocks.find((x) => x.id === 'b')?.bypass).toBeUndefined()
  })

  it('connect adds a valid forward edge and rejects an invalid one', () => {
    loadGraph([block('a', 'compressor', 0, 0), block('b', 'eq', 0, 1)], [])

    const ok = useGraphStore.getState().connect(jack('a'), jack('b'))
    expect(ok.ok).toBe(true)

    const bad = useGraphStore.getState().connect(jack('b'), jack('a'))
    expect(bad.ok).toBe(false)
    expect(useGraphStore.getState().edges).toHaveLength(1)
  })

  it('disconnect removes exactly the named edge', () => {
    loadGraph([block('a', 'compressor', 0, 0), block('b', 'eq', 0, 1)], [edge('ab', 'a', 'b')])
    useGraphStore.getState().disconnect('ab')
    expect(useGraphStore.getState().edges).toEqual([])
  })

  it('disconnectConnections removes every cable out of an output jack', () => {
    loadGraph(
      [block('a', 'compressor', 0, 0), block('b', 'eq', 0, 1), block('c', 'delay', 0, 2)],
      [edge('ab', 'a', 'b'), edge('ac', 'a', 'c')],
    )
    useGraphStore.getState().disconnectConnections(jack('a', 0), 'out')
    expect(useGraphStore.getState().edges).toEqual([])
  })

  it('disconnectConnections removes every cable into an input jack', () => {
    loadGraph(
      [block('a', 'compressor', 0, 0), block('b', 'eq', 0, 1), block('c', 'delay', 0, 3)],
      [edge('ab', 'a', 'b'), edge('cb', 'c', 'b')],
    )
    useGraphStore.getState().disconnectConnections(jack('b', 0), 'in')
    expect(useGraphStore.getState().edges).toEqual([])
  })

  it('moveBlock refuses to move a block somewhere its cable would go backward', () => {
    loadGraph([block('a', 'compressor', 0, 0), block('b', 'eq', 0, 1)], [edge('ab', 'a', 'b')])

    const result = useGraphStore.getState().moveBlock('a', 0, 5)

    expect(result.ok).toBe(false)
    expect(useGraphStore.getState().blocks.find((x) => x.id === 'a')?.col).toBe(0)
    expect(useGraphStore.getState().edges).toHaveLength(1)
  })

  it("moveBlock still allows a move within a block's cable column band", () => {
    loadGraph([block('a', 'compressor', 0, 1), block('b', 'eq', 0, 5)], [edge('ab', 'a', 'b')])

    const result = useGraphStore.getState().moveBlock('a', 1, 2)

    expect(result.ok).toBe(true)
    expect(useGraphStore.getState().blocks.find((x) => x.id === 'a')?.row).toBe(1)
    expect(useGraphStore.getState().blocks.find((x) => x.id === 'a')?.col).toBe(2)
    expect(useGraphStore.getState().edges).toHaveLength(1)
  })

  // ── Bug 3: place-block wiring prefers a neighbouring unconnected output ──

  it('wires a new block into an unconnected preceding output instead of the IN rail', () => {
    loadGraph([block('a', 'compressor', 0, 1)], [])
    const id = addBlock('eq', 0, 3)
    expectEdges(`a->${id}`, `${id}->OUT`)
  })

  it('prioritizes the preceding block in the same row over a nearer one on another row', () => {
    loadGraph([block('same-row', 'compressor', 1, 2), block('other-row', 'eq', 0, 5)], [])
    const id = addBlock('delay', 1, 4)
    expectEdges(`same-row->${id}`, `${id}->OUT`)
  })

  it('setMasterLevel, setMasterMuted and setTunerMuted set independent fields', () => {
    useGraphStore.getState().setMasterLevel(0.6)
    useGraphStore.getState().setMasterMuted(true)
    useGraphStore.getState().setTunerMuted(true)
    const state = useGraphStore.getState()
    expect(state.masterLevel).toBe(0.6)
    expect(state.masterMuted).toBe(true)
    expect(state.tunerMuted).toBe(true)
  })

  it('loadGraph replaces the entire graph atomically', () => {
    addBlock('compressor', 0, 0)
    const blocks = [{ id: 'x', kind: 'eq' as const, row: 2, col: 7, params: {} }]
    const edges: EdgeInstance[] = []
    useGraphStore.getState().loadGraph(blocks, edges, 0.8, true)

    const state = useGraphStore.getState()
    expect(state.blocks).toEqual(blocks)
    expect(state.masterLevel).toBe(0.8)
    expect(state.masterMuted).toBe(true)
  })

  it('setBlockParams and setMasterLevel skip notifying subscribers on unchanged values', () => {
    const id = addBlock('compressor', 0, 0)
    useGraphStore.getState().setBlockParams(id, { drive: 0.5 })
    useGraphStore.getState().setMasterLevel(0.75)

    const listener = vi.fn()
    const unsub = useGraphStore.subscribe(listener)
    try {
      useGraphStore.getState().setBlockParams(id, { drive: 0.5 })
      useGraphStore.getState().setMasterLevel(0.75)
      expect(listener).not.toHaveBeenCalled()
    } finally {
      unsub()
    }
  })
})

describe('phone grid edits', () => {
  const chain = () =>
    loadGraph(
      [block('A', 'compressor', 0, 0), block('B', 'eq', 0, 1), block('C', 'delay', 0, 2)],
      [edge('1', 'IN', 'A'), edge('2', 'A', 'B'), edge('3', 'B', 'C'), edge('4', 'C', 'OUT')],
    )
  const cell = (id: string) => {
    const b = useGraphStore.getState().blocks.find((x) => x.id === id)!
    return [b.row, b.col]
  }

  it('relocateBlock keeps the cables when they allow the move', () => {
    chain()
    const before = useGraphStore.getState().edges
    expect(useGraphStore.getState().relocateBlock('C', 2, 5).ok).toBe(true)
    expect(cell('C')).toEqual([2, 5])
    expect(useGraphStore.getState().edges).toBe(before)
  })

  it('relocateBlock takes a block out of the chain and joins it at the new place', () => {
    chain()
    expect(useGraphStore.getState().relocateBlock('A', 0, 5).ok).toBe(true)
    expectEdges('IN->B', 'B->C', 'C->A', 'A->OUT')
  })

  it('relocateBlock onto another block swaps the two and their cables', () => {
    chain()
    expect(useGraphStore.getState().relocateBlock('A', 0, 2).ok).toBe(true)
    expect(cell('A')).toEqual([0, 2])
    expect(cell('C')).toEqual([0, 0])
    expectEdges('IN->C', 'C->B', 'B->A', 'A->OUT')
  })

  it('relocateBlock refuses, and changes nothing, when a block joins several cables', () => {
    loadGraph(
      [
        block('A', 'eq', 0, 0),
        block('B', 'eq', 1, 0),
        block('M', 'mixer', 0, 2),
        block('Z', 'delay', 0, 3),
      ],
      [edge('1', 'A', 'M', 0), edge('2', 'B', 'M', 1), edge('3', 'M', 'Z')],
    )
    const before = useGraphStore.getState()
    expect(before.relocateBlock('M', 0, 6).ok).toBe(false)
    expect(before.relocateBlock('M', 0, 0).ok).toBe(false)
    expect(useGraphStore.getState().blocks).toBe(before.blocks)
    expect(useGraphStore.getState().edges).toBe(before.edges)
  })

  it('insertBlockAfter moves the rest along and joins the new block in one change', () => {
    chain()
    let changes = 0
    const stop = useGraphStore.subscribe(() => changes++)
    const added = useGraphStore.getState().insertBlockAfter('A', 'reverb')
    stop()
    if (!added.ok) throw new Error(added.reason)
    expect(changes).toBe(1)
    expect([cell('A'), cell(added.id), cell('B'), cell('C')]).toEqual([
      [0, 0],
      [0, 1],
      [0, 2],
      [0, 3],
    ])
    expectEdges('IN->A', `A->${added.id}`, `${added.id}->B`, 'B->C', 'C->OUT')
  })

  it('insertBlockAfter refuses when the grid is full to its end', () => {
    loadGraph([block('A', 'eq', 0, 0), block('B', 'eq', 0, 1), block('Z', 'eq', 0, 9)], [])
    expect(useGraphStore.getState().insertBlockAfter('A', 'reverb').ok).toBe(false)
    expect(useGraphStore.getState().insertBlockAfter('Z', 'reverb').ok).toBe(false)
    expect(useGraphStore.getState().blocks).toHaveLength(3)
  })
})

describe('scenes and relays (issue #712)', () => {
  beforeEach(() => {
    useGraphStore.getState().loadGraph([], [], 1, false)
  })
  afterEach(() => {
    useGraphStore.getState().loadGraph([], [], 1, false)
  })

  it('keeps a new hardware input muted in every scene, and its channel shared', () => {
    const g = () => useGraphStore.getState()
    const id = g().addBlock('return', 0, 0)
    g().setRelayHardware(id, 1)
    g().selectScene(4)
    expect(g().blocks[0]!.params).toMatchObject({ relayHardware: 1, relayMuted: 1 })
    // Unmuting is a choice for one scene.
    g().setRelayMuted(id, false)
    g().selectScene(0)
    expect(g().blocks[0]!.params).toMatchObject({ relayHardware: 1, relayMuted: 1 })
  })

  it('adds an effect bypassed in the other scenes, and an amp on in all of them', () => {
    const g = () => useGraphStore.getState()
    const effect = g().addBlock('chorus', 0, 0)
    const amp = g().addBlock('amp', 0, 1)
    g().selectScene(1)
    const bypass = (id: string) => g().blocks.find((b) => b.id === id)!.bypass ?? false
    expect([bypass(effect), bypass(amp)]).toEqual([true, false])
    g().removeBlock(effect)
    expect(g().scenes!.every((s) => !(effect in s.blocks))).toBe(true)
  })
})

describe('Match on new blocks (Settings → Sound, #723)', () => {
  const g = () => useGraphStore.getState()
  const params = (id: string) => g().blocks.find((b) => b.id === id)!.params

  beforeEach(() => {
    loadGraph([], [])
    useSettingsStore.setState({ matchNewBlocks: true })
  })
  afterEach(() => useSettingsStore.setState({ matchNewBlocks: false }))

  it('starts every kind that plays a capture with Match on, in every scene', () => {
    let row = 0
    for (const kind of NAM_MODEL_KINDS) {
      const id = addBlock(kind, row++, 0)
      expect(params(id), kind).toEqual({ match_level: 1 })
      for (const scene of g().scenes) expect(scene.blocks[id]!.params).toEqual({ match_level: 1 })
    }
  })

  it('does the same for a block inserted after another', () => {
    const cab = addBlock('cab', 0, 0)
    const added = g().insertBlockAfter(cab, 'amp')
    expect(added.ok && params(added.id)).toEqual({ match_level: 1 })
  })

  it('leaves other kinds alone', () => {
    expect(params(addBlock('cab', 0, 0))).toEqual({})
    expect(params(addBlock('delay', 1, 0))).toEqual({})
    expect(params(addBlock('send', 2, 0))).not.toHaveProperty('match_level')
  })

  it('does nothing while the setting is off', () => {
    useSettingsStore.setState({ matchNewBlocks: false })
    expect(params(addBlock('amp', 0, 0))).toEqual({})
  })

  it('leaves the blocks of a loaded preset as they were saved', () => {
    loadGraph([block('A', 'amp', 0, 0)], [])
    expect(params('A')).toEqual({})
  })

  it('keeps Match off on a block turned off while a preset loads', () => {
    const mark = placementMark()
    const id = addBlock('amp', 0, 0)
    g().setBlockParams(id, { match_level: 0 })
    replaceKeepingPlaced(useGraphStore, mark, () => loadGraph([], []))
    expect(params(id)).toEqual({ match_level: 0 })
  })
})
