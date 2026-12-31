import { getFactoryBlockPresets } from '../blockPresets/factoryBlockPresets'
import { getParamSchema } from '../effects/paramSchema'
import { FACTORY_PACK } from '../factory/factoryPack'
import type { Tone3000LibraryEntry } from '../tone3000/library'
import { entryGear, entrySearchableText, relevanceTo } from './assetResolver'
import type { GenerateRigParams } from './backend'
import {
  AI_ALLOWED_BLOCK_KINDS,
  channelQueriesOf,
  RIG_BLUEPRINT_JSON_SCHEMA,
  type RigBlueprint,
} from './blueprint'
import type { GrammarSchema } from './jsonGrammar'
import { asksForPaths, pathsRigSchema, toPathsRig, type PathsRig } from './pathsFormat'
import { asksForSeveralAmps } from './requestCheck'

/** What every offered model can hold, prompt and reply together. */
const CONTEXT_TOKENS = 4096
export const MAX_REPLY_TOKENS = 1280
/** Kept free for the chat markup and the note a retry adds. */
const SPARE_TOKENS = 160
/**
 * Low on purpose: JSON and gear names take more tokens per character than prose, and a
 * prompt that is too long is refused outright.
 */
const CHARS_PER_TOKEN = 3
export const MAX_PROMPT_CHARS = (CONTEXT_TOKENS - MAX_REPLY_TOKENS - SPARE_TOKENS) * CHARS_PER_TOKEN

/** Longer requests are cut. The dialog stops typing here. */
export const MAX_REQUEST_CHARS = 1000

function summarizePresets(): string {
  return AI_ALLOWED_BLOCK_KINDS.flatMap((kind) => {
    const slugs = getFactoryBlockPresets(kind).map((p) => p.id.slice(`factory:${kind}:`.length))
    return slugs.length > 0 ? [`- ${kind}: ${slugs.join(', ')}`] : []
  }).join('\n')
}

function summarizePrimaryOptions(): string {
  const interesting = ['amp-cab', 'delay', 'reverb', 'filter', 'compressor'] as const
  const lines: string[] = []
  for (const kind of interesting) {
    const schema = getParamSchema(kind)
    const selects = schema
      .filter((f) => f.control === 'select' && f.primary)
      .map((f) =>
        f.control === 'select' ? `${f.key}=[${f.options.map((o) => o.value).join('|')}]` : '',
      )
      .filter(Boolean)
    const knobs = schema
      .filter((f) => f.control === 'knob' && !f.detailsOnly)
      .slice(0, 5)
      .map((f) => (f.control === 'knob' ? `${f.key}(${f.min}..${f.max})` : ''))
      .filter(Boolean)
    lines.push(`- ${kind}: ${[...selects, ...knobs].join(', ')}`)
  }
  return lines.join('\n')
}

/**
 * The captures that suit the request, best first and the user's own before the starter rig's,
 * as many as fit in `maxChars`. Others are left out: a small model builds the rig from whatever
 * gear it reads, so each download would change the answer.
 */
function summarizeCaptures(
  library: readonly Tone3000LibraryEntry[],
  request: string,
  maxChars: number,
): string {
  const relevance = relevanceTo(request)
  const suited = (captures: { text: string; line: string }[]) =>
    captures
      .map(({ text, line }) => ({ line, score: relevance(text) }))
      .filter(({ score }) => score > 0)
      .toSorted((a, b) => b.score - a.score || (a.line < b.line ? -1 : 1))
      .map(({ line }) => line)
  const names = [
    ...suited(
      library.map((e) => ({
        text: entrySearchableText(e),
        line: `${entryGear(e) ?? 'amp or pedal'}: ${(e.toneTitle ?? e.name).slice(0, 60)}`,
      })),
    ),
    ...suited(FACTORY_PACK.models.map((m) => ({ text: m.name, line: `${m.gear}: ${m.name}` }))),
  ]
  let line = 'Captures at hand, to prefer when they are the gear asked for:'
  let listed = 0
  for (const name of [...new Set(names)].slice(0, MAX_CAPTURES)) {
    if (line.length + name.length + 2 > maxChars) break
    line += `${listed > 0 ? ';' : ''} ${name}`
    listed++
  }
  return listed > 0 ? line : ''
}

const MAX_CAPTURES = 24

// Small models copy from the example, so its gear is what few people ask for.
const CHAIN_EXAMPLE_REQUEST =
  'Matchless DC30 with a Klon for scene 1, and a delay and reverb for scene 2'

