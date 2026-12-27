import { isStartMuted } from '../state/startMuted'
import type { UseBoundStore, StoreApi } from 'zustand'
import type { GraphState } from '../state/graphStore'
import { applyPresetSelection, useSelection } from '../state/selection'
import { placementMark, replaceKeepingPlaced } from '../state/placedBlocks'
import { getCachedAsset, hasCachedAsset } from '../engine/assetCache'
import { cacheModelText, getPreloadedModelText } from '../engine/modelPreloader'
import { NAM_MODEL_KINDS } from '../engine/blocks/blockRegistry'
import type {
  Preset,
  PresetBlockChannel,
  PresetBlockData,
  PresetBlock,
  PresetRig,
  StageCapableRig,
} from './types'
import type { BlockInstance } from '../state/graphStore'
import { dropExtraLoopers } from '../engine/blocks/onePerRig'
import { normalizeRelays } from '../engine/blocks/relays'
import type { SceneWriter } from '../engine/SceneWriter'
import { expandPreset, soundOf } from './scenes'
import { CHANNEL_COUNT, hasChannelsKind } from './channels'
import type { BlockAsset } from '../engine/BlockAssets'
import { useEngineVersion } from '../state/engineVersion'
import { openLinkedLoop } from '../looper/loopStore'

export interface MissingAsset {
  blockId: string
  kind: 'model' | 'ir'
  id: string
  name: string
  /** Set for a channel other than the one the block is on. */
  channel?: number
}

export interface ApplyPresetResult {
  /**
   * Model/IR references the preset needs but aren't in the local asset
   * cache - e.g. a preset shared by someone else, referencing a Tone3000
   * asset never downloaded on this device. Everything else in the preset
   * (params, wiring) still gets applied; the affected block just keeps no
   * model/IR loaded.
   */
  missingAssets: MissingAsset[]
}

/**
 * Model text for a switch: the preloader's resident copy first (no IndexedDB
 * read, no re-decode), the asset cache on a miss (remembered for next time).
 * Null when the asset isn't cached anywhere - the caller reports it missing.
 */
async function modelTextFor(modelId: string): Promise<string | null> {
  const preloaded = getPreloadedModelText(modelId)
  if (preloaded !== null) return preloaded
  const blob = await getCachedAsset(modelId)
  if (!blob) return null
  try {
    const text = await blob.text()
    cacheModelText(modelId, text)
    return text
  } catch {
    return null
  }
}

type AssetSource = Pick<PresetBlockData, 'kind'> & PresetBlockChannel

/** The model or IR a block, or one of its channels, refers to. */
export function assetOf(data: AssetSource): { id: string; name: string } | null {
  const [id, name] = data.kind === 'cab' ? [data.irId, data.irName] : [data.modelId, data.modelName]
  return id && hasChannelsKind(data.kind) ? { id, name: name ?? id } : null
}

/**
 * Load one model or IR from this device. False when it is not here or is unusable,
 * which must not abort the whole preset. `wanted` is asked again just before.
 */
export async function loadAsset(
  context: AudioContext,
  block: PresetBlock,
  { id, name }: { id: string; name: string },
  { channel, mix, wanted }: { channel?: number; mix?: number; wanted?: () => boolean } = {},
): Promise<boolean> {
  try {
    if (block.kind === 'cab') {
      const blob = await getCachedAsset(id)
      if (!blob) return false
      const audio = await context.decodeAudioData(await blob.arrayBuffer())
      if (wanted && !wanted()) return true
      return (await block.loadIR?.(audio, mix, { id, name }, channel)) !== false
    }
    const json = await modelTextFor(id)
    if (!json) return false
    if (wanted && !wanted()) return true
    await block.loadModel?.(json, undefined, { id, name }, channel)
    return true
  } catch {
    return false
  }
}

