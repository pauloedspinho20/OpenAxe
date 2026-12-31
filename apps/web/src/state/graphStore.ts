import { create } from 'zustand'
import { useEngineVersion } from './engineVersion'
import { notePlaced } from './placedBlocks'
import { useSettingsStore } from './settingsStore'
import { isOnePerRig } from '../engine/blocks/onePerRig'
import type { BlockKind, EffectParams } from '../engine/blocks/Block'
import { NAM_MODEL_KINDS, SEND_RETURN_KINDS } from '../engine/blocks/blockRegistry'
import {
  RELAY_COMPENSATION_KEY,
  RELAY_HARDWARE_KEY,
  RELAY_LATENCY_KEY,
  RELAY_LINK_KEY,
  RELAY_MUTED_KEY,
  decodeRelayHardware,
  initialRelayParams,
  isRelayKind,
  isReturnKind,
  isSendKind,
  normalizeRelays,
  relayHardwareOf,
  hasKeyInput,
  keyedBy,
  relayLinkOf,
  returnsReading,
} from '../engine/blocks/relays'
import { GRID_COLS, IN_RAIL, OUT_RAIL, jack, jackKey, type Jack } from '../engine/gridConfig'
import {
  canConnect,
  canMoveTo,
  type ConnectResult,
  type ValidatableBlock,
} from '../engine/graphValidation'
import type { PresetBlockChannel, PresetScene } from '../presets/types'
import {
  CHANNEL_COUNT,
  fillChannels,
  scenesOnChannels,
  showChannel,
  startChannels,
} from '../presets/channels'
import {
  completeScene,
  createScenes,
  currentScenes,
  shareRelayMutes,
  showScenes,
  startsOnInEveryScene,
  bypassInOtherScenes,
  copyBlockSettings,
  settingsOf,
} from '../presets/scenes'
import type { LoopLink } from '../looper/loopStore'

export interface BlockInstance {
  id: string
  kind: BlockKind
  row: number
  col: number
  /** Meaningful for the 11 effect kinds and the 5 NAM model kinds - Cab/Tone Stack/Mixer have no bypass concept. */
  bypass?: boolean
  params: EffectParams
  /** Looper: the saved loop that opens with the preset (issue #717). */
  loop?: LoopLink
  /** The channel `params` belong to, and the settings of all four (presets/channels.ts). */
  channel?: number
  channels?: (Pick<PresetBlockChannel, 'params'> | null)[]
}

export interface EdgeInstance {
  id: string
  from: Jack
  to: Jack
}

export type GraphConnectResult = { ok: true; id: string } | { ok: false; reason: string }

export interface GraphState {
  blocks: BlockInstance[]
  edges: EdgeInstance[]
  masterLevel: number
  masterMuted: boolean
  /** Programmatic output silence while the tuner dialog is open - separate from the user's saved mute. */
  tunerMuted: boolean
  /** The preset's eight scenes (issue #712). See presets/scenes.ts. */
  scenes: PresetScene[]
  /** The scene the blocks show and edits go to. */
  activeScene: number
  /** Whether model and cab blocks have channels; fixed while a rig is loaded (issue #730). */
  hasChannels: boolean

