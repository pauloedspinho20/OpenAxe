import { describe, expect, it } from 'vitest'
import { presetFromJson, presetToJson } from '../presets/presetIO'
import type { RigBlueprint } from './blueprint'
import { compileBlueprintToPreset, isMissing } from './blueprintToPreset'
import { keepOverrides, moveSceneToChannel, repairRig, type ChannelEdit } from './rigChannels'

const compile = ({ blueprint, assetOverrides }: ChannelEdit) =>
  compileBlueprintToPreset(blueprint, [], {
    id: 'x',
    now: 1,
    assetOverrides: new Map(Object.entries(assetOverrides)),
  })
const move = (edit: ChannelEdit, scene: number, letter: 'A' | 'B' | 'C' | 'D') =>
  moveSceneToChannel(edit, compile(edit).resolutions, 'amp', scene, letter)
/** What each scene plays on the amp after a save: its channel, model and input level. */
const played = (edit: ChannelEdit) => {
  const saved = presetFromJson(presetToJson(compile(edit).preset))
  const amp = saved.blocks.find((b) => b.id === 'amp')!
  return edit.blueprint.scenes.map((_, i) => {
    const channel = saved.scenes![i]!.blocks.amp!.channel!
    const { modelId, params } = amp.channels![channel]!
    return ['ABCD'[channel], modelId, params.input_level]
  })
}

const rig = (...inputs: (number | undefined)[]): ChannelEdit => ({
  blueprint: {
    name: 'R',
    blocks: [{ id: 'amp', kind: 'amp-cab', assetQuery: 'Peavey 5150' }],
    scenes: inputs.map((input, i) => ({
      name: `S${i + 1}`,
      on: ['amp'],
      ...(input !== undefined && { params: { amp: { input_level: input } } }),
    })),
  },
  assetOverrides: { 'amp:A': { id: 'five', name: '5150' } },
})
const withAsset = (edit: ChannelEdit, letter: string, id: string): ChannelEdit => ({
  ...edit,
  assetOverrides: { ...edit.assetOverrides, [`amp:${letter}`]: { id, name: id } },
})

describe('moveSceneToChannel', () => {
  it('gives each of four scenes an amp of its own', () => {
    let edit = rig(undefined, undefined, undefined, undefined)
    edit = withAsset(move(edit, 1, 'B'), 'B', 'jcm')
    edit = withAsset(move(edit, 2, 'C'), 'C', 'twin')
    edit = withAsset(move(edit, 3, 'D'), 'D', 'vox')
    expect(played(edit)).toEqual([
      ['A', 'five', 1],
      ['B', 'jcm', 1],
      ['C', 'twin', 1],
      ['D', 'vox', 1],
    ])
  })

  it('starts an empty channel as a copy, and leaves the scenes on others alone', () => {
    // Scene 2 has its own settings, so the compiler already put it on B.
    const edit = move(rig(undefined, 1.5, undefined), 2, 'C')
    expect(played(edit)).toEqual([
      ['A', 'five', 1],
      ['B', 'five', 1.5],
      ['C', 'five', 1],
    ])
  })

  it('brings the settings of a channel that is in use, and goes back', () => {
    const joined = move(rig(undefined, 1.5), 0, 'B')
    expect(played(joined)).toEqual([
      ['B', 'five', 1.5],
      ['B', 'five', 1.5],
    ])
    expect(played(move(joined, 0, 'A'))).toEqual([
      ['A', 'five', 1],
      ['B', 'five', 1.5],
    ])
  })

  it('does not ask for a capture on a channel no scene uses, or twice for a shared one', () => {
    const none = { ...rig(undefined, 1.5), assetOverrides: {} }
    expect(compile(none).resolutions.map((r) => [r.channel, r.copyOf, r.scenes])).toEqual([
      ['A', undefined, [0]],
      ['B', 'A', [1]],
    ])
    expect(compile(none).resolutions.filter(isMissing)).toHaveLength(1)
    const left = move(move({ ...rig(undefined), assetOverrides: {} }, 0, 'B'), 0, 'A')
    expect(compile(left).resolutions).toHaveLength(2)
    expect(compile(left).resolutions.filter(isMissing)).toHaveLength(1)
  })
})