/** Give a new block its settings and what it needs to play; other channels may load later. */
export async function fillBlock(
  context: AudioContext,
  data: PresetBlockData,
  block: PresetBlock,
  engine: SceneWriter | null | undefined,
  missingAssets: MissingAsset[],
): Promise<void> {
  const kind = data.kind === 'cab' ? 'ir' : 'model'
  const current = data.channel ?? 0
  const channels = (engine?.hasChannels(data.kind) && data.channels) || null
  if (block.assets) block.assets.channel = current
  if (channels) {
    engine!.selectChannel(data.id, current)
    engine!.noteChannel(data.id, current, data.params)
  }
  block.setParams(data.params)
  if (data.bypass !== undefined) block.setBypass?.(data.bypass)

  const asset = assetOf(data)
  let playing = false
  if (asset) {
    const { irMix } = data.params
    const mix = kind === 'ir' ? (typeof irMix === 'number' ? irMix : 1) : undefined
    playing = await loadAsset(context, block, asset, { ...(mix !== undefined && { mix }) })
    if (!playing) {
      missingAssets.push({ blockId: data.id, kind, ...asset })
      block.assets?.set({ ...asset, state: 'missing' })
    }
  } else if (kind === 'ir') {
    block.clearIR?.()
  } else if (NAM_MODEL_KINDS.has(data.kind)) {
    await block.unloadModel?.()
  }

  for (const [i, content] of (data.channels ?? []).entries()) {
    if (!content || i === current) continue
    const other = assetOf({ kind: data.kind, ...content })
    // Without channels in the engine there is nowhere to load it; saving still keeps it.
    if (!channels) {
      block.assets?.set(other && { ...other, state: 'missing' }, i)
      continue
    }
    // A has been there from the start. Any other becomes a copy, model included.
    engine!.writeChannel(data.id, data.kind, i, content.params)
    if (other && other.id === asset?.id && i > 0) {
      block.assets?.set({ ...other, state: playing ? 'loaded' : 'missing' }, i)
    } else if (other && (await isOnDevice(kind, other.id))) {
      engine!.setChannelLoading(data.id, i, true)
      block.assets?.set({ ...other, state: 'waiting' }, i)
    } else {
      await emptyChannel(block, i)
      if (!other) continue
      if (!missingAssets.some((m) => m.blockId === data.id && m.id === other.id)) {
        missingAssets.push({ blockId: data.id, kind, ...other, channel: i })
      }
      block.assets?.set({ ...other, state: 'missing' }, i)
    }
  }
}

export async function isOnDevice(kind: MissingAsset['kind'], id: string): Promise<boolean> {
  if (kind === 'model' && getPreloadedModelText(id) !== null) return true
  return hasCachedAsset(id).catch(() => false)
}

export async function emptyChannel(block: PresetBlock, channel: number): Promise<void> {
  if (block.kind === 'cab') block.clearIR?.(channel)
  else await block.unloadModel?.(channel)
}

/** The next channel to load: first one that was chosen already. */
function nextWaiting(
  rig: PresetRig,
): { id: string; block: PresetBlock; channel: number; asset: BlockAsset } | null {
  const waiting = rig.listBlockIds().flatMap((id) => {
    const block = rig.getBlock(id)
    return Array.from({ length: CHANNEL_COUNT }, (_, channel) => {
      const asset = block?.assets?.get(channel)
      return asset?.state === 'waiting' ? [{ id, block: block!, channel, asset }] : []
    }).flat()
  })
  return waiting.find((w) => w.channel === w.block.assets!.channel) ?? waiting[0] ?? null
}

const loadingInto = new WeakSet<PresetRig>()

/**
 * Load what the channels that do not play yet are waiting for, one at a time, while
 * the preset plays (issue #730). Goes on with whatever rig it finds after a change
 * of preset, and stops when nothing waits.
 */
