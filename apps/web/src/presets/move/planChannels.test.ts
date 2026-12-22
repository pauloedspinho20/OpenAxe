import { describe, expect, it } from 'vitest'
import type { MidiMapping } from '../../midi/midiConfigStore'
import { createEmptyPresetBank } from '../presetBankStore'
import { createScenes } from '../scenes'
import { toChannels } from '../toChannels'
import type { Preset } from '../types'
import { planChannels, relinkTone } from './planChannels'

/** An amp with a bass for each scene, in a row of `width` blocks. Ten leave no room. */
function preset(id: string, bass: number[], width = 1): Preset {
  const blocks = Array.from({ length: width }, (_, col) => ({
    id: col ? `c${col}` : 'amp',
    kind: col ? ('chorus' as const) : ('amp' as const),
    row: 0,
    col,
    params: {},
    bypass: false,
  }))
  const path = ['IN', ...blocks.map((b) => b.id), 'OUT']
  const scenes = createScenes(blocks)
  scenes.forEach((s, i) => (s.blocks.amp = { params: { bass: bass[i] ?? 0 }, bypass: false }))
  return {
    id,
    name: id.toUpperCase(),
    tags: [],
    favorite: false,
    createdAt: 1,
    updatedAt: 1,
    blocks,
    edges: path.slice(1).map((to, i) => ({
      id: `e${i}`,
      from: { blockId: path[i]!, port: 0 },
      to: { blockId: to, port: 0 },
    })),
    masterLevel: 1,
    masterMuted: false,
    scenes,
    activeScene: 0,
  }
}

const plain = (id: string) => preset(id, [])
/** Becomes two: scenes 1 to 4 stay, 5 to 8 go to the second. */
const full = (id: string) => preset(id, [0, 1, 2, 3, 4, 5, 6, 7], 10)

const choose = (scene: number): MidiMapping => ({
  id: `m${scene}`,
  match: { type: 'pc', channel: 0, number: scene },
  action: { kind: 'scene', scene },
})

function plan(
  presets: Preset[],
  slots: (string | null)[],
  extra: { active?: number; mappings?: MidiMapping[]; knobs?: never[] } = {},
) {
  const bank = createEmptyPresetBank()
  slots.forEach((id, i) => (bank.slots[i] = id))
  if (extra.active !== undefined) bank.active = extra.active
  return planChannels({ presets, bank, mappings: extra.mappings ?? [], knobs: [] })
}

