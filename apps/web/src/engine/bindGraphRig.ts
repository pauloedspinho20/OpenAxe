import type { StoreApi, UseBoundStore } from 'zustand'
import type { BlockInstance, GraphState } from '../state/graphStore'
import { useEngineVersion } from '../state/engineVersion'
import type { Block, BlockKind, EffectParams } from './blocks/Block'
import type { Jack } from './gridConfig'
import type { ConnectResult } from './GraphRig'
import type { PresetBlock } from '../presets/types'
import { currentChannels } from '../presets/channels'
import { sceneSettings, soundOf } from '../presets/scenes'
import type { SceneWriter } from './SceneWriter'
import type { ConnectResult as ValidatableConnectResult } from './graphValidation'

/**
 * The subset of GraphRig's imperative API bindGraphRig needs, kept narrow
 * (rather than importing GraphRig itself) so tests can pass a plain mock
 * instead of standing up a real AudioContext - same reasoning as
 * bindDualChainRig's GraphRigControls-equivalent.
 */
export interface GraphRigControls {
  addBlock(kind: BlockKind, row: number, col: number, id?: string): Promise<string>
  removeBlock(id: string): Promise<void>
  moveBlock(id: string, row: number, col: number): ValidatableConnectResult
  setBlockParams(id: string, params: EffectParams): void
  getBlock(id: string): Block | null
  connect(from: Jack, to: Jack, id?: string): ConnectResult
  disconnect(edgeId: string): void
  setMasterLevel(level: number): void
  setMasterMuted(muted: boolean): void
  setTunerMuted(muted: boolean): void
  listBlockIds(): string[]
  listEdgeIds(): string[]
  /** The engine's own scenes (issue #712); without them a scene is sent as ordinary edits. */
  readonly scenes?: SceneWriter | null
}

/** Anything with an optional `setBypass` - the 11 effect kinds and the 5 NAM model kinds have one; Tone Stack/Mixer don't. */
interface MaybeBypassable {
  setBypass?(bypassed: boolean): void
}

/**
 * What reconcile last applied to each live block. `instance` is the live block
 * object the params/bypass went to: a block replaced under the same id (a
 * staged preset commit) is a new instance and gets everything re-applied.
 */
interface AppliedBlockState {
  row: number
  col: number
  params?: EffectParams
  bypass?: boolean | undefined
  instance?: Block | null
}

/**
 * Bring a block's channels in line with the store's, and put it on the one it should
 * be on unless the scene is about to change. Returns true when it moved.
 */
function syncChannels(
  rig: GraphRigControls,
  engine: SceneWriter,
  block: BlockInstance,
  leaving: boolean,
): boolean {
  const now = engine.channelOf(block.id)
  const next = block.channel ?? 0
  const stays = !leaving && now === next
  const live = rig.getBlock(block.id) as unknown as PresetBlock | null
  currentChannels(block).forEach((content, i) => {
    // The one that plays gets its knob moves as ordinary block writes.
    if (!content || (stays && i === now)) return
    engine.writeChannel(block.id, block.kind, i, content.params)
    if (live?.assets?.startAsCopy(i)) engine.setChannelLoading(block.id, i, true)
  })
  if (leaving || stays) return false
  engine.selectChannel(block.id, next)
  return true
}

/**
 * Bring the engine's scenes in line with the store's, ending on the store's current
 * scene. Returns true when the scene, or a block's channel, changed.
 */
