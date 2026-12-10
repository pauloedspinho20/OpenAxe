// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GraphRig } from '../../../engine/GraphRig'
import { useGraphStore } from '../../../state/graphStore'
import { useSceneStore } from '../../../state/sceneStore'
import { usePresetBankStore } from '../../../state/presetBankStore'
import { useCurrentPresetStore } from '../../../state/currentPresetStore'
import { usePresetManager } from '../../../state/presetManager'
import { useSceneManager } from '../../../state/sceneManager'
import { useSettingsStore } from '../../../state/settingsStore'
import { createEmptyBank } from '../../../scenes/sceneBankStore'
import { createEmptyPresetBank } from '../../../presets/presetBankStore'
import type { Preset } from '../../../presets/types'
import { SceneBar } from './SceneBar'

const { goToSlotMock, prevSceneMock, nextSceneMock, listPresetsMock } = vi.hoisted(() => ({
  goToSlotMock: vi.fn(async () => ({ ok: true })),
  prevSceneMock: vi.fn(async () => ({ ok: true })),
  nextSceneMock: vi.fn(async () => ({ ok: true })),
  listPresetsMock: vi.fn(async (): Promise<Array<{ id: string; name: string }>> => []),
}))
vi.mock('../../../scenes/sceneNavigator', () => ({
  SceneNavigator: { goToSlot: goToSlotMock, prevScene: prevSceneMock, nextScene: nextSceneMock },
}))
vi.mock('../../../presets/presetStore', () => ({
  listPresets: listPresetsMock,
  getPreset: vi.fn(async () => null),
  savePreset: vi.fn(async () => undefined),
}))

function bankWithOnePreset() {
  const bank = createEmptyBank()
  bank.scenes[0]!.name = 'Default'
  bank.scenes[0]!.slots[4] = 0
  return bank
}

function presetBankWith(presetId: string | null) {
  const presetBank = createEmptyPresetBank()
  presetBank.slots[0] = presetId
  return presetBank
}

function hydrateStores(sceneBank = bankWithOnePreset(), presetBank = presetBankWith('preset-x')) {
  useSceneStore.getState().hydrate(sceneBank)
  usePresetBankStore.getState().hydrate(presetBank)
}

function emptyPreset(overrides: Partial<Preset> = {}): Preset {
  return {
    id: 'preset-x',
    name: 'My Lead Tone',
    tags: [],
    favorite: false,
    createdAt: 0,
    updatedAt: 0,
    blocks: [],
    edges: [],
    masterLevel: 1,
    masterMuted: false,
    ...overrides,
  }
}

