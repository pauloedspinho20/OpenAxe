import { describe, expect, it } from 'vitest'
import type { MidiMapping } from '../../midi/midiConfigStore'
import { normalizeBank } from '../../scenes/sceneBankStore'
import { createEmptyPresetBank } from '../presetBankStore'
import type { Preset, PresetBlockData } from '../types'
import { moveTone, planMove, rigKey, type OldRigData } from './planMove'

type Spec = [id: string, kind: PresetBlockData['kind'], extra?: Partial<PresetBlockData>]

function preset(id: string, specs: Spec[], extra: Partial<Preset> = {}): Preset {
  const path = ['IN', ...specs.map((s) => s[0]), 'OUT']
  return {
    id,
    name: id.toUpperCase(),
    tags: [],
    favorite: false,
    createdAt: 1,
    updatedAt: 1,
    blocks: specs.map(([blockId, kind, more], col) => ({
      id: blockId,
      kind,
      row: 0,
      col,
      params: {},
      ...more,
    })),
    edges: path.slice(1).map((to, i) => ({
      id: `e${i}`,
      from: { blockId: path[i]!, port: 0 },
      to: { blockId: to, port: 0 },
    })),
    masterLevel: 1,
    masterMuted: false,
    ...extra,
  }
}

/** Presets in list order, and scenes as lists of places in it. */
function old(
  presets: Preset[],
  scenes: { name?: string; slots: (number | null)[] }[],
  extra: Partial<OldRigData> = {},
): OldRigData {
  const bank = createEmptyPresetBank()
  presets.forEach((p, i) => (bank.slots[i] = p.id))
  const sceneBank = normalizeBank({})!
  scenes.forEach((s, i) => {
    sceneBank.scenes[i]!.name = s.name ?? ''
    s.slots.forEach((v, slot) => (sceneBank.scenes[i]!.slots[slot] = v))
  })
  return { presets, bank, scenes: sceneBank, mappings: [], ...extra }
}

const map = (action: MidiMapping['action'], number = 1): MidiMapping => ({
  id: `m${number}`,
  match: { type: 'cc', channel: 0, number },
  action,
})

const verse = preset('verse', [
  ['a1', 'compressor', { params: { ratio: 2 }, bypass: false }],
  ['a2', 'delay', { params: { mix: 0.1 }, bypass: true }],
])
const solo = preset('solo', [
  ['b1', 'compressor', { params: { ratio: 8 }, bypass: false }],
  ['b2', 'delay', { params: { mix: 0.6 }, bypass: false }],
])
const other = preset('other', [['c1', 'reverb']])

describe('what counts as the same rig', () => {
  it('ignores block ids, settings and bypass', () => {
    expect(rigKey(verse)).toBe(rigKey(solo))
  })

  it.each<[string, Preset]>([
    [
      'kind',
      preset('x', [
        ['a1', 'compressor'],
        ['a2', 'reverb'],
      ]),
    ],
    [
      'position',
      preset('x', [
        ['a1', 'compressor'],
        ['a2', 'delay', { col: 4 }],
      ]),
    ],
    ['cables', { ...verse, edges: verse.edges.slice(1) }],
    ['mute', { ...verse, masterMuted: true }],
  ])('tells a different %s apart', (_what, changed) => {
    expect(rigKey(changed)).not.toBe(rigKey(verse))
  })

  it('tells different Send and Return links apart, but not their mute', () => {
    const send = (params: PresetBlockData['params']) =>
      rigKey(preset('x', [['s', 'send', { params }]]))
    expect(send({ relayLink: 1 })).not.toBe(send({ relayLink: 2 }))
    expect(send({ relayLink: 1 })).not.toBe(send({ relayLink: 1, relayHardware: 3 }))
    expect(send({ relayLink: 1 })).toBe(send({ relayLink: 1, relayMuted: 1 }))
  })
})

