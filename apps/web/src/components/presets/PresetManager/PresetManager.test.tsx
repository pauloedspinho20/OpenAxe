// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, act, within, configure } from '@testing-library/react'
import { PresetManager } from './PresetManager'
import { setPresetScenesForTests } from '../../../config/presetScenes'
import { usePresetManager } from '../../../state/presetManager'
import { useSceneStore } from '../../../state/sceneStore'
import { usePresetBankStore } from '../../../state/presetBankStore'
import { useCurrentPresetStore } from '../../../state/currentPresetStore'
import { savePreset, listPresets } from '../../../presets/presetStore'
import { createEmptyPresetBank } from '../../../presets/presetBankStore'
import { createEmptyBank } from '../../../scenes/sceneBankStore'
import { clearStore, STORE_PRESETS } from '../../../storage/db'
import type { GraphRig } from '../../../engine/GraphRig'
import type { Preset } from '../../../presets/types'
import { useGraphStore } from '../../../state/graphStore'
import { useSettingsStore } from '../../../state/settingsStore'

// Drawing the 512-slot list takes seconds on a busy CI machine; the default wait is 1 s.
configure({ asyncUtilTimeout: 5000 })

const { applyPresetMock } = vi.hoisted(() => ({ applyPresetMock: vi.fn() }))
vi.mock('../../../presets/apply', () => ({ applyPreset: applyPresetMock }))

function makePreset(id: string, name: string, favorite = false): Preset {
  return {
    id,
    name,
    tags: favorite ? ['fav'] : [],
    favorite,
    createdAt: 1000,
    updatedAt: 1000,
    blocks: [{ id: 'b', kind: 'reverb', row: 0, col: 0, params: {} }],
    edges: [],
    masterLevel: 1,
    masterMuted: false,
  }
}

const fakeRig = { getBlock: () => null } as unknown as GraphRig

