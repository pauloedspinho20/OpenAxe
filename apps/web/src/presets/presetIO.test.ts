import { describe, expect, it } from 'vitest'
import { createScenes } from './scenes'
import { presetFromJson, presetToJson, readPresetsFromFile, sanitizeFilename } from './presetIO'
import type { Preset } from './types'

function makePreset(overrides: Partial<Preset> = {}): Preset {
  return {
    id: 'p1',
    name: 'Ambient Pad',
    tags: ['ambient'],
    favorite: true,
    createdAt: 100,
    updatedAt: 200,
    blocks: [
      {
        id: 'b1',
        kind: 'amp',
        row: 0,
        col: 0,
        params: {},
        modelId: 'm1',
        modelName: 'Deluxe',
        irId: null,
        irName: null,
      },
      {
        id: 'b2',
        kind: 'compressor',
        row: 0,
        col: 1,
        bypass: false,
        params: { drive: 0.5 },
      },
    ],
    edges: [{ id: 'e1', from: { blockId: 'b1', port: 0 }, to: { blockId: 'b2', port: 0 } }],
    masterLevel: 1,
    masterMuted: false,
    ...overrides,
  }
}

describe('presetToJson / presetFromJson', () => {
  it('round-trips a full preset through JSON', () => {
    const preset = makePreset()
    expect(presetFromJson(presetToJson(preset))).toEqual(preset)
  })

  it('keeps the link to a loop, and drops one that is not readable', () => {
    const looper = { id: 'l', kind: 'looper' as const, row: 0, col: 2, params: {} }
    const linked = makePreset({ blocks: [{ ...looper, loop: { id: 'x', name: 'Riff' } }] })
    expect(presetFromJson(presetToJson(linked))).toEqual(linked)
    const broken = makePreset({ blocks: [{ ...looper, loop: { id: 3 } as never }] })
    expect(presetFromJson(presetToJson(broken)).blocks).toEqual([looper])
  })

  it('throws a clear error on invalid JSON', () => {
    expect(() => presetFromJson('{not json')).toThrow(/not valid JSON/)
  })

  it('throws when required top-level fields are missing', () => {
    expect(() => presetFromJson(JSON.stringify({ name: 'X' }))).toThrow(/'id'/)
  })

  it('throws when blocks is missing', () => {
    const broken = { ...makePreset(), blocks: undefined }
    expect(() => presetFromJson(JSON.stringify(broken))).toThrow(/'blocks'/)
  })

  it('throws when a block entry is missing required fields', () => {
    const preset = makePreset()
    preset.blocks = [{ kind: 'compressor' } as never]
    expect(() => presetFromJson(JSON.stringify(preset))).toThrow(/'id'/)
  })

  it('throws when an edge entry is missing required fields', () => {
    const preset = makePreset()
    preset.edges = [{ id: 'e1' } as never]
    expect(() => presetFromJson(JSON.stringify(preset))).toThrow(/'from'/)
  })

  it('defaults missing optional fields (tags/favorite/timestamps) rather than throwing', () => {
    const minimal = {
      id: 'p1',
      name: 'Minimal',
      blocks: makePreset().blocks,
      edges: makePreset().edges,
      masterLevel: 1,
      masterMuted: false,
    }
    const preset = presetFromJson(JSON.stringify(minimal))
    expect(preset.tags).toEqual([])
    expect(preset.favorite).toBe(false)
    expect(typeof preset.createdAt).toBe('number')
  })
})

describe('sanitizeFilename', () => {
  it('strips characters unsafe for filenames', () => {
    expect(sanitizeFilename('My/Weird:Name?')).toBe('MyWeirdName')
  })

  it('falls back to a default name when nothing safe remains', () => {
    expect(sanitizeFilename('///???')).toBe('preset')
  })
})

describe('readPresetsFromFile', () => {
  const read = (preset: Preset) => readPresetsFromFile(new File([presetToJson(preset)], 'p.json'))

  it('gives a preset from before channels what it had, on channel A', async () => {
    const [preset, more] = await read(makePreset())
    expect(more).toBeUndefined()
    expect(preset!.hasChannels).toBe(true)
    expect(preset!.blocks[0]).toMatchObject({ channel: 0, modelId: 'm1' })
    expect(preset!.blocks[0]!.channels!.slice(1)).toEqual([null, null, null])
    expect(await read(preset!)).toEqual([preset])
  })

  it('gives two presets when one block has more settings than there is room for', async () => {
    const amp = makePreset().blocks[0]!
    const blocks = [
      amp,
      ...Array.from({ length: 9 }, (_, i) => ({
        id: `c${i}`,
        kind: 'chorus' as const,
        row: 0,
        col: i + 1,
        params: {},
      })),
    ]
    const path = ['IN', ...blocks.map((b) => b.id), 'OUT']
    const edges = path.slice(1).map((to, i) => ({
      id: `e${i}`,
      from: { blockId: path[i]!, port: 0 },
      to: { blockId: to, port: 0 },
    }))
    const scenes = createScenes(blocks)
    scenes.forEach((s, i) => (s.blocks.b1 = { params: { bass: i }, bypass: false }))
    const presets = await read(makePreset({ blocks, edges, scenes }))
    expect(presets.map((p) => p.name)).toEqual(['Ambient Pad', 'Ambient Pad 2'])
  })
})
