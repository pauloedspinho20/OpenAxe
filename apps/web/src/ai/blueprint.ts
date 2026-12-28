import type { BlockKind } from '../engine/blocks/Block'
import { EFFECT_KINDS, NAM_MODEL_KINDS } from '../engine/blocks/blockRegistry'

export type ChannelLetter = 'A' | 'B' | 'C' | 'D'

export const CHANNEL_LETTERS: readonly ChannelLetter[] = ['A', 'B', 'C', 'D']

/**
 * Block kinds the AI rig generator is allowed to place.
 * Excludes routing-only relays (`send`, `return`, `mixer`) and `looper` in v1 so
 * every generated rig is a guaranteed valid left-to-right serial chain.
 */
export const AI_ALLOWED_BLOCK_KINDS: readonly BlockKind[] = [
  ...Array.from(EFFECT_KINDS),
  ...Array.from(NAM_MODEL_KINDS),
  'synth',
]

const AI_ALLOWED_SET = new Set<string>(AI_ALLOWED_BLOCK_KINDS)

export interface BlueprintBlock {
  /** Short unique slug referenced by scenes, e.g. "gate", "ts", "amp", "delay". */
  id: string
  kind: BlockKind
  /** For NAM/IR blocks only: natural-language gear query, e.g. "Peavey 5150" or "Ibanez TS9". */
  assetQuery?: string
  /** Optional A–D channel asset queries when scenes switch between different amps/pedals/cabs. */
  channelQueries?: Partial<Record<ChannelLetter, string>>
  /** Optional effect parameter overrides (clamped & validated by blueprintToPreset). */
  params?: Record<string, number | string | boolean>
}

export interface BlueprintScene {
  name: string
  /** Block IDs active (un-bypassed) in this scene. */
  on: string[]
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
  blocks: BlueprintBlock[]
  scenes: BlueprintScene[]
}

/**
 * JSON Schema passed to WebLLM (XGrammar) / Chrome Built-in AI (`responseConstraint`)
 * to constrain output structure at decode time.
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
    blocks: {
      type: 'array',
      minItems: 1,
      maxItems: 10,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'kind'],
        properties: {
          id: { type: 'string', minLength: 1, maxLength: 24 },
          kind: { type: 'string', enum: [...AI_ALLOWED_BLOCK_KINDS] },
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
          levelDb: { type: 'number', minimum: -12, maximum: 12 },
          channels: {
            type: 'object',
            additionalProperties: { type: 'string', enum: ['A', 'B', 'C', 'D'] },
          },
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

export interface ParseBlueprintResult {
  blueprint: RigBlueprint
  warnings: string[]
}

/**
 * Parses and normalizes raw LLM JSON into a guaranteed-well-formed `RigBlueprint`.
 * Throws only when the output cannot be salvaged (no JSON or zero usable blocks).
 */
export function parseRigBlueprint(rawText: string): ParseBlueprintResult {
  let parsed: unknown
  try {
    parsed = JSON.parse(extractJsonObject(rawText))
  } catch (err) {
    throw new Error(
      `Invalid AI blueprint JSON: ${err instanceof Error ? err.message : String(err)}`,
    )
  }
  if (!isRecord(parsed)) {
    throw new Error('AI blueprint must be a JSON object')
  }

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
    while (seenIds.has(id)) id = `${id}_${blocks.length + 1}`.slice(0, 24)
    seenIds.add(id)

    const assetQuery =
      typeof item.assetQuery === 'string' && item.assetQuery.trim().length > 0
        ? item.assetQuery.trim().slice(0, 80)
        : undefined
    const channelQueries = sanitizeChannelQueries(item.channelQueries)
    const params = sanitizeParams(item.params)

    blocks.push({
      id,
      kind,
      ...(assetQuery && { assetQuery }),
      ...(channelQueries && { channelQueries }),
      ...(params && { params }),
    })
  }

  if (blocks.length === 0) {
    throw new Error('AI blueprint had no supported blocks')
  }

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

    scenes.push({
      name: sceneName,
      on,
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
      blocks,
      scenes,
    },
    warnings,
  }
}