  /** Put a block on another of its channels, in the current scene. */
  selectChannel: (id: string, channel: number) => void
  /** Replace the settings of some channels, or empty those (null) that no scene is on. */
  setChannels: (id: string, contents: ReadonlyMap<number, EffectParams | null>) => void
  /** Show another scene; edits to the one being left are kept. */
  selectScene: (scene: number) => void
  updateScene: (scene: number, change: Partial<Omit<PresetScene, 'blocks'>>) => void
  /** Put a copied scene over another one. */
  pasteScene: (scene: number, copied: PresetScene) => void
  swapScenes: (a: number, b: number) => void
  /** Give other scenes this block's current settings (issue #712). */
  copyBlockToScenes: (id: string, scenes: readonly number[], withBypass: boolean) => void
  bypassBlockInOtherScenes: (id: string) => void
  /** Place a block, under a given id only to put back one that already had it. */
  addBlock: (kind: BlockKind, row: number, col: number, id?: string) => string
  removeBlock: (id: string) => void
  moveBlock: (id: string, row: number, col: number) => ConnectResult
  /**
   * Move a block anywhere on the grid, as a phone drag does: to a free cell, out of
   * its place in the chain if it has to be, or onto another block to swap the two.
   */
  relocateBlock: (id: string, row: number, col: number) => ConnectResult
  /** Put a new block right after another, between it and all that it feeds. */
  insertBlockAfter: (afterId: string, kind: BlockKind) => GraphConnectResult
  setBlockParams: (id: string, params: EffectParams) => void
  /** The saved loop that opens with the preset, or null for none. */
  setBlockLoop: (id: string, loop: LoopLink | null) => void
  setBlockBypass: (id: string, bypass: boolean) => void
  /**
   * Point a Send at one Return (issue #566): that Return reads this Send and
   * any other Return that read it is unlinked. `null` unlinks every Return
   * reading the Send.
   */
  setSendDestination: (sendId: string, returnId: string | null) => void
  /** Point a Return at a Send, or `null` to unlink it. */
  setReturnSource: (returnId: string, sendId: string | null) => void
  /** Make a gate or compressor listen to a Send, or to its own input (null). Issue #723. */
  setKeySource: (blockId: string, sendId: string | null) => void
  /**
   * Put a relay on an audio-interface channel (a RELAY_HARDWARE_KEY code, 0 =
   * none) - issue #566. One destination per select: a Send's Returns are
   * unlinked, a Return stops reading its bus.
   */
  setRelayHardware: (relayId: string, code: number) => void
  /** Mute or unmute a relay's output (issue #566). */
  setRelayMuted: (relayId: string, muted: boolean) => void
  /**
   * Turn delay compensation for a hardware Return on (using its measured
   * round trip) or off (issue #566). Ignored without a measurement.
   */
  setRelayCompensation: (returnId: string, enabled: boolean) => void
  connect: (from: Jack, to: Jack) => GraphConnectResult
  disconnect: (edgeId: string) => void
  disconnectConnections: (jack: Jack, side: 'in' | 'out') => void
  setMasterLevel: (level: number) => void
  setMasterMuted: (muted: boolean) => void
  setTunerMuted: (muted: boolean) => void
  /** Replace the whole graph at once - preset load. */
  loadGraph: (
    blocks: BlockInstance[],
    edges: EdgeInstance[],
    masterLevel: number,
    masterMuted: boolean,
    saved?: { scenes?: PresetScene[]; activeScene?: number; hasChannels?: boolean | undefined },
  ) => void
}

function toValidatable(blocks: BlockInstance[]): Map<string, ValidatableBlock> {
  const map = new Map<string, ValidatableBlock>()
  for (const b of blocks) map.set(b.id, { id: b.id, kind: b.kind, col: b.col })
  return map
}

function relayMutes(state: GraphState, blocks: BlockInstance[]): { scenes: PresetScene[] } {
  return { scenes: shareRelayMutes(state.blocks, blocks, state.scenes) }
}

function newEdgeId(): string {
  return crypto.randomUUID()
}

function blockTo(blockId: string, port = 0): Jack {
  return { blockId, port }
}

/**
 * Semi-auto wiring for a freshly placed block (see addBlock). Rules, applied
 * in order:
 *
 * 1. First block ever - anchor it to both rails: IN -> block -> OUT.
 * 2. Input: connect to the nearest preceding block's *unconnected* output,
 *    prioritizing the block in the same row, then the closest column. This
 *    is what keeps a new block chained after its neighbour instead of being
 *    anchored to the grid's IN rail - IN is only used when no such
 *    unconnected output exists to the left.
 * 3. Otherwise splice: a cable that straddles the new cell's column gets cut
 *    in half so the new block sits between its endpoints (this also extends a
 *    chain left/right of the ends, since the IN/OUT rails count as
 *    endpoints). Best candidate is the one with endpoints nearest the new
 *    cell's row, ties broken by the tightest column span.
 * 4. Output: anchor to the OUT rail, each add validated so an OUT jack
 *    already taken by another chain never breaks the add.
 *
 * Returns the complete next edge list; addBlock applies it in one `set`.
 */