describe('planMove', () => {
  it('makes matching presets the scenes of one, on their old slot numbers', () => {
    const plan = planMove(old([verse, solo], [{ name: 'Song', slots: [0, null, 1] }]))
    expect(plan.presets).toHaveLength(1)
    const [moved] = plan.presets
    expect(moved).toMatchObject({ name: 'Song', activeScene: 0 })
    expect(moved!.scenes!.map((s) => s.name)).toEqual(['VERSE', '', 'SOLO', '', '', '', '', ''])
    expect(moved!.scenes![2]!.blocks).toEqual({
      a1: { params: { ratio: 8 }, bypass: false },
      a2: { params: { mix: 0.6 }, bypass: false },
    })
    expect(moved!.scenes![1]!.blocks).toEqual(moved!.scenes![0]!.blocks)
    expect(plan.slotMap[0]!.slice(0, 3)).toEqual([
      { presetId: 'verse', scene: 0 },
      null,
      { presetId: 'verse', scene: 2 },
    ])
  })

  it('joins presets that differ only in their models, a channel for each', () => {
    const amp = (id: string, modelId: string, bass: number) =>
      preset(id, [[`${id}-a`, 'amp', { modelId, modelName: modelId, params: { bass } }]])
    const songs = [amp('p', 'clean', 0), amp('q', 'lead', 0), amp('r', 'clean', 0)]
    const { presets, report } = planMove(old(songs, [{ slots: [0, 1, 2] }]))
    expect(presets).toHaveLength(1)
    const [block] = presets[0]!.blocks
    expect(block!.channels!.map((c) => c?.modelId)).toEqual(['clean', 'lead', undefined, undefined])
    expect(presets[0]!.scenes!.map((s) => s.blocks['p-a']!.channel)).toEqual([
      0, 1, 0, 0, 0, 0, 0, 0,
    ])
    expect(report.added).toEqual([])
  })

  it('does not join a fifth model, but does give one model more than 4 settings', () => {
    const amps = (model: (i: number) => string) =>
      Array.from({ length: 6 }, (_, i) =>
        preset(`p${i}`, [[`a${i}`, 'amp', { modelId: model(i), params: { bass: i } }]]),
      )
    const slots = [0, 1, 2, 3, 4, 5]
    const models = planMove(old(amps(String), [{ slots }]))
    expect(models.presets).toHaveLength(2)
    expect(models.report.added).toEqual([])
    expect(models.slotMap[0]!.slice(0, 6).map((t) => t!.presetId)).toEqual([
      'p0',
      'p0',
      'p0',
      'p0',
      'p4',
      'p4',
    ])
    const settings = planMove(
      old(
        amps(() => 'same'),
        [{ slots }],
      ),
    )
    expect(settings.presets).toHaveLength(1)
    expect(settings.report.added).toEqual([{ presetName: 'Scene 1', kind: 'amp', scenes: [4, 5] }])
  })

  it('splits what does not match into presets next to each other', () => {
    const plan = planMove(old([verse, other, solo], [{ name: 'Song', slots: [0, 1, 2] }]))
    expect(plan.presets.map((p) => p.name)).toEqual(['Song', 'OTHER'])
    // Alone, a preset keeps its own name and has the same sound in every scene.
    const alone = plan.presets[1]!
    expect(new Set(alone.scenes!.map((s) => JSON.stringify(s.blocks))).size).toBe(1)
    expect(plan.report.scenes[0]!.slots.map((s) => [s.name, s.place, s.scene])).toEqual([
      ['VERSE', 0, 0],
      ['OTHER', 1, 0],
      ['SOLO', 0, 2],
    ])
  })

  it('keeps the loudest master level and turns the quieter scenes down', () => {
    const quiet = { ...verse, masterLevel: 0.4 }
    const loud = { ...solo, masterLevel: 0.8 }
    const [moved] = planMove(old([quiet, loud], [{ slots: [0, 1] }])).presets
    expect(moved!.masterLevel).toBe(0.8)
    expect(moved!.scenes!.map((s) => s.level).slice(0, 2)).toEqual([0.5, 1])
  })

  it('puts presets no scene used after the others, placed ones first', () => {
    const spare = preset('spare', [['s', 'chorus']])
    const loose = preset('loose', [['l', 'phaser']])
    const data = old([spare, other], [{ slots: [1] }])
    const plan = planMove({ ...data, presets: [loose, spare, other] })
    expect(plan.presets.map((p) => p.id)).toEqual(['other', 'spare', 'loose'])
  })

  it('makes one preset of one that several scenes used alone', () => {
    const plan = planMove(old([other], [{ slots: [0] }, { slots: [null, 0] }]))
    expect(plan.presets).toHaveLength(1)
    expect(plan.slotMap[1]![1]).toEqual({ presetId: 'other', scene: 0 })
  })

  it('opens on the sound that was playing', () => {
    const data = old([other, verse, solo], [{ slots: [0] }, { slots: [1, 2] }])
    data.scenes!.activeScene = 1
    data.scenes!.activeSlot = 1
    const plan = planMove(data)
    expect(plan.active).toBe(1)
    const open = plan.presets[1]!
    expect(open.activeScene).toBe(1)
    expect(open.blocks.map((b) => b.params)).toEqual(solo.blocks.map((b) => b.params))
  })

  it('keeps scenes a preset already has', () => {
    const [own] = planMove(old([verse, solo], [{ slots: [0, 1] }])).presets
    const again = planMove(old([{ ...own!, id: 'own' }, verse], [{ slots: [0, 1] }]))
    expect(again.presets).toHaveLength(2)
    expect(again.presets[0]!.scenes).toEqual(own!.scenes)
  })

  it('reports a damaged record and moves the rest', () => {
    const broken = { id: 'broken', name: 'Broken' } as unknown as Preset
    const plan = planMove(old([broken, verse], [{ slots: [0, 1] }]))
    expect(plan.presets.map((p) => p.id)).toEqual(['verse'])
    expect(plan.report.unreadable).toEqual(['Broken'])
  })

  it('works with nothing but presets', () => {
    const plan = planMove({ presets: [verse], bank: null, scenes: null, mappings: [] })
    expect(plan.slots[0]).toBe('verse')
    expect(plan.active).toBe(0)
  })
})

