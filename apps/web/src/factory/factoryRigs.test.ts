import { describe, expect, it } from 'vitest'
import { getParamSchema } from '../effects/paramSchema'
import { GRID_COLS } from '../engine/gridConfig'
import { PRESET_SCENE_COUNT } from '../presets/scenes'
import { FACTORY_PACK } from './factoryPack'
import { buildRig, FACTORY_RIGS, STARTER_RIGS } from './factoryRigs'

const all = new Map(FACTORY_PACK.models.map((m, i) => [i, { assetId: `asset-${i}`, name: m.name }]))

describe('starter presets with scenes', () => {
  it.each([...STARTER_RIGS, ...FACTORY_RIGS])('$name fits the grid and uses every block', (rig) => {
    const keys = Object.keys(rig.blocks)
    expect(keys.length).toBeLessThanOrEqual(GRID_COLS)
    expect(rig.scenes.length).toBeGreaterThan(1)
    expect(rig.scenes.length).toBeLessThanOrEqual(PRESET_SCENE_COUNT)
    const on = new Set(rig.scenes.flatMap((s) => s.on))
    expect([...on].sort()).toEqual([...keys].sort())
    const preset = buildRig(rig, all)!
    expect(new Set(preset.scenes!.map((s) => JSON.stringify([s.level, s.blocks]))).size).toBe(
      rig.scenes.length,
    )
  })

  it.each([...STARTER_RIGS, ...FACTORY_RIGS])('$name only has settings a knob can show', (rig) => {
    const preset = buildRig(rig, all)!
    for (const scene of preset.scenes!) {
      for (const block of preset.blocks) {
        const { params } = scene.blocks[block.id]!
        const schema = getParamSchema(block.kind, params)
        for (const [key, value] of Object.entries(params)) {
          if (key === 'bandCount') continue
          const field = schema.find((f) => f.key === key) as
            { min?: number; max?: number; options?: { value: unknown }[] } | undefined
          expect(field, `${block.kind} ${key}`).toBeDefined()
          if (typeof value === 'number') {
            expect(value).toBeGreaterThanOrEqual(field!.min!)
            expect(value).toBeLessThanOrEqual(field!.max!)
          } else {
            expect(field!.options!.map((o) => o.value)).toContain(value)
          }
        }
      }
    }
  })

  it('uses every model of the pack, in the kind of block it is for', () => {
    const used = new Set<number>()
    for (const rig of FACTORY_RIGS) {
      for (const part of Object.values(rig.blocks)) {
        if ('params' in part) continue
        const ref = 'irRef' in part ? part.irRef : part.modelRef
        expect(FACTORY_PACK.models[ref]!.gear).toBe(part.kind)
        used.add(ref)
      }
    }
    expect(used.size).toBe(FACTORY_PACK.models.length)
  })

  it('leaves out what did not download, and the scenes that need it', () => {
    const heavy = FACTORY_RIGS.find((r) => r.id === 'factory-rig-heavy')!
    const partial = new Map(all)
    partial.delete(6)
    const preset = buildRig(heavy, partial)!
    expect(preset.blocks.map((b) => b.id)).not.toContain('peavey')
    expect(preset.scenes![0]!.name).toBe('Tight Rhythm')
    expect(preset.edges).toHaveLength(preset.blocks.length + 1)
    expect(buildRig(heavy, new Map())).toBeNull()
  })
})