function autoWireEdges(
  prevBlocks: BlockInstance[],
  nextBlocks: BlockInstance[],
  edges: EdgeInstance[],
  newId: string,
  row: number,
  col: number,
): EdgeInstance[] {
  const colOf = (blockId: string): number => {
    if (blockId === IN_RAIL) return -1
    if (blockId === OUT_RAIL) return GRID_COLS
    return nextBlocks.find((b) => b.id === blockId)?.col ?? GRID_COLS
  }
  const rowOf = (blockId: string): number => nextBlocks.find((b) => b.id === blockId)?.row ?? -1

  if (prevBlocks.length === 0) {
    return [
      { id: newEdgeId(), from: jack(IN_RAIL), to: blockTo(newId) },
      { id: newEdgeId(), from: blockTo(newId), to: jack(OUT_RAIL) },
    ]
  }

  const validatable = toValidatable(nextBlocks)
  const next: EdgeInstance[] = [...edges]
  const mayConnect = (from: Jack, to: Jack) => canConnect(validatable, next, from, to).ok

  // 2. Preferred input: a preceding block with an unconnected output - same
  //    row first (weight 1000 dominates), then nearest (largest column).
  const usedOut = new Set(edges.map((e) => e.from.blockId))
  let bestIn: string | null = null
  let bestInScore = Infinity
  for (const b of nextBlocks) {
    if (b.id === newId || b.col >= col || usedOut.has(b.id)) continue
    const score = (b.row === row ? 0 : 1) * 1000 - b.col
    if (score < bestInScore) {
      bestInScore = score
      bestIn = b.id
    }
  }

  // 3. Otherwise splice a cable straddling the new column.
  let bestEdge: EdgeInstance | null = null
  let bestEdgeScore = Infinity
  for (const edge of edges) {
    if (!(colOf(edge.from.blockId) < col && col < colOf(edge.to.blockId))) continue
    const fromRow = rowOf(edge.from.blockId)
    const toRow = rowOf(edge.to.blockId)
    const rowDist =
      (fromRow < 0 ? 0 : Math.abs(fromRow - row)) + (toRow < 0 ? 0 : Math.abs(toRow - row))
    const score = rowDist * 1000 + (colOf(edge.to.blockId) - colOf(edge.from.blockId))
    if (score < bestEdgeScore) {
      bestEdgeScore = score
      bestEdge = edge
    }
  }

  if (bestEdge) {
    return next
      .filter((e) => e.id !== bestEdge!.id)
      .concat(
        { id: newEdgeId(), from: bestEdge.from, to: blockTo(newId) },
        { id: newEdgeId(), from: blockTo(newId), to: bestEdge.to },
      )
  }

  // 2b. Wire the input to the chosen preceding block, or the IN rail only if
  //     no unconnected output exists anywhere to the left.
  const inSource = bestIn ? blockTo(bestIn) : jack(IN_RAIL)
  if (mayConnect(inSource, blockTo(newId))) {
    next.push({ id: newEdgeId(), from: inSource, to: blockTo(newId) })
  } else if (!bestIn && mayConnect(jack(IN_RAIL), blockTo(newId))) {
    next.push({ id: newEdgeId(), from: jack(IN_RAIL), to: blockTo(newId) })
  }

  // 4. Output to the OUT rail (validated).
  if (mayConnect(blockTo(newId), jack(OUT_RAIL))) {
    next.push({ id: newEdgeId(), from: blockTo(newId), to: jack(OUT_RAIL) })
  }
  return next
}

/**
 * The cables once block `id` is gone, with the chain joined back together. `blocks`
 * is without it. Every outgoing cable is re-anchored to an incoming source, validated
 * like any hand-drawn cable. Single-in/single-out is the common case (one new cable);
 * a fan-out (one in, many out) re-anchors each branch to the same source; many-in (a
 * Mixer) can only feed a single-input target once, so the first valid source wins and
 * the rest are dropped. A side with no cables (chain end, Send/Return half-jack) joins
 * nothing.
 */
