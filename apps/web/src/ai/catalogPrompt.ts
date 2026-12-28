import { getParamSchema } from '../effects/paramSchema'
import { FACTORY_PACK } from '../factory/factoryPack'
import type { Tone3000LibraryEntry } from '../tone3000/library'
import { AI_ALLOWED_BLOCK_KINDS, type RigBlueprint } from './blueprint'

function summarizePrimaryOptions(): string {
  const interesting = [
    'amp-cab',
    'delay',
    'reverb',
    'filter',
    'compressor',
    'tremolo',
    'chorus',
  ] as const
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

function summarizeLocalCatalog(library: readonly Tone3000LibraryEntry[], maxItems = 24): string {
  if (library.length === 0) {
    const factoryNames = FACTORY_PACK.models
      .slice(0, 12)
      .map((m) => `${m.gear}: ${m.name}`)
      .join('; ')
    return `Local library is empty. Starter pack gear available: ${factoryNames}.`
  }
  const unique = library.slice(0, maxItems).map((e) => {
    const gear = e.tone?.gear ?? (e.kind === 'ir' ? 'cab' : 'amp-cab')
    return `${gear}: ${e.toneTitle ?? e.name}`
  })
  return `User's local captures (${library.length} total, showing up to ${maxItems}): ${unique.join('; ')}.`
}

/**
 * Builds a concise, grounded system prompt for small WebGPU LLMs (1.5B–3B).
 * Kept short so prefill stays fast (<1s) on integrated GPUs.
 */
export function buildRigSystemPrompt(library: readonly Tone3000LibraryEntry[]): string {
  return [
    'You are an expert guitar & bass rig designer for OpenAxe (a Neural Amp Modeler studio).',
    'Output ONLY a single valid JSON object matching the RigBlueprint schema. No markdown, no extra text.',
    '',
    `Allowed block kinds: ${AI_ALLOWED_BLOCK_KINDS.join(', ')}.`,
    'Gear capture rules:',
    '- Amps, amp+cab rigs, overdrive/distortion/fuzz/boost pedals, and cabs are NAM/IR captures.',
    '- Use kind "amp-cab" for full amp+cab captures (default when no separate cab is requested), "amp" + "cab" when a separate cab is requested, and "pedal" for overdrive/distortion/fuzz/boost pedals (like Tube Screamer, SD-1, Klon, Rat, Big Muff).',
    '- Always set "assetQuery" on amp, amp-cab, pedal, cab, outboard, and space blocks (e.g. "Peavey 5150", "Ibanez TS9 Tube Screamer", "Mesa 4x12 V30").',
    '- If a scene switches between different amps or pedals, use "channelQueries": {"A": "...", "B": "..."} on one block and set scene.channels.',
    '- Put blocks in logical signal order (noise-gate -> compressor/filter/pitch -> pedal -> amp/amp-cab -> cab -> eq -> modulation -> delay -> reverb). Maximum 10 blocks.',
    '- Scenes: up to 8 scenes. Each scene lists "on": [block ids that are active]. Blocks omitted from "on" are bypassed in that scene.',
    '- To change a block\'s settings in one scene, use scene.params: {"amp": {"input_level": 1.5}}. For more or less gain, change input_level on the amp.',
    '- Usually keep amps, cabs, and noise gates active across scenes unless the user asks for a dry/bypassed scene.',
    '',
    'Key built-in effect params:',
    summarizePrimaryOptions(),
    '',
    summarizeLocalCatalog(library),
    '',
    'Example input: "Peavey 5150 with a tubescreamer for scene 1, and a delay and reverb for scene 2"',
    'Example output:',
    JSON.stringify({
      name: '5150 Rhythm & Lead',
      tags: ['high-gain', 'metal'],
      notes:
        'Tight boosted 5150 rhythm in Scene 1; adds delay, reverb, and a slight lead boost in Scene 2.',
      blocks: [
        { id: 'gate', kind: 'noise-gate', params: { threshold: -48 } },
        { id: 'ts', kind: 'pedal', assetQuery: 'Ibanez TS9 Tube Screamer' },
        { id: 'amp', kind: 'amp-cab', assetQuery: 'Peavey 5150' },
        {
          id: 'delay',
          kind: 'delay',
          params: { model: 'digital', time: 420, feedback: 0.35, mix: 0.25 },
        },
        {
          id: 'reverb',
          kind: 'reverb',
          params: { reverbAlgorithm: 'hall', roomSize: 0.65, wetLevel: 35 },
        },
      ],
      scenes: [
        { name: 'Rhythm', on: ['gate', 'ts', 'amp'] },
        { name: 'Lead', on: ['gate', 'ts', 'amp', 'delay', 'reverb'], levelDb: 2 },
      ],
    }),
  ].join('\n')
}

export function buildGenerateUserPrompt(userRequest: string): string {
  return `Create an OpenAxe RigBlueprint JSON for this request:\n${userRequest.trim()}`
}

export function buildRefineUserPrompt(
  currentBlueprint: RigBlueprint,
  refinementRequest: string,
): string {
  return [
    'Current RigBlueprint JSON:',
    JSON.stringify(currentBlueprint),
    '',
    `Update the RigBlueprint according to this instruction (keep unchanged parts intact):`,
    refinementRequest.trim(),
  ].join('\n')
}
