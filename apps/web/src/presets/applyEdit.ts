import type { StoreApi, UseBoundStore } from 'zustand'
import { editsSent } from '../engine/bindGraphRig'
import type { BlockKind, EffectParams } from '../engine/blocks/Block'
import { normalizeRelays } from '../engine/blocks/relays'
import type { BlockInstance, GraphState } from '../state/graphStore'
import { placementMark } from '../state/placedBlocks'
import {
  assetOf,
  emptyChannel,
  fillBlock,
  isOnDevice,
  loadAsset,
  loadWaitingChannels,
  syncStore,
  toInstance,
} from './apply'
import { currentChannels } from './channels'
import { defaultParams, expandPreset, sceneSettings, showScenes } from './scenes'
import type { Preset, PresetBlock, PresetBlockData, PresetRig } from './types'

/**
 * Go to an earlier or later state of the rig by changing only what differs, for a rig
 * whose Looper has to go on: building the rig anew, as applyPreset does, starts with an
 * empty Looper. bindGraphRig does the part it knows how to do, from the store; this adds
 * what the store does not say, which is the models, the IRs, and settings that go back
 * to their defaults.
 *
 * Resolves false, with nothing changed, when there is no Looper to keep or the states
 * are too far apart.
 */
export async function applyEdit(
  context: AudioContext,
  target: Preset,
  rig: PresetRig,
  store: UseBoundStore<StoreApi<GraphState>>,
): Promise<boolean> {
  const mark = placementMark()
  // An edit still on its way would come after the changes made here, and undo them.
  await editsSent(rig)
  const after = expandPreset({ ...target, blocks: normalizeRelays(target.blocks) })
  const before = store.getState()
  if (!keepsLooper(before, after, rig)) return false

  const old = new Map(before.blocks.map((b) => [b.id, b]))
  const wanted = new Map(after.blocks.map((b) => [b.id, b]))
  for (const id of [...rig.listBlockIds()]) {
    if (wanted.get(id)?.kind !== rig.getBlock(id)?.kind) await rig.removeBlock(id)
  }
  // Ordinary writes go to the scene the engine is on; bindGraphRig then changes it.
  const scene = rig.scenes?.live ?? after.activeScene ?? 0
  const shown = after.scenes ? showScenes(after.blocks, after.scenes, scene).blocks : after.blocks
  for (const [i, data] of after.blocks.entries()) {
    const live = rig.getBlock(data.id)
    const was = old.get(data.id)
    if (live && was) {
      resetSettings(rig, live, was, toInstance(data), before, after)
      await changeAssets(context, rig, live, data)
      continue
    }
    if (!live) await rig.addBlock(data.kind, data.row, data.col, data.id)
    const added = rig.getBlock(data.id)
    if (added) await fillBlock(context, shown[i]!, added, rig.scenes, [])
  }
  syncStore(store, after, mark)
  loadWaitingChannels(context, rig).catch((err) => console.warn('[history] channels:', err))
  return true
}

function keepsLooper(before: GraphState, after: Preset, rig: PresetRig): boolean {
  const looper = after.blocks.find((b) => b.kind === 'looper')
  if (!looper || rig.getBlock(looper.id)?.kind !== 'looper') return false
  if (before.hasChannels !== (after.hasChannels ?? false)) return false
  // Moved blocks with other cables are another chain, which a rebuild gets right for sure.
  const cells = new Map(before.blocks.map((b) => [b.id, b]))
  const moved = after.blocks.some((b) => {
    const was = cells.get(b.id)
    return was && (was.row !== b.row || was.col !== b.col)
  })
  const cables = (edges: readonly { id: string }[]) => edges.map((e) => e.id).sort()
  return !moved || JSON.stringify(cables(before.edges)) === JSON.stringify(cables(after.edges))
}

/** `next` with the defaults of what only `now` sets, or null if there is no such thing. */
function withDefaults(kind: BlockKind, now: EffectParams, next: EffectParams): EffectParams | null {
  const gone = Object.keys(now).filter((key) => !(key in next))
  if (gone.length === 0) return null
  const defaults = defaultParams(kind, next)
  const back = gone.flatMap((key) => (key in defaults ? [[key, defaults[key]!] as const] : []))
  return { ...next, ...Object.fromEntries(back) }
}

/**
 * To the store a setting that is not there has its default; to the engine it is left as
 * it is. So send the defaults of the settings the target does not have.
 */
function resetSettings(
  rig: PresetRig,
  live: PresetBlock,
  was: BlockInstance,
  next: BlockInstance,
  before: GraphState,
  after: Preset,
): void {
  const engine = rig.scenes
  const { id, kind } = next
  const scenes = after.scenes?.map((_, i) => ({
    now: sceneSettings(before, i, was),
    then: sceneSettings(
      { blocks: after.blocks, scenes: after.scenes!, activeScene: after.activeScene ?? 0 },
      i,
      next as PresetBlockData,
    ),
  }))
  const { now = was, then = next } = (engine && scenes?.[engine.live]) || {}
  if (now.bypass && then.bypass === undefined) live.setBypass?.(false)

  if (engine?.hasChannels(kind) && was.channels && next.channels) {
    const channels = currentChannels(was)
    currentChannels(next).forEach((content, i) => {
      const old = channels[i]
      const params = content && old && withDefaults(kind, old.params, content.params)
      if (!params) return
      if (i === engine.channelOf(id)) live.setParams(params)
      else engine.writeChannel(id, kind, i, params)
    })
    return
  }
  const shown = withDefaults(kind, now.params, then.params)
  if (shown) live.setParams(shown)
  scenes?.forEach((scene, i) => {
    if (!engine || i === engine.live || !scene.now || !scene.then) return
    const params = withDefaults(kind, scene.now.params, scene.then.params)
    if (params) engine.writeBlock(i, id, kind, { ...scene.then, params })
  })
}

/** Give a block that stays the models or IRs of `data`, in every channel it uses. */
async function changeAssets(
  context: AudioContext,
  rig: PresetRig,
  live: PresetBlock,
  data: PresetBlockData,
): Promise<void> {
  const { assets } = live
  if (!assets) return
  const engine = rig.scenes?.hasChannels(data.kind) && data.channels ? rig.scenes : null
  const contents = data.channels ? currentChannels(data) : [data]
  for (const [i, content] of contents.entries()) {
    if (!content) continue
    const asset = assetOf({ kind: data.kind, ...content })
    if (assets.get(i)?.id === asset?.id) continue
    if (!asset) {
      await emptyChannel(live, i)
    } else if (!engine) {
      const playing = await loadAsset(context, live, asset)
      if (!playing) assets.set({ ...asset, state: 'missing' }, i)
    } else {
      // One that was not in use has to be there before anything can load into it.
      engine.writeChannel(data.id, data.kind, i, content.params)
      if (await isOnDevice(data.kind === 'cab' ? 'ir' : 'model', asset.id)) {
        engine.setChannelLoading(data.id, i, true)
        assets.set({ ...asset, state: 'waiting' }, i)
      } else {
        await emptyChannel(live, i)
        assets.set({ ...asset, state: 'missing' }, i)
      }
    }
  }
}
