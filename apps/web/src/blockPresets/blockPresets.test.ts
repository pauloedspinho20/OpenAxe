// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getParamSchema } from '../effects/paramSchema'
import { synthConfigCode } from '../effects/synthConfig'
import type { BlockKind } from '../engine/blocks/Block'
import { useGraphStore } from '../state/graphStore'
import { STORE_BLOCK_PRESETS } from '../storage/db'
import { kvClear } from '../storage/kv'
import {
  SYNTH_FACTORY_PRESETS,
  blockParamsEqual,
  defaultBlockParams,
  getBlockPresetsForKind,
  listUserBlockPresets,
  resolveBlockPresetParams,
  supportsBlockPresets,
  useBlockPresetStore,
} from './index'

describe('per-block preset system (#596)', () => {
  beforeEach(async () => {
    await kvClear(STORE_BLOCK_PRESETS)
    useBlockPresetStore.setState({
      hydrated: false,
      userPresets: [],
      activeByBlockId: {},
    })
    useGraphStore.getState().loadGraph([], [], 1, false)
  })

  afterEach(async () => {
    await kvClear(STORE_BLOCK_PRESETS)
  })

  it('supports tunable DSP blocks and excludes pure routing blocks', () => {
    expect(supportsBlockPresets('synth')).toBe(true)
    expect(supportsBlockPresets('delay')).toBe(true)
    expect(supportsBlockPresets('reverb')).toBe(true)
    expect(supportsBlockPresets('eq')).toBe(true)
    expect(supportsBlockPresets('compressor')).toBe(true)
    expect(supportsBlockPresets('mixer')).toBe(false)
    expect(supportsBlockPresets('send')).toBe(false)
    expect(supportsBlockPresets('return')).toBe(false)
  })

  it('ships >= 12 complete, valid Synth factory patches covering bass, lead, brass, pad, EXT auto-wah, fifths, pedal bass, and MIDI keys', () => {
    expect(SYNTH_FACTORY_PRESETS.length).toBeGreaterThanOrEqual(12)
    const synthSchema = getParamSchema('synth')
    const ids = new Set<string>()

    for (const preset of SYNTH_FACTORY_PRESETS) {
      expect(preset.factory).toBe(true)
      expect(preset.kind).toBe('synth')
      expect(ids.has(preset.id)).toBe(false)
      ids.add(preset.id)

      for (const field of synthSchema) {
        const val = preset.params[field.key]
        expect(val).toBeDefined()
        if (field.control === 'select') {
          expect(field.options.map((o) => o.value)).toContain(val)
          expect(synthConfigCode('synth', field.key, val)).toBeDefined()
        } else {
          expect(typeof val).toBe('number')
          expect(val as number).toBeGreaterThanOrEqual(field.min)
          expect(val as number).toBeLessThanOrEqual(field.max)
        }
      }
    }

    // Key roles requested in issue #596:
    const names = SYNTH_FACTORY_PRESETS.map((p) => p.name.toLowerCase()).join(' | ')
    expect(names).toMatch(/synth bass/)
    expect(names).toMatch(/sub octave/)
    expect(names).toMatch(/pedal bass/)
    expect(names).toMatch(/lead/)
    expect(names).toMatch(/brass/)
    expect(names).toMatch(/fifths/)
    expect(names).toMatch(/filter-sweep/)
    expect(names).toMatch(/auto-wah/)
  })

  it('resets omitted params to schema defaults when applying a preset so earlier edits never linger', () => {
    const blockId = useGraphStore.getState().addBlock('synth', 0, 0)
    // User turns noise_level way up, then loads Synth Bass where noise_level is 0:
    useGraphStore.getState().setBlockParams(blockId, { noise_level: 0.9, osc3_detune: 5 })
    const synthBass = SYNTH_FACTORY_PRESETS.find((p) => p.id === 'factory:synth:synth-bass')!
    useBlockPresetStore.getState().applyPreset(blockId, synthBass)

    const stored = useGraphStore.getState().blocks.find((b) => b.id === blockId)!.params
    expect(stored.noise_level).toBe(0)
    expect(stored.osc3_detune).toBe(0)
    expect(stored.octave).toBe('-1')
    expect(stored.pitchMode).toBe('quantize')
  })

  it('persists, updates, renames, and deletes user presets for any block kind independently of rig presets', async () => {
    const delayId = useGraphStore.getState().addBlock('delay', 0, 1)
    const customDelay = {
      ...defaultBlockParams('delay'),
      model: 'tape',
      time: 0.42,
      feedback: 0.55,
    }
    useGraphStore.getState().setBlockParams(delayId, customDelay)

    const created = await useBlockPresetStore
      .getState()
      .createPreset(delayId, 'delay', 'Slapback Tape', customDelay)
    expect(created.factory).toBe(false)
    expect(created.kind).toBe('delay')

    // Persisted in IndexedDB / kv store:
    const fromDisk = await listUserBlockPresets()
    expect(fromDisk).toHaveLength(1)
    expect(fromDisk[0]?.name).toBe('Slapback Tape')
    expect(fromDisk[0]?.params.model).toBe('tape')

    // Does not leak into other block kinds:
    const userPresetsFor = (kind: BlockKind) =>
      getBlockPresetsForKind(kind, useBlockPresetStore.getState().userPresets).filter(
        (p) => !p.factory,
      )
    expect(userPresetsFor('chorus')).toHaveLength(0)
    expect(userPresetsFor('delay')).toHaveLength(1)

    // Update & rename:
    const edited = { ...customDelay, feedback: 0.72 }
    await useBlockPresetStore.getState().updatePreset(created.id, edited)
    await useBlockPresetStore.getState().renamePreset(created.id, 'Ambient Tape')
    const afterUpdate = await listUserBlockPresets()
    expect(afterUpdate[0]?.name).toBe('Ambient Tape')
    expect(afterUpdate[0]?.params.feedback).toBe(0.72)
    expect(
      blockParamsEqual('delay', afterUpdate[0]!.params, resolveBlockPresetParams('delay', edited)),
    ).toBe(true)

    // Delete:
    await useBlockPresetStore.getState().deletePreset(created.id)
    expect(await listUserBlockPresets()).toHaveLength(0)
    expect(useBlockPresetStore.getState().activeByBlockId[delayId]).toBeUndefined()
  })
})
