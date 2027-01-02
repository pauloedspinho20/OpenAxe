import type { BlockKind } from '../engine/blocks/Block'
import { EFFECT_KINDS, NAM_MODEL_KINDS } from '../engine/blocks/blockRegistry'
import { MIXER_INPUT_COUNT } from '../engine/blocks/MixerBlock'
import { GRID_COLS, GRID_ROWS, IN_RAIL, OUT_RAIL } from '../engine/gridConfig'

export type ChannelLetter = 'A' | 'B' | 'C' | 'D'

export const CHANNEL_LETTERS: readonly ChannelLetter[] = ['A', 'B', 'C', 'D']

/**
 * Block kinds the AI rig generator is allowed to place.
 * Excludes `send`, `return`, `looper`, `poly-synth` and `fm-synth`, which depend on the player's hardware
 * (the last two on a MIDI keyboard for its chords) or live use, and `mixer`, which the compiler adds itself when a rig has paths.
 */
export const AI_ALLOWED_BLOCK_KINDS: readonly BlockKind[] = [
  ...Array.from(EFFECT_KINDS),
  ...Array.from(NAM_MODEL_KINDS),
  'synth',
]

const AI_ALLOWED_SET = new Set<string>(AI_ALLOWED_BLOCK_KINDS)

/** One row of the grid and one Mixer input per path. */
export const MAX_PATHS = Math.min(GRID_ROWS, MIXER_INPUT_COUNT)

const MAX_BLOCKS = 14

/** One of the parallel signal paths a rig splits into. */
export interface BlueprintPath {
  name: string
  /** Level into the Mixer in dB, on top of the starting level. */
  levelDb?: number
  /** -1 (left) to 1 (right). */
  pan?: number
}

export interface BlueprintBlock {
  /** Short unique slug referenced by scenes, e.g. "gate", "ts", "amp", "delay". */
  id: string
  kind: BlockKind
  /** For NAM/IR blocks only: natural-language gear query, e.g. "Peavey 5150" or "Ibanez TS9". */
  assetQuery?: string
  /** Optional A–D channel asset queries when scenes switch between different amps/pedals/cabs. */
  channelQueries?: Partial<Record<ChannelLetter, string>>
  /** The path the block is on, from 1. Left out: shared by every path, before or after the split. */
  path?: number
  /** Factory block preset an effect starts from, e.g. "bass-leveler". `params` go on top. */
  preset?: string
  /** Optional effect parameter overrides (clamped & validated by blueprintToPreset). */
  params?: Record<string, number | string | boolean>
}

export interface BlueprintScene {
  name: string
  /** Block IDs active (un-bypassed) in this scene. */
  on: string[]
  /** Paths heard in this scene, from 1. Left out: those with a block in `on`. */
  paths?: number[]
  /** Block id to factory block preset, for this scene only. */
  presets?: Record<string, string>
  /** Optional scene output boost/cut in dB (-12 to +12). */
  levelDb?: number
  /** Optional per-block channel switches ('A' | 'B' | 'C' | 'D'). */
  channels?: Record<string, ChannelLetter>
  /** Optional per-block parameter overrides for this scene. */
  params?: Record<string, Record<string, number | string | boolean>>
}

export interface RigBlueprint {
  name: string
  tags?: string[]
  notes?: string
  /** 2 to 4 parallel paths, or left out for a plain chain. */
  paths?: BlueprintPath[]
  blocks: BlueprintBlock[]
  scenes: BlueprintScene[]
}

/**
 * JSON Schema passed to WebLLM (XGrammar) / Chrome Built-in AI (`responseConstraint`)
 * to constrain output structure at decode time. Small models write properties in this
 * order, so the paths are decided before the blocks, and a block's path before its gear.
 */
