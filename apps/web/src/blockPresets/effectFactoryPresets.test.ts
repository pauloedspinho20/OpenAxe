import { describe, expect, it } from 'vitest'
import type { EffectKind } from '../effects/Effect'
import { getParamSchema } from '../effects/paramSchema'
import { tempoSyncedParams } from '../effects/tempoSync'
import { EFFECT_PRESET_SPECS } from './effectFactoryPresets'
import { blockParamsEqual, defaultBlockParams, getFactoryBlockPresets } from './index'

const KINDS = Object.keys(EFFECT_PRESET_SPECS) as EffectKind[]

describe('effect factory block presets', () => {
  it.each(KINDS)('%s: has several, with unique ids and names', (kind) => {
    const presets = getFactoryBlockPresets(kind)
    expect(presets.length).toBeGreaterThanOrEqual(4)
    expect(new Set(presets.map((p) => p.id)).size).toBe(presets.length)
    expect(new Set(presets.map((p) => p.name)).size).toBe(presets.length)
    for (const p of presets) {
      expect(p.kind).toBe(kind)
      expect(p.factory).toBe(true)
      expect(p.description).toBeTruthy()
    }
  })

  // Loading fills in and clamps, which would hide a typo in a key or a value out of range.
  it.each(KINDS)('%s: every written value is a real setting, in range', (kind) => {
    for (const { slug, params } of EFFECT_PRESET_SPECS[kind]) {
      const schema = getParamSchema(kind, params)
      for (const [key, value] of Object.entries(params)) {
        const at = `${slug}.${key}`
        const field = schema.find((f) => f.key === key)
        if (!field) throw new Error(`${at} is not a param of ${kind}`)
        expect(field.visible?.(params) ?? true, `${at} has no effect here`).toBe(
          // A synced time or rate is hidden, but is still the fallback value.
          !(key in (tempoSyncedParams(kind, { ...params, [key]: -1 }, 120) ?? {})),
        )
        if (field.control === 'select') {
          expect(
            field.options.map((o) => o.value),
            at,
          ).toContain(value)
        } else {
          expect(value, at).toBeGreaterThanOrEqual(field.min)
          expect(value, at).toBeLessThanOrEqual(field.max)
        }
      }
    }
  })

  // The picker recognises a loaded preset by its values.
  it.each(KINDS)('%s: no two are the same, or the same as the defaults', (kind) => {
    const all = [defaultBlockParams(kind), ...getFactoryBlockPresets(kind).map((p) => p.params)]
    all.forEach((a, i) => {
      for (const b of all.slice(i + 1)) expect(blockParamsEqual(kind, a, b)).toBe(false)
    })
  })

  it('a tempo-synced preset is unmodified at any tempo, until the division changes', () => {
    const preset = getFactoryBlockPresets('delay').find((p) => p.name === 'Dotted Eighth')!
    const playing = { ...preset.params, ...tempoSyncedParams('delay', preset.params, 97) }
    expect(playing.time).not.toBe(preset.params.time)
    expect(blockParamsEqual('delay', playing, preset.params)).toBe(true)
    expect(blockParamsEqual('delay', { ...playing, tempoSync: '1/4' }, preset.params)).toBe(false)
    expect(blockParamsEqual('delay', { ...playing, tempoSync: 'off' }, preset.params)).toBe(false)
  })
})
