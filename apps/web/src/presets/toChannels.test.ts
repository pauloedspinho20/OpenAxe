import { describe, expect, it } from 'vitest'
import examples from '../../../../packages/core/tests/data/channel_conversion.json'
import type { BlockKind, EffectParams } from '../engine/blocks/Block'
import { canConnect } from '../engine/graphValidation'
import { currentChannels } from './channels'
import { createScenes } from './scenes'
import { toChannels } from './toChannels'
import type { Preset, PresetBlockData } from './types'

/** 3 is bass 3, "3@0.5" has that output level too, and a minus is bypassed. */
type Setting = number | string

const settingsOf = (setting: Setting) => {
  const [bass, level] = String(setting).split('@').map(Number)
  return {
    params: { bass: Math.abs(bass!), ...(level !== undefined && { output_level: level }) },
    bypass: bass! < 0,
  }
}
const notation = ({ bass, output_level = 1 }: EffectParams) =>
  output_level === 1 ? bass : `${bass}@${output_level}`

type Example = {
  name: string
  blocks: [string, string, number, number, Setting[]?][]
  edges: string[]
  presets: { blocks: unknown[][]; edges: string[] }[]
  presetOf?: number[]
}
const cases = examples.cases as unknown as Example[]

function presetOf(example: Example): Preset {
  const blocks = example.blocks.map(([id, kind, row, col, settings]): PresetBlockData => ({
    id,
    kind: kind as BlockKind,
    row,
    col,
    ...(settings ? settingsOf(settings[0]!) : { params: {}, bypass: false }),
  }))
  return {
    id: 'p',
    name: 'Rig',
    tags: [],
    favorite: false,
    createdAt: 1,
    updatedAt: 1,
    blocks,
    edges: example.edges.map((e, i, all) => {
      const [from, to] = e.split('>')
      // The rails have several jacks.
      const port = to === 'OUT' ? all.slice(0, i).filter((o) => o.endsWith('>OUT')).length : 0
      return { id: `e${i}`, from: { blockId: from!, port: 0 }, to: { blockId: to!, port } }
    }),
    masterLevel: 1,
    masterMuted: false,
    scenes: createScenes(blocks).map((scene, i) => ({
      ...scene,
      name: `S${i}`,
      blocks: Object.fromEntries(
        example.blocks.map(([id, , , , settings]) => [
          id,
          settings ? settingsOf(settings[i]!) : { params: {}, bypass: false },
        ]),
      ),
    })),
    activeScene: 5,
  }
}

const describeRig = (preset: Preset) => ({
  blocks: preset.blocks.map((b) => [
    b.id,
    b.row,
    b.col,
    ...(b.channels
      ? [
          currentChannels(b).map((c) => c && notation(c.params)),
          preset.scenes!.map((s) => {
            const { bypass, channel } = s.blocks[b.id]!
            return `${bypass ? '-' : ''}${'ABCD'[channel!]}`
          }),
        ]
      : []),
  ]),
  edges: new Set(preset.edges.map((e) => `${e.from.blockId}>${e.to.blockId}`)),
})

describe('giving a preset channels', () => {
  it.each(cases.map((c) => [c.name, c] as const))('%s', (_name, example) => {
    const { presets, presetOf: parts } = toChannels(presetOf(example))
    expect(presets.map(describeRig)).toEqual(
      example.presets.map((p) => ({ blocks: p.blocks, edges: new Set(p.edges) })),
    )
    expect(parts).toEqual(example.presetOf ?? Array(8).fill(0))
    for (const preset of presets) {
      // Every cable still fits the grid's rules.
      const blocks = new Map(preset.blocks.map((b) => [b.id, b]))
      preset.edges.forEach((e, i) =>
        expect(canConnect(blocks, preset.edges.slice(0, i), e.from, e.to)).toEqual({ ok: true }),
      )
      expect(new Set(preset.edges.map((e) => e.id)).size).toBe(preset.edges.length)
    }
    // Converting again changes nothing.
    expect(toChannels(presets[0]!).presets).toEqual([presets[0]])
  })

  it('opens a split preset on the scene it was on, and names the scenes it has', () => {
    const { presets } = toChannels(presetOf(cases.find((c) => c.presetOf)!))
    expect(presets.map((p) => [p.id, p.name, p.activeScene])).toEqual([
      ['p', 'Rig', 0],
      ['p~2', 'Rig 2', 5],
    ])
    expect(presets.map((p) => p.scenes.map((s) => s.name))).toEqual([
      ['S0', 'S1', 'S2', 'S3', '', '', '', ''],
      ['', '', '', '', 'S4', 'S5', 'S6', 'S7'],
    ])
  })

  it('counts a setting left out as its default', () => {
    const example = presetOf(cases[0]!)
    example.scenes!.forEach((s, i) => {
      s.blocks.amp = { params: i % 2 ? {} : { bass: 0, input_level: 1 }, bypass: false }
    })
    const { presets } = toChannels(example)
    expect(presets[0]!.blocks[0]!.channels!.filter(Boolean)).toHaveLength(1)
  })

  it('puts a preset from before scenes on channel A, with its model', () => {
    const old = presetOf(cases[0]!)
    delete old.scenes
    delete old.activeScene
    old.blocks[0] = { ...old.blocks[0]!, modelId: 'm', modelName: 'M' }
    const [preset] = toChannels(old).presets
    expect(preset!.hasChannels).toBe(true)
    expect(preset!.blocks[0]).toMatchObject({ channel: 0, modelId: 'm', modelName: 'M' })
    expect(preset!.scenes.map((s) => s.blocks.amp!.channel)).toEqual(Array(8).fill(0))
  })
})