function syncScenes(
  rig: GraphRigControls,
  engine: SceneWriter,
  state: GraphState,
  positions: Map<string, AppliedBlockState>,
): boolean {
  const { scenes, activeScene, blocks } = state
  if (!scenes) return false
  const from = engine.live
  const leaving = from !== activeScene
  const moved = new Set<string>()
  for (const block of blocks) {
    const byChannel = engine.channels && block.channels !== undefined
    if (byChannel && syncChannels(rig, engine, block, leaving)) {
      moved.add(block.id)
      if (block.bypass !== undefined) {
        ;(rig.getBlock(block.id) as MaybeBypassable | null)?.setBypass?.(block.bypass)
      }
    }
    for (let i = 0; i < scenes.length; i++) {
      const own = sceneSettings({ blocks, scenes, activeScene }, i, block)
      if (!own) continue
      const settings = byChannel ? own : soundOf(block, own)
      if (i !== from) {
        engine.writeBlock(i, block.id, block.kind, settings)
      } else if (leaving) {
        // Edits made just before the change that have not been sent yet.
        const applied = positions.get(block.id)
        const instance = rig.getBlock(block.id)
        const fresh = applied?.instance !== instance
        if (byChannel) {
          engine.selectChannel(block.id, settings.channel ?? 0)
        } else if (fresh || applied?.params !== settings.params) {
          rig.setBlockParams(block.id, settings.params)
        }
        if (settings.bypass !== undefined && (fresh || applied?.bypass !== settings.bypass)) {
          ;(instance as MaybeBypassable | null)?.setBypass?.(settings.bypass)
        }
        engine.note(i, block.id, settings)
      }
    }
  }
  // Last, when no scene is on them any more.
  for (const block of blocks) {
    if (!engine.channels || !block.channels) continue
    currentChannels(block).forEach((content, i) => {
      if (content || !engine.clearChannel(block.id, i)) return
      ;(rig.getBlock(block.id) as unknown as PresetBlock | null)?.assets?.forget(i)
    })
  }
  scenes.forEach((scene, i) => {
    engine.setLevel(i, scene.level)
    engine.setLabel(i, scene.name)
  })
  if (!leaving && moved.size === 0) return false

  engine.recall(activeScene)
  // The engine has these settings already: only the app's copies need to follow.
  for (const block of blocks) {
    if (!leaving && !moved.has(block.id)) continue
    const instance = rig.getBlock(block.id)
    const live = instance as unknown as PresetBlock | null
    if (live?.assets) live.assets.channel = block.channel ?? 0
    const snapshot = live?.snapshotBlockState?.()
    if (snapshot) {
      live?.restoreBlockState?.({
        ...snapshot,
        params: block.params,
        bypassed: block.bypass ?? false,
      })
    }
    positions.set(block.id, {
      row: block.row,
      col: block.col,
      params: block.params,
      bypass: block.bypass,
      instance,
    })
  }
  return true
}

