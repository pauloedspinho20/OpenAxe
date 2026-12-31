/** Channels A to D of a generated rig: which capture each scene uses on an amp, pedal or cab. */
import { hasChannelsKind } from '../presets/channels'
import {
  CHANNEL_LETTERS,
  channelQueriesOf,
  type BlueprintBlock,
  type BlueprintScene,
  type ChannelLetter,
  type RigBlueprint,
} from './blueprint'
import type { CompiledBlockResolution } from './blueprintToPreset'
import { isAmpName, PEDALS } from './gearNames'
import { ampMakers, ampMakersIn, ampsByScene, onlyAmpNamed, wantedText } from './requestCheck'
import { addNamedEffects, dropUselessEffects, followEffects, withOnly } from './rigEffects'

type AssetOverrides = Record<string, { id: string; name: string }>

export interface ChannelEdit {
  blueprint: RigBlueprint
  assetOverrides: AssetOverrides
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

/** "JCM 900" and "jcm900" are the same gear. */
const gearKey = (query: string) => query.toLowerCase().replace(/[^a-z0-9]/g, '')

/**
 * Models also write an amp again under another id, often next to a block that already has it
 * on a channel. The repeats are folded into the first block with that gear, so that the signal
 * does not run through the same amp twice. A repeat that a scene turns on says which channel
 * it wants, unless the scene chose one.
 */
function foldRepeatedAmps(rig: RigBlueprint): RigBlueprint {
  const amps = rig.blocks.filter(isAmp)
  const keys = (block: BlueprintBlock) => Object.values(channelQueriesOf(block)).map(gearKey)
  // Those with channels first, as a block with one amp can be a repeat of one of theirs.
  const owners = amps.toSorted(
    (a, b) => Number(Boolean(b.channelQueries)) - Number(Boolean(a.channelQueries)),
  )
  const ownerOf = new Map<string, BlueprintBlock>()
  for (const [i, amp] of owners.entries()) {
    const gear = keys(amp)
    const owner = owners
      .slice(0, i)
      .find(
        (o) =>
          !ownerOf.has(o.id) &&
          o.path === amp.path &&
          gear.length > 0 &&
          gear.every((key) => keys(o).includes(key)),
      )
    if (owner) ownerOf.set(amp.id, owner)
  }
  if (ownerOf.size === 0) return rig

  let { scenes } = rig
  for (const owner of new Set(ownerOf.values())) {
    const repeats = amps.filter((b) => ownerOf.get(b.id) === owner)
    scenes = scenes.map((scene) => {
      const played = repeats.filter((b) => scene.on.includes(b.id))
      const on = scene.on.filter((id) => !repeats.some((b) => b.id === id))
      if (played.length > 0 && !on.includes(owner.id)) on.push(owner.id)
      const next = { ...scene, on }
      const only = played.length === 1 && !played[0]!.channelQueries ? played[0]! : undefined
      const letter =
        scene.channels?.[owner.id] ??
        (only &&
          CHANNEL_LETTERS.find(
            (l) => gearKey(channelQueriesOf(owner)[l] ?? '') === gearKey(only.assetQuery ?? ''),
          ))
      const params = scene.params?.[owner.id] ?? (only && scene.params?.[only.id])
      return letter ? withBlock(next, owner.id, letter, params) : next
    })
  }
  return { ...rig, scenes, blocks: rig.blocks.filter((b) => !ownerOf.has(b.id)) }
}

/** Removes gear from before or after the split when it is on a path too: that is where it goes. */
function dropSharedRepeats(rig: RigBlueprint): RigBlueprint {
  if (!rig.paths) return rig
  const gear = (block: BlueprintBlock) => Object.values(channelQueriesOf(block)).map(gearKey)
  const onPaths = new Set(rig.blocks.filter((b) => b.path !== undefined).flatMap(gear))
  const isRepeat = (b: BlueprintBlock) =>
    b.path === undefined && gear(b).length > 0 && gear(b).every((key) => onPaths.has(key))
  const gone = new Set(rig.blocks.filter(isRepeat).map((b) => b.id))
  if (gone.size === 0) return rig
  const kept = rig.blocks.filter((b) => !gone.has(b.id))
  // The one removed may have been the one with the cab.
  const cabs = new Set(
    rig.blocks.filter((b) => b.kind === 'amp-cab' && gone.has(b.id)).flatMap(gear),
  )
  const needsCab = (b: BlueprintBlock) =>
    b.kind === 'amp' &&
    gear(b).some((key) => cabs.has(key)) &&
    !kept.some((c) => c.kind === 'cab' && (c.path === undefined || c.path === b.path))
  return {
    ...rig,
    blocks: kept.map((b) => (needsCab(b) ? { ...b, kind: 'amp-cab' as const } : b)),
    scenes: rig.scenes.map((s) => ({ ...s, on: s.on.filter((id) => !gone.has(id)) })),
  }
}

/**
 * Models also write an amp as a pedal, next to the amp or instead of it. That runs the sound
 * through a second amp nobody asked for. A request that mentions a pedal can mean one by a maker
 * of amps, and an amp it names that is nowhere else in the rig is left where it is.
 */
function dropAmpPedals(rig: RigBlueprint, request: string): RigBlueprint {
  if (rig.paths || /\b(pedals?|no amp|without (an )?amp)\b/i.test(request)) return rig
  const makersOf = (b: BlueprintBlock) => Object.values(channelQueriesOf(b)).flatMap(ampMakersIn)
  const amps = rig.blocks.filter(isAmp)
  const named = onlyAmpNamed(request)
  const missing = ampMakers(wantedText(request)).filter(
    (maker) => maker !== named?.maker && !amps.flatMap(makersOf).includes(maker),
  )
  const wrong = rig.blocks.filter(
    (b) =>
      b.kind === 'pedal' &&
      isAmpName(b.assetQuery ?? '') &&
      !makersOf(b).some((maker) => missing.includes(maker)),
  )
  const [first] = wrong
  if (!first) return rig
  const hasPedal = rig.blocks.some((b) => b.kind === 'pedal' && !wrong.includes(b))
  // "With an overdrive" still needs one, in the amp's place.
  const pedal = hasPedal ? undefined : PEDALS.exec(wantedText(request))?.[0]
  const kind = rig.blocks.some((b) => b.kind === 'cab') ? 'amp' : 'amp-cab'
  const instead: BlueprintBlock | undefined =
    amps.length === 0
      ? { id: first.id, kind, assetQuery: named?.gear ?? first.assetQuery! }
      : pedal
        ? { id: first.id, kind: 'pedal', assetQuery: pedal }
        : undefined
  const kept = withOnly(
    rig,
    rig.blocks.filter((b) => !wrong.includes(b) || (b === first && instead)),
  )
  if (!instead) return kept
  return {
    ...kept,
    blocks: kept.blocks.map((b) => (b === first ? instead : b)),
    // Settings made for other gear mean nothing here.
    scenes: kept.scenes.map((s) => ({
      ...s,
      on: isAmp(instead) ? [...new Set([...s.on, first.id])] : s.on,
      ...(s.params && { params: without(s.params, first.id) }),
    })),
  }
}

/** Takes the one amp a request names, when the model wrote another, like a 5150 with a Mesa cab. */
function correctAmp(rig: RigBlueprint, request: string): RigBlueprint {
  const named = onlyAmpNamed(request)
  const [amp, ...others] = rig.blocks.filter(isAmp)
  if (rig.paths || !named || !amp?.assetQuery || others.length > 0 || amp.channelQueries) return rig
  if (ampMakersIn(amp.assetQuery).includes(named.maker)) return rig
  return {
    ...rig,
    blocks: rig.blocks.map((b) => (b === amp ? { ...b, assetQuery: named.gear } : b)),
  }
}

/**
 * Puts the amp a request names for a scene on that scene, whatever the model chose. An amp the
 * rig lacks gets a free channel. With paths, amps can play together, so those are left alone.
 */
function followAmps(rig: RigBlueprint, request: string): RigBlueprint {
  const amps = rig.blocks.filter(isAmp)
  if (rig.paths || amps.length !== 1) return rig
  const [amp] = amps as [BlueprintBlock]
  const queries = channelQueriesOf(amp)
  let { scenes } = rig
  for (const [scene, { maker, gear }] of ampsByScene(
    request,
    scenes.map((s) => s.name),
  )) {
    const letter =
      CHANNEL_LETTERS.find((l) => ampMakersIn(queries[l] ?? '').includes(maker)) ??
      CHANNEL_LETTERS.find((l) => !queries[l])
    if (!letter) continue
    queries[letter] ??= gear
    scenes = scenes.map((s, i) =>
      i === scene
        ? withBlock(
            { ...s, on: [...new Set([...s.on, amp.id])] },
            amp.id,
            letter,
            s.params?.[amp.id],
          )
        : s,
    )
  }
  if (Object.keys(queries).length < 2) return rig
  const { assetQuery: _, ...rest } = amp
  return {
    ...rig,
    scenes,
    blocks: rig.blocks.map((b) => (b === amp ? { ...rest, channelQueries: queries } : b)),
  }
}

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

/**
 * Puts right what a model gets wrong about channels, scenes and effects, where the meaning is
 * clear. `isNew`: the request describes the whole rig, not a change to one.
 */
export function repairRig(rig: RigBlueprint, request = '', isNew = false): RigBlueprint {
  const merged = mergeAlternateAmps(foldRepeatedAmps(dropSharedRepeats(rig)))
  const matched = followAmps(
    matchScenesToChannels(isNew ? correctAmp(dropAmpPedals(merged, request), request) : merged),
    request,
  )
  if (!isNew) return followEffects(matched, request)
  return dropUselessEffects(followEffects(addNamedEffects(matched, request), request), request)
}
