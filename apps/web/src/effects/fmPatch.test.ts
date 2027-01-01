import { describe, expect, it, vi } from 'vitest'
import coreSchema from '../../../../packages/core/param_schema.json'
import { RigBlock } from '../engine/RigBlock'
import { SceneWriter, WorkletScenes } from '../engine/SceneWriter'
import type { RigWorkletNode } from '../engine/RigWorkletNode'
import { NativeBlock } from '../native/NativeBlock'
import type { OpenAxeBridge } from '../native/openaxe'
import { breakPointNote } from './fmConfig'
import { fmPatchOf } from './fmPatch'
import { getParamSchema } from './paramSchema'
import { FM_SYNTH_CONFIG_FIELDS, synthConfigCode } from './synthConfig'

const core = coreSchema.effects['fm-synth'].params
const ALGORITHM = FM_SYNTH_CONFIG_FIELDS.algorithm!.field
const OFF = Object.fromEntries([1, 2, 3, 4, 5, 6].map((op) => [`op${op}On`, 'off']))

describe('the FM patch', () => {
  it('has every field and param of the core, in its order', () => {
    expect(Object.values(FM_SYNTH_CONFIG_FIELDS).map((f) => f.field)).toEqual(
      Array.from({ length: 158 }, (_, i) => i),
    )
    const schema = getParamSchema('fm-synth')
    expect(schema).toHaveLength(158 + core.length)
    for (const { symbol, min, max } of core) {
      expect(schema.find((f) => f.key === symbol)).toMatchObject({ control: 'knob', min, max })
    }
    const values = Object.fromEntries(core.map(({ symbol }, i) => [symbol, i]))
    expect(fmPatchOf(values).params).toEqual(core.map((_, i) => i))
  })

  it('keeps the inspector to a handful of controls', () => {
    const main = getParamSchema('fm-synth').filter((f) => !f.detailsOnly)
    expect(main.map((f) => f.key)).toEqual([
      'source',
      'brightness',
      'release',
      'input_mod',
      'character',
      'blend',
      'level',
    ])
  })

  it('codes numbers as they are, in range, and choices by their place', () => {
    expect(synthConfigCode('fm-synth', 'op1Rate1', 42)).toEqual({ field: 0, code: 42 })
    expect(synthConfigCode('fm-synth', 'op6Detune', -20)).toEqual({ field: 129, code: -7 })
    expect(synthConfigCode('fm-synth', 'op2RightCurve', '+lin')).toEqual({ field: 34, code: 3 })
    expect(synthConfigCode('fm-synth', 'algorithm', '5')).toBeUndefined()
    expect(synthConfigCode('fm-synth', 'op1Wave', 3)).toBeUndefined()
  })

  it('uses the default for what is missing or makes no sense', () => {
    const plain = fmPatchOf({})
    expect(fmPatchOf({ op1Rate1: 'fast', algorithm: NaN, feedback: 'x', op1Wave: 'x' })).toEqual(
      plain,
    )
    expect(plain.fields[ALGORITHM]).toBe(5)
  })

  it('names break points as the DX7 does', () => {
    expect([0, 39, 99].map(breakPointNote)).toEqual(['A-1', 'C3', 'C8'])
  })
})

describe('sending an FM patch', () => {
  const calls = () => ({
    setFmPatch: vi.fn(() => Promise.resolve({ ok: true })),
    setSynthConfig: vi.fn(() => Promise.resolve({ ok: true })),
    setParam: vi.fn(() => Promise.resolve({ ok: true })),
    setTrim: vi.fn(),
    setBlockTrim: vi.fn(() => Promise.resolve({ ok: true })),
    setBypass: vi.fn(() => Promise.resolve({ ok: true })),
  })

  it.each(['web', 'native'] as const)(
    '%s: whole at first, then only what an edit touched',
    (at) => {
      const port = calls()
      const block =
        at === 'web'
          ? new RigBlock(port as unknown as RigWorkletNode, 'f', 'fm-synth')
          : new NativeBlock(port as unknown as OpenAxeBridge, 'f', 'fm-synth')
      block.setParams({ algorithm: 8 })
      expect(port.setFmPatch).toHaveBeenCalledTimes(1)
      expect(port.setSynthConfig).not.toHaveBeenCalled()

      block.setParams({ algorithm: 8, op1Rate1: 40, feedback: 6 })
      expect(port.setFmPatch).toHaveBeenCalledTimes(1)
      expect(port.setSynthConfig).toHaveBeenCalledTimes(1)
      expect(port.setParam).toHaveBeenCalledTimes(1)

      // Turning all six off is still an edit: what sounds has to follow.
      block.setParams({ algorithm: 8, op1Rate1: 40, feedback: 6, ...OFF })
      expect(port.setFmPatch).toHaveBeenCalledTimes(1)

      const other = { algorithm: 1, op1Rate1: 1, op2Rate1: 1, op3Rate1: 1, op4Rate1: 1 }
      block.setParams(other)
      expect(port.setFmPatch).toHaveBeenCalledTimes(2)

      // After another scene or a preset switch the engine has the restored params.
      block.restoreBlockState({ ...block.snapshotBlockState(), params: { algorithm: 20 } })
      port.setSynthConfig.mockClear()
      block.setParams({ algorithm: 21 })
      expect(port.setFmPatch).toHaveBeenCalledTimes(2)
      expect(port.setSynthConfig).toHaveBeenCalledTimes(1)
    },
  )

  it('writes a whole patch to a scene that is not playing', () => {
    const writeScene = vi.fn()
    const scenes = new SceneWriter(
      new WorkletScenes({ writeScene } as unknown as RigWorkletNode, false),
    )
    scenes.writeBlock(3, 'f', 'fm-synth', { params: { algorithm: 32 } })
    const [scene, writes] = writeScene.mock.calls[0]!
    expect(scene).toBe(3)
    expect(writes[0]).toMatchObject({ type: 'setFmPatch', block: 'f' })
    expect(writes[0].fields[ALGORITHM]).toBe(32)
  })
})
