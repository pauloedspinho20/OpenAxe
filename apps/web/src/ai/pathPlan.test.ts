import { describe, expect, it, vi } from 'vitest'
import type { RigBlueprint } from './blueprint'
import { designRig } from './designRig'
import { followPlan } from './followPlan'
import { pathPlanPrompts, readPathPlan } from './pathPlan'

const REFERENCE =
  'build a bass rig with a gate and split into 3 different flows, the first a clean signal with eq and compressor, the second a dark glass bass preamp pedal and a ampeg bass amp, and the third a metal zone pedal'
const REFERENCE_PLAN =
  '{"before":["gate"],"paths":[["clean signal with eq and compressor"],["dark glass bass preamp pedal","ampeg bass amp"],["metal zone pedal"]],"after":[]}'

/** The plan as "before / path 1 / path 2 / after". */
const read = (request: string, before: string[], paths: string[][], after: string[] = []) => {
  const plan = readPathPlan(JSON.stringify({ before, paths, after }), request)
  if (!plan) return null
  return [plan.before, ...plan.paths.map((p) => p.gear), plan.after]
    .map((gear) => gear.map((g) => g.name).join(' + '))
    .join(' / ')
}

describe('the plan of the paths', () => {
  it('is asked for when a request has as many paths as fit', () => {
    expect(pathPlanPrompts('a Peavey 5150')).toBeNull()
    expect(pathPlanPrompts('Split into 5 parallel paths')).toBeNull()
    expect(pathPlanPrompts(REFERENCE)!.schema.properties!.paths).toMatchObject({
      minItems: 3,
      maxItems: 3,
    })
  })

  it('has the gear alone, without the words around it', () => {
    const plan = readPathPlan(REFERENCE_PLAN, REFERENCE)!
    expect(plan.paths.map((p) => p.gear.map((g) => g.name))).toEqual([
      ['eq', 'compressor'],
      ['dark glass bass preamp pedal', 'ampeg bass amp'],
      ['metal zone pedal'],
    ])
  })

  // What Qwen3 1.7B wrote.
  it.each([
    [
      'gear listed as shared as well',
      'Split into 2 flows, first an Ampeg SVT, second a Boss HM-2',
      [['Ampeg SVT', 'Boss HM-2'], [['Ampeg SVT'], ['Boss HM-2']], ['Boss HM-2']],
      ' / Ampeg SVT / Boss HM-2 / ',
    ],
    [
      'gear from the example',
      'Bass split into two parallel paths, one clean with a compressor and one with a Big Muff',
      [
        [],
        [
          ['compressor', 'Matchless DC30'],
          ['Big Muff', 'Matchless DC30'],
        ],
      ],
      ' / compressor / Big Muff / ',
    ],
    [
      'an amp after "into" left out',
      'Blend two paths: a Marshall JCM800, and a Boss HM-2 into a Peavey 5150 that is 6 dB quieter',
      [[], [['Marshall JCM800'], ['Boss HM-2']]],
      ' / Marshall JCM800 / Boss HM-2 + Peavey 5150 / ',
    ],
    [
      'an effect that is after both',
      'A Vox AC30 and a Marshall Plexi in parallel, with one reverb after both',
      [
        [],
        [
          ['Vox AC30', 'reverb'],
          ['Marshall Plexi', 'reverb'],
        ],
      ],
      ' / Vox AC30 / Marshall Plexi / reverb',
    ],
    [
      'paths in the order of the scenes',
      'Split into 2 paths, a Soldano and a Fender Bassman. Scene 1 is just the Bassman, scene 2 is just the Soldano',
      [[], [['Fender Bassman'], ['Soldano']]],
      ' / Soldano / Fender Bassman / ',
    ],
    [
      'shared gear as a path of its own',
      'Noise gate and a Klon in front, then blend a Vox AC30 with a Bogner Ecstasy, hall reverb at the end',
      [
        ['Noise gate', 'Klon'],
        [['Noise gate', 'Klon'], ['Vox AC30'], ['Bogner Ecstasy'], ['hall reverb']],
      ],
      'Noise gate + Klon / Vox AC30 / Bogner Ecstasy / hall reverb',
    ],
  ] as [string, string, [string[], string[][], string[]?], string][])(
    'corrects %s',
    (_, request, [before, paths, after], plan) => {
      expect(read(request, before, paths, after)).toBe(plan)
    },
  )

  it('is not used when it lacks gear, garbles it or puts two amps in a row', () => {
    const request = 'two paths, a Vox AC30 with chorus and a Fender Twin'
    expect(read(request, [], [['Vox AC30', 'chorus'], ['Fender Twin']])).not.toBeNull()
    expect(read(request, [], [['chorus'], ['Fender Twin']])).toBeNull()
    expect(read(request, [], [['Vox AC30 AC30', 'chorus'], ['Fender Twin']])).toBeNull()
    expect(read(request, [], [['Vox AC30', 'Fender Twin'], ['chorus']])).toBeNull()
    expect(read(request, [], [['Vox AC30', 'chorus', 'Fender Twin'], []])).toBeNull()
    expect(readPathPlan('sorry', request)).toBeNull()
  })

  it('says which paths each scene plays, and how loud a path is', () => {
    const request =
      'Bass with 2 paths, a clean compressor path and a ProCo Rat path that is a bit quieter. Scene 1 clean only, scene 2 the Rat only, scene 3 both, scene 4 with the Rat off'
    const plan = readPathPlan('{"paths":[["compressor"],["ProCo Rat"]]}', request)!
    expect(plan.scenes).toEqual([[1], [2], [1, 2], undefined])
    expect(plan.paths.map((p) => p.levelDb)).toEqual([undefined, -3])
  })
})