describe('things that point at old scenes', () => {
  it('sends a scene footswitch to the first preset made from that scene', () => {
    const plan = planMove(
      old([other, verse, solo], [{ slots: [0] }, { slots: [1, 2] }], {
        mappings: [
          map({ kind: 'scene', scene: 1 }, 1),
          map({ kind: 'scene', scene: 7 }, 2),
          map({ kind: 'slot', slot: 3 }, 3),
          map({ kind: 'nextScene' }, 4),
        ],
      }),
    )
    expect(plan.mappings.map((m) => m.action)).toEqual([
      { kind: 'scene', scene: 1 },
      { kind: 'slot', slot: 3 },
      { kind: 'nextScene' },
    ])
    expect(plan.report.sceneMappings).toEqual([
      { from: 1, to: 1 },
      { from: 7, to: null },
    ])
  })

  it('keeps a mapped knob working by keeping its block id', () => {
    const mappings = [map({ kind: 'param', blockId: 'b2', paramKey: 'mix' })]
    const plan = planMove(old([verse, solo], [{ slots: [0, 1] }], { mappings }))
    const [moved] = plan.presets
    expect(moved!.blocks.map((b) => b.id)).toEqual(['a1', 'b2'])
    expect(moved!.edges.map((e) => [e.from.blockId, e.to.blockId])).toEqual([
      ['IN', 'a1'],
      ['a1', 'b2'],
      ['b2', 'OUT'],
    ])
    expect(Object.keys(moved!.scenes![1]!.blocks)).toEqual(['a1', 'b2'])
    expect(plan.mappings).toEqual(mappings)
    expect(plan.report.lostKnobs).toEqual([])
  })

  it('follows a block whose id is gone, and reports a knob it cannot reach', () => {
    const both = [
      map({ kind: 'param', blockId: 'a2', paramKey: 'mix' }, 1),
      map({ kind: 'param', blockId: 'b2', paramKey: 'mix' }, 2),
    ]
    const followed = planMove(old([verse, solo], [{ slots: [0, 1] }], { mappings: both }))
    expect(followed.mappings.map((m) => m.action)).toEqual([both[0]!.action, both[0]!.action])
    expect(followed.report.lostKnobs).toEqual([])

    // The same preset also lives on by itself, so its mapping has to stay with it there.
    const twice = old([verse, solo], [{ name: 'Song', slots: [0, 1] }, { slots: [1] }], {
      mappings: both,
    })
    const plan = planMove(twice)
    expect(plan.mappings).toEqual(both)
    expect(plan.report.lostKnobs).toEqual([{ knob: 'mix', presetName: 'Song' }])
  })

  it('links song sections to the exact preset and scene', () => {
    const { slotMap } = planMove(old([verse, other, solo], [{ slots: [0, 1, 2] }]))
    const tone = {
      scene: 0,
      sections: { start: 0, 'bar:8': 2, 'bar:16': 1, 'bar:20': 6 },
      follow: true,
    }
    expect(moveTone(tone, slotMap)).toEqual({
      gaps: true,
      tone: {
        ...tone,
        rig: {
          start: { presetId: 'verse', scene: 0 },
          'bar:8': { presetId: 'verse', scene: 2 },
          'bar:16': { presetId: 'other', scene: 0 },
        },
      },
    })
    expect(moveTone({ scene: 0, sections: {}, follow: true }, slotMap)!.tone.rig).toEqual({
      start: { presetId: 'verse', scene: 0 },
    })
    expect(moveTone({ scene: null, sections: {}, follow: true }, slotMap)).toBeNull()
  })
})

