import { getFactoryBlockPresets } from '../blockPresets/factoryBlockPresets'
import type { BlockKind, EffectParams } from '../engine/blocks/Block'
import { NAM_MODEL_KINDS } from '../engine/blocks/blockRegistry'
import { canConnect, type ValidatableBlock, type ValidatableEdge } from '../engine/graphValidation'
import { GRID_COLS, IN_RAIL, OUT_RAIL } from '../engine/gridConfig'
import { getParamSchema, type ParamFieldSchema } from '../effects/paramSchema'
import { CHANNEL_COUNT, hasChannelsKind } from '../presets/channels'
import { createScenes, expandPreset, MAX_SCENE_LEVEL } from '../presets/scenes'
import type { Preset, PresetBlockChannel, PresetBlockData, PresetEdgeData } from '../presets/types'
import type { Tone3000LibraryEntry } from '../tone3000/library'
import { resolveBlueprintAsset, type ResolvedAssetMatch } from './assetResolver'
import {
  CHANNEL_LETTERS,
  columnsNeeded,
  groupBlocks,
  MAX_PATHS,
  type BlueprintBlock,
  type BlueprintLayout,
  type BlueprintScene,
  type ChannelLetter,
  type RigBlueprint,
} from './blueprint'
import { channelQueriesOf } from './rigChannels'

/**
 * Canonical guitar/bass signal-chain stage order.
 * Keeps rigs musically coherent when a small LLM emits blocks out of order.
 */
const CHAIN_STAGE: Partial<Record<BlockKind, number>> = {
  'noise-gate': 10,
  'pitch-shifter': 20,
  synth: 25,
  filter: 30,
  compressor: 35,
  pedal: 40,
  outboard: 45,
  amp: 50,
  'amp-cab': 50,
  cab: 60,
  eq: 70,
  chorus: 80,
  flanger: 82,
  phaser: 84,
  tremolo: 86,
  rotary: 88,
  'ring-mod': 90,
  delay: 100,
  'granular-delay': 102,
  reverb: 110,
  space: 115,
}

export interface CompiledBlockResolution {
  blockId: string
  kind: BlockKind
  channel: ChannelLetter
  match: ResolvedAssetMatch
  /** The blueprint's scenes on this channel, from 0. */
  scenes: number[]
  /** The channel whose capture this one shares, with settings of its own. */
  copyOf?: ChannelLetter
}

/** Whether a scene plays a capture that is still to be found. */
export const isMissing = ({ match, scenes, copyOf }: CompiledBlockResolution): boolean =>
  match.source !== 'local' && scenes.length > 0 && !copyOf

/** Where the rig splits, for drawing it by path. */
export interface CompiledPaths {
  mixerId: string
  before: string[]
  paths: { name: string; blocks: string[] }[]
  after: string[]
}

export interface CompileBlueprintResult {
  preset: Preset
  /** Left out for a plain chain. */
  paths?: CompiledPaths
  resolutions: CompiledBlockResolution[]
  warnings: string[]
}

function clampFieldValue(
  field: ParamFieldSchema,
  raw: number | string | boolean,
): number | string | null {
  if (field.control === 'knob') {
    const num = typeof raw === 'number' ? raw : Number(raw)
    if (!Number.isFinite(num)) return null
    return Math.max(field.min, Math.min(field.max, num))
  }
  if (field.control === 'toggle') {
    if (typeof raw === 'boolean') return raw ? 1 : 0
    const num = typeof raw === 'number' ? raw : Number(raw)
    if (!Number.isFinite(num)) return null
    return num >= 0.5 ? 1 : 0
  }
  if (field.control === 'select') {
    const str = String(raw).toLowerCase().trim()
    const exact = field.options.find(
      (o) => o.value.toLowerCase() === str || o.label.toLowerCase() === str,
    )
    return exact ? exact.value : null
  }
  return null
}

/**
 * Builds a complete, schema-clamped `EffectParams` object for a block kind,
 * starting from defaults and applying only valid overrides.
 */