describe('SceneBar', () => {
  const originalMatchMedia = window.matchMedia

  beforeEach(() => {
    goToSlotMock.mockClear()
    prevSceneMock.mockClear()
    nextSceneMock.mockClear()
    listPresetsMock.mockReset()
    listPresetsMock.mockResolvedValue([{ id: 'preset-x', name: 'My Lead Tone' }])
    useSceneStore.getState().reset()
    usePresetBankStore.getState().reset()
    usePresetManager.getState().closeManager()
    useCurrentPresetStore.getState().setSaved(null)
    useGraphStore.setState({ blocks: [], edges: [], masterLevel: 1, masterMuted: false })
    useSettingsStore.setState({ warnUnsavedPreset: true })
  })

  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    })
  })

  it('renders nothing until the scene store hydrates', () => {
    const { container } = render(<SceneBar rig={null} context={null} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('renders 8 slot buttons and highlights the active one', async () => {
    hydrateStores()
    useSceneStore.getState().setActive(0, 4)
    render(<SceneBar rig={null} context={null} />)

    const buttons = screen.getAllByRole('button', { name: /Pick a different preset for slot/ })
    expect(buttons).toHaveLength(8)
    await waitFor(() => expect(screen.getByText('My Lead Tone')).toBeInTheDocument())

    expect(screen.getByTitle('My Lead Tone')).toHaveAttribute('aria-pressed', 'true')
  })

  it('clicking a slot calls SceneNavigator.goToSlot with that index', () => {
    hydrateStores()
    render(<SceneBar rig={null} context={null} />)

    const slot1 = screen.getAllByTitle('Empty')[0]!
    slot1.click()
    expect(goToSlotMock).toHaveBeenCalledWith(0, { source: 'ui' })
  })

  it('the readout opens the scene manager', () => {
    useSceneManager.getState().closeManager()
    hydrateStores()
    render(<SceneBar rig={null} context={null} />)

    const readout = screen.getByRole('button', { name: /Default — open scene list/ })
    readout.click()
    expect(useSceneManager.getState().open).toBe(true)
  })

  it('the always-visible Save button is disabled when not powered on', () => {
    hydrateStores()
    render(<SceneBar rig={null} context={null} />)

    expect(screen.getByRole('button', { name: 'SAVE' })).toBeDisabled()
  })

  it('the Presets button opens the preset manager in normal (non-pick) mode', () => {
    usePresetManager.getState().closeManager()
    hydrateStores()
    render(<SceneBar rig={null} context={null} />)

    screen.getByRole('button', { name: 'PRESETS' }).click()
    expect(usePresetManager.getState().open).toBe(true)
    expect(usePresetManager.getState().pickTarget).toBeNull()
  })

  it('the Save button stays disabled when the live rig matches the saved preset', () => {
    const fakeRig = { getBlock: () => null } as unknown as GraphRig
    hydrateStores()
    useCurrentPresetStore.getState().setSaved(emptyPreset())

    render(<SceneBar rig={fakeRig} context={null} />)
    expect(screen.getByRole('button', { name: 'SAVE' })).toBeDisabled()
  })

  it('the Save button enables once the live rig differs from the saved preset', () => {
    const fakeRig = { getBlock: () => null } as unknown as GraphRig
    hydrateStores()
    useCurrentPresetStore.getState().setSaved(emptyPreset())
    useGraphStore.getState().addBlock('compressor', 0, 0)

    render(<SceneBar rig={fakeRig} context={null} />)
    expect(screen.getByRole('button', { name: 'SAVE' })).not.toBeDisabled()
  })

  it('a scene slot pointing at a bank slot whose preset is missing renders a placeholder, not blank', async () => {
    const bank = createEmptyBank()
    bank.scenes[0]!.slots[0] = 0
    listPresetsMock.mockResolvedValue([])
    hydrateStores(bank, presetBankWith('deleted-preset'))
    render(<SceneBar rig={null} context={null} />)

    await waitFor(() => expect(screen.getByTitle('…')).toBeInTheDocument())
  })

  it('renders a compact 1-row bar on mobile and opens slot actions sheet on active slot tap', async () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn((query: string) => ({
        matches: query.includes('max-width: 920px'),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: () => true,
      })),
    })

    hydrateStores()
    useSceneStore.getState().setActive(0, 4)
    render(<SceneBar rig={null} context={null} />)

    await waitFor(() => expect(screen.getByTitle('My Lead Tone')).toHaveTextContent('5'))

    fireEvent.click(screen.getByRole('button', { name: /Slot 1/ }))
    expect(goToSlotMock).toHaveBeenCalledWith(0, { source: 'ui' })

    fireEvent.click(screen.getByRole('button', { name: /Slot 5.*tap for slot actions/ }))
    const sheet = screen.getByRole('dialog', { name: 'Slot 5 — My Lead Tone' })
    expect(sheet).toBeInTheDocument()
    expect(sheet).toContainElement(screen.getByRole('button', { name: 'Pick preset…' }))
    expect(sheet).toContainElement(screen.getByRole('button', { name: 'Rename' }))
    expect(sheet).toContainElement(screen.getByRole('button', { name: 'Clear slot' }))
  })

  describe('switching away from unsaved changes', () => {
    const fakeRig = { getBlock: () => null } as unknown as GraphRig

    /** Slot 5 holds "My Lead Tone", which has been edited since it was saved. */
    async function renderDirty() {
      hydrateStores()
      useSceneStore.getState().setActive(0, 4)
      useCurrentPresetStore.getState().setSaved(emptyPreset())
      useGraphStore.getState().addBlock('compressor', 0, 0)
      render(<SceneBar rig={fakeRig} context={null} />)
      await waitFor(() => expect(screen.getByText('My Lead Tone')).toBeInTheDocument())
      // Slot 1 is empty and not the active slot.
      fireEvent.click(screen.getAllByTitle('Empty')[0]!)
    }

    it('asks first while the warning is on', async () => {
      await renderDirty()
      expect(screen.getByRole('dialog', { name: 'Unsaved changes' })).toBeInTheDocument()
      expect(goToSlotMock).not.toHaveBeenCalled()
    })

    it('switches without asking when the warning is off', async () => {
      useSettingsStore.setState({ warnUnsavedPreset: false })
      await renderDirty()
      expect(screen.queryByRole('dialog', { name: 'Unsaved changes' })).toBeNull()
      expect(goToSlotMock).toHaveBeenCalledWith(0, { source: 'ui' })
    })

    it('"Don\'t ask again" with DISCARD turns the warning off and switches', async () => {
      await renderDirty()
      fireEvent.click(screen.getByRole('switch', { name: "Don't ask again" }))
      fireEvent.click(screen.getByRole('button', { name: 'DISCARD' }))
      expect(useSettingsStore.getState().warnUnsavedPreset).toBe(false)
      expect(goToSlotMock).toHaveBeenCalledWith(0, { source: 'ui' })
    })

    it('"Don\'t ask again" with CANCEL leaves the warning on', async () => {
      await renderDirty()
      fireEvent.click(screen.getByRole('switch', { name: "Don't ask again" }))
      fireEvent.click(screen.getByRole('button', { name: 'CANCEL' }))
      expect(useSettingsStore.getState().warnUnsavedPreset).toBe(true)
      expect(goToSlotMock).not.toHaveBeenCalled()
    })
  })
})
