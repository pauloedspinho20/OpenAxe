/**
 * Channels A to D (issue #730): a block that holds a model or an IR has four sets
 * of settings, each with a model or IR of its own. A scene keeps only which one the
 * block is on, so an edit is heard in every scene on that channel.
 *
 * As with scenes, the current channel's settings live on the block itself. Its entry
 * in `channels` is only brought up to date when another is chosen; `currentChannels`
 * hides that.
 */
import type { BlockKind, EffectParams } from '../engine/blocks/Block'
import { NAM_MODEL_KINDS } from '../engine/blocks/blockRegistry'
import type { PresetBlockChannel, PresetScene } from './types'

/** Mirrors OPENAXE_CHANNEL_COUNT. */
export const CHANNEL_COUNT = 4

export const hasChannelsKind = (kind: BlockKind): boolean =>
  kind === 'cab' || NAM_MODEL_KINDS.has(kind)

interface ChannelBlock {
  kind: BlockKind
  params: EffectParams
  channel?: number
  channels?: (PresetBlockChannel | null)[]
}

const ASSET_KEYS = ['modelId', 'modelName', 'irId', 'irName'] as const

function contentOf(source: PresetBlockChannel): PresetBlockChannel {
  const content: PresetBlockChannel = { params: source.params }
  for (const key of ASSET_KEYS) {
    const value = source[key]
    if (value !== undefined) content[key] = value
  }
  return content
}

/** The channel a block is on, or undefined for a block without channels. */
export function channelOf(block: ChannelBlock): number | undefined {
  return block.channels && (block.channel ?? 0)
}

/** All four, null where never used, with the current one brought up to date. */
export function currentChannels(block: ChannelBlock): (PresetBlockChannel | null)[] {
  const now = channelOf(block)
  return (block.channels ?? []).map((c, i) => (i === now ? contentOf(block) : c))
}

/** `channel` if the block can be put on it, else the one it is on. */
export function usableChannel(block: ChannelBlock, channel: number | undefined): number {
  const used = channel !== undefined && currentChannels(block)[channel]
  return used ? channel : (channelOf(block) ?? 0)
}

/** The block on another channel. One never used starts as a copy of the current one. */
export function showChannel<B extends ChannelBlock>(block: B, channel: number): B {
  if (!block.channels || channel === channelOf(block)) return block
  const channels = currentChannels(block)
  const content = (channels[channel] ??= contentOf(block))
  const rest = { ...block }
  for (const key of ASSET_KEYS) delete (rest as Partial<PresetBlockChannel>)[key]
  return { ...rest, ...contentOf(content), channel, channels }
}

/** Give a block its four channels, with what it has now as A. */
export function startChannels<B extends ChannelBlock>(block: B): B {
  if (block.channels || !hasChannelsKind(block.kind)) return block
  return { ...block, channel: 0, channels: [contentOf(block), null, null, null] }
}

/** For each channel, the scenes that are on it. `now` is the scene the block shows. */
export function scenesOnChannels(
  block: ChannelBlock & { id: string },
  scenes: readonly PresetScene[],
  now: number,
): number[][] {
  const users: number[][] = Array.from({ length: CHANNEL_COUNT }, () => [])
  if (!block.channels) return users
  scenes.forEach((scene, i) => {
    const own = i === now ? undefined : scene.blocks[block.id]?.channel
    users[usableChannel(block, own)]!.push(i)
  })
  return users
}

/**
 * Put settings into some of a block's channels; null empties one, which must not be
 * in use by a scene.
 */
export function fillChannels<B extends ChannelBlock>(
  block: B,
  contents: ReadonlyMap<number, EffectParams | null>,
): B {
  const now = channelOf(block)
  if (now === undefined) return block
  const channels = currentChannels(block)
  for (const [i, params] of contents) {
    if (params || i !== now) channels[i] = params && { ...channels[i], params }
  }
  return { ...block, params: contents.get(now) ?? block.params, channels }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

function readChannel(value: unknown): PresetBlockChannel | null {
  if (!isObject(value) || !isObject(value.params)) return null
  const content: PresetBlockChannel = { params: value.params as EffectParams }
  for (const key of ASSET_KEYS) {
    const text = value[key]
    if (typeof text === 'string' || text === null) content[key] = text
  }
  return content
}

/** A block's channels as read from a file or the store, made safe to use. */
export function readChannels<B extends ChannelBlock>(block: B): B {
  const { channel: savedChannel, channels: saved, ...rest } = block
  const plain = rest as unknown as B
  if (!hasChannelsKind(block.kind)) return saved || savedChannel !== undefined ? plain : block
  if (!Array.isArray(saved)) return startChannels(plain)
  const channels = Array.from({ length: CHANNEL_COUNT }, (_, i) => readChannel(saved[i]))
  // The engine always has an A.
  channels[0] ??= contentOf(block)
  const channel = savedChannel !== undefined && channels[savedChannel] ? savedChannel : 0
  const stripped = { ...plain }
  for (const key of ASSET_KEYS) delete (stripped as Partial<PresetBlockChannel>)[key]
  return { ...stripped, ...channels[channel]!, channel, channels }
}