export const RIG_BLUEPRINT_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'blocks', 'scenes'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 60 },
    tags: {
      type: 'array',
      maxItems: 6,
      items: { type: 'string', minLength: 1, maxLength: 24 },
    },
    notes: { type: 'string', maxLength: 240 },
    paths: {
      type: 'array',
      minItems: 2,
      maxItems: MAX_PATHS,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name'],
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 32 },
          levelDb: { type: 'number', minimum: -24, maximum: 6 },
          pan: { type: 'number', minimum: -1, maximum: 1 },
        },
      },
    },
    blocks: {
      type: 'array',
      minItems: 1,
      maxItems: MAX_BLOCKS,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'kind'],
        properties: {
          id: { type: 'string', minLength: 1, maxLength: 24 },
          kind: { type: 'string', enum: [...AI_ALLOWED_BLOCK_KINDS] },
          path: { type: 'integer', minimum: 1, maximum: MAX_PATHS },
          assetQuery: { type: 'string', maxLength: 80 },
          channelQueries: {
            type: 'object',
            additionalProperties: false,
            properties: {
              A: { type: 'string', maxLength: 80 },
              B: { type: 'string', maxLength: 80 },
              C: { type: 'string', maxLength: 80 },
              D: { type: 'string', maxLength: 80 },
            },
          },
          preset: { type: 'string', maxLength: 40 },
          params: {
            type: 'object',
            additionalProperties: {
              anyOf: [{ type: 'number' }, { type: 'string' }, { type: 'boolean' }],
            },
          },
        },
      },
    },
    scenes: {
      type: 'array',
      minItems: 1,
      maxItems: 8,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'on'],
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 32 },
          on: {
            type: 'array',
            items: { type: 'string' },
          },
          paths: {
            type: 'array',
            minItems: 1,
            maxItems: MAX_PATHS,
            items: { type: 'integer', minimum: 1, maximum: MAX_PATHS },
          },
          levelDb: { type: 'number', minimum: -12, maximum: 12 },
          channels: {
            type: 'object',
            additionalProperties: { type: 'string', enum: ['A', 'B', 'C', 'D'] },
          },
          presets: { type: 'object', additionalProperties: { type: 'string', maxLength: 40 } },
          params: {
            type: 'object',
            additionalProperties: {
              type: 'object',
              additionalProperties: {
                anyOf: [{ type: 'number' }, { type: 'string' }, { type: 'boolean' }],
              },
            },
          },
        },
      },
    },
  },
} as const

/** Common aliases small LLMs occasionally emit for OpenAxe BlockKinds. */
const KIND_ALIASES: Record<string, BlockKind> = {
  gate: 'noise-gate',
  noisegate: 'noise-gate',
  comp: 'compressor',
  overdrive: 'pedal',
  distortion: 'pedal',
  fuzz: 'pedal',
  boost: 'pedal',
  tubescreamer: 'pedal',
  'tube-screamer': 'pedal',
  amplifier: 'amp-cab',
  cabinet: 'cab',
  ir: 'cab',
  pitch: 'pitch-shifter',
  'pitch-shift': 'pitch-shifter',
  ringmod: 'ring-mod',
  'ring-modulator': 'ring-mod',
  granular: 'granular-delay',
  leslie: 'rotary',
}