const CHAIN_EXAMPLE: RigBlueprint = {
  name: 'Matchless Drive',
  tags: ['drive'],
  notes: 'A Klon into a Matchless. Scene 2 adds delay, reverb and a slight lead boost.',
  blocks: [
    { id: 'gate', kind: 'noise-gate', preset: 'high-gain' },
    { id: 'drive', kind: 'pedal', assetQuery: 'Klon Centaur' },
    { id: 'amp', kind: 'amp-cab', assetQuery: 'Matchless DC30' },
    { id: 'delay', kind: 'delay', preset: 'analog-lead', params: { time: 420 } },
    { id: 'reverb', kind: 'reverb', preset: 'concert-hall' },
  ],
  scenes: [
    { name: 'Drive', on: ['gate', 'drive', 'amp'] },
    { name: 'Solo', on: ['gate', 'drive', 'amp', 'delay', 'reverb'], levelDb: 2 },
  ],
}

const CHANNELS_EXAMPLE_REQUEST =
  'Matchless DC30 with chorus for scene 1, Trainwreck Express for scene 2, and the same with delay for scene 3'

const CHANNELS_EXAMPLE: RigBlueprint = {
  name: 'Matchless + Trainwreck',
  tags: ['drive'],
  notes: 'One amp block with two amps: channel A is the Matchless, channel B the Trainwreck.',
  blocks: [
    {
      id: 'amp',
      kind: 'amp-cab',
      channelQueries: { A: 'Matchless DC30', B: 'Trainwreck Express' },
    },
    { id: 'chorus', kind: 'chorus' },
    { id: 'delay', kind: 'delay', preset: 'analog-lead' },
  ],
  scenes: [
    { name: 'Chime', on: ['amp', 'chorus'], channels: { amp: 'A' } },
    { name: 'Crunch', on: ['amp'], channels: { amp: 'B' } },
    { name: 'Solo', on: ['amp', 'delay'], levelDb: 2, channels: { amp: 'B' } },
  ],
}

const PATHS_EXAMPLE_REQUEST =
  'bass rig with a gate split into a clean path with eq and compressor, and a SansAmp into a Gallien-Krueger 800RB. Scene 2 is only the clean path'

const PATHS_EXAMPLE: PathsRig = {
  name: 'Clean + Grit Bass',
  tags: ['bass', 'parallel'],
  notes: 'A clean low end under a SansAmp path. Scene 2 is the clean path alone.',
  paths: [
    {
      name: 'Clean',
      blocks: [
        { id: 'eq', kind: 'eq' },
        { id: 'comp', kind: 'compressor', preset: 'bass-leveler' },
      ],
    },
    {
      name: 'SansAmp',
      levelDb: -2,
      blocks: [
        { id: 'sansamp', kind: 'pedal', assetQuery: 'Tech 21 SansAmp Bass Driver' },
        { id: 'gk', kind: 'amp-cab', assetQuery: 'Gallien-Krueger 800RB' },
      ],
    },
  ],
  before: [{ id: 'gate', kind: 'noise-gate', preset: 'bass' }],
  after: [],
  scenes: [
    { name: 'Full', paths: [1, 2] },
    { name: 'Clean', paths: [1] },
  ],
}

/** One example only, of the shape asked for: small models copy the example's structure. */
function exampleFor(request: string): string {
  const [input, rig] = asksForPaths(request)
    ? [PATHS_EXAMPLE_REQUEST, PATHS_EXAMPLE]
    : asksForSeveralAmps(request)
      ? [CHANNELS_EXAMPLE_REQUEST, CHANNELS_EXAMPLE]
      : [CHAIN_EXAMPLE_REQUEST, CHAIN_EXAMPLE]
  return `Example input: "${input}"\nExample output:\n${JSON.stringify(rig)}`
}

/** Replaces a name or notes copied from the example, which describe another rig. */
export function dropExampleText(rig: RigBlueprint): RigBlueprint {
  const examples = [CHAIN_EXAMPLE, CHANNELS_EXAMPLE, PATHS_EXAMPLE]
  const { notes, ...rest } = rig
  const gear = rig.blocks.flatMap((b) => Object.values(channelQueriesOf(b)).filter(Boolean))
  const amp = rig.blocks.find((b) => b.kind === 'amp' || b.kind === 'amp-cab')
  const main = (amp && Object.values(channelQueriesOf(amp)).find(Boolean)) ?? gear[0]
  return {
    ...rest,
    ...(examples.some((e) => e.name === rig.name) && {
      name: main ? `${main} Rig`.slice(0, 60) : 'AI Generated Rig',
    }),
    ...(notes && !examples.some((e) => e.notes === notes) && { notes }),
  }
}