async function reconcile(
  rig: GraphRigControls,
  state: GraphState,
  positions: Map<string, AppliedBlockState>,
): Promise<void> {
  // Whether this pass changed anything a component reading live block state
  // could observe. A pure param change must not bump: the bump re-renders App
  // and every card, which made knob drags lag.
  let structural = false
  let bypassChanged = false
  const liveBlockIds = new Set(rig.listBlockIds())
  const storeBlockIds = new Set(state.blocks.map((b) => b.id))

  for (const id of liveBlockIds) {
    if (!storeBlockIds.has(id)) {
      await rig.removeBlock(id)
      structural = true
      positions.delete(id)
    }
  }
  for (const block of state.blocks) {
    if (!liveBlockIds.has(block.id)) {
      await rig.addBlock(block.kind, block.row, block.col, block.id)
      structural = true
      positions.set(block.id, { row: block.row, col: block.col })
    }
  }

  const sceneChanged = rig.scenes ? syncScenes(rig, rig.scenes, state, positions) : false

  // Cables that go first: one that is gone from the store must not stop a block from
  // moving past what it was wired to (a swap, or a drag to another place in the chain).
  const storeEdgeIds = new Set(state.edges.map((e) => e.id))
  for (const id of rig.listEdgeIds()) {
    if (!storeEdgeIds.has(id)) {
      rig.disconnect(id)
      structural = true
    }
  }

  // The rig refuses a move that turns a cable round, even when the next move would put
  // it right (blocks that all shift one column), so those wait for the others.
  let waiting = state.blocks.filter((block) => {
    const prev = positions.get(block.id)
    return !prev || prev.row !== block.row || prev.col !== block.col
  })
  while (waiting.length > 0) {
    const refused = waiting.filter((block) => {
      const moved = rig.moveBlock(block.id, block.row, block.col)
      return !moved.ok
    })
    if (refused.length === waiting.length) break
    waiting = refused
  }

  for (const block of state.blocks) {
    const prev = positions.get(block.id)
    // Blocks move only when the grid cell actually changed. The web path tolerates
    // unconditional moves, but on the native path each moveBlock suspends and
    // resets the whole audio engine (issue #62) - so a single param change
    // that reconciles every block must not move blocks that never moved.
    if (!prev || prev.row !== block.row || prev.col !== block.col) {
      structural = true
      // Keep what was applied (params/bypass/instance): a move changes only
      // the cell, and dropping it would re-apply and spuriously bump below.
      positions.set(block.id, { ...prev, row: block.row, col: block.col })
    }
    const applied = positions.get(block.id)!
    // Skip blocks whose params object is unchanged (the store replaces it on
    // every write) and whose live instance is the same: a knob drag on one
    // block must not re-send every other block's params on each tick - on
    // the native path each one is a bridge call.
    const instance = rig.getBlock(block.id)
    const sameInstance = 'instance' in applied && applied.instance === instance
    if (!sameInstance || applied.params !== block.params) {
      rig.setBlockParams(block.id, block.params)
      if (block.channels) rig.scenes?.noteChannel(block.id, block.channel ?? 0, block.params)
      applied.params = block.params
    }
    if (block.bypass !== undefined && (!sameInstance || applied.bypass !== block.bypass)) {
      ;(instance as MaybeBypassable | null)?.setBypass?.(block.bypass)
    }
    // A block seen for the first time has no earlier bypass anyone observed.
    if ('instance' in applied && applied.bypass !== block.bypass) bypassChanged = true
    applied.bypass = block.bypass
    applied.instance = instance
  }

  const liveEdgeIds = new Set(rig.listEdgeIds())
  for (const edge of state.edges) {
    if (!liveEdgeIds.has(edge.id)) {
      rig.connect(edge.from, edge.to, edge.id)
      structural = true
    }
  }

  rig.setMasterLevel(state.masterLevel)
  rig.setMasterMuted(state.masterMuted)
  rig.setTunerMuted(state.tunerMuted)

  // Block creation above is async - components that read live block state
  // imperatively during render (BlockCard) have nothing else to subscribe
  // to that would tell them it just finished. Bump when blocks/edges changed;
  // bypass flips also change what those components show.
  if (structural || bypassChanged || sceneChanged) useEngineVersion.getState().bump()
}

const passes = new WeakMap<object, () => Promise<void>>()

/** Resolves once the edits made so far have been sent to `rig`. */
export async function editsSent(rig: object): Promise<void> {
  await passes.get(rig)?.()
}

/**
 * Keep a live GraphRig in sync with the reactive graphStore. Unlike
 * bindDualChainRig (which only ever pushes scalar values onto a fixed
 * topology), reconciliation here can create/destroy blocks and
 * connections, which is inherently async (block creation may need to spin
 * up a NamNode). Store updates are chained onto one promise so overlapping
 * reconciles from rapid edits (e.g. fast dragging) never interleave.
 */
export function bindGraphRig(
  store: UseBoundStore<StoreApi<GraphState>>,
  rig: GraphRigControls,
): () => void {
  const positions = new Map<string, AppliedBlockState>()
  let unbound = false

  /**
   * One reconcile pass against the store's CURRENT state (not whatever it was
   * when the notification fired: a preset switch can replace the rig between
   * the two, and replaying an older snapshot would tear the new blocks down).
   * A failure must never kill the chain - a rejected promise here used to stop
   * every later reconcile, leaving the store full and the live rig empty (a
   * blank grid after switching presets). A staged preset commit can swap the
   * rig's blocks while a pass is mid-flight, so one retry recomputes the diff
   * against the rig as it is now.
   */
  async function safeReconcile(): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (unbound) return
      try {
        await reconcile(rig, store.getState(), positions)
        return
      } catch (err) {
        console.warn('[bindGraphRig] reconcile failed' + (attempt === 0 ? ', retrying:' : ':'), err)
        // The tracked per-block state may describe blocks the rig no longer has.
        positions.clear()
      }
    }
  }

  let chain: Promise<void> = safeReconcile()
  passes.set(rig, () => chain)

  const unsubscribe = store.subscribe(() => {
    if (unbound) return
    chain = chain.then(safeReconcile)
  })

  return () => {
    unbound = true
    passes.delete(rig)
    unsubscribe()
  }
}
