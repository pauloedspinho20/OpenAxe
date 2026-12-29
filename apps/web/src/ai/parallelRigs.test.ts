import { describe, expect, it } from 'vitest'
import { blockParamsEqual, getFactoryBlockPresets } from '../blockPresets'
import { presetFromJson, presetToJson } from '../presets/presetIO'
import { describeMisfit, parseRigBlueprint } from './blueprint'
import { compileBlueprintToPreset } from './blueprintToPreset'

function compile(rig: Record<string, unknown>) {
  const { blueprint } = parseRigBlueprint(JSON.stringify({ name: 'R', ...rig }))
  const result = compileBlueprintToPreset(blueprint, [])
  // Every rig must survive being saved and opened.
  const preset = presetFromJson(presetToJson(result.preset))
  return {
    ...result,
    blueprint,
    preset,
    at: Object.fromEntries(preset.blocks.map((b) => [b.id, [b.row, b.col]])),
    cables: preset.edges.map((e) => `${e.from.blockId}>${e.to.blockId}:${e.to.port}`),
  }
}

const mutes = (preset: ReturnType<typeof compile>['preset'], scene: number) =>
  [0, 1, 2].map((i) => preset.scenes![scene]!.blocks['mixer']!.params[`in${i}_mute`])

const reference = {
  paths: [{ name: 'Clean' }, { name: 'Darkglass + Ampeg', levelDb: -6 }, { name: 'MT', pan: 0.5 }],
  blocks: [
    { id: 'gate', kind: 'noise-gate', preset: 'bass' },
    { id: 'eq', kind: 'eq', path: 1 },
    { id: 'comp', kind: 'compressor', path: 1, preset: 'bass-leveler' },
    { id: 'dg', kind: 'pedal', path: 2, assetQuery: 'Darkglass bass preamp' },
    { id: 'ampeg', kind: 'amp-cab', path: 2, assetQuery: 'Ampeg bass amp' },
    { id: 'mt', kind: 'pedal', path: 3, assetQuery: 'Boss Metal Zone' },
  ],
  scenes: [
    { name: 'Full', on: ['gate', 'eq', 'comp', 'dg', 'ampeg', 'mt'] },
    { name: 'Clean', on: ['gate', 'eq', 'comp'], paths: [1] },
  ],
}