export function sanitizeBlockParams(
  kind: BlockKind,
  overrides: Record<string, number | string | boolean> | undefined,
  warnings: string[],
  base?: EffectParams,
): EffectParams {
  const schema = getParamSchema(kind)
  const params: EffectParams = {}
  const byKey = new Map<string, ParamFieldSchema>()

  for (const field of schema) {
    params[field.key] = field.defaultValue
    byKey.set(field.key, field)
  }

  Object.assign(params, base)
  if (!overrides) return params

  for (const [key, value] of Object.entries(overrides)) {
    const field = byKey.get(key)
    if (!field) {
      warnings.push(`Ignored unknown param "${key}" on ${kind}`)
      continue
    }
    const clamped = clampFieldValue(field, value)
    if (clamped === null) {
      warnings.push(`Ignored invalid value "${String(value)}" for ${kind}.${key}`)
      continue
    }
    params[key] = clamped
  }

  return params
}

/** A factory block preset, by the slug or name a blueprint has for it. */
export function findFactoryPreset(kind: BlockKind, slug: string | undefined) {
  const wanted = slug?.toLowerCase()
  return getFactoryBlockPresets(kind).find(
    (p) => p.id === `factory:${kind}:${wanted}` || p.name.toLowerCase() === wanted,
  )
}

/** The settings of a factory block preset. Falls back to defaults. */
function presetParams(
  kind: BlockKind,
  slug: string | undefined,
  warnings: string[],
): EffectParams | undefined {
  if (!slug) return undefined
  const preset = findFactoryPreset(kind, slug)
  if (!preset) warnings.push(`No "${slug}" preset for ${kind}, so it uses other settings`)
  return preset?.params
}

const isGear = (block: BlueprintBlock) => isAssetKind(block.kind)

/** Drops blocks until the rig fits: effects first, and amps, cabs and pedals only after them. */
function fitToGrid(layout: BlueprintLayout, warnings: string[]): BlueprintLayout {
  const { before, after } = layout
  const paths = layout.paths.slice(0, MAX_PATHS)
  const dropped = layout.paths.slice(MAX_PATHS).flat()
  while (columnsNeeded({ before, paths, after }) > GRID_COLS) {
    const longest = Math.max(0, ...paths.map((p) => p.length))
    // Shortening one of several equally long paths frees no column, so shared blocks go first.
    const long = paths.filter((p) => p.length === longest && longest > 0)
    const groups = long.length === 1 ? [after, long[0]!, before] : [after, before, ...long]
    const group = groups.find((g) => g.some((b) => !isGear(b))) ?? groups.find((g) => g.length > 0)!
    const effect = group.findLastIndex((b) => !isGear(b))
    dropped.push(...group.splice(effect >= 0 ? effect : group.length - 1, 1))
  }
  if (dropped.length > 0) {
    warnings.push(
      `Left out to fit the grid: ${dropped.map((b) => b.assetQuery ?? b.id).join(', ')}`,
    )
  }
  return { before, paths, after }
}

/** Keeps the order asked for, except that a cab cannot come before its amp. */
function cabsAfterAmps(blocks: BlueprintBlock[]): BlueprintBlock[] {
  const lastAmp = blocks.findLastIndex((b) => b.kind === 'amp')
  const early = blocks.slice(0, Math.max(0, lastAmp)).filter((b) => b.kind === 'cab')
  // With several amps, a cab between them already follows one.
  if (early.length === 0 || blocks.findIndex((b) => b.kind === 'amp') < blocks.indexOf(early[0]!)) {
    return blocks
  }
  const rest = blocks.filter((b) => !early.includes(b))
  rest.splice(rest.findIndex((b) => b.kind === 'amp') + 1, 0, ...early)
  return rest
}

/**
 * The paths heard in a scene. A path whose blocks are all off would still pass the
 * dry signal, so unless the scene lists its paths, such a path is muted.
 */
function audiblePaths(scene: BlueprintScene, paths: BlueprintBlock[][]): Set<number> {
  const all = paths.map((_, i) => i)
  const listed = all.filter((i) => scene.paths?.includes(i + 1))
  if (listed.length > 0) return new Set(listed)
  const on = all.filter(
    (i) => paths[i]!.length === 0 || paths[i]!.some((b) => scene.on.includes(b.id)),
  )
  const played = on.some((i) => paths[i]!.length > 0)
  return new Set(played ? on : all)
}

