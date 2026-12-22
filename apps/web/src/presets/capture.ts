import type { UseBoundStore, StoreApi } from 'zustand'
import type { GraphState, BlockInstance } from '../state/graphStore'
import type { EffectParams } from '../engine/blocks/Block'
import type { Preset, PresetBlockData, PresetRig } from './types'
import { currentChannels } from './channels'
import { currentScenes } from './scenes'

/**
 * The store's params, not the live block's: those follow a moment later, so an edit
 * just made would be missed. The hidden Slim setting is never saved, as in RigBlock.
 */
function storedParams(params: EffectParams): EffectParams {
  if (!('slim_size' in params) && !('slimSize' in params)) return params
  const { slim_size: _snake, slimSize: _camel, ...rest } = params as Record<string, unknown>
  void _snake
  void _camel
  return rest as EffectParams
}

type AssetIds = Pick<PresetBlockData, 'modelId' | 'modelName' | 'irId' | 'irName'>

const NO_ASSET: Required<AssetIds> = { modelId: null, modelName: null, irId: null, irName: null }

/**
 * Which model or IR a block has, one entry per channel; missing ones too, so that a
 * save keeps them. These live on the rig, not in the store.
 */
export function captureAssets(rig: PresetRig | null, stored: BlockInstance): AssetIds[] {
  const block = rig?.getBlock(stored.id)
  const { assets } = block ?? {}
  if (!assets) {
    const model = block?.getLoadedModel?.() ?? null
    const ir = block?.getLoadedIr?.() ?? null
    const ids = {
      modelId: model?.id ?? null,
      modelName: model?.name ?? null,
      irId: ir?.id ?? null,
      irName: ir?.name ?? null,
    }
    return (stored.channels ?? [null]).map(() => ids)
  }
  return (stored.channels ?? [null]).map((_, i) => {
    const asset = stored.channels ? assets.get(i) : assets.get()
    if (!asset) return NO_ASSET
    return stored.kind === 'cab'
      ? { ...NO_ASSET, irId: asset.id, irName: asset.name }
      : { ...NO_ASSET, modelId: asset.id, modelName: asset.name }
  })
}

export function captureBlock(stored: BlockInstance, assets: AssetIds[]): PresetBlockData {
  const { channels } = stored
  return {
    id: stored.id,
    kind: stored.kind,
    row: stored.row,
    col: stored.col,
    ...(stored.bypass !== undefined && { bypass: stored.bypass }),
    params: storedParams(stored.params),
    ...NO_ASSET,
    ...assets[stored.channel ?? 0],
    ...(stored.loop && { loop: stored.loop }),
    ...(channels && {
      channel: stored.channel ?? 0,
      channels: currentChannels(stored).map(
        (c, i) => c && { params: storedParams(c.params), ...NO_ASSET, ...assets[i] },
      ),
    }),
  }
}

export interface CapturePresetMeta {
  tags?: string[]
  favorite?: boolean
  /** Preserve the original creation time when re-saving an existing preset; omit for a new one. */
  createdAt?: number
}

/** Snapshot the rig's and store's current state into a Preset, ready to save. */
export function capturePreset(
  id: string,
  name: string,
  rig: PresetRig,
  store: UseBoundStore<StoreApi<GraphState>>,
  meta: CapturePresetMeta = {},
): Preset {
  const state = store.getState()
  const now = Date.now()
  const blocks = state.blocks.map((b) => captureBlock(b, captureAssets(rig, b)))
  const { scenes, activeScene, hasChannels } = state
  return {
    id,
    name,
    tags: meta.tags ?? [],
    favorite: meta.favorite ?? false,
    createdAt: meta.createdAt ?? now,
    updatedAt: now,
    blocks,
    edges: state.edges.map((e) => ({ id: e.id, from: e.from, to: e.to })),
    masterLevel: state.masterLevel,
    masterMuted: state.masterMuted,
    ...(scenes && { scenes: currentScenes({ blocks, scenes, activeScene }), activeScene }),
    ...(hasChannels && { hasChannels }),
  }
}