function joinAround(blocks: BlockInstance[], edges: EdgeInstance[], id: string): EdgeInstance[] {
  const incoming = edges.filter((e) => e.to.blockId === id)
  const outgoing = edges.filter((e) => e.from.blockId === id)
  const next = edges.filter((e) => e.from.blockId !== id && e.to.blockId !== id)
  const validatable = toValidatable(blocks)
  for (const out of outgoing) {
    const source = incoming.find((e) => canConnect(validatable, next, e.from, out.to).ok)
    if (source) next.push({ id: newEdgeId(), from: source.from, to: out.to })
  }
  return next
}

type RelocationPlan =
  { ok: true; blocks: BlockInstance[]; edges: EdgeInstance[] } | { ok: false; reason: string }

/** What relocateBlock would do, so a drag can show whether a cell takes the block. */
export function planRelocation(
  { blocks, edges }: Pick<GraphState, 'blocks' | 'edges'>,
  id: string,
  row: number,
  col: number,
): RelocationPlan {
  const block = blocks.find((b) => b.id === id)
  if (!block) return { ok: false, reason: 'Unknown block' }
  const other = blocks.find((b) => b.id !== id && b.row === row && b.col === col)
  if (other) return planSwap(blocks, edges, block, other)

  const moved = blocks.map((b) => (b.id === id ? { ...b, row, col } : b))
  const move = canMoveTo(toValidatable(blocks), edges, id, col)
  if (move.ok) return { ok: true, blocks: moved, edges }
  if (SEND_RETURN_KINDS.has(block.kind)) return move
  if (
    edges.filter((e) => e.to.blockId === id).length > 1 ||
    edges.filter((e) => e.from.blockId === id).length > 1
  ) {
    return {
      ok: false,
      reason: 'This block joins several cables, so it stays between the blocks it is wired to',
    }
  }
  // Out of its place in the chain, and into the one at the new cell.
  const others = blocks.filter((b) => b.id !== id)
  const joined = joinAround(others, edges, id)
  return { ok: true, blocks: moved, edges: autoWireEdges(others, moved, joined, id, row, col) }
}

/** Two blocks trade cells, and each takes over the other's cables. */
function planSwap(
  blocks: BlockInstance[],
  edges: EdgeInstance[],
  a: BlockInstance,
  b: BlockInstance,
): RelocationPlan {
  const swapped = blocks.map((x) =>
    x.id === a.id
      ? { ...x, row: b.row, col: b.col }
      : x.id === b.id
        ? { ...x, row: a.row, col: a.col }
        : x,
  )
  const trade = (j: Jack): Jack =>
    j.blockId === a.id ? { ...j, blockId: b.id } : j.blockId === b.id ? { ...j, blockId: a.id } : j
  const validatable = toValidatable(swapped)
  const next: EdgeInstance[] = []
  for (const edge of edges) {
    const from = trade(edge.from)
    const to = trade(edge.to)
    if (!canConnect(validatable, next, from, to).ok) {
      return { ok: false, reason: 'These two blocks have different jacks, so they cannot swap' }
    }
    next.push(from === edge.from && to === edge.to ? edge : { id: newEdgeId(), from, to })
  }
  return { ok: true, blocks: swapped, edges: next }
}

/**
 * A new Send takes the next bus; a new Return links to the newest Send no
 * Return reads yet (issue #566). A block that plays a capture starts with its
 * loudness Match on if Settings → Sound asks for it (issue #723). Every other
 * kind starts with no params.
 */
function initialParams(kind: BlockKind, blocks: readonly BlockInstance[]): EffectParams {
  if (NAM_MODEL_KINDS.has(kind) && useSettingsStore.getState().matchNewBlocks) {
    return { match_level: 1 }
  }
  return initialRelayParams(kind, blocks)
}