describe('a rig that follows the plan', () => {
  const model: RigBlueprint = {
    name: 'R',
    paths: [{ name: 'Clean' }, { name: 'Dark Glass' }, { name: 'Ampeg' }],
    blocks: [
      { id: 'gate', kind: 'noise-gate', preset: 'bass' },
      { id: 'eq', kind: 'eq', path: 1 },
      { id: 'dg', kind: 'pedal', path: 2, assetQuery: 'Darkglass B7K' },
      { id: 'amp', kind: 'amp-cab', path: 2, assetQuery: 'Fender Deluxe' },
      { id: 'amp_2', kind: 'amp-cab', path: 3, assetQuery: 'Ampeg SVT' },
    ],
    scenes: [
      { name: 'Full', on: ['gate', 'eq', 'dg', 'amp', 'amp_2'], paths: [1, 2, 3] },
      { name: 'Clean', on: ['gate', 'eq'], paths: [1] },
    ],
  }

  it('has each piece of gear on its path, and keeps what the model got right', () => {
    const fixed = followPlan(model, readPathPlan(REFERENCE_PLAN, REFERENCE)!, REFERENCE)
    expect(fixed.blocks).toEqual([
      { id: 'gate', kind: 'noise-gate', preset: 'bass' },
      { id: 'eq', kind: 'eq', path: 1 },
      { id: 'compressor', kind: 'compressor', path: 1 },
      { id: 'dg', kind: 'pedal', path: 2, assetQuery: 'Darkglass B7K' },
      { id: 'amp_2', kind: 'amp-cab', path: 2, assetQuery: 'Ampeg SVT' },
      { id: 'pedal', kind: 'pedal', path: 3, assetQuery: 'metal zone pedal' },
    ])
    expect(fixed.paths!.map((p) => p.name)).toEqual(['Clean', 'Dark Glass', 'metal zone pedal'])
    expect(fixed.scenes.map((s) => s.paths)).toEqual([[1, 2, 3], [1]])
    expect(fixed.scenes[1]!.on).toEqual(expect.arrayContaining(['gate', 'eq', 'compressor']))
  })

  it('has an effect as its own block, not as a capture', () => {
    const request = 'two paths, a Rat with chorus and an Ampeg SVT'
    const plan = readPathPlan('{"paths":[["Rat","chorus"],["Ampeg SVT"]]}', request)!
    const rig: RigBlueprint = {
      name: 'R',
      paths: [{ name: 'Rat' }, { name: 'Ampeg' }],
      blocks: [
        { id: 'rat', kind: 'pedal', path: 1, assetQuery: 'ProCo Rat' },
        { id: 'ch', kind: 'pedal', path: 1, assetQuery: 'Boss Chorus' },
        { id: 'amp', kind: 'amp-cab', path: 2, assetQuery: 'Ampeg SVT' },
      ],
      scenes: [{ name: 'Full', on: ['rat', 'ch', 'amp'], paths: [1, 2] }],
    }
    const fixed = followPlan(rig, plan, request)
    expect(fixed.blocks.map((b) => b.kind)).toEqual(['pedal', 'chorus', 'amp-cab'])
    expect(fixed.scenes[0]!.on).toEqual(['rat', 'chorus', 'amp'])
  })

  it('has the scenes asked for, in their order', () => {
    const request = 'two paths, an Ampeg SVT and a Rat. Scene 1 only the Rat, scene 2 both'
    const plan = readPathPlan('{"paths":[["Ampeg SVT"],["Rat"]]}', request)!
    const rig: RigBlueprint = {
      name: 'R',
      paths: [{ name: 'Ampeg' }, { name: 'Rat' }],
      blocks: [
        { id: 'amp', kind: 'amp-cab', path: 1, assetQuery: 'Ampeg SVT' },
        { id: 'rat', kind: 'pedal', path: 2, assetQuery: 'ProCo Rat' },
      ],
      scenes: [{ name: 'Full', on: ['amp', 'rat'], paths: [1, 2] }],
    }
    const { scenes } = followPlan(rig, plan, request)
    expect(scenes.map((s) => [s.name, s.paths])).toEqual([
      ['Rat', [2]],
      ['Full', [1, 2]],
    ])
  })

  it('is designed with the plan in the request, after a second try at the plan', async () => {
    const ask = vi
      .fn<(p: { system: string; user: string }) => Promise<string>>()
      .mockResolvedValueOnce('{"paths":[["eq"]]}')
      .mockResolvedValueOnce(REFERENCE_PLAN)
      .mockResolvedValueOnce(JSON.stringify(model))
    const { blueprint, warnings } = await designRig({ prompt: REFERENCE, library: [] }, ask)
    expect(ask).toHaveBeenCalledTimes(3)
    expect(ask.mock.calls[1]![0].system).not.toBe(ask.mock.calls[0]![0].system)
    expect(ask.mock.calls[2]![0].user).toContain('- path 3: metal zone pedal')
    expect(blueprint.blocks.at(-1)).toMatchObject({ path: 3, assetQuery: 'metal zone pedal' })
    expect(warnings).toEqual([])
  })
})
