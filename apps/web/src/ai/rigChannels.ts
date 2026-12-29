/** Channels A to D of a generated rig: which capture each scene uses on an amp, pedal or cab. */
import { hasChannelsKind } from '../presets/channels'
import {
  CHANNEL_LETTERS,
  type BlueprintBlock,
  type BlueprintScene,
  type ChannelLetter,
  type RigBlueprint,
} from './blueprint'
import type { CompiledBlockResolution } from './blueprintToPreset'

type AssetOverrides = Record<string, { id: string; name: string }>

export interface ChannelEdit {
  blueprint: RigBlueprint
  assetOverrides: AssetOverrides
}

/** The gear asked for on each channel. A block always has an A. */
export function channelQueriesOf(block: BlueprintBlock): Partial<Record<ChannelLetter, string>> {
  return { ...(block.assetQuery && { A: block.assetQuery }), ...block.channelQueries }
}

const without = <T>(record: Record<string, T> | undefined, key: string): Record<string, T> => {
  const { [key]: _, ...rest } = record ?? {}
  return rest
}

/** A scene with a block's channel and settings replaced. */
function withBlock(
  scene: BlueprintScene,
  blockId: string,
  letter: ChannelLetter,
  params: Record<string, number | string | boolean> | undefined,
): BlueprintScene {
  const { params: all, ...rest } = scene
  const others = without(all, blockId)
  const next = params ? { ...others, [blockId]: params } : others
  return {
    ...rest,
    channels: { ...scene.channels, [blockId]: letter },
    ...(Object.keys(next).length > 0 && { params: next }),
  }
}

/**
 * Writes down the channels the compiler gave a block, so that a change by hand to one of
 * them leaves the others alone. A channel that shared a capture gets its own copy of it.
 */
export function fixChannels(
  { blueprint, assetOverrides }: ChannelEdit,
  resolutions: readonly CompiledBlockResolution[],
  blockId: string,
): ChannelEdit {
  const own = resolutions.filter((r) => r.blockId === blockId)
  const overrides = { ...assetOverrides }
  const queries: Partial<Record<ChannelLetter, string>> = {}
  for (const { channel, copyOf, match } of own) {
    queries[channel] = match.query
    const shared = copyOf && assetOverrides[`${blockId}:${copyOf}`]
    if (shared) overrides[`${blockId}:${channel}`] = shared
  }
  return {
    assetOverrides: overrides,
    blueprint: {
      ...blueprint,
      blocks: blueprint.blocks.map((block) =>
        block.id === blockId ? { ...block, channelQueries: queries } : block,
      ),
      scenes: blueprint.scenes.map((scene, i) => {
        const letter = own.find((r) => r.scenes.includes(i))?.channel
        return letter ? withBlock(scene, blockId, letter, scene.params?.[blockId]) : scene
      }),
    },
  }
}

/**
 * Puts a block on another channel in one scene. As on the grid, a channel that was never
 * used starts as a copy of the current one, and a used one brings its own settings.
 */
export function moveSceneToChannel(
  edit: ChannelEdit,
  resolutions: readonly CompiledBlockResolution[],
  blockId: string,
  scene: number,
  letter: ChannelLetter,
): ChannelEdit {
  const own = resolutions.filter((r) => r.blockId === blockId)
  const from = own.find((r) => r.scenes.includes(scene))
  if (!from || from.channel === letter) return edit
  const { blueprint, assetOverrides } = fixChannels(edit, resolutions, blockId)
  const target = own.find((r) => r.channel === letter)
  const override = assetOverrides[`${blockId}:${from.channel}`]
  const like = target ? target.scenes[0] : scene
  const params = like === undefined ? undefined : blueprint.scenes[like]?.params?.[blockId]
  return {
    assetOverrides:
      !target && override
        ? { ...assetOverrides, [`${blockId}:${letter}`]: override }
        : assetOverrides,
    blueprint: {
      ...blueprint,
      blocks: blueprint.blocks.map((block) =>
        block.id === blockId && !target
          ? { ...block, channelQueries: { ...block.channelQueries, [letter]: from.match.query } }
          : block,
      ),
      scenes: blueprint.scenes.map((s, i) =>
        i === scene ? withBlock(s, blockId, letter, params) : s,
      ),
    },
  }
}

