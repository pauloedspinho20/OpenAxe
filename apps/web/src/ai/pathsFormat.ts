/**
 * The JSON a model writes for a rig with parallel paths. Each path holds its own blocks: in the
 * blueprint, every block has a path number instead, which small models forget to write.
 * `parseRigBlueprint` turns this format back into a blueprint.
 */
import {
  AI_ALLOWED_BLOCK_KINDS,
  channelQueriesOf,
  groupBlocks,
  MAX_PATHS,
  RIG_BLUEPRINT_JSON_SCHEMA,
  type BlueprintBlock,
  type RigBlueprint,
} from './blueprint'
import type { GrammarSchema } from './jsonGrammar'
import { pathsAsked, scenesAsked } from './requestCheck'

type PathBlock = Omit<BlueprintBlock, 'path'>

export interface PathsRig {
  name: string
  tags?: string[]
  notes?: string
  /** Written first: asked for what is before the split, models list the gear of the paths. */
  paths: { name: string; levelDb?: number; pan?: number; blocks: PathBlock[] }[]
  before: PathBlock[]
  after: PathBlock[]
  scenes: (Omit<RigBlueprint['scenes'][number], 'on'> & { off?: string[] })[]
}

export const asksForPaths = (request: string): boolean =>
  /\b(split\w*|parallel|paths?|flows?|blend\w*|branch\w*|wet.?dry)\b/i.test(request)

/** A blueprint as the model writes it. */
export function toPathsRig(rig: RigBlueprint): PathsRig {
  const { before, paths, after } = groupBlocks(rig)
  const plain = ({ path: _, ...block }: BlueprintBlock): PathBlock => ({
    ...block,
    // Required on gear in the schema.
    ...(channelQueriesOf(block).A && { assetQuery: channelQueriesOf(block).A! }),
  })
  return {
    name: rig.name,
    ...(rig.tags && { tags: rig.tags }),
    ...(rig.notes && { notes: rig.notes }),
    paths: paths.map((blocks, i) => ({ ...rig.paths![i]!, blocks: blocks.map(plain) })),
    before: before.map(plain),
    after: after.map(plain),
    scenes: rig.scenes.map(({ name, on, paths: listed, ...scene }) => {
      const heard =
        listed ??
        paths.flatMap((blocks, i) => (blocks.some((b) => on.includes(b.id)) ? [i + 1] : []))
      const off = rig.blocks.filter(
        (b) => !on.includes(b.id) && (b.path === undefined || heard.includes(b.path)),
      )
      return {
        name,
        ...(heard.length > 0 && { paths: heard }),
        ...(off.length > 0 && { off: off.map((b) => b.id) }),
        ...scene,
      }
    }),
  }
}

const GEAR_KINDS = ['amp', 'amp-cab', 'pedal', 'cab', 'outboard', 'space'] as const

/** The schema for a request, which holds the model to the paths and scenes it counts. */
export function pathsRigSchema(request: string, previous?: RigBlueprint | null): GrammarSchema {
  const { name, tags, notes, blocks, paths, scenes } = RIG_BLUEPRINT_JSON_SCHEMA.properties
  const { id, assetQuery, channelQueries, preset, params } = blocks.items.properties
  const { on: _, name: sceneName, paths: heard, channels, ...sceneRest } = scenes.items.properties
  const withChannels =
    /\bchannels?\b/i.test(request) || previous?.blocks.some((b) => b.channelQueries)
  const isGear = (kind: string) => (GEAR_KINDS as readonly string[]).includes(kind)
  const block = {
    anyOf: [
      {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'kind', 'assetQuery'],
        properties: {
          id,
          kind: { type: 'string', enum: AI_ALLOWED_BLOCK_KINDS.filter(isGear) },
          assetQuery: { ...assetQuery, minLength: 2 },
          ...(withChannels && { channelQueries }),
          params,
        },
      },
      {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'kind'],
        properties: {
          id,
          kind: { type: 'string', enum: AI_ALLOWED_BLOCK_KINDS.filter((kind) => !isGear(kind)) },
          preset,
          params,
        },
      },
    ],
  }
  const list = (minItems: number, maxItems: number) => ({
    type: 'array',
    minItems,
    maxItems,
    items: block,
  })
  // A change can take a path away, so only a new rig is held to its count.
  const count = previous ? undefined : pathsAsked(request)
  const mayBeDry = previous || /\b(dry|clean|direct|di|untouched|unprocessed)\b/i.test(request)
  return {
    type: 'object',
    additionalProperties: false,
    required: ['name', 'paths', 'before', 'after', 'scenes'],
    properties: {
      name,
      tags,
      notes,
      paths: {
        type: 'array',
        minItems: count ?? 2,
        maxItems: count ?? MAX_PATHS,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['name', 'blocks'],
          properties: { ...paths.items.properties, blocks: list(mayBeDry ? 0 : 1, 9) },
        },
      },
      before: list(0, 5),
      after: list(0, 5),
      scenes: {
        ...scenes,
        minItems: Math.max(1, previous ? 0 : scenesAsked(request)),
        items: {
          ...scenes.items,
          required: ['name', 'paths'],
          properties: {
            name: sceneName,
            paths: heard,
            off: { type: 'array', maxItems: 14, items: { type: 'string', maxLength: 24 } },
            ...(withChannels && { channels }),
            ...sceneRest,
          },
        },
      },
    },
  }
}