const CHAIN_RULES = [
  '- When scenes use different amps or pedals, write ONE block with "channelQueries": {"A": "...", "B": "..."} (up to D) and choose with scene.channels: {"amp": "B"}. Never put two amps in a row.',
  'Signal order:',
  '- List blocks in signal order: noise-gate, compressor/filter/pitch, pedal, amp, cab, eq, modulation, delay, reverb. At most 10 in a row.',
  'Scenes:',
  '- Up to 8. "on" lists the ids of the active blocks.',
]

const PATHS_RULES = [
  'Signal order:',
  '- "paths" has one entry for each parallel path the request describes, in its order. Each has its own "blocks": every amp, pedal and effect the request gives that path, in signal order.',
  '- "before" is only for blocks ahead of the split, "after" only for blocks behind the mix. Leave them empty when the request puts nothing there. The mixer is added for you.',
  '- Never put two amps in a row. Amps that play together are on different paths.',
  '- Change how loud a path is with its "levelDb": -6 is quieter, 0 is normal.',
  '- "before", the longest path and "after" have at most 9 blocks together.',
  'Scenes:',
  '- Up to 8. "paths" lists the numbers of the paths heard, from 1. Their blocks are all on, except the ids in "off".',
]

const rules = (parallel: boolean) =>
  [
    'You are an expert guitar & bass rig designer for OpenAxe (a Neural Amp Modeler studio).',
    'Output ONLY one valid RigBlueprint JSON object. No markdown, no extra text.',
    '',
    `Allowed block kinds: ${AI_ALLOWED_BLOCK_KINDS.join(', ')}.`,
    'Gear:',
    '- "amp-cab" is an amp with its cab (the default). Use "amp" + "cab" when a separate cab is requested. "pedal" is any overdrive, distortion, fuzz, boost or preamp pedal.',
    '- Always set "assetQuery" to the maker and model on amp, amp-cab, pedal, cab, outboard and space blocks, e.g. "Peavey 5150", "Boss MT-2 Metal Zone".',
    '- Include every amp, pedal, effect and scene the request names. "name" and "notes" describe this request, not the example.',
    ...(parallel ? PATHS_RULES : CHAIN_RULES),
    '- For other settings in one scene, use scene.params: {"amp": {"input_level": 1.5}} or scene.presets: {"delay": "slapback"}.',
    '- Keep amps, cabs and gates on unless the user asks otherwise.',
  ].join('\n')

/** The rig as the model needs it to make a change. */
function compactBlueprint(
  { notes: _notes, tags: _tags, ...rig }: RigBlueprint,
  parallel: boolean,
): string {
  return JSON.stringify(parallel ? toPathsRig(rig) : rig)
}

/**
 * The prompts for a request, kept within `MAX_PROMPT_CHARS`. Everything the model needs is
 * always there; captures fill the room that is left. A refine shows the current rig in
 * place of the example.
 */
export function buildRigPrompts({
  prompt,
  library,
  previousBlueprint,
}: Pick<GenerateRigParams, 'prompt' | 'library' | 'previousBlueprint'>): {
  system: string
  user: string
  /** What the reply has to look like. */
  schema: GrammarSchema
} {
  const request = prompt.trim().slice(0, MAX_REQUEST_CHARS)
  const parallel = Boolean(previousBlueprint?.paths) || asksForPaths(request)
  const user = previousBlueprint
    ? [
        'Current RigBlueprint JSON:',
        compactBlueprint(previousBlueprint, parallel),
        '',
        'Change it as follows, keep everything else, and return the whole RigBlueprint:',
        request,
      ].join('\n')
    : `Create an OpenAxe RigBlueprint JSON for this request:\n${request}`

  const required = [
    rules(parallel),
    '',
    'Effect presets, for "preset" (then only add params the user asks for):',
    summarizePresets(),
  ].join('\n')
  const optional = [
    ...(previousBlueprint ? [] : [exampleFor(request)]),
    `Main params:\n${summarizePrimaryOptions()}`,
  ]

  let system = required
  const room = () => MAX_PROMPT_CHARS - system.length - user.length - 4
  for (const part of optional) {
    if (part.length <= room()) system += `\n\n${part}`
  }
  const captures = summarizeCaptures(library, previousBlueprint ? user : request, room())
  if (captures) system += `\n\n${captures}`
  const schema = parallel ? pathsRigSchema(request, previousBlueprint) : RIG_BLUEPRINT_JSON_SCHEMA
  return { system, user, schema }
}
