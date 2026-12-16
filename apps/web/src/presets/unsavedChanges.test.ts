// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import type { GraphRig } from '../engine/GraphRig'
import { useGraphStore } from '../state/graphStore'
import { useCurrentPresetStore } from '../state/currentPresetStore'
import { useSceneStore } from '../state/sceneStore'
import { useSettingsStore } from '../state/settingsStore'
import type { Preset } from './types'
import { MIXER_INPUT_COUNT } from '../engine/blocks/MixerBlock'
import {
  presetContentEquals,
  currentRigHasUnsavedChanges,
  hasUnsavedChanges,
  shouldWarnBeforeDiscarding,
} from './unsavedChanges'

const fakeRig = { getBlock: () => null } as unknown as GraphRig

function emptyPreset(): Preset {
  return {
    id: 'p',
    name: 'Lead',
    tags: [],
    favorite: false,
    createdAt: 0,
    updatedAt: 0,
    blocks: [],
    edges: [],
    masterLevel: 1,
    masterMuted: false,
  }
}

describe('presets/unsavedChanges', () => {
  beforeEach(() => {
    useGraphStore.setState({ blocks: [], edges: [], masterLevel: 1, masterMuted: false })
    useCurrentPresetStore.getState().setSaved(null)
    useSceneStore.setState({ switching: false })
    useSettingsStore.setState({ warnUnsavedPreset: true })
  })

  it('is never dirty while powered off or mid-switch', () => {
    expect(hasUnsavedChanges(null, null, false, 3)).toBe(false)
    expect(hasUnsavedChanges(fakeRig, null, true, 3)).toBe(false)
  })

  it('an unsaved slot is dirty only once something is on the grid', () => {
    expect(hasUnsavedChanges(fakeRig, null, false, 0)).toBe(false)
    expect(hasUnsavedChanges(fakeRig, null, false, 1)).toBe(true)
  })

  it('compares the live rig with the saved preset', () => {
    useCurrentPresetStore.getState().setSaved(emptyPreset())
    expect(currentRigHasUnsavedChanges(fakeRig)).toBe(false)
    useGraphStore.getState().addBlock('compressor', 0, 0)
    expect(currentRigHasUnsavedChanges(fakeRig)).toBe(true)
  })

  it('only warns while the setting is on', () => {
    useGraphStore.getState().addBlock('compressor', 0, 0)
    expect(shouldWarnBeforeDiscarding(fakeRig)).toBe(true)
    useSettingsStore.setState({ warnUnsavedPreset: false })
    expect(shouldWarnBeforeDiscarding(fakeRig)).toBe(false)
  })

  describe('presetContentEquals', () => {
    const withMixer = (params: Record<string, number>): Preset => ({
      ...emptyPreset(),
      blocks: [{ id: 'm', kind: 'mixer', row: 0, col: 2, params }],
    })

    it('treats a field the preset leaves out as its default', () => {
      // The factory scenes store a Mixer as {}; the live rig reports every input.
      const live: Record<string, number> = {}
      for (let i = 0; i < MIXER_INPUT_COUNT; i++) {
        live[`in${i}_level`] = 1
        live[`in${i}_pan`] = 0
        live[`in${i}_invert`] = 0
        live[`in${i}_mute`] = 0
        live[`in${i}_solo`] = 0
      }
      live.out_level = 1
      expect(presetContentEquals(withMixer({}), withMixer(live))).toBe(true)
      expect(presetContentEquals(withMixer({}), withMixer({ ...live, in0_level: 0.5 }))).toBe(false)
      expect(presetContentEquals(withMixer({}), withMixer({ ...live, in0_invert: 1 }))).toBe(false)
      expect(presetContentEquals(withMixer({}), withMixer({ ...live, in0_mute: 1 }))).toBe(false)
    })

    it('ignores float32 rounding from Web Audio params', () => {
      expect(
        presetContentEquals(
          withMixer({ in0_level: 0.7 }),
          withMixer({ in0_level: Math.fround(0.7) }),
        ),
      ).toBe(true)
      expect(
        presetContentEquals(withMixer({ in0_level: 0.7 }), withMixer({ in0_level: 0.71 })),
      ).toBe(false)
    })

    it('treats a missing bypass as not bypassed', () => {
      const a: Preset = {
        ...emptyPreset(),
        blocks: [{ id: 'c', kind: 'compressor', row: 0, col: 0, params: {} }],
      }
      const b: Preset = { ...a, blocks: [{ ...a.blocks[0]!, bypass: false }] }
      expect(presetContentEquals(a, b)).toBe(true)
      expect(presetContentEquals(a, { ...a, blocks: [{ ...a.blocks[0]!, bypass: true }] })).toBe(
        false,
      )
    })

    it('does not count the master mute as an edit', () => {
      // Start muted / Power on muted press MUTE on every start.
      expect(presetContentEquals(emptyPreset(), { ...emptyPreset(), masterMuted: true })).toBe(true)
      expect(presetContentEquals(emptyPreset(), { ...emptyPreset(), masterLevel: 0.5 })).toBe(false)
    })
  })
})