function normalizeKind(raw: unknown): BlockKind | null {
  if (typeof raw !== 'string') return null
  const lower = raw.trim().toLowerCase()
  if (AI_ALLOWED_SET.has(lower)) return lower as BlockKind
  return KIND_ALIASES[lower] ?? null
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function sanitizeParams(raw: unknown): Record<string, number | string | boolean> | undefined {
  if (!isRecord(raw)) return undefined
  const out: Record<string, number | string | boolean> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v
    else if (typeof v === 'string' || typeof v === 'boolean') out[k] = v
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function sanitizeChannelQueries(raw: unknown): Partial<Record<ChannelLetter, string>> | undefined {
  if (!isRecord(raw)) return undefined
  const out: Partial<Record<ChannelLetter, string>> = {}
  for (const letter of CHANNEL_LETTERS) {
    const val = raw[letter]
    if (typeof val === 'string' && val.trim().length > 0) {
      out[letter] = val.trim().slice(0, 80)
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function clampNumber(raw: unknown, min: number, max: number): number | undefined {
  return typeof raw === 'number' && Number.isFinite(raw)
    ? Math.max(min, Math.min(max, raw))
    : undefined
}

function text(raw: unknown, maxLength: number): string | undefined {
  return typeof raw === 'string' && raw.trim() ? raw.trim().slice(0, maxLength) : undefined
}

/** A path number from 1. Models also write it as "2". */
function pathNumber(raw: unknown): number | undefined {
  const n = typeof raw === 'string' && raw.trim() ? Number(raw) : raw
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 ? n : undefined
}

/**
 * The rig's paths, or undefined for a plain chain. Block path numbers count too, since
 * a model may number its blocks and forget the list. Path numbers stay as written, even
 * past `MAX_PATHS`, so that `describeMisfit` can say what is wrong.
 */
function sanitizePaths(raw: unknown, blocks: BlueprintBlock[]): BlueprintPath[] | undefined {
  const listed = (Array.isArray(raw) ? raw : []).map((item: unknown, i): BlueprintPath => {
    const path = isRecord(item) ? item : {}
    const levelDb = clampNumber(path.levelDb, -24, 6)
    const pan = clampNumber(path.pan, -1, 1)
    return {
      name: text(path.name, 32) ?? text(item, 32) ?? `Path ${i + 1}`,
      ...(levelDb !== undefined && { levelDb }),
      ...(pan !== undefined && { pan }),
    }
  })
  const used = Math.min(MAX_BLOCKS, Math.max(0, ...blocks.map((b) => b.path ?? 0)))
  while (listed.length < used) listed.push({ name: `Path ${listed.length + 1}` })
  return listed.length >= 2 ? listed : undefined
}

/**
 * Extracts a JSON object from raw LLM output (tolerating markdown fences or leading/trailing prose).
 */
export function extractJsonObject(raw: string): string {
  const trimmed = raw.trim()
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  const candidate = (fenced?.[1] ?? trimmed).trim()
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('Model did not return a JSON object')
  }
  return candidate.slice(start, end + 1)
}

/**
 * A rig written with its blocks inside each path (`pathsFormat.ts`) as one with a path number on
 * each block. Any other is returned as it is.
 */
function flattenPaths(rig: Record<string, unknown>): Record<string, unknown> {
  const records = (raw: unknown) => (Array.isArray(raw) ? raw.filter(isRecord) : [])
  const paths = records(rig.paths)
  if (!Array.isArray(rig.before) && !paths.some((p) => Array.isArray(p.blocks))) return rig

  const taken = new Set<string>()
  const placed = [
    ...records(rig.before).map((block) => ({ block, path: undefined })),
    ...paths.flatMap((p, i) => records(p.blocks).map((block) => ({ block, path: i + 1 }))),
    ...records(rig.after).map((block) => ({ block, path: undefined })),
  ].map(({ block, path }) => {
    // Two paths often have an "amp" each.
    const written = String(block.id ?? block.kind)
    const base = written.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 20)
    let id = base
    for (let n = 2; taken.has(id); n++) id = `${base}_${n}`
    taken.add(id)
    return { id, written, path, block: { ...block, id, path } }
  })
  // Settings under a written id are for every block that was written with it.
  const renamed = (settings: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(settings).flatMap(([written, value]) => {
        const blocks = placed.filter((b) => b.written === written)
        return blocks.length > 0 ? blocks.map((b) => [b.id, value]) : [[written, value]]
      }),
    )
  const scenes = records(rig.scenes).map(({ off, ...scene }) => {
    const heard = (Array.isArray(scene.paths) ? scene.paths : []).map(pathNumber)
    const silent = Array.isArray(off) ? off : []
    const on = placed.filter(
      (b) =>
        !silent.includes(b.written) &&
        (b.path === undefined || heard.length === 0 || heard.includes(b.path)),
    )
    const { channels, presets, params } = scene
    return {
      ...scene,
      on: on.map((b) => b.id),
      ...(isRecord(channels) && { channels: renamed(channels) }),
      ...(isRecord(presets) && { presets: renamed(presets) }),
      ...(isRecord(params) && { params: renamed(params) }),
    }
  })
  return { ...rig, blocks: placed.map((b) => b.block), scenes }
}

export interface ParseBlueprintResult {
  blueprint: RigBlueprint
  warnings: string[]
}

/**
 * Parses and normalizes raw LLM JSON into a guaranteed-well-formed `RigBlueprint`.
 * Throws only when the output cannot be salvaged (no JSON or zero usable blocks).
 */
export function parseRigBlueprint(rawText: string): ParseBlueprintResult {
  let written: unknown
  try {
    written = JSON.parse(extractJsonObject(rawText))
  } catch (err) {
    throw new Error(
      `Invalid AI blueprint JSON: ${err instanceof Error ? err.message : String(err)}`,
    )
  }
  if (!isRecord(written)) {
    throw new Error('AI blueprint must be a JSON object')
  }
  const parsed = flattenPaths(written)

  const warnings: string[] = []
  const name =
    typeof parsed.name === 'string' && parsed.name.trim().length > 0
      ? parsed.name.trim().slice(0, 60)
      : 'AI Generated Rig'

  const tags = Array.isArray(parsed.tags)
    ? parsed.tags
        .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
        .map((t) => t.trim().toLowerCase().slice(0, 24))
        .slice(0, 6)
    : undefined

  const notes =
    typeof parsed.notes === 'string' && parsed.notes.trim().length > 0
      ? parsed.notes.trim().slice(0, 240)
      : undefined

  if (!Array.isArray(parsed.blocks) || parsed.blocks.length === 0) {
    throw new Error('AI blueprint contains no blocks')
  }

  const seenIds = new Set<string>()
  const blocks: BlueprintBlock[] = []
  for (let i = 0; i < parsed.blocks.length; i++) {
    const item = parsed.blocks[i]
    if (!isRecord(item)) continue
    const kind = normalizeKind(item.kind)
    if (!kind) {
      warnings.push(`Skipped unsupported block kind "${String(item.kind)}"`)
      continue
    }
    const rawId =
      typeof item.id === 'string' && item.id.trim().length > 0 ? item.id.trim() : `${kind}_${i + 1}`
    let id = rawId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 24)
    if (id === IN_RAIL || id === OUT_RAIL) id = `${id}_${i + 1}`
    while (seenIds.has(id)) id = `${id}_${blocks.length + 1}`.slice(0, 24)
    seenIds.add(id)

    const assetQuery =
      typeof item.assetQuery === 'string' && item.assetQuery.trim().length > 0
        ? item.assetQuery.trim().slice(0, 80)
        : undefined
    const channelQueries = sanitizeChannelQueries(item.channelQueries)
    const params = sanitizeParams(item.params)
    const path = pathNumber(item.path)
    const preset = text(item.preset, 40)

    blocks.push({
      id,
      kind,
      ...(path && { path }),
      ...(assetQuery && { assetQuery }),
      ...(channelQueries && { channelQueries }),
      ...(preset && { preset }),
      ...(params && { params }),
    })
  }

  if (blocks.length === 0) {
    throw new Error('AI blueprint had no supported blocks')
  }

  const paths = sanitizePaths(parsed.paths, blocks)
  if (!paths) for (const block of blocks) delete block.path

  const validBlockIds = new Set(blocks.map((b) => b.id))
  const rawScenes = Array.isArray(parsed.scenes) ? parsed.scenes.slice(0, 8) : []
  const scenes: BlueprintScene[] = []

  for (let i = 0; i < rawScenes.length; i++) {
    const s = rawScenes[i]
    if (!isRecord(s)) continue
    const sceneName =
      typeof s.name === 'string' && s.name.trim().length > 0
        ? s.name.trim().slice(0, 32)
        : `Scene ${i + 1}`
    const on = Array.isArray(s.on)
      ? s.on.filter((id): id is string => typeof id === 'string' && validBlockIds.has(id))
      : blocks.map((b) => b.id)

    const levelDb =
      typeof s.levelDb === 'number' && Number.isFinite(s.levelDb)
        ? Math.max(-12, Math.min(12, s.levelDb))
        : undefined

    let channels: Record<string, ChannelLetter> | undefined
    if (isRecord(s.channels)) {
      const ch: Record<string, ChannelLetter> = {}
      for (const [blockId, val] of Object.entries(s.channels)) {
        if (
          validBlockIds.has(blockId) &&
          typeof val === 'string' &&
          (CHANNEL_LETTERS as readonly string[]).includes(val.toUpperCase())
        ) {
          ch[blockId] = val.toUpperCase() as ChannelLetter
        }
      }
      if (Object.keys(ch).length > 0) channels = ch
    }

    let sceneParams: Record<string, Record<string, number | string | boolean>> | undefined
    if (isRecord(s.params)) {
      const sp: Record<string, Record<string, number | string | boolean>> = {}
      for (const [blockId, val] of Object.entries(s.params)) {
        if (!validBlockIds.has(blockId)) continue
        const clean = sanitizeParams(val)
        if (clean) sp[blockId] = clean
      }
      if (Object.keys(sp).length > 0) sceneParams = sp
    }

    const scenePaths = (Array.isArray(s.paths) ? s.paths : [])
      .map(pathNumber)
      .filter((n): n is number => n !== undefined && n <= (paths?.length ?? 0))

    const presets = isRecord(s.presets)
      ? Object.fromEntries(
          Object.entries(s.presets).flatMap(([blockId, val]) => {
            const slug = validBlockIds.has(blockId) && text(val, 40)
            return slug ? [[blockId, slug]] : []
          }),
        )
      : {}

    scenes.push({
      name: sceneName,
      on,
      ...(scenePaths.length > 0 && { paths: [...new Set(scenePaths)] }),
      ...(Object.keys(presets).length > 0 && { presets }),
      ...(levelDb !== undefined && { levelDb }),
      ...(channels && { channels }),
      ...(sceneParams && { params: sceneParams }),
    })
  }

  if (scenes.length === 0) {
    scenes.push({ name: 'Main', on: blocks.map((b) => b.id) })
  }

  return {
    blueprint: {
      name,
      ...(tags && tags.length > 0 && { tags }),
      ...(notes && { notes }),
      ...(paths && { paths }),
      blocks,
      scenes,
    },
    warnings,
  }
}

/** The gear asked for on each channel. A block always has an A. */
export function channelQueriesOf(block: BlueprintBlock): Partial<Record<ChannelLetter, string>> {
  return { ...(block.assetQuery && { A: block.assetQuery }), ...block.channelQueries }
}

export interface BlueprintLayout {
  /** Shared blocks before the split. A plain chain is all here. */
  before: BlueprintBlock[]
  /** Blocks per path, empty for a plain chain. A path without blocks is a dry one. */
  paths: BlueprintBlock[][]
  /** Shared blocks after the Mixer. */
  after: BlueprintBlock[]
}

/** Sorts a rig's blocks into shared and per-path groups, in the order they were listed. */
export function groupBlocks({ blocks, paths = [] }: RigBlueprint): BlueprintLayout {
  const split = blocks.findIndex((b) => b.path !== undefined)
  // Paths that are all dry have no first block to split at.
  const shared = (after: boolean) =>
    blocks.filter((b, i) => b.path === undefined && (split >= 0 && i > split) === after)
  return {
    before: shared(false),
    paths: paths.map((_, i) => blocks.filter((b) => b.path === i + 1)),
    after: shared(true),
  }
}

/** Grid columns a layout takes: shared blocks, the longest path and its Mixer. */
export function columnsNeeded({ before, paths, after }: BlueprintLayout): number {
  const split = paths.length > 0 ? Math.max(...paths.map((p) => p.length)) + 1 : 0
  return before.length + split + after.length
}

/** Why a rig does not fit the grid, worded for the model, or null when it fits. */
export function describeMisfit(blueprint: RigBlueprint): string | null {
  const count = blueprint.paths?.length ?? 0
  if (count > MAX_PATHS) return `it has ${count} paths, and the grid has room for ${MAX_PATHS}`
  const columns = columnsNeeded(groupBlocks(blueprint))
  if (columns <= GRID_COLS) return null
  return count > 0
    ? `shared blocks, the longest path and the mixer take ${columns} columns, and the grid has ${GRID_COLS}`
    : `it has ${columns} blocks in a row, and the grid has room for ${GRID_COLS}`
}