/** A new preset id, so saving never writes over a preset that is already there. */
export function createAiPresetId(now = Date.now()): string {
  return `ai-${now}-${Math.random().toString(36).slice(2, 7)}`
}

function sameParams(a: EffectParams, b: EffectParams): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  return [...keys].every((key) => a[key] === b[key])
}

/**
 * The channel each scene uses on an amp, pedal or cab. These blocks keep their settings on
 * channels, so scenes that want one channel with different settings can't share it: the first
 * has it, and the others get a free channel with the same capture and their own settings.
 */
function channelsForScenes(
  block: PresetBlockData,
  scenes: readonly BlueprintScene[],
  resolutions: CompiledBlockResolution[],
  warnings: string[],
): number[] {
  const channels = block.channels!
  const written = channels.map((c) => c?.params)
  const placed: { wanted: number; params: EffectParams; channel: number }[] = []
  const place = (scene: BlueprintScene): number => {
    const letter = channelIndexOf(scene.channels?.[block.id])
    const wanted = written[letter] ? letter : 0
    const overrides = scene.params?.[block.id]
    const params = overrides
      ? sanitizeBlockParams(block.kind, { ...written[wanted], ...overrides }, warnings)
      : written[wanted]!
    const sharing = placed.filter((p) => p.wanted === wanted)
    const same = sharing.find((p) => sameParams(p.params, params))
    if (same) return same.channel
    const channel = sharing.length === 0 ? wanted : channels.indexOf(null)
    if (channel < 0) {
      warnings.push(`No free channel on ${block.id} for its settings in "${scene.name}"`)
      return wanted
    }
    channels[channel] = { ...channels[wanted]!, params }
    // The block itself shows channel A.
    if (channel === 0) block.params = params
    placed.push({ wanted, params, channel })
    return channel
  }
  const chosen = scenes.map(place)

  const own = resolutions.filter((r) => r.blockId === block.id)
  for (const { wanted, channel } of placed) {
    const source = own.find((r) => r.channel === CHANNEL_LETTERS[wanted])
    if (channel !== wanted && source) {
      const copy = { ...source, channel: CHANNEL_LETTERS[channel]!, copyOf: source.channel }
      own.push(copy)
      resolutions.push(copy)
    }
  }
  for (const resolution of own) {
    resolution.scenes = chosen.flatMap((channel, scene) =>
      CHANNEL_LETTERS[channel] === resolution.channel ? [scene] : [],
    )
  }
  return chosen
}

function dbToLinear(db: number): number {
  const linear = 10 ** (db / 20)
  return Math.max(0.1, Math.min(MAX_SCENE_LEVEL, linear))
}

function isAssetKind(kind: BlockKind): boolean {
  return kind === 'cab' || NAM_MODEL_KINDS.has(kind)
}

function channelIndexOf(letter: ChannelLetter | undefined): number {
  if (!letter) return 0
  const idx = CHANNEL_LETTERS.indexOf(letter)
  return idx >= 0 ? idx : 0
}

/**
 * Deterministically compiles a `RigBlueprint` into a fully valid OpenAxe `Preset`:
 * - Lays out a plain chain in canonical signal order, or parallel paths as one row each
 *   into a Mixer, and leaves out what does not fit the grid.
 * - Resolves NAM/IR queries against `library` and `FACTORY_PACK`.
 * - Clamps all effect params to `paramSchema.ts` / `generatedParamRanges.ts`.
 * - Generates left-to-right cables validated with `graphValidation.ts`.
 * - Expands into the 8-scene, A–D channel preset format.
 */