export async function loadWaitingChannels(context: AudioContext, rig: PresetRig): Promise<void> {
  if (loadingInto.has(rig)) return
  loadingInto.add(rig)
  try {
    for (let next = nextWaiting(rig); next; next = nextWaiting(rig)) {
      const { id, block, channel, asset } = next
      // The user may have loaded another, or changed preset, in the meantime.
      const wanted = () => rig.getBlock(id) === block && block.assets?.get(channel) === asset
      const loaded = await loadAsset(context, block, asset, { channel, wanted })
      // An IR that is refused leaves nothing behind.
      const failed = !loaded && rig.getBlock(id) === block && !block.assets?.get(channel)
      if (wanted() || failed) {
        if (!loaded) await emptyChannel(block, channel).catch(() => {})
        if (!loaded) console.warn(`[presets] could not load "${asset.name}"`)
        block.assets?.set({ ...asset, state: loaded ? 'loaded' : 'missing' }, channel)
        rig.scenes?.setChannelLoading(id, channel, false)
      }
      if (block.assets?.channel === channel) useEngineVersion.getState().bump()
    }
  } finally {
    loadingInto.delete(rig)
  }
}

/**
 * Restore a preset onto a live rig + store (issue #367).
 *
 * The preferred path builds the preset on the worklet's staged graph and
 * crossfades it live - no teardown silence, no audio-thread parse stall, no
 * reconnect click. Anything that goes wrong there (including a WASM that
 * predates staged switching) falls back to the legacy teardown-and-rebuild,
 * so a failed stage never leaves the rig half-built: the staged graph is
 * discarded and the live rig is untouched.
 *
 * Blocks the user placed after `mark` are kept in the new rig: loading must not
 * throw away what someone adds while it runs.
 */
export async function applyPreset(
  context: AudioContext,
  preset: Preset,
  rig: PresetRig,
  store: UseBoundStore<StoreApi<GraphState>>,
  mark: number = placementMark(),
): Promise<ApplyPresetResult> {
  // Presets saved before #566 name send-1..return-2; the rig only knows
  // send/return now, so migrate before anything reaches it.
  preset = { ...preset, blocks: normalizeRelays(preset.blocks) }
  preset = dropExtraLoopers(expandPreset(preset))
  const result = await applyToRig(context, preset, rig, store, mark)
  loadWaitingChannels(context, rig).catch((err) => console.warn('[presets] channels:', err))
  openLinkedLoop(rig, preset.blocks.find((b) => b.kind === 'looper')?.loop)
  return result
}

async function applyToRig(
  context: AudioContext,
  preset: Preset,
  rig: PresetRig,
  store: UseBoundStore<StoreApi<GraphState>>,
  mark: number,
): Promise<ApplyPresetResult> {
  if (isStageCapable(rig)) {
    try {
      return await applyPresetStaged(context, preset, rig, store, mark)
    } catch (err) {
      console.warn('[presets] staged apply failed, falling back to rebuild:', err)
    }
  }
  return applyPresetLegacy(context, preset, rig, store, mark)
}

function isStageCapable(rig: PresetRig): rig is StageCapableRig {
  const candidate = rig as Partial<StageCapableRig>
  return typeof candidate.beginStage === 'function' && typeof candidate.adoptStage === 'function'
}

/** Fill the scenes the preset does not open on. Its blocks already hold the one it does. */
function applyOtherScenes(engine: SceneWriter | null | undefined, preset: Preset): void {
  if (!engine) return
  preset.scenes?.forEach((scene, i) => {
    engine.setLevel(i, scene.level)
    if (i === engine.live) return
    for (const block of preset.blocks) {
      const settings = scene.blocks[block.id]
      if (settings) {
        const own = engine.channels ? settings : soundOf(block, settings)
        engine.writeBlock(i, block.id, block.kind, own)
      }
    }
  })
}