describe('planChannels', () => {
  it('leaves the list and everything that points at it alone when nothing splits', () => {
    const mappings = [choose(1), choose(5)]
    const done = plan([plain('a'), plain('b')], ['a', null, 'b'], { active: 2, mappings })
    expect(done.presets.map((p) => p.hasChannels)).toEqual([true, true])
    expect(done.bank.slots.slice(0, 4)).toEqual(['a', null, 'b', null])
    expect(done.bank.active).toBe(2)
    expect(done.mappings).toEqual(mappings)
    expect(done.links.size).toBe(0)
    expect(done.report).toMatchObject({ presets: 2, split: [], presetMappings: [] })
  })

  it('puts the second preset next to the first, using up the next empty place', () => {
    const mappings = [choose(0), choose(1), choose(2), choose(3), choose(4), choose(5)]
    const done = plan([full('a'), plain('b'), plain('c')], ['a', 'b', null, 'c'], {
      active: 3,
      mappings,
    })
    expect(done.bank.slots.slice(0, 5)).toEqual(['a', 'a~2', 'b', 'c', null])
    expect(done.bank.active).toBe(3)
    // Only B moved. The empty place had nothing to choose, so its mapping stays.
    expect(done.mappings.map((m) => m.action)).toEqual(
      [0, 2, 2, 3, 4, 5].map((scene) => ({ kind: 'scene', scene })),
    )
    expect(done.report.presetMappings).toEqual([{ from: 1, to: 2 }])
    expect(done.report.split).toEqual([
      { presetName: 'A', place: 0, secondName: 'A 2', secondPlace: 1, scenes: [4, 5, 6, 7] },
    ])
  })

  it('opens the preset that has the scene that was playing', () => {
    const on = (activeScene: number) =>
      plan([{ ...full('a'), activeScene }], ['a'], { active: 0 }).bank.active
    expect(on(2)).toBe(0)
    expect(on(6)).toBe(1)
  })

  it('pushes the last preset out of a full list, and says so', () => {
    const presets = [full('a'), ...Array.from({ length: 511 }, (_, i) => plain(`p${i}`))]
    const done = plan(
      presets,
      presets.map((p) => p.id),
      { active: 511, mappings: [choose(510), choose(511)] },
    )
    expect(done.bank.slots).toHaveLength(512)
    expect(done.bank.slots.slice(0, 3)).toEqual(['a', 'a~2', 'p0'])
    expect(done.bank.slots).not.toContain('p510')
    expect(done.presets.map((p) => p.id)).toContain('p510')
    expect(done.bank.active).toBeUndefined()
    expect(done.mappings.map((m) => m.action)).toEqual([{ kind: 'scene', scene: 511 }])
    expect(done.report.presetMappings).toEqual([
      { from: 510, to: 511 },
      { from: 511, to: null },
    ])
  })

  it('splits two next to each other, and one that is not in the list', () => {
    const done = plan([full('a'), full('b'), full('loose')], ['a', 'b'])
    expect(done.bank.slots.slice(0, 5)).toEqual(['a', 'a~2', 'b', 'b~2', null])
    expect(done.report.split.map((s) => [s.place, s.secondPlace])).toEqual([
      [0, 1],
      [2, 3],
      [null, null],
    ])
    expect(new Set(done.presets.map((p) => p.id)).size).toBe(6)
  })

  it('never takes the id of another preset', () => {
    const done = plan([full('a'), plain('a~2')], ['a', 'a~2'])
    expect(done.bank.slots.slice(0, 3)).toEqual(['a', 'a~3', 'a~2'])
    expect(done.links.get('a')![7]).toEqual({ presetId: 'a~3', scene: 7 })
  })

  it('leaves presets with channels alone, and damaged ones where they are', () => {
    const [ready] = toChannels(plain('a')).presets
    const broken = { id: 'x', name: 'Broken' } as unknown as Preset
    const done = plan([ready!, broken], ['a', 'x'])
    expect(done.presets).toEqual([])
    expect(done.bank.slots.slice(0, 2)).toEqual(['a', 'x'])
    expect(done.report).toMatchObject({ presets: 0, unreadable: ['Broken'] })
  })

  it('names the scenes a mapped knob does not reach in a doubled block', () => {
    const done = planChannels({
      presets: [preset('a', [0, 1, 2, 3, 4, 4, 5])],
      bank: null,
      mappings: [],
      knobs: [
        { blockId: 'amp', knob: 'bass' },
        { blockId: 'other', knob: 'mix' },
      ],
    })
    expect(done.report.added).toEqual([{ presetName: 'A', kind: 'amp', scenes: [4, 5, 6] }])
    expect(done.report.lostKnobs).toEqual([{ knob: 'bass', presetName: 'A', scenes: [4, 5, 6] }])
  })
})

describe('song links', () => {
  const { links } = plan([full('a')], ['a'])
  const tone = (rig: Record<string, { presetId: string; scene: number }>) => ({
    scene: null,
    sections: {},
    follow: true,
    rig,
  })

  it('follow the scenes to the second preset, once', () => {
    const before = tone({
      start: { presetId: 'a', scene: 1 },
      'bar:8': { presetId: 'a', scene: 6 },
      'bar:9': { presetId: 'b', scene: 6 },
    })
    const after = relinkTone(before, links)!
    expect(after.rig).toEqual({ ...before.rig, 'bar:8': { presetId: 'a~2', scene: 6 } })
    expect(relinkTone(after, links)).toEqual(after)
  })

  it('leave other songs as they are', () => {
    expect(relinkTone(tone({ start: { presetId: 'a', scene: 1 } }), links)).toBeNull()
    expect(relinkTone({ scene: null, sections: {}, follow: true }, links)).toBeNull()
  })
})