/** A new block and what it is in the scenes, which addBlock and insertBlockAfter share. */
function createBlock(
  state: GraphState,
  kind: BlockKind,
  row: number,
  col: number,
  id: string,
): { block: BlockInstance; scenes: PresetScene[] } {
  const plain: BlockInstance = {
    id,
    kind,
    row,
    col,
    params: initialParams(kind, state.blocks),
  }
  const block = state.hasChannels ? startChannels(plain) : plain
  const elsewhere = {
    ...settingsOf(block),
    ...(!startsOnInEveryScene(kind) && { bypass: true }),
  }
  const scenes = state.scenes.map((s) => ({ ...s, blocks: { ...s.blocks, [id]: elsewhere } }))
  return { block, scenes }
}

let loadingGraph = false

/** To a store listener: whether this change is a whole graph coming in, not an edit to this one. */
export const isGraphLoad = (): boolean => loadingGraph

/**
 * Plain, serializable graph state: blocks placed on the grid and the cables
 * between them. Runs the same connection rules as the live GraphRig (see
 * graphValidation.ts) so a rejected connect/move here can never silently
 * diverge from what the engine would have allowed - bindGraphRig only ever
 * needs to mirror this store's state, never to second-guess it.
 */
export const useGraphStore = create<GraphState>()((set, get) => ({
  blocks: [],
  edges: [],
  masterLevel: 1,
  masterMuted: false,
  tunerMuted: false,
  scenes: createScenes([]),
  activeScene: 0,
  // A rig built from nothing has them; a DAW project may hold one without (#731).
  hasChannels: true,

  selectChannel: (id, channel) =>
    set((state) => {
      const block = state.blocks.find((b) => b.id === id)
      if (!block?.channels || block.channel === channel) return state
      if (!Number.isInteger(channel) || channel < 0 || channel >= CHANNEL_COUNT) return state
      const shown = showChannel(block, channel)
      return { blocks: state.blocks.map((b) => (b === block ? shown : b)) }
    }),

  setChannels: (id, contents) =>
    set((state) => {
      const block = state.blocks.find((b) => b.id === id)
      if (!block?.channels) return state
      const users = scenesOnChannels(block, state.scenes, state.activeScene)
      if ([...contents].some(([i, params]) => !params && users[i]!.length > 0)) return state
      const filled = fillChannels(block, contents)
      return { blocks: state.blocks.map((b) => (b === block ? filled : b)) }
    }),

  selectScene: (scene) =>
    set((state) => {
      const { scenes, activeScene } = state
      if (!scenes[scene] || scene === activeScene) return state
      return showScenes(state.blocks, currentScenes(state), scene)
    }),

  updateScene: (scene, change) =>
    set((state) => {
      if (!state.scenes[scene]) return state
      return { scenes: state.scenes.map((s, i) => (i === scene ? { ...s, ...change } : s)) }
    }),

  pasteScene: (scene, copied) =>
    set((state) => {
      if (!state.scenes[scene]) return state
      const scenes = currentScenes(state)
      scenes[scene] = completeScene(copied, state.blocks)
      return showScenes(state.blocks, scenes, state.activeScene)
    }),

  swapScenes: (a, b) =>
    set((state) => {
      if (!state.scenes[a] || !state.scenes[b] || a === b) return state
      const scenes = currentScenes(state)
      const [first, second] = [scenes[a]!, scenes[b]!]
      scenes[a] = completeScene(second, state.blocks)
      scenes[b] = completeScene(first, state.blocks)
      return showScenes(state.blocks, scenes, state.activeScene)
    }),

  copyBlockToScenes: (id, targets, withBypass) =>
    set((state) => {
      const block = state.blocks.find((b) => b.id === id)
      if (!block) return state
      return {
        scenes: copyBlockSettings(state, block, targets, withBypass),
      }
    }),

  bypassBlockInOtherScenes: (id) =>
    set((state) => {
      const block = state.blocks.find((b) => b.id === id)
      if (!block) return state
      return { scenes: bypassInOtherScenes(state, block) }
    }),

  addBlock: (kind, row, col, id = crypto.randomUUID()) => {
    const state = get()
    const only = isOnePerRig(kind) && state.blocks.find((b) => b.kind === kind)
    if (only) return only.id
    notePlaced(id)
    const { block, scenes } = createBlock(state, kind, row, col, id)
    const blocks = [...state.blocks, block]
    // Send/Return relays skip semi-auto wiring: a Send has no output jack and
    // a Return has no input jack, so the generic IN->block->OUT/anchor/splice
    // rules would either fail the port checks or strand a half-splice. Wire
    // their single jacks by hand.
    const edges = SEND_RETURN_KINDS.has(kind)
      ? state.edges
      : autoWireEdges(state.blocks, blocks, state.edges, id, row, col)
    set({ blocks, edges, scenes })
    return id
  },

  removeBlock: (id) => {
    const state = get()
    if (!state.blocks.some((b) => b.id === id)) return
    // Removing a Send unlinks the Returns and keys that read it, so a later Send that
    // takes the same bus never silently re-attaches them (the core does the
    // same on its side - issue #566).
    const removed = state.blocks.find((b) => b.id === id)!
    const orphans = new Set(
      [...returnsReading(state.blocks, removed), ...keyedBy(state.blocks, removed)].map(
        (b) => b.id,
      ),
    )
    const blocks = state.blocks
      .filter((b) => b.id !== id)
      .map((b) => (orphans.has(b.id) ? { ...b, params: { ...b.params, [RELAY_LINK_KEY]: 0 } } : b))
    const scenes = state.scenes.map((s) => {
      const { [id]: _removed, ...kept } = s.blocks
      void _removed
      return { ...s, blocks: kept }
    })
    set({ blocks, edges: joinAround(blocks, state.edges, id), scenes })
  },

  moveBlock: (id, row, col) => {
    const state = get()
    const target = state.blocks.find((b) => b.id === id)
    if (!target) return { ok: false, reason: 'Unknown block' }
    const move = canMoveTo(toValidatable(state.blocks), state.edges, id, col)
    if (!move.ok) return move
    set({
      blocks: state.blocks.map((b) => (b.id === id ? { ...b, row, col } : b)),
    })
    return { ok: true }
  },

  relocateBlock: (id, row, col) => {
    const plan = planRelocation(get(), id, row, col)
    if (!plan.ok) return plan
    set({ blocks: plan.blocks, edges: plan.edges })
    return { ok: true }
  },

  insertBlockAfter: (afterId, kind) => {
    const state = get()
    const after = state.blocks.find((b) => b.id === afterId)
    if (!after) return { ok: false, reason: 'Unknown block' }
    const only = isOnePerRig(kind) && state.blocks.find((b) => b.kind === kind)
    if (only) return { ok: true, id: only.id }

    const { row } = after
    const col = after.col + 1
    const outgoing = state.edges.filter((e) => e.from.blockId === afterId)
    const inTheWay = state.blocks.some(
      (b) => b.col === col && (b.row === row || outgoing.some((e) => e.to.blockId === b.id)),
    )
    const full = inTheWay && state.blocks.some((b) => b.col === GRID_COLS - 1)
    if (col >= GRID_COLS || full) {
      return { ok: false, reason: 'The chain reaches the end of the grid. Move a block first.' }
    }

    const id = crypto.randomUUID()
    notePlaced(id)
    const { block, scenes } = createBlock(state, kind, row, col, id)
    const made = inTheWay
      ? state.blocks.map((b) => (b.col >= col ? { ...b, col: b.col + 1 } : b))
      : state.blocks
    let edges = state.edges
    if (SEND_RETURN_KINDS.has(kind)) {
      // A Send taps the block before it; a Return waits for its own cable, as in addBlock.
      if (kind === 'send') {
        edges = [...edges, { id: newEdgeId(), from: blockTo(afterId), to: blockTo(id) }]
      }
    } else {
      edges = [
        ...edges.filter((e) => e.from.blockId !== afterId),
        { id: newEdgeId(), from: blockTo(afterId), to: blockTo(id) },
        ...outgoing.map((e) => ({ id: newEdgeId(), from: blockTo(id), to: e.to })),
      ]
    }
    set({ blocks: [...made, block], edges, scenes })
    return { ok: true, id }
  },

  setBlockParams: (id, params) => {
    set((state) => {
      const idx = state.blocks.findIndex((b) => b.id === id)
      if (idx === -1) return state
      const target = state.blocks[idx]!
      const entries = Object.entries(params)
      if (entries.every(([k, v]) => Object.is(target.params[k], v))) return state
      const blocks = state.blocks.slice()
      blocks[idx] = { ...target, params: { ...target.params, ...params } }
      return { blocks, ...relayMutes(state, blocks) }
    })
  },

  setBlockLoop: (id, loop) => {
    set((state) => ({
      blocks: state.blocks.map((b) => {
        if (b.id !== id) return b
        const { loop: _old, ...rest } = b
        void _old
        return loop ? { ...rest, loop: { id: loop.id, name: loop.name } } : rest
      }),
    }))
  },

  setBlockBypass: (id, bypass) => {
    set((state) => ({ blocks: state.blocks.map((b) => (b.id === id ? { ...b, bypass } : b)) }))
  },

  setSendDestination: (sendId, returnId) => {
    set((state) => {
      const send = state.blocks.find((b) => b.id === sendId)
      if (!send || !isSendKind(send.kind)) return state
      const bus = relayLinkOf(send)
      if (bus <= 0) return state
      let changed = false
      const blocks = state.blocks.map((b) => {
        if (b.id === sendId) {
          // Picking a Return (or None) takes the Send off the interface.
          if (relayHardwareOf(b) === 0) return b
          changed = true
          return { ...b, params: { ...b.params, [RELAY_HARDWARE_KEY]: 0 } }
        }
        if (!isReturnKind(b.kind)) return b
        const wanted = b.id === returnId ? bus : relayLinkOf(b) === bus ? 0 : relayLinkOf(b)
        // The Return it now feeds stops reading the interface.
        const hw = b.id === returnId ? 0 : relayHardwareOf(b)
        if (b.params[RELAY_LINK_KEY] === wanted && relayHardwareOf(b) === hw) return b
        changed = true
        const params: EffectParams = {
          ...b.params,
          [RELAY_LINK_KEY]: wanted,
          [RELAY_HARDWARE_KEY]: hw,
        }
        // A Return taken off the interface has no loop to guard or align.
        if (hw === 0 && relayHardwareOf(b) !== 0) {
          params[RELAY_MUTED_KEY] = 0
          params[RELAY_COMPENSATION_KEY] = 0
        }
        return { ...b, params }
      })
      return changed ? { blocks, ...relayMutes(state, blocks) } : state
    })
  },

  setReturnSource: (returnId, sendId) => {
    const state = get()
    const ret = state.blocks.find((b) => b.id === returnId)
    if (!ret || !isReturnKind(ret.kind)) return
    const send = sendId === null ? undefined : state.blocks.find((b) => b.id === sendId)
    if (sendId !== null && (!send || !isSendKind(send.kind))) return
    get().setBlockParams(returnId, {
      [RELAY_LINK_KEY]: send ? relayLinkOf(send) : 0,
      [RELAY_HARDWARE_KEY]: 0,
      // Reading a bus can't feed back through outboard gear, nor lag it.
      ...(relayHardwareOf(ret) !== 0 ? { [RELAY_MUTED_KEY]: 0, [RELAY_COMPENSATION_KEY]: 0 } : {}),
    })
  },

  setKeySource: (blockId, sendId) => {
    const state = get()
    const block = state.blocks.find((b) => b.id === blockId)
    if (!block || !hasKeyInput(block.kind)) return
    const send = sendId === null ? undefined : state.blocks.find((b) => b.id === sendId)
    if (sendId !== null && (!send || !isSendKind(send.kind))) return
    get().setBlockParams(blockId, { [RELAY_LINK_KEY]: send ? relayLinkOf(send) : 0 })
  },

  setRelayHardware: (relayId, code) => {
    if (code !== 0 && !decodeRelayHardware(code)) return
    set((state) => {
      const relay = state.blocks.find((b) => b.id === relayId)
      if (!relay || !isRelayKind(relay.kind)) return state
      const bus = relayLinkOf(relay)
      const blocks = state.blocks.map((b) => {
        if (b.id === relayId) {
          const params: EffectParams = { ...b.params, [RELAY_HARDWARE_KEY]: code }
          if (isReturnKind(b.kind)) {
            // A Return reads the interface or a bus, never both (the core agrees).
            if (code !== 0) params[RELAY_LINK_KEY] = 0
            // A new interface input starts muted: an outboard loop can feed
            // back, so the user checks the IN meter and unmutes. Its old
            // round trip no longer applies.
            if (code !== relayHardwareOf(b)) {
              params[RELAY_MUTED_KEY] = code !== 0 ? 1 : 0
              // A different loop: its old round trip and alignment no longer apply.
              delete params[RELAY_LATENCY_KEY]
              params[RELAY_COMPENSATION_KEY] = 0
            }
          }
          return { ...b, params }
        }
        // A Send moving to the interface stops feeding its Returns.
        if (
          code !== 0 &&
          isSendKind(relay.kind) &&
          isReturnKind(b.kind) &&
          relayLinkOf(b) === bus
        ) {
          return { ...b, params: { ...b.params, [RELAY_LINK_KEY]: 0 } }
        }
        return b
      })
      return { blocks, ...relayMutes(state, blocks) }
    })
  },

  setRelayMuted: (relayId, muted) => {
    const relay = get().blocks.find((b) => b.id === relayId)
    if (!relay || !isRelayKind(relay.kind)) return
    get().setBlockParams(relayId, { [RELAY_MUTED_KEY]: muted ? 1 : 0 })
  },

  setRelayCompensation: (returnId, enabled) => {
    const ret = get().blocks.find((b) => b.id === returnId)
    if (!ret || !isReturnKind(ret.kind)) return
    const latency = ret.params[RELAY_LATENCY_KEY]
    if (enabled && (typeof latency !== 'number' || relayHardwareOf(ret) === 0)) return
    get().setBlockParams(returnId, { [RELAY_COMPENSATION_KEY]: enabled ? (latency as number) : 0 })
  },

  connect: (from, to) => {
    const state = get()
    const result = canConnect(toValidatable(state.blocks), state.edges, from, to)
    if (!result.ok) return result
    const id = crypto.randomUUID()
    set({ edges: [...state.edges, { id, from, to }] })
    return { ok: true, id }
  },

  disconnect: (edgeId) => {
    set((state) => ({ edges: state.edges.filter((e) => e.id !== edgeId) }))
  },

  disconnectConnections: (theJack, side) => {
    set((state) => ({
      edges: state.edges.filter((e) => {
        const endpoint = side === 'out' ? e.from : e.to
        return jackKey(endpoint) !== jackKey(theJack)
      }),
    }))
  },

  setMasterLevel: (level) =>
    set((state) => (Object.is(state.masterLevel, level) ? state : { masterLevel: level })),
  setMasterMuted: (muted) => set({ masterMuted: muted }),
  setTunerMuted: (muted) => set({ tunerMuted: muted }),

  loadGraph: (blocks, edges, masterLevel, masterMuted, saved) => {
    // Legacy send-1..return-2 kinds migrate here, and relay numbering is
    // repaired, so every caller (presets, scenes, undo snapshots) gets it.
    const normalized = normalizeRelays(blocks)
    const scenes = saved?.scenes ?? createScenes(normalized)
    loadingGraph = true
    try {
      set({
        blocks: normalized,
        edges,
        masterLevel,
        masterMuted,
        scenes,
        activeScene: saved?.activeScene ?? 0,
        hasChannels: saved?.hasChannels ?? false,
      })
    } finally {
      loadingGraph = false
    }
    // Reconcile no longer bumps on param-only passes, but a loaded graph can
    // reuse live block ids while their models/IRs changed underneath.
    useEngineVersion.getState().bump()
  },
}))