export function compileBlueprintToPreset(
  blueprint: RigBlueprint,
  library: readonly Tone3000LibraryEntry[],
  options?: {
    id?: string
    now?: number
    /** Optional manual asset overrides selected by the user in the preview UI, keyed by `${blockId}:${channel}`. */
    assetOverrides?: ReadonlyMap<string, { id: string; name: string }>
  },
): CompileBlueprintResult {
  const warnings: string[] = []
  const resolutions: CompiledBlockResolution[] = []

  const grouped = groupBlocks(blueprint)
  const parallel = grouped.paths.length > 0
  const layout = fitToGrid(
    parallel
      ? {
          before: cabsAfterAmps(grouped.before),
          paths: grouped.paths.map(cabsAfterAmps),
          after: cabsAfterAmps(grouped.after),
        }
      : {
          ...grouped,
          // Stable sort by canonical chain stage
          before: grouped.before.toSorted(
            (a, b) => (CHAIN_STAGE[a.kind] ?? 55) - (CHAIN_STAGE[b.kind] ?? 55),
          ),
        },
    warnings,
  )

  const splitCol = layout.before.length
  const mixerCol = splitCol + Math.max(0, ...layout.paths.map((p) => p.length))
  const placed = [
    ...layout.before.map((bp, col) => ({ bp, row: 0, col })),
    ...layout.paths.flatMap((path, row) => path.map((bp, i) => ({ bp, row, col: splitCol + i }))),
    ...layout.after.map((bp, i) => ({ bp, row: 0, col: mixerCol + 1 + i })),
  ]

  const blocks: PresetBlockData[] = placed.map(({ bp, row, col }) => {
    const baseParams = sanitizeBlockParams(
      bp.kind,
      bp.params,
      warnings,
      presetParams(bp.kind, bp.preset, warnings),
    )

    if (!hasChannelsKind(bp.kind)) {
      return {
        id: bp.id,
        kind: bp.kind,
        row,
        col,
        params: baseParams,
      }
    }

    const channels: (PresetBlockChannel | null)[] = Array.from(
      { length: CHANNEL_COUNT },
      () => null,
    )

    const queriesByLetter = channelQueriesOf(bp)

    // Ensure Channel A always exists
    const usedLetters: ChannelLetter[] = ['A']
    for (const letter of CHANNEL_LETTERS) {
      if (letter !== 'A' && queriesByLetter[letter] !== undefined) usedLetters.push(letter)
    }

    for (const letter of usedLetters) {
      const chIdx = channelIndexOf(letter)
      const override = options?.assetOverrides?.get(`${bp.id}:${letter}`)
      const query = queriesByLetter[letter]

      let channelData: PresetBlockChannel = { params: baseParams }

      if (override) {
        channelData =
          bp.kind === 'cab'
            ? { params: baseParams, irId: override.id, irName: override.name }
            : { params: baseParams, modelId: override.id, modelName: override.name }
        resolutions.push({
          blockId: bp.id,
          kind: bp.kind,
          channel: letter,
          scenes: [],
          match: {
            source: 'local',
            assetId: override.id,
            name: override.name,
            score: 1,
            query: query || override.name,
            gear:
              bp.kind === 'cab'
                ? 'cab'
                : (bp.kind as 'amp' | 'amp-cab' | 'pedal' | 'outboard' | 'space'),
          },
        })
      } else if (isAssetKind(bp.kind)) {
        // Without a query nothing matches, and the block still needs a capture.
        const match = resolveBlueprintAsset(bp.kind, query ?? '', library)
        resolutions.push({
          blockId: bp.id,
          kind: bp.kind,
          channel: letter,
          scenes: [],
          match,
        })
        if (match.source === 'local' && match.assetId) {
          channelData =
            bp.kind === 'cab'
              ? { params: baseParams, irId: match.assetId, irName: match.name }
              : { params: baseParams, modelId: match.assetId, modelName: match.name }
        }
      }

      channels[chIdx] = channelData
    }

    const chA = channels[0]!
    return {
      id: bp.id,
      kind: bp.kind,
      row,
      col,
      ...chA,
      channel: 0,
      channels,
    }
  })

  let mixerId = 'mixer'
  while (blocks.some((b) => b.id === mixerId)) mixerId += '_'
  if (parallel) {
    const levels = layout.paths.flatMap((_, i) => {
      const { levelDb = 0, pan = 0 } = blueprint.paths![i]!
      return [
        // Paths carry the same notes, so equal shares are what keeps their sum from clipping.
        [`in${i}_level`, 10 ** (levelDb / 20) / layout.paths.length],
        [`in${i}_pan`, pan],
      ] as const
    })
    blocks.splice(blocks.length - layout.after.length, 0, {
      id: mixerId,
      kind: 'mixer',
      row: 0,
      col: mixerCol,
      params: sanitizeBlockParams('mixer', Object.fromEntries(levels), warnings),
    })
  }

  // Wire IN -> shared -> each path -> Mixer -> shared -> OUT and verify with graphValidation.ts
  const cables: [from: string, to: string, port: number][] = []
  const chain = (from: string, ids: string[]): string => {
    for (const id of ids) {
      cables.push([from, id, 0])
      from = id
    }
    return from
  }
  const ids = (group: BlueprintBlock[]) => group.map((b) => b.id)
  let end = chain(IN_RAIL, ids(layout.before))
  if (parallel) {
    const split = end
    layout.paths.forEach((path, i) => cables.push([chain(split, ids(path)), mixerId, i]))
    end = chain(mixerId, ids(layout.after))
  }
  cables.push([end, OUT_RAIL, 0])

  const validatableBlocks = new Map<string, ValidatableBlock>(
    blocks.map((b) => [b.id, { id: b.id, kind: b.kind, col: b.col }]),
  )
  const edges: PresetEdgeData[] = []
  const validatableEdges: ValidatableEdge[] = []

  for (const [i, [source, target, port]] of cables.entries()) {
    const from = { blockId: source, port: 0 }
    const to = { blockId: target, port }
    const check = canConnect(validatableBlocks, validatableEdges, from, to)
    if (!check.ok) {
      warnings.push(`Skipped invalid cable ${from.blockId} -> ${to.blockId}: ${check.reason}`)
      continue
    }
    const edge: PresetEdgeData = { id: `e${i + 1}`, from, to }
    edges.push(edge)
    validatableEdges.push(edge)
  }

  // Build 8 scenes (unused scenes mirror Scene 1, matching factoryRigs.ts convention)
  const bpScenes = blueprint.scenes
  // Channels are given out before the scenes are built, once per blueprint scene.
  const channelsOf = new Map(
    blocks
      .filter((b) => b.channels)
      .map((b) => [b.id, channelsForScenes(b, bpScenes, resolutions, warnings)]),
  )
  const scenes = createScenes(blocks).map((empty, i) => {
    const from = bpScenes[i] ? i : 0
    const src = bpScenes[from]!
    const audible = audiblePaths(src, layout.paths)
    const onSet = new Set([...src.on, mixerId])
    // Naming a path but none of its blocks means the path as built, not its dry signal.
    for (const path of audible) {
      const members = ids(layout.paths[path]!)
      if (src.paths && !members.some((id) => onSet.has(id))) members.forEach((id) => onSet.add(id))
    }
    const mutes = Object.fromEntries(
      layout.paths.map((_, path) => [`in${path}_mute`, audible.has(path) ? 0 : 1]),
    )
    return {
      ...empty,
      ...(i < bpScenes.length && { name: src.name }),
      level: src.levelDb !== undefined ? dbToLinear(src.levelDb) : 1,
      blocks: Object.fromEntries(
        blocks.map((b) => {
          const channel = channelsOf.get(b.id)?.[from]
          const changes = channel === undefined ? src.params?.[b.id] : undefined
          const preset =
            channel === undefined ? presetParams(b.kind, src.presets?.[b.id], warnings) : undefined
          const params =
            b.id === mixerId
              ? { ...b.params, ...mutes }
              : changes || preset
                ? sanitizeBlockParams(b.kind, changes, warnings, preset ?? b.params)
                : b.params
          return [
            b.id,
            {
              params: b.channels ? {} : params,
              bypass: !onSet.has(b.id),
              ...(channel !== undefined && { channel }),
            },
          ]
        }),
      ),
    }
  })

  const now = options?.now ?? Date.now()
  const id = options?.id ?? createAiPresetId(now)
  const tags = Array.from(new Set(['ai', ...(blueprint.tags ?? [])])).slice(0, 6)

  const preset = expandPreset({
    id,
    name: blueprint.name,
    tags,
    favorite: false,
    createdAt: now,
    updatedAt: now,
    blocks,
    edges,
    masterLevel: 1,
    masterMuted: false,
    scenes,
    activeScene: 0,
    hasChannels: true,
  })

  return {
    preset,
    ...(parallel && {
      paths: {
        mixerId,
        before: ids(layout.before),
        paths: layout.paths.map((path, i) => ({
          name: blueprint.paths![i]!.name,
          blocks: ids(path),
        })),
        after: ids(layout.after),
      },
    }),
    resolutions,
    warnings,
  }
}
