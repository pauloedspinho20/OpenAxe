import { beforeEach, describe, expect, it } from 'vitest'

import { builtinPresets } from './builtinPresets'
import { SCENES } from './registry'
import { presetIsDirty, resolveParams, useVisualsStore } from './visualsStore'

describe.each(SCENES.map((s) => [s.id, s] as const))('built-in presets of %s', (_id, def) => {
  it('goes from calm to intense, with balanced as the scene comes', () => {
    const [calm, balanced, intense] = builtinPresets(def)
    expect(calm!.reaction).toBeLessThan(1)
    expect(intense!.reaction).toBeGreaterThan(1)
    expect(presetIsDirty(balanced!, undefined)).toBe(false)
  })

  it('changes the speed within its range', () => {
    const [calm] = builtinPresets(def)
    const [key, value] = Object.entries(calm!.params)[0]!
    expect(resolveParams(def, { params: calm!.params, modulations: null })[key]).toBe(value)
    expect(value).not.toBe(resolveParams(def, undefined)[key])
  })
})

describe('loading a built-in preset', () => {
  const SCENE = 'neon-kaleidoscope'
  beforeEach(() => useVisualsStore.setState({ scenes: {}, presets: {}, activePreset: {} }))

  it('sets the reaction, and saving keeps it', () => {
    const s = useVisualsStore.getState()
    s.loadPreset(SCENE, 'builtin:intense')
    expect(useVisualsStore.getState().scenes[SCENE]!.reaction).toBe(1.6)
    const id = s.savePreset(SCENE, 'Mine')
    s.loadPreset(SCENE, 'builtin:calm')
    s.loadPreset(SCENE, id)
    expect(useVisualsStore.getState().scenes[SCENE]!.reaction).toBe(1.6)
  })
})
