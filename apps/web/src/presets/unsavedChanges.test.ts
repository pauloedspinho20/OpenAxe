// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import type { GraphRig } from '../engine/GraphRig'
import { useGraphStore } from '../state/graphStore'
import { useCurrentPresetStore } from '../state/currentPresetStore'
import { useSceneStore } from '../state/sceneStore'
import { useSettingsStore } from '../state/settingsStore'
import type { Preset } from './types'
import {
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
})
