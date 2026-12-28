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
  type BlueprintBlock,
  type ChannelLetter,
  type RigBlueprint,
} from './blueprint'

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
}

export interface CompileBlueprintResult {
  preset: Preset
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
): EffectParams {
  const schema = getParamSchema(kind)
  const params: EffectParams = {}
  const byKey = new Map<string, ParamFieldSchema>()

  for (const field of schema) {
    params[field.key] = field.defaultValue
    byKey.set(field.key, field)
  }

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

/** A new preset id, so saving never writes over a preset that is already there. */
export function createAiPresetId(now = Date.now()): string {
  return `ai-${now}-${Math.random().toString(36).slice(2, 7)}`
}

function sameParams(a: EffectParams, b: EffectParams): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  return [...keys].every((key) => a[key] === b[key])
}

/**
 * The channel a scene uses on an amp, pedal or cab. These blocks keep their
 * settings on channels, so a scene with settings of its own gets a channel
 * with the same capture and those settings, while one is free.
 */
function channelForScene(
  block: PresetBlockData,
  letter: ChannelLetter | undefined,
  overrides: Record<string, number | string | boolean> | undefined,
  sceneName: string,
  warnings: string[],
): number {
  const channels = block.channels!
  const wanted = channelIndexOf(letter)
  const base = channels[wanted] ? wanted : 0
  if (!overrides) return base

  const source = channels[base]!
  const params = sanitizeBlockParams(block.kind, { ...source.params, ...overrides }, warnings)
  const existing = channels.findIndex(
    (c) =>
      c && c.modelId === source.modelId && c.irId === source.irId && sameParams(c.params, params),
  )
  if (existing >= 0) return existing
  const free = channels.indexOf(null)
  if (free < 0) {
    warnings.push(`No free channel on ${block.id} for its settings in "${sceneName}"`)
    return base
  }
  channels[free] = { ...source, params }
  return free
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
 * - Orders blocks in canonical signal order (capped at `GRID_COLS` = 10 serial blocks).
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

  // Stable sort by canonical chain stage
  const ordered: BlueprintBlock[] = blueprint.blocks
    .map((b, idx) => ({ b, idx }))
    .sort((a, b) => {
      const sa = CHAIN_STAGE[a.b.kind] ?? 55
      const sb = CHAIN_STAGE[b.b.kind] ?? 55
      return sa !== sb ? sa - sb : a.idx - b.idx
    })
    .map((x) => x.b)

  if (ordered.length > GRID_COLS) {
    warnings.push(`Trimmed rig from ${ordered.length} to ${GRID_COLS} blocks to fit the grid`)
  }
  const placed = ordered.slice(0, GRID_COLS)

  const blocks: PresetBlockData[] = placed.map((bp, col) => {
    const baseParams = sanitizeBlockParams(bp.kind, bp.params, warnings)
    const row = 0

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

    const queriesByLetter: Partial<Record<ChannelLetter, string>> = {
      ...(bp.assetQuery ? { A: bp.assetQuery } : {}),
      ...(bp.channelQueries ?? {}),
    }

    // Ensure Channel A always exists
    const usedLetters: ChannelLetter[] = ['A']
    for (const letter of CHANNEL_LETTERS) {
      if (letter !== 'A' && queriesByLetter[letter]) usedLetters.push(letter)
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
          match: {
            source: 'local',
            assetId: override.id,
            name: override.name,
            score: 1,
            query: query ?? override.name,
            gear:
              bp.kind === 'cab'
                ? 'cab'
                : (bp.kind as 'amp' | 'amp-cab' | 'pedal' | 'outboard' | 'space'),
          },
        })
      } else if (query && isAssetKind(bp.kind)) {
        const match = resolveBlueprintAsset(bp.kind, query, library)
        resolutions.push({
          blockId: bp.id,
          kind: bp.kind,
          channel: letter,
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

  // Wire IN -> b0 -> b1 -> ... -> OUT and verify with graphValidation.ts
  const path = [IN_RAIL, ...blocks.map((b) => b.id), OUT_RAIL]
  const validatableBlocks = new Map<string, ValidatableBlock>(
    blocks.map((b) => [b.id, { id: b.id, kind: b.kind, col: b.col }]),
  )
  const edges: PresetEdgeData[] = []
  const validatableEdges: ValidatableEdge[] = []

  for (let i = 0; i < path.length - 1; i++) {
    const from = { blockId: path[i]!, port: 0 }
    const to = { blockId: path[i + 1]!, port: 0 }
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
  const sceneChannels = bpScenes.map(
    (src) =>
      new Map(
        blocks
          .filter((b) => b.channels)
          .map((b) => [
            b.id,
            channelForScene(b, src.channels?.[b.id], src.params?.[b.id], src.name, warnings),
          ]),
      ),
  )
  const scenes = createScenes(blocks).map((empty, i) => {
    const from = bpScenes[i] ? i : 0
    const src = bpScenes[from]!
    const onSet = new Set(src.on)
    return {
      ...empty,
      ...(i < bpScenes.length && { name: src.name }),
      level: src.levelDb !== undefined ? dbToLinear(src.levelDb) : 1,
      blocks: Object.fromEntries(
        blocks.map((b) => {
          const channel = sceneChannels[from]!.get(b.id)
          const overrideParams = channel === undefined ? src.params?.[b.id] : undefined
          const params = overrideParams
            ? sanitizeBlockParams(b.kind, { ...b.params, ...overrideParams }, warnings)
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

  return { preset, resolutions, warnings }
}
