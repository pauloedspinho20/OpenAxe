/** Copy, paste, swap and clear a block's channels (issue #731), models and IRs included. */
import type { EffectParams } from '../engine/blocks/Block'
import type { AssetRef } from '../engine/BlockAssets'
import { useEngineVersion } from '../state/engineVersion'
import { useGraphStore } from '../state/graphStore'
import { loadWaitingChannels } from './apply'
import { currentChannels } from './channels'
import { defaultParams } from './scenes'
import type { PresetBlock, PresetRig } from './types'

export interface ChannelContent {
  params: EffectParams
  asset: AssetRef | null
}

export interface ChannelRig {
  rig: PresetRig
  context: AudioContext
}

/** What a channel holds now, or null if it was never used. */
export function readChannel(rig: PresetRig, id: string, channel: number): ChannelContent | null {
  const block = useGraphStore.getState().blocks.find((b) => b.id === id)
  const content = block && currentChannels(block)[channel]
  if (!content) return null
  const asset = rig.getBlock(id)?.assets?.get(channel)
  // A setting that is not there means its default, but "as it is" where it is pasted.
  const params = { ...defaultParams(block.kind, content.params), ...content.params }
  return { params, asset: asset ? { id: asset.id, name: asset.name } : null }
}

/**
 * Give a channel another model or IR. One that plays goes on as it was until the new
 * one has loaded; an empty one is let go of at once.
 */
async function setAsset(
  rig: PresetRig,
  id: string,
  block: PresetBlock,
  channel: number,
  asset: AssetRef | null,
): Promise<void> {
  const now = block.assets!.get(channel)
  if (!asset) {
    // At once, for the undo step that `setChannels` makes.
    const unloaded = block.kind === 'cab' ? block.clearIR?.(channel) : block.unloadModel?.(channel)
    block.assets!.set(null, channel)
    await unloaded
  } else if (now?.id !== asset.id || now.state !== 'loaded') {
    rig.scenes?.setChannelLoading(id, channel, true)
    block.assets!.set({ ...asset, state: 'waiting' }, channel)
  }
}

async function fill(
  { rig, context }: ChannelRig,
  id: string,
  contents: ReadonlyMap<number, ChannelContent>,
): Promise<void> {
  const block = rig.getBlock(id)
  if (!block?.assets) return
  const unloads: Promise<void>[] = []
  for (const [channel, { asset }] of contents) {
    unloads.push(setAsset(rig, id, block, channel, asset))
  }
  const params = new Map([...contents].map(([i, content]) => [i, content.params] as const))
  useGraphStore.getState().setChannels(id, params)
  await Promise.all(unloads)
  useEngineVersion.getState().bump()
  await loadWaitingChannels(context, rig)
  useEngineVersion.getState().bump()
}

/** Replace what a channel holds, in every scene that is on it. */
export function pasteChannel(
  on: ChannelRig,
  id: string,
  channel: number,
  content: ChannelContent,
): Promise<void> {
  return fill(on, id, new Map([[channel, content]]))
}

/** Exchange what two channels hold. Scenes stay on their letters. */
export async function swapChannels(
  on: ChannelRig,
  id: string,
  a: number,
  b: number,
): Promise<void> {
  const [first, second] = [readChannel(on.rig, id, a), readChannel(on.rig, id, b)]
  if (!first || !second || a === b) return
  await fill(
    on,
    id,
    new Map([
      [a, second],
      [b, first],
    ]),
  )
}

/** Empty a channel that no scene is on. */
export function clearChannel(id: string, channel: number): void {
  useGraphStore.getState().setChannels(id, new Map([[channel, null]]))
  useEngineVersion.getState().bump()
}