async function applyPresetStaged(
  context: AudioContext,
  preset: Preset,
  rig: StageCapableRig,
  store: UseBoundStore<StoreApi<GraphState>>,
  mark: number,
): Promise<ApplyPresetResult> {
  const staged = await rig.beginStage()
  try {
    if (preset.scenes) {
      ;(await staged.enableScenes?.(preset.hasChannels))?.recall(preset.activeScene ?? 0)
    }
    for (const data of preset.blocks) {
      await staged.addBlock(data.kind, data.row, data.col, data.id)
    }

    const missingAssets: MissingAsset[] = []
    for (const data of preset.blocks) {
      const block = staged.getBlock(data.id)
      if (!block) continue
      await fillBlock(context, data, block, staged.scenes, missingAssets)
    }

    applyOtherScenes(staged.scenes, preset)

    // Awaited against the core (unlike the live rig's fire-and-forget
    // connect): a rejection is known before the commit.
    for (const edge of preset.edges) {
      const result = await staged.connectAndWait(edge.from, edge.to, edge.id)
      if (!result.ok) {
        console.warn(`[presets] staged edge ${edge.id} rejected by the core: ${result.reason}`)
      }
    }

    // Retries while a previous switch is still draining; throws past that.
    await staged.commit()
    rig.adoptStage(staged)
    syncStore(store, preset, mark)
    return { missingAssets }
  } catch (err) {
    await staged.discard()
    throw err
  }
}

/** The store's part of a saved block; which model or IR it has lives on the rig. */
export function toInstance(b: PresetBlockData): BlockInstance {
  return {
    id: b.id,
    kind: b.kind,
    row: b.row,
    col: b.col,
    ...(b.bypass !== undefined && { bypass: b.bypass }),
    params: b.params,
    ...(b.loop && { loop: b.loop }),
    ...(b.channels && {
      channel: b.channel ?? 0,
      channels: b.channels.map((c) => c && { params: c.params }),
    }),
  }
}

/**
 * Load the preset into the store, keeping blocks the user placed since `mark`
 * (bindGraphRig then adds those to the new rig).
 */
export function syncStore(
  store: UseBoundStore<StoreApi<GraphState>>,
  preset: Preset,
  mark: number,
): void {
  const kept = replaceKeepingPlaced(store, mark, () =>
    store.getState().loadGraph(
      preset.blocks.map(toInstance),
      preset.edges.map((e) => ({ id: e.id, from: e.from, to: e.to })),
      preset.masterLevel,
      preset.masterMuted || isStartMuted(),
      {
        ...(preset.scenes && { scenes: preset.scenes, activeScene: preset.activeScene ?? 0 }),
        hasChannels: preset.hasChannels,
      },
    ),
  )
  // Opening a preset selects the input-first block by default (even on a cold
  // boot), or the last explicitly-selected block when revisiting mid-session.
  // A block just placed stays selected.
  if (!kept.has(useSelection.getState().selectedBlockId ?? '')) {
    applyPresetSelection(preset.id, preset.blocks, preset.edges)
  }
}

/**
 * Legacy path: builds the graph directly against the live rig (clearing
 * whatever was there first) rather than going through graphStore's diffing,
 * since asset loading needs the live block references anyway - then syncs the
 * store to match so future reconciles from bindGraphRig are no-ops. Model/IR
 * loading is best-effort against the local asset cache (see MissingAsset);
 * restoring the actual bytes from Tone3000 when they aren't cached is the
 * Tone3000 Integration epic's job.
 */
async function applyPresetLegacy(
  context: AudioContext,
  preset: Preset,
  rig: PresetRig,
  store: UseBoundStore<StoreApi<GraphState>>,
  mark: number,
): Promise<ApplyPresetResult> {
  for (const id of [...rig.listBlockIds()]) {
    await rig.removeBlock(id)
  }
  if (preset.scenes) rig.scenes?.recall(preset.activeScene ?? 0)
  for (const data of preset.blocks) {
    await rig.addBlock(data.kind, data.row, data.col, data.id)
  }

  const missingAssets: MissingAsset[] = []
  for (const data of preset.blocks) {
    const block = rig.getBlock(data.id)
    if (!block) continue
    await fillBlock(context, data, block, rig.scenes, missingAssets)
  }
  applyOtherScenes(rig.scenes, preset)

  for (const edge of preset.edges) {
    rig.connect(edge.from, edge.to, edge.id)
  }

  syncStore(store, preset, mark)

  return { missingAssets }
}