describe('worst cases', () => {
  // A small repeatable generator, so a failure can be looked at again.
  function random(seed: number) {
    let s = seed
    return (n: number) => {
      s = (Math.imul(s, 1103515245) + 12345) >>> 0
      return Math.floor((s / 2 ** 32) * n)
    }
  }
  const kinds = ['compressor', 'delay', 'reverb', 'chorus'] as const

  /** Every sound of an old preset, as what the engine would be told. */
  const sound = (p: Preset, blocks: { row: number; col: number; id: string }[], scene?: number) =>
    JSON.stringify(
      blocks.map((b) => {
        const settings =
          scene === undefined
            ? p.blocks.find((x) => x.id === b.id)!
            : p.scenes![scene]!.blocks[b.id]!
        const fixed = p.blocks.find((x) => x.id === b.id)!
        return [b.row, b.col, fixed.kind, fixed.modelId, settings.params, settings.bypass]
      }),
    )

  it('keeps every preset of a full library reachable with its own settings', () => {
    for (let seed = 1; seed <= 12; seed++) {
      const pick = random(seed)
      const count = seed === 12 ? 700 : 60 + pick(300)
      const presets = Array.from({ length: count }, (_, i) =>
        preset(
          `p${i}`,
          Array.from({ length: 1 + pick(2) }, (_x, b): Spec => [
            // Ids that repeat between presets, as the starter presets have.
            pick(2) ? `b${b}` : `p${i}-${b}`,
            kinds[pick(2)]!,
            { params: { mix: i / 1000 }, bypass: pick(2) === 1 },
          ]),
          { masterLevel: 0.25 + pick(4) / 4 },
        ),
      )
      const data = old(
        presets.slice(0, 512),
        Array.from({ length: 64 }, () => ({
          slots: Array.from({ length: 8 }, () =>
            pick(5) === 0 ? null : pick(Math.min(512, count)),
          ),
        })),
      )
      const plan = planMove({ ...data, presets })
      const after = new Map(plan.presets.map((p) => [p.id, p]))
      expect(after.size).toBe(plan.presets.length)
      expect(plan.slots.filter(Boolean)).toHaveLength(Math.min(512, plan.presets.length))
      expect(plan.report.unplaced).toBe(Math.max(0, plan.presets.length - 512))

      const found = new Set<string>()
      data.scenes!.scenes.forEach((scene, s) =>
        scene.slots.forEach((place, slot) => {
          if (place === null) return
          const before = presets[place]!
          const to = plan.slotMap[s]![slot]!
          const now = after.get(to.presetId)!
          expect(sound(now, now.blocks, to.scene)).toBe(sound(before, before.blocks))
          expect(now.masterLevel * now.scenes![to.scene]!.level).toBeCloseTo(before.masterLevel, 10)
          expect(plan.slots).toContain(to.presetId)
          found.add(before.id)
        }),
      )
      for (const p of presets) {
        if (found.has(p.id)) continue
        const now = after.get(p.id)!
        expect(sound(now, now.blocks, 0)).toBe(sound(p, p.blocks))
      }
      // Ids too: an interrupted move that runs again writes the same records.
      expect(planMove({ ...data, presets })).toEqual(plan)
    }
  })
})
