import { getFactoryBlockPresets } from '../blockPresets/factoryBlockPresets'
import { getParamSchema } from '../effects/paramSchema'
import { FACTORY_PACK } from '../factory/factoryPack'
import type { Tone3000LibraryEntry } from '../tone3000/library'
import { rankLibraryForRequest } from './assetResolver'
import type { GenerateRigParams } from './backend'
import { AI_ALLOWED_BLOCK_KINDS, MAX_PATHS, type RigBlueprint } from './blueprint'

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

/** The captures to name, as many as fit in `maxChars`, the ones the request is about first. */
function summarizeCaptures(
  library: readonly Tone3000LibraryEntry[],
  request: string,
  maxChars: number,
): string {
  const [intro, names] =
    library.length === 0
      ? ['Starter captures', FACTORY_PACK.models.map((m) => `${m.gear}: ${m.name}`)]
      : [
          "The user's captures",
          rankLibraryForRequest(request, library).map(
            (e) =>
              `${e.tone?.gear ?? (e.kind === 'ir' ? 'cab' : 'amp-cab')}: ${(e.toneTitle ?? e.name).slice(0, 60)}`,
          ),
        ]
  let line = `${intro}, to prefer when they suit the request:`
  let listed = 0
  for (const name of [...new Set(names)].slice(0, MAX_CAPTURES)) {
    if (line.length + name.length + 2 > maxChars) break
    line += `${listed > 0 ? ';' : ''} ${name}`
    listed++
  }
  return listed > 0 ? line : ''
}

const MAX_CAPTURES = 24

const CHAIN_EXAMPLE_REQUEST =
  'Peavey 5150 with a tubescreamer for scene 1, and a delay and reverb for scene 2'

const CHAIN_EXAMPLE: RigBlueprint = {
  name: '5150 Rhythm & Lead',
  tags: ['high-gain', 'metal'],
  notes: 'Tight boosted 5150 rhythm. Scene 2 adds delay, reverb and a slight lead boost.',
  blocks: [
    { id: 'gate', kind: 'noise-gate', preset: 'high-gain' },
    { id: 'ts', kind: 'pedal', assetQuery: 'Ibanez TS9 Tube Screamer' },
    { id: 'amp', kind: 'amp-cab', assetQuery: 'Peavey 5150' },
    { id: 'delay', kind: 'delay', preset: 'analog-lead', params: { time: 420 } },
    { id: 'reverb', kind: 'reverb', preset: 'concert-hall' },
  ],
  scenes: [
    { name: 'Rhythm', on: ['gate', 'ts', 'amp'] },
    { name: 'Lead', on: ['gate', 'ts', 'amp', 'delay', 'reverb'], levelDb: 2 },
  ],
}

const PATHS_EXAMPLE_REQUEST =
  'bass rig with a gate split into a clean path with eq and compressor, and a SansAmp path. Scene 2 is only the clean path'

const PATHS_EXAMPLE: RigBlueprint = {
  name: 'Clean + Grit Bass',
  tags: ['bass', 'parallel'],
  notes: 'A clean low end under a SansAmp path. Scene 2 is the clean path alone.',
  paths: [{ name: 'Clean' }, { name: 'SansAmp', levelDb: -2 }],
  blocks: [
    { id: 'gate', kind: 'noise-gate', preset: 'bass' },
    { id: 'eq', kind: 'eq', path: 1 },
    { id: 'comp', kind: 'compressor', path: 1, preset: 'bass-leveler' },
    { id: 'sansamp', kind: 'pedal', path: 2, assetQuery: 'Tech 21 SansAmp Bass Driver' },
  ],
  scenes: [
    { name: 'Full', on: ['gate', 'eq', 'comp', 'sansamp'], paths: [1, 2] },
    { name: 'Clean', on: ['gate', 'eq', 'comp'], paths: [1] },
  ],
}

/** One example only, of the shape asked for: small models copy the example's structure. */
function exampleFor(request: string): string {
  const parallel = /\b(split\w*|parallel|paths?|flows?|blend\w*|branch\w*|wet.?dry)\b/i.test(
    request,
  )
  const [input, rig] = parallel
    ? [PATHS_EXAMPLE_REQUEST, PATHS_EXAMPLE]
    : [CHAIN_EXAMPLE_REQUEST, CHAIN_EXAMPLE]
  return `Example input: "${input}"\nExample output:\n${JSON.stringify(rig)}`
}

const RULES = [
  'You are an expert guitar & bass rig designer for OpenAxe (a Neural Amp Modeler studio).',
  'Output ONLY one valid RigBlueprint JSON object. No markdown, no extra text.',
  '',
  `Allowed block kinds: ${AI_ALLOWED_BLOCK_KINDS.join(', ')}.`,
  'Gear:',
  '- "amp-cab" is an amp with its cab (the default). Use "amp" + "cab" when a separate cab is requested. "pedal" is any overdrive, distortion, fuzz, boost or preamp pedal.',
  '- Always set "assetQuery" to the maker and model on amp, amp-cab, pedal, cab, outboard and space blocks, e.g. "Peavey 5150", "Boss MT-2 Metal Zone".',
  '- If scenes switch between different amps or pedals, use "channelQueries": {"A": "...", "B": "..."} on one block and set scene.channels.',
  'Signal order:',
  '- List blocks in signal order: noise-gate, compressor/filter/pitch, pedal, amp, cab, eq, modulation, delay, reverb. At most 10 in a row.',
  `- When the request splits the signal into flows, paths or parallel chains, list them in "paths" (2 to ${MAX_PATHS}) and give each of their blocks its "path" number, from 1. Otherwise leave out "paths" and "path".`,
  '- Blocks without "path" are shared: list those before the split first, and those after the paths are mixed last. The mixer is added for you.',
  '- Change how loud a path is with "levelDb" in "paths".',
  'Scenes:',
  '- Up to 8. "on" lists the ids of the active blocks; "paths" lists the paths heard.',
  '- For other settings in one scene, use scene.params: {"amp": {"input_level": 1.5}} or scene.presets: {"delay": "slapback"}.',
  '- Keep amps, cabs and gates on unless the user asks otherwise.',
].join('\n')

/** The rig as the model needs it to make a change. */
function compactBlueprint({ notes: _notes, tags: _tags, ...rig }: RigBlueprint): string {
  return JSON.stringify(rig)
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
} {
  const request = prompt.trim().slice(0, MAX_REQUEST_CHARS)
  const user = previousBlueprint
    ? [
        'Current RigBlueprint JSON:',
        compactBlueprint(previousBlueprint),
        '',
        'Change it as follows, keep everything else, and return the whole RigBlueprint:',
        request,
      ].join('\n')
    : `Create an OpenAxe RigBlueprint JSON for this request:\n${request}`

  const required = [
    RULES,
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
  const captures = summarizeCaptures(library, `${request} ${user}`, room())
  if (captures) system += `\n\n${captures}`
  return { system, user }
}