describe('PresetManager', () => {
  const originalMatchMedia = window.matchMedia

  beforeEach(async () => {
    await clearStore(STORE_PRESETS)
    applyPresetMock.mockReset()
    applyPresetMock.mockResolvedValue({ missingAssets: [] })
    usePresetManager.setState({ open: false, pickTarget: null })
    useSceneStore.setState({ scenes: [], activeScene: 0, activeSlot: 0 })
    usePresetBankStore.getState().reset()
    usePresetBankStore.getState().hydrate(createEmptyPresetBank())
    useCurrentPresetStore.getState().setSaved(null)
    useGraphStore.setState({ blocks: [], edges: [], masterLevel: 1, masterMuted: false })
    useSettingsStore.setState({ warnUnsavedPreset: true })
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn().mockReturnValue('blob:x'),
      revokeObjectURL: vi.fn(),
    })
  })

  afterEach(async () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    })
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    await clearStore(STORE_PRESETS)
    usePresetManager.setState({ open: false, pickTarget: null })
    usePresetBankStore.getState().reset()
  })

  it('renders nothing when closed', () => {
    render(<PresetManager rig={null} context={null} />)
    expect(screen.queryByText('PRESETS')).toBeNull()
  })

  it('prompts to power on and disables Save when no rig is present', async () => {
    act(() => usePresetManager.setState({ open: true }))
    render(<PresetManager rig={null} context={null} />)
    expect(screen.getByText('Power on to save the current grid as a preset.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save Current' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Import' })).toBeInTheDocument()
  })

  it('renders the 512-slot bank grid with empty slots', async () => {
    act(() => usePresetManager.setState({ open: true }))
    render(<PresetManager rig={null} context={null} />)
    expect(screen.getAllByText('Empty').length).toBe(512)
    expect(screen.getByText('001')).toBeInTheDocument()
    expect(screen.getByText('512')).toBeInTheDocument()
  })

  it('lists unplaced presets under an Unplaced section', async () => {
    await savePreset(makePreset('p1', 'Clean'))
    await savePreset(makePreset('p2', 'Dirty', true))
    act(() => usePresetManager.setState({ open: true }))
    render(<PresetManager rig={null} context={null} />)
    await waitFor(() => expect(screen.getByText('Clean')).toBeInTheDocument(), {
      timeout: 5000,
    })
    expect(screen.getByText('Dirty')).toBeInTheDocument()
    expect(screen.getByText('Unplaced')).toBeInTheDocument()
  })

  it('shows a placed preset in its bank slot row', async () => {
    await savePreset(makePreset('p1', 'Clean'))
    usePresetBankStore.getState().setSlot(3, 'p1')
    act(() => usePresetManager.setState({ open: true }))
    render(<PresetManager rig={null} context={null} />)
    await waitFor(() => expect(screen.getByText('Clean')).toBeInTheDocument(), {
      timeout: 5000,
    })
    // Slot 004 (index 3) shows the preset; slot 001 stays Empty.
    expect(screen.getByText('004')).toBeInTheDocument()
  })

  it('saving the current rig into an empty slot prompts for a name, then places the preset', async () => {
    act(() => usePresetManager.setState({ open: true }))
    render(<PresetManager rig={fakeRig} context={null} />)
    fireEvent.click(screen.getByRole('button', { name: 'Save current rig into slot 1' }))
    // The inline preset-name input appears in the row (the top "Preset name"
    // input is the first one in the DOM).
    const inline = screen.getAllByPlaceholderText('Preset name')[1]!
    fireEvent.change(inline, { target: { value: 'My Save' } })
    fireEvent.keyDown(inline, { key: 'Enter' })
    await waitFor(async () => expect(await listPresets()).toHaveLength(1), { timeout: 5000 })
    const presets = await listPresets()
    expect(presets[0]!.name).toBe('My Save')
    expect(usePresetBankStore.getState().slots[0]).toBe(presets[0]!.id)
  })

  // Renders the full 512-slot bank grid; on a loaded CI runner the first
  // paint can exceed vitest's 5s default (run 33901076663), so allow headroom.
  it(
    'saving into an occupied slot asks for confirmation before overwriting',
    { timeout: 20_000 },
    async () => {
      await savePreset(makePreset('p1', 'Clean'))
      usePresetBankStore.getState().setSlot(2, 'p1')
      act(() => usePresetManager.setState({ open: true }))
      render(<PresetManager rig={fakeRig} context={null} />)
      await waitFor(() => expect(screen.getByText('Clean')).toBeInTheDocument(), {
        timeout: 5000,
      })
      fireEvent.click(screen.getByRole('button', { name: 'Save current rig into slot 3' }))
      expect(screen.getByText(/already holds "Clean"/)).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Overwrite' }))
      await waitFor(() => expect(screen.queryByText(/already holds "Clean"/)).toBeNull(), {
        timeout: 5000,
      })
    },
  )

  it('deletes an unplaced preset only after confirmation', async () => {
    await savePreset(makePreset('p1', 'Clean'))
    act(() => usePresetManager.setState({ open: true }))
    render(<PresetManager rig={null} context={null} />)
    await waitFor(() => expect(screen.getByText('Clean')).toBeInTheDocument(), {
      timeout: 5000,
    })
    fireEvent.click(screen.getByRole('button', { name: 'Delete Clean' }))
    // The confirm dialog appears; the preset is not deleted until confirmed.
    expect(screen.getByText(/Delete "Clean"/)).toBeInTheDocument()
    expect(await listPresets()).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(screen.queryByText('Clean')).toBeNull(), { timeout: 5000 })
    expect(await listPresets()).toHaveLength(0)
  })

  it('toggles a preset favorite', async () => {
    await savePreset(makePreset('p1', 'Clean'))
    act(() => usePresetManager.setState({ open: true }))
    render(<PresetManager rig={null} context={null} />)
    await waitFor(() => expect(screen.getByText('Clean')).toBeInTheDocument())
    expect(screen.getByRole('button', { name: 'Favorite Clean' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Favorite Clean' }))
    await waitFor(
      () => expect(screen.getByRole('button', { name: 'Unfavorite Clean' })).toBeInTheDocument(),
      { timeout: 5000 },
    )
  })

  it('shows an error when loading without power', async () => {
    await savePreset(makePreset('p1', 'Clean'))
    act(() => usePresetManager.setState({ open: true }))
    render(<PresetManager rig={null} context={null} />)
    await waitFor(() => expect(screen.getByText('Clean')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Load Clean' }))
    expect(await screen.findByText('Power on before loading a preset.')).toBeInTheDocument()
  })

  it('loading a placed preset assigns it to the current scene slot and sets the save baseline', async () => {
    await savePreset(makePreset('p1', 'Clean'))
    usePresetBankStore.getState().setSlot(4, 'p1')
    useSceneStore.getState().hydrate(createEmptyBank())
    useSceneStore.getState().setActive(2, 3)
    act(() => usePresetManager.setState({ open: true }))
    render(<PresetManager rig={fakeRig} context={{} as AudioContext} />)
    await waitFor(() => expect(screen.getByText('Clean')).toBeInTheDocument(), {
      timeout: 5000,
    })

    fireEvent.click(screen.getByRole('button', { name: 'Load Clean' }))

    await waitFor(() => expect(useSceneStore.getState().scenes[2]?.slots[3]).toBe(4), {
      timeout: 5000,
    })
    expect(useCurrentPresetStore.getState().saved?.id).toBe('p1')
    expect(applyPresetMock).toHaveBeenCalledTimes(1)
  })

  it('loading an unplaced preset places it into the bank and assigns it to the current scene slot', async () => {
    await savePreset(makePreset('p1', 'Clean'))
    useSceneStore.getState().hydrate(createEmptyBank())
    useSceneStore.getState().setActive(1, 2)
    act(() => usePresetManager.setState({ open: true }))
    render(<PresetManager rig={fakeRig} context={{} as AudioContext} />)
    await waitFor(() => expect(screen.getByText('Clean')).toBeInTheDocument(), {
      timeout: 5000,
    })

    fireEvent.click(screen.getByRole('button', { name: 'Load Clean' }))

    await waitFor(() => expect(usePresetBankStore.getState().slots[0]).toBe('p1'), {
      timeout: 5000,
    })
    expect(useSceneStore.getState().scenes[1]?.slots[2]).toBe(0)
    expect(useCurrentPresetStore.getState().saved?.id).toBe('p1')
  })

  it('exports a preset without throwing', async () => {
    await savePreset(makePreset('p1', 'Clean'))
    act(() => usePresetManager.setState({ open: true }))
    render(<PresetManager rig={null} context={null} />)
    await waitFor(() => expect(screen.getByText('Clean')).toBeInTheDocument())
    expect(() =>
      fireEvent.click(screen.getByRole('button', { name: 'Export Clean' })),
    ).not.toThrow()
  })

  it('assigns an unplaced preset to a scene slot via the first free bank slot', async () => {
    const assignSpy = vi.spyOn(useSceneStore.getState(), 'assignSlot')
    await savePreset(makePreset('p1', 'Clean'))
    act(() => usePresetManager.setState({ open: true, pickTarget: { scene: 2, slot: 3 } }))
    render(<PresetManager rig={null} context={null} />)
    await waitFor(() => expect(screen.getByText('Clean')).toBeInTheDocument(), {
      timeout: 5000,
    })
    expect(screen.getByText('ASSIGN TO SCENE 3 · SLOT 4')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Assign Clean' }))
    expect(usePresetBankStore.getState().slots[0]).toBe('p1')
    expect(assignSpy).toHaveBeenCalledWith(2, 3, 0)
  })

  it('assigns a placed preset by pointing the scene slot at its bank slot', async () => {
    const assignSpy = vi.spyOn(useSceneStore.getState(), 'assignSlot')
    await savePreset(makePreset('p1', 'Clean'))
    usePresetBankStore.getState().setSlot(7, 'p1')
    act(() => usePresetManager.setState({ open: true, pickTarget: { scene: 1, slot: 0 } }))
    render(<PresetManager rig={null} context={null} />)
    await waitFor(() => expect(screen.getByText('Clean')).toBeInTheDocument(), {
      timeout: 5000,
    })
    fireEvent.click(screen.getByRole('button', { name: 'Assign Clean' }))
    expect(assignSpy).toHaveBeenCalledWith(1, 0, 7)
  })

  describe('with preset scenes', () => {
    beforeEach(async () => {
      setPresetScenesForTests(true)
      await savePreset(makePreset('p1', 'Clean', true))
      await savePreset(makePreset('p2', 'Lead'))
      usePresetBankStore.getState().setSlot(0, 'p1')
      usePresetBankStore.getState().setSlot(3, 'p2')
      usePresetBankStore.getState().setActive(0)
      act(() => usePresetManager.setState({ open: true }))
      render(<PresetManager rig={null} context={null} />)
      // Few rows, and proof that the search works on a wide screen.
      fireEvent.click(screen.getByRole('button', { name: 'All slots' }))
      await waitFor(() => expect(screen.getByText('Clean')).toBeInTheDocument())
    })
    afterEach(() => setPresetScenesForTests(false))

    it('swaps two presets and keeps the loaded one active', () => {
      fireEvent.click(screen.getByRole('button', { name: 'Move Clean' }))
      fireEvent.click(screen.getByRole('button', { name: 'Swap with Lead' }))
      const { slots, active } = usePresetBankStore.getState()
      expect([slots[0], slots[3], active]).toEqual(['p2', 'p1', 3])
      expect(screen.getByRole('button', { name: 'Move Clean' })).toBeInTheDocument()
    })

    it('moves nothing when cancelled', () => {
      fireEvent.click(screen.getByRole('button', { name: 'Move Clean' }))
      fireEvent.click(screen.getByRole('button', { name: 'Cancel moving' }))
      expect(usePresetBankStore.getState().slots[0]).toBe('p1')
      expect(screen.getByRole('button', { name: 'Move Clean' })).toBeInTheDocument()
    })

    it('edits tags and finds presets by them', async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Edit tags of Lead' }))
      const input = screen.getByLabelText('Tags for Lead')
      fireEvent.change(input, { target: { value: ' solo, loud,, solo ' } })
      fireEvent.keyDown(input, { key: 'Enter' })
      await waitFor(() => expect(screen.getByText(/solo, loud/)).toBeInTheDocument())
      expect((await listPresets()).find((p) => p.id === 'p2')?.tags).toEqual(['solo', 'loud'])
      fireEvent.change(screen.getByLabelText('Filter presets'), { target: { value: 'loud' } })
      expect(screen.queryByText('Clean')).toBeNull()
      expect(screen.getByText('Lead')).toBeInTheDocument()
    })
  })

  it('uses mobile filter bar and BottomSheet overflow actions on narrow screens', async () => {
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

    await savePreset(makePreset('p1', 'Clean Crunch'))
    usePresetBankStore.getState().setSlot(0, 'p1')
    act(() => usePresetManager.setState({ open: true }))
    render(<PresetManager rig={null} context={null} />)

    await waitFor(() => expect(screen.getByText('Clean Crunch')).toBeInTheDocument(), {
      timeout: 5000,
    })

    expect(screen.queryByRole('button', { name: 'Rename Clean Crunch' })).not.toBeInTheDocument()
    const actionsBtn = screen.getByRole('button', { name: 'Actions for Clean Crunch' })
    fireEvent.click(actionsBtn)

    const sheet = screen.getByRole('dialog', { name: 'Clean Crunch' })
    expect(sheet).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Rename' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Export JSON' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument()

    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog', { name: 'Clean Crunch' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'All slots' }))
    expect(screen.queryAllByText('Empty')).toHaveLength(0)

    const filterInput = screen.getByPlaceholderText('Filter presets')
    fireEvent.change(filterInput, { target: { value: 'crunch' } })
    expect(screen.getByText('Clean Crunch')).toBeInTheDocument()
    fireEvent.change(filterInput, { target: { value: 'nonexistent' } })
    expect(screen.queryByText('Clean Crunch')).not.toBeInTheDocument()
  })

  describe('loading over unsaved changes', () => {
    /** An unsaved rig on the grid, and "Clean" placed in bank slot 1. */
    async function renderWithUnsavedRig() {
      await savePreset(makePreset('p1', 'Clean'))
      usePresetBankStore.getState().setSlot(0, 'p1')
      useSceneStore.getState().hydrate(createEmptyBank())
      useGraphStore.getState().addBlock('compressor', 0, 0)
      act(() => usePresetManager.setState({ open: true }))
      render(<PresetManager rig={fakeRig} context={{} as AudioContext} />)
      await waitFor(() => expect(screen.getByText('Clean')).toBeInTheDocument(), {
        timeout: 5000,
      })
      fireEvent.click(screen.getByRole('button', { name: 'Load Clean' }))
    }

    it('asks first, and loads nothing until the user discards', async () => {
      await renderWithUnsavedRig()
      const prompt = await screen.findByRole('dialog', { name: 'UNSAVED CHANGES' })
      expect(prompt).toHaveTextContent('Loading "Clean" will lose them.')
      expect(applyPresetMock).not.toHaveBeenCalled()

      fireEvent.click(within(prompt).getByRole('button', { name: 'Discard & Load' }))
      await waitFor(() => expect(applyPresetMock).toHaveBeenCalledTimes(1))
      // Without "Don't ask again" the warning stays on.
      expect(useSettingsStore.getState().warnUnsavedPreset).toBe(true)
    })

    it('Cancel keeps the current rig', async () => {
      await renderWithUnsavedRig()
      const prompt = await screen.findByRole('dialog', { name: 'UNSAVED CHANGES' })
      fireEvent.click(within(prompt).getByRole('button', { name: 'Cancel' }))
      expect(applyPresetMock).not.toHaveBeenCalled()
    })

    it('"Don\'t ask again" with Discard & Load turns the warning off', async () => {
      await renderWithUnsavedRig()
      const prompt = await screen.findByRole('dialog', { name: 'UNSAVED CHANGES' })
      fireEvent.click(within(prompt).getByRole('switch', { name: "Don't ask again" }))
      fireEvent.click(within(prompt).getByRole('button', { name: 'Discard & Load' }))
      await waitFor(() => expect(applyPresetMock).toHaveBeenCalledTimes(1))
      expect(useSettingsStore.getState().warnUnsavedPreset).toBe(false)
    })

    it('loads straight away when the warning is off', async () => {
      useSettingsStore.setState({ warnUnsavedPreset: false })
      await renderWithUnsavedRig()
      await waitFor(() => expect(applyPresetMock).toHaveBeenCalledTimes(1))
      expect(screen.queryByRole('dialog', { name: 'UNSAVED CHANGES' })).toBeNull()
    })
  })
})