describe('repairRig', () => {
  const amps = (on: string[][]): RigBlueprint => ({
    name: 'R',
    blocks: [
      { id: 'hi', kind: 'amp-cab', assetQuery: 'Peavey 5150', params: { input_level: 1.2 } },
      { id: 'lo', kind: 'amp-cab', assetQuery: 'Fender Twin' },
      { id: 'dly', kind: 'delay' },
    ],
    scenes: on.map((ids, i) => ({ name: `S${i}`, on: ids })),
  })

  it('makes amps that take turns channels of one block', () => {
    const { blocks, scenes } = repairRig(amps([['hi'], ['lo', 'dly'], ['hi', 'dly']]))
    expect(blocks.map((b) => b.id)).toEqual(['hi', 'dly'])
    expect(blocks[0]!.channelQueries).toEqual({ A: 'Peavey 5150', B: 'Fender Twin' })
    expect(scenes.map((s) => [s.on, s.channels?.hi, s.params?.hi])).toEqual([
      [['hi'], 'A', { input_level: 1.2 }],
      [['hi', 'dly'], 'B', undefined],
      [['hi', 'dly'], 'A', { input_level: 1.2 }],
    ])
  })

  it.each([[[['hi', 'lo'], ['lo']]], [[['hi'], ['hi', 'dly']]]])(
    'leaves amps alone that play together, or that no scene plays: %j',
    (on) => expect(repairRig(amps(on)).blocks).toHaveLength(3),
  )

  // What Qwen 2.5 1.5B wrote in the benchmark.
  it('folds amps the model wrote twice into the block with channels', () => {
    const rig: RigBlueprint = {
      name: 'R',
      blocks: [
        {
          id: 'amp-cab',
          kind: 'amp-cab',
          channelQueries: { A: 'Peavey 5150', B: 'Marshall JCM900' },
        },
        { id: 'amp', kind: 'amp-cab', assetQuery: 'Marshall JCM 900' },
        { id: 'amp-cab_3', kind: 'amp', assetQuery: 'Peavey 5150' },
        { id: 'pedal', kind: 'pedal', assetQuery: 'Boss SD-1' },
      ],
      scenes: [
        { name: '1', on: ['amp'], channels: { amp: 'A', 'amp-cab': 'A' } },
        { name: '2', on: ['amp'], channels: { 'amp-cab': 'B' } },
        { name: '3', on: ['amp'] },
        { name: '4', on: ['pedal'] },
      ],
    }
    const { blocks, scenes } = repairRig(rig)
    expect(blocks.map((b) => b.id)).toEqual(['amp-cab', 'pedal'])
    expect(scenes.map((s) => [s.on, s.channels?.['amp-cab']])).toEqual([
      [['amp-cab'], 'A'],
      [['amp-cab'], 'B'],
      // No choice of channel, but the repeat it turned on is the Marshall.
      [['amp-cab'], 'B'],
      [['pedal'], undefined],
    ])
  })

  it('removes gear from before the split when it is on a path too', () => {
    const rig: RigBlueprint = {
      name: 'R',
      paths: [{ name: '1' }, { name: '2' }],
      blocks: [
        { id: 'gate', kind: 'noise-gate' },
        { id: 'boost', kind: 'pedal', assetQuery: 'Klon Centaur' },
        { id: 'pre', kind: 'amp-cab', assetQuery: 'Ampeg SVT' },
        { id: 'svt', kind: 'amp', path: 1, assetQuery: 'Ampeg-SVT' },
        { id: 'muff', kind: 'pedal', path: 2, assetQuery: 'Big Muff' },
      ],
      scenes: [{ name: 'S', on: ['gate', 'boost', 'pre', 'svt', 'muff'] }],
    }
    const { blocks, scenes } = repairRig(rig)
    expect(blocks.map((b) => b.id)).toEqual(['gate', 'boost', 'svt', 'muff'])
    // The one removed had the cab.
    expect(blocks[2]!.kind).toBe('amp-cab')
    expect(scenes[0]!.on).toEqual(['gate', 'boost', 'svt', 'muff'])
  })

  it('keeps the same amp on two paths', () => {
    const rig: RigBlueprint = {
      name: 'R',
      paths: [{ name: '1' }, { name: '2' }],
      blocks: [
        { id: 'a', kind: 'amp-cab', path: 1, assetQuery: 'Peavey 5150' },
        { id: 'b', kind: 'amp-cab', path: 2, assetQuery: 'Peavey 5150' },
      ],
      scenes: [{ name: 'S', on: ['a', 'b'] }],
    }
    expect(repairRig(rig, 'a JCM 900 for scene 1')).toEqual(rig)
  })

  it('puts the amps on the scenes the request names, and adds one that is missing', () => {
    const rig: RigBlueprint = {
      name: 'R',
      blocks: [{ id: 'amp', kind: 'amp-cab', assetQuery: 'Peavey 5150' }],
      scenes: [
        { name: '1', on: ['amp'] },
        { name: '2', on: [] },
      ],
    }
    const { blocks, scenes } = repairRig(rig, 'use a Marshall JCM 900 in scene 2')
    expect(blocks[0]).toEqual({
      id: 'amp',
      kind: 'amp-cab',
      channelQueries: { A: 'Peavey 5150', B: 'Marshall JCM 900' },
    })
    expect(scenes.map((s) => [s.on, s.channels?.amp])).toEqual([
      [['amp'], undefined],
      [['amp'], 'B'],
    ])
    expect(repairRig(rig, 'Peavey 5150 with a delay in scene 2')).toEqual(rig)
  })

  it('turns effects on in the scenes the request wants them in', () => {
    const rig = (...on: string[][]): RigBlueprint => ({
      name: 'R',
      blocks: [
        { id: 'amp', kind: 'amp-cab', assetQuery: 'Marshall Plexi' },
        { id: 'delay', kind: 'delay' },
        { id: 'grains', kind: 'granular-delay' },
      ],
      scenes: on.map((ids, i) => ({ name: ['Crunch', 'Lead'][i]!, on: ids })),
    })
    const on = (request: string, ...scenes: string[][]) =>
      repairRig(rig(...scenes), request).scenes.map((s) => s.on)
    // What Qwen 2.5 1.5B left off in the benchmark.
    expect(on('with delay only on the lead', ['amp'], ['amp'])).toEqual([['amp'], ['amp', 'delay']])
    expect(on('with delay only on the lead', ['amp', 'delay'], ['amp'])).toEqual([
      ['amp'],
      ['amp', 'delay'],
    ])
    // Without "only", the other scenes stay as they are, and one delay is enough.
    expect(on('delay on the lead', ['amp', 'delay'], ['amp', 'grains'])).toEqual([
      ['amp', 'delay'],
      ['amp', 'grains'],
    ])
    expect(on('Plexi with a delay', ['amp'], ['amp'])).toEqual([
      ['amp', 'delay'],
      ['amp', 'delay'],
    ])
  })

  it('gives each scene a channel when the model wrote one for each and chose none', () => {
    const rig: RigBlueprint = {
      name: 'R',
      blocks: [{ id: 'amp', kind: 'amp', channelQueries: { A: '5150', B: 'Twin' } }],
      scenes: [
        { name: '1', on: ['amp'] },
        { name: '2', on: ['amp'] },
      ],
    }
    expect(repairRig(rig).scenes.map((s) => s.channels?.amp)).toEqual(['A', 'B'])
    const one = { ...rig, scenes: [{ ...rig.scenes[0]!, channels: { amp: 'D' as const } }] }
    expect(repairRig(one).scenes[0]!.channels).toEqual({})
  })
})

it('keeps a capture chosen by hand after a refine only while the gear asked for is the same', () => {
  const { blueprint, assetOverrides } = rig(undefined)
  const changed = {
    ...blueprint,
    blocks: [{ ...blueprint.blocks[0]!, assetQuery: 'Marshall JCM 900' }],
  }
  expect(keepOverrides(assetOverrides, blueprint, blueprint)).toEqual(assetOverrides)
  expect(keepOverrides(assetOverrides, blueprint, changed)).toEqual({})
})