/** The choices made by hand that still stand after a refine: those for gear it did not change. */
export function keepOverrides(
  overrides: AssetOverrides,
  before: RigBlueprint,
  after: RigBlueprint,
): AssetOverrides {
  const asked = (rig: RigBlueprint, key: string) => {
    const [id, letter] = key.split(':')
    const block = rig.blocks.find((b) => b.id === id)
    return block && (channelQueriesOf(block)[letter as ChannelLetter] ?? '').trim().toLowerCase()
  }
  return Object.fromEntries(
    Object.entries(overrides).filter(([key]) => {
      const now = asked(after, key)
      return now !== undefined && now === asked(before, key)
    }),
  )
}

const isAmp = (block: BlueprintBlock) => block.kind === 'amp' || block.kind === 'amp-cab'

/**
 * Models often write one amp block per scene instead of one block with channels. Amps that
 * are never on together become channels of the first, which frees their places on the grid.
 */
function mergeAlternateAmps(rig: RigBlueprint): RigBlueprint {
  const groups = new Map<string, BlueprintBlock[]>()
  for (const amp of rig.blocks.filter(isAmp)) {
    const key = `${amp.kind}|${amp.path ?? ''}`
    groups.set(key, [...(groups.get(key) ?? []), amp])
  }
  let { blocks, scenes } = rig
  for (const amps of groups.values()) {
    const ids = amps.map((b) => b.id)
    const playing = scenes.map((s) => ids.filter((id) => s.on.includes(id)))
    if (
      amps.length < 2 ||
      amps.length > CHANNEL_LETTERS.length ||
      amps.some((b) => b.channelQueries || !b.assetQuery) ||
      playing.some((on) => on.length > 1) ||
      // One that no scene plays was not meant as an alternative.
      ids.some((id) => !playing.some((on) => on.includes(id)))
    ) {
      continue
    }
    const [first, ...others] = amps as [BlueprintBlock, ...BlueprintBlock[]]
    const { assetQuery: _query, params: _params, ...kept } = first
    const channelQueries = Object.fromEntries(
      amps.map((b, i) => [CHANNEL_LETTERS[i]!, b.assetQuery!]),
    )
    const gone = new Set(others.map((b) => b.id))
    blocks = blocks.flatMap((b) =>
      b === first ? [{ ...kept, channelQueries }] : gone.has(b.id) ? [] : [b],
    )
    scenes = scenes.map((scene, i) => {
      const playedId = playing[i]![0]
      const strip = <T>(record: Record<string, T> | undefined) =>
        ids.reduce((rest, id) => without(rest, id), record ?? {})
      const { channels, params, ...rest } = scene
      const base = {
        ...rest,
        on: [...new Set(scene.on.map((id) => (gone.has(id) ? first.id : id)))],
        channels: strip(channels),
        params: strip(params),
      }
      if (!playedId) return base
      const played = amps.find((b) => b.id === playedId)!
      const settings = { ...played.params, ...params?.[playedId] }
      return withBlock(
        base,
        first.id,
        CHANNEL_LETTERS[amps.indexOf(played)]!,
        Object.keys(settings).length > 0 ? settings : undefined,
      )
    })
  }
  return { ...rig, blocks, scenes }
}

/** Channels a model wrote gear for, but forgot to choose in the scenes, or the reverse. */
function matchScenesToChannels(rig: RigBlueprint): RigBlueprint {
  let { scenes } = rig
  for (const block of rig.blocks) {
    if (!hasChannelsKind(block.kind)) continue
    const letters = CHANNEL_LETTERS.filter((l) => l === 'A' || channelQueriesOf(block)[l])
    scenes = scenes.map((scene) => {
      const letter = scene.channels?.[block.id]
      return letter && !letters.includes(letter)
        ? { ...scene, channels: without(scene.channels, block.id) }
        : scene
    })
    // One channel per scene leaves no doubt about which is for which.
    if (
      letters.length > 1 &&
      letters.length === scenes.length &&
      scenes.every((s) => !s.channels?.[block.id])
    ) {
      scenes = scenes.map((s, i) => ({
        ...s,
        channels: { ...s.channels, [block.id]: letters[i]! },
      }))
    }
  }
  return { ...rig, scenes }
}

/** Puts right what a model gets wrong about channels, where its meaning is clear. */
export const repairChannels = (rig: RigBlueprint): RigBlueprint =>
  matchScenesToChannels(mergeAlternateAmps(rig))