describe('parallel rigs', () => {
  it('builds the three-way bass rig: 7 blocks and 10 cables', () => {
    const { at, cables, warnings, preset } = compile(reference)
    expect(at).toEqual({
      gate: [0, 0],
      eq: [0, 1],
      comp: [0, 2],
      dg: [1, 1],
      ampeg: [1, 2],
      mt: [2, 1],
      mixer: [0, 3],
    })
    expect(cables.toSorted()).toEqual(
      [
        'IN>gate:0',
        'gate>eq:0',
        'eq>comp:0',
        'comp>mixer:0',
        'gate>dg:0',
        'dg>ampeg:0',
        'ampeg>mixer:1',
        'gate>mt:0',
        'mt>mixer:2',
        'mixer>OUT:0',
      ].toSorted(),
    )
    expect(warnings).toEqual([])
    const mixer = preset.blocks.find((b) => b.id === 'mixer')!.params
    expect(mixer.in0_level).toBeCloseTo(1 / 3)
    expect(mixer.in1_level).toBeCloseTo(1 / 6, 2)
    expect(mixer.in2_pan).toBe(0.5)
  })

  it('mutes the paths a scene leaves out, listed or not', () => {
    const { preset } = compile(reference)
    expect(mutes(preset, 0)).toEqual([0, 0, 0])
    expect(mutes(preset, 1)).toEqual([0, 1, 1])
    // Otherwise the dry signal of the paths that are off would still be heard.
    const unlisted = compile({ ...reference, scenes: [{ name: 'Metal', on: ['gate', 'mt'] }] })
    expect(mutes(unlisted.preset, 0)).toEqual([1, 1, 0])
    expect(unlisted.preset.scenes![0]!.blocks['mixer']!.bypass).toBe(false)
  })

  it('turns on the blocks of a path that a scene names without its blocks', () => {
    const { preset } = compile({ ...reference, scenes: [{ name: 'M', on: ['gate'], paths: [3] }] })
    expect(preset.scenes![0]!.blocks['mt']!.bypass).toBe(false)
    expect(preset.scenes![0]!.blocks['dg']!.bypass).toBe(true)
  })

  it('takes a dry path, four paths, no shared blocks and blocks after the mixer', () => {
    const { cables, warnings } = compile({
      paths: [{ name: 'Dry' }, { name: 'B' }, { name: 'C' }, { name: 'D' }],
      blocks: [
        { id: 'b', kind: 'chorus', path: 2 },
        { id: 'c', kind: 'delay', path: 3 },
        { id: 'c2', kind: 'reverb', path: 3 },
        { id: 'd', kind: 'flanger', path: 4 },
        { id: 'mixer', kind: 'reverb' },
      ],
      scenes: [],
    })
    expect(warnings).toEqual([])
    expect(cables).toContain('IN>mixer_:0')
    expect(cables).toContain('c2>mixer_:2')
    expect(cables.slice(-2)).toEqual(['mixer_>mixer:0', 'mixer>OUT:0'])
    expect(cables).toHaveLength(10)
  })

  it('keeps the order within a path, except a cab before its amp', () => {
    const { at } = compile({
      paths: [{ name: 'A' }, { name: 'B' }],
      blocks: [
        { id: 'rev', kind: 'reverb', path: 1 },
        { id: 'fuzz', kind: 'pedal', path: 1 },
        { id: 'cab', kind: 'cab', path: 2 },
        { id: 'amp', kind: 'amp', path: 2 },
      ],
    })
    expect(at).toMatchObject({ rev: [0, 0], fuzz: [0, 1], amp: [1, 0], cab: [1, 1] })
  })

  it('understands blocks with path numbers when the list of paths is missing', () => {
    const { paths } = compile({
      blocks: [
        { id: 'a', kind: 'eq', path: '1' },
        { id: 'b', kind: 'delay', path: 2 },
      ],
    })
    expect(paths!.paths).toEqual([
      { name: 'Path 1', blocks: ['a'] },
      { name: 'Path 2', blocks: ['b'] },
    ])
  })

  it('leaves out effects before gear when a rig is too long, and says which', () => {
    const effects = Array.from({ length: 6 }, (_, i) => ({ id: `fx${i}`, kind: 'eq', path: 1 }))
    const { blueprint, preset, warnings } = compile({
      paths: [{ name: 'Long' }, { name: 'B' }],
      blocks: [
        { id: 'gate', kind: 'noise-gate' },
        { id: 'boost', kind: 'pedal', path: 1 },
        ...effects,
        { id: 'amp', kind: 'amp-cab', path: 1 },
        { id: 'verb', kind: 'reverb' },
      ],
    })
    expect(describeMisfit(blueprint)).toContain('11 columns')
    expect(warnings).toEqual(['Left out to fit the grid: verb'])
    expect(preset.blocks.map((b) => b.id)).toEqual(expect.arrayContaining(['boost', 'amp']))
    expect(Math.max(...preset.blocks.map((b) => b.col))).toBeLessThan(10)
  })

  it('leaves out a fifth path', () => {
    const blocks = [1, 2, 3, 4, 5].map((path) => ({ id: `p${path}`, kind: 'pedal', path }))
    const { blueprint, warnings, paths } = compile({ blocks })
    expect(describeMisfit(blueprint)).toContain('5 paths')
    expect(paths!.paths).toHaveLength(4)
    expect(warnings).toEqual(['Left out to fit the grid: p5'])
  })
})

describe('effect presets in a rig', () => {
  const comp = (block: Record<string, unknown>, scene: Record<string, unknown> = {}) =>
    compile({
      blocks: [{ id: 'comp', kind: 'compressor', ...block }],
      scenes: [
        { name: 'A', on: ['comp'] },
        { name: 'B', on: ['comp'], ...scene },
      ],
    })
  const factory = (slug: string) =>
    getFactoryBlockPresets('compressor').find((p) => p.id.endsWith(`:${slug}`))!.params

  it('uses a preset exactly, so its name shows on the block', () => {
    const { preset, warnings } = comp({ preset: 'bass-leveler' })
    expect(warnings).toEqual([])
    expect(blockParamsEqual('compressor', preset.blocks[0]!.params, factory('bass-leveler'))).toBe(
      true,
    )
  })

  it('puts params on top, clamped, and lets a scene choose another preset', () => {
    const { preset } = comp(
      { preset: 'bass-leveler', params: { ratio: 900 } },
      { presets: { comp: 'slap-control' } },
    )
    expect(preset.blocks[0]!.params).toEqual({ ...factory('bass-leveler'), ratio: 20 })
    expect(preset.scenes![1]!.blocks['comp']!.params).toEqual(factory('slap-control'))
  })

  it('falls back to defaults for a preset of another effect, and says so', () => {
    const { preset, warnings } = comp({ preset: 'concert-hall' })
    expect(warnings).toEqual(['No "concert-hall" preset for compressor, so it uses other settings'])
    expect(preset.blocks[0]!.params).toEqual(comp({}).preset.blocks[0]!.params)
  })
})
