// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, act, within, configure } from '@testing-library/react'
import { PresetManager } from './PresetManager'
import { usePresetManager } from '../../../state/presetManager'
import { usePresetBankStore } from '../../../state/presetBankStore'
import { useCurrentPresetStore } from '../../../state/currentPresetStore'
import { savePreset, listPresets } from '../../../presets/presetStore'
import { createEmptyPresetBank } from '../../../presets/presetBankStore'
import { clearStore, STORE_RIGS } from '../../../storage/db'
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
    await clearStore(STORE_RIGS)
    applyPresetMock.mockReset()
    applyPresetMock.mockResolvedValue({ missingAssets: [] })
    usePresetManager.setState({ open: false })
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
    await clearStore(STORE_RIGS)
    usePresetManager.setState({ open: false })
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

  it('marks the loaded preset and disables its Load button', async () => {
    const preset = makePreset('a', 'Lead')
    await savePreset(preset)
    await savePreset(makePreset('b', 'Clean'))
    usePresetBankStore.getState().setSlot(0, 'a')
    usePresetBankStore.getState().setSlot(1, 'b')
    useCurrentPresetStore.getState().setSaved(preset)
    act(() => usePresetManager.setState({ open: true }))
    render(<PresetManager rig={null} context={null} />)
    const loaded = await screen.findByRole('button', { name: 'Lead is loaded' })
    expect(loaded).toBeDisabled()
    expect(loaded).toHaveTextContent('Loaded')
    expect(screen.getByRole('button', { name: 'Load Clean' })).toBeEnabled()
  })

  it('shows a spinner on the preset being loaded, and only on that one', async () => {
    await savePreset(makePreset('a', 'Lead'))
    await savePreset(makePreset('b', 'Clean'))
    let finish: (v: unknown) => void = () => {}
    applyPresetMock.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    act(() => usePresetManager.setState({ open: true }))
    render(<PresetManager rig={fakeRig} context={{} as AudioContext} />)
    // Only the used slots: each search by role over all 512 rows takes seconds on CI.
    fireEvent.click(screen.getByText('All slots'))
    fireEvent.click(await screen.findByRole('button', { name: 'Load Clean' }))
    expect(screen.getByRole('button', { name: 'Load Clean' })).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByRole('button', { name: 'Load Lead' })).not.toHaveAttribute('aria-busy')
    expect(screen.getByRole('button', { name: 'Load Lead' })).toBeDisabled()
    await act(async () => finish({ missingAssets: [] }))
    expect(usePresetManager.getState().open).toBe(false)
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
    const inline = screen.getByPlaceholderText('Preset name')
    fireEvent.change(inline, { target: { value: 'My Save' } })
    fireEvent.keyDown(inline, { key: 'Enter' })
    await waitFor(async () => expect(await listPresets()).toHaveLength(1), { timeout: 5000 })
    const presets = await listPresets()
    expect(presets[0]!.name).toBe('My Save')
    expect(usePresetBankStore.getState().slots[0]).toBe(presets[0]!.id)
  })

  it('Save Current asks for a name, then uses the first free slot', async () => {
    usePresetBankStore.getState().setSlot(0, 'taken')
    act(() => usePresetManager.setState({ open: true }))
    render(<PresetManager rig={fakeRig} context={null} />)
    expect(screen.queryByPlaceholderText('Preset name')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Save Current' }))
    const prompt = await screen.findByRole('dialog', { name: 'Save preset' })
    fireEvent.change(within(prompt).getByLabelText('Preset name'), { target: { value: 'Mine' } })
    fireEvent.click(within(prompt).getByRole('button', { name: 'SAVE' }))
    await waitFor(async () => expect(await listPresets()).toHaveLength(1))
    const [preset] = await listPresets()
    expect(preset!.name).toBe('Mine')
    await waitFor(() => expect(usePresetBankStore.getState().slots[1]).toBe(preset!.id))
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

  it('loading a placed preset makes it the active one and sets the save baseline', async () => {
    await savePreset(makePreset('p1', 'Clean'))
    usePresetBankStore.getState().setSlot(4, 'p1')
    act(() => usePresetManager.setState({ open: true }))
    render(<PresetManager rig={fakeRig} context={{} as AudioContext} />)
    await waitFor(() => expect(screen.getByText('Clean')).toBeInTheDocument(), {
      timeout: 5000,
    })

    fireEvent.click(screen.getByRole('button', { name: 'Load Clean' }))

    await waitFor(() => expect(usePresetBankStore.getState().active).toBe(4), { timeout: 5000 })
    expect(useCurrentPresetStore.getState().saved?.id).toBe('p1')
    expect(applyPresetMock).toHaveBeenCalledTimes(1)
  })

  it('loading an unplaced preset places it in the list and makes it the active one', async () => {
    await savePreset(makePreset('p1', 'Clean'))
    act(() => usePresetManager.setState({ open: true }))
    render(<PresetManager rig={fakeRig} context={{} as AudioContext} />)
    await waitFor(() => expect(screen.getByText('Clean')).toBeInTheDocument(), {
      timeout: 5000,
    })

    fireEvent.click(screen.getByRole('button', { name: 'Load Clean' }))

    await waitFor(() => expect(usePresetBankStore.getState().slots[0]).toBe('p1'), {
      timeout: 5000,
    })
    expect(usePresetBankStore.getState().active).toBe(0)
    expect(useCurrentPresetStore.getState().saved?.id).toBe('p1')
  })

  it('says that an exported preset does not include the audio of its loop (#717)', async () => {
    const preset = makePreset('p1', 'Clean')
    preset.blocks[0] = { ...preset.blocks[0]!, kind: 'looper', loop: { id: 'x', name: 'Riff' } }
    await savePreset(preset)
    act(() => usePresetManager.setState({ open: true }))
    render(<PresetManager rig={null} context={null} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Export Clean' }))
    expect(screen.getByText(/exported without the audio of its loop, “Riff”/)).toBeInTheDocument()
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

  describe('with preset scenes', () => {
    beforeEach(async () => {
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

  describe('New Preset', () => {
    const newPreset = () => fireEvent.click(screen.getByRole('button', { name: 'New preset' }))

    async function openWithEdits(rig: GraphRig | null = fakeRig) {
      const clean = makePreset('p1', 'Clean')
      await savePreset(clean)
      usePresetBankStore.getState().setSlot(0, 'p1')
      usePresetBankStore.getState().setActive(0)
      useCurrentPresetStore.getState().setSaved(clean)
      useGraphStore.getState().addBlock('compressor', 0, 0)
      act(() => usePresetManager.setState({ open: true }))
      render(<PresetManager rig={rig} context={{} as AudioContext} />)
    }

    it('clears the grid in the first free slot and saves nothing', async () => {
      useSettingsStore.setState({ warnUnsavedPreset: false })
      await openWithEdits()
      newPreset()
      await waitFor(() => expect(usePresetManager.getState().open).toBe(false))
      expect(usePresetBankStore.getState().active).toBe(1)
      expect(usePresetBankStore.getState().slots[1]).toBeNull()
      expect(useGraphStore.getState().blocks).toEqual([])
      expect(useCurrentPresetStore.getState().saved).toBeNull()
      expect(await listPresets()).toHaveLength(1)
    })

    it('asks about unsaved changes first', async () => {
      await openWithEdits()
      newPreset()
      const prompt = await screen.findByRole('dialog', { name: 'Unsaved changes' })
      expect(useGraphStore.getState().blocks).toHaveLength(1)
      fireEvent.click(within(prompt).getByRole('button', { name: 'DISCARD' }))
      await waitFor(() => expect(useGraphStore.getState().blocks).toEqual([]))
    })

    it('takes the next free slot when saving the old rig used the first', async () => {
      await openWithEdits()
      act(() => useCurrentPresetStore.getState().setSaved(null))
      newPreset()
      const prompt = await screen.findByRole('dialog', { name: 'Unsaved changes' })
      fireEvent.click(within(prompt).getByRole('button', { name: 'SAVE' }))
      const naming = await screen.findByRole('dialog', { name: 'Save preset' })
      fireEvent.click(within(naming).getByRole('button', { name: 'SAVE' }))
      await waitFor(() => expect(usePresetBankStore.getState().active).toBe(2))
      expect(usePresetBankStore.getState().slots[1]).not.toBeNull()
    })

    it('keeps the rig and says so when every slot is full', async () => {
      useSettingsStore.setState({ warnUnsavedPreset: false })
      const bank = createEmptyPresetBank()
      usePresetBankStore.getState().hydrate({ ...bank, slots: bank.slots.map((_, i) => `x${i}`) })
      await openWithEdits()
      newPreset()
      expect(await screen.findByText(/Every preset slot is full/)).toBeInTheDocument()
      expect(useGraphStore.getState().blocks).toHaveLength(1)
    })

    it('needs power', async () => {
      await openWithEdits(null)
      expect(screen.getByRole('button', { name: 'New preset' })).toBeDisabled()
    })
  })

  describe('loading over unsaved changes', () => {
    /** An unsaved rig on the grid, and "Clean" placed in bank slot 1. */
    async function renderWithUnsavedRig() {
      await savePreset(makePreset('p1', 'Clean'))
      usePresetBankStore.getState().setSlot(0, 'p1')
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
      const prompt = await screen.findByRole('dialog', { name: 'Unsaved changes' })
      expect(prompt).toHaveTextContent('Switching presets will lose them.')
      expect(applyPresetMock).not.toHaveBeenCalled()

      fireEvent.click(within(prompt).getByRole('button', { name: 'DISCARD' }))
      await waitFor(() => expect(applyPresetMock).toHaveBeenCalledTimes(1))
      // Without "Don't ask again" the warning stays on.
      expect(useSettingsStore.getState().warnUnsavedPreset).toBe(true)
    })

    it('Cancel keeps the current rig', async () => {
      await renderWithUnsavedRig()
      const prompt = await screen.findByRole('dialog', { name: 'Unsaved changes' })
      fireEvent.click(within(prompt).getByRole('button', { name: 'CANCEL' }))
      expect(applyPresetMock).not.toHaveBeenCalled()
    })

    it('"Don\'t ask again" with DISCARD turns the warning off', async () => {
      await renderWithUnsavedRig()
      const prompt = await screen.findByRole('dialog', { name: 'Unsaved changes' })
      fireEvent.click(within(prompt).getByRole('switch', { name: "Don't ask again" }))
      fireEvent.click(within(prompt).getByRole('button', { name: 'DISCARD' }))
      await waitFor(() => expect(applyPresetMock).toHaveBeenCalledTimes(1))
      expect(useSettingsStore.getState().warnUnsavedPreset).toBe(false)
    })

    it('SAVE & SWITCH saves the edited preset before loading the target', async () => {
      const heavy = makePreset('p2', 'Heavy')
      await savePreset(heavy)
      useCurrentPresetStore.getState().setSaved(heavy)
      await renderWithUnsavedRig()
      const prompt = await screen.findByRole('dialog', { name: 'Unsaved changes' })
      expect(prompt).toHaveTextContent('"Heavy" has changes that haven\'t been saved.')

      fireEvent.click(within(prompt).getByRole('button', { name: 'SAVE & SWITCH' }))
      await waitFor(() => expect(applyPresetMock).toHaveBeenCalledTimes(1))
    })

    it('loads straight away when the warning is off', async () => {
      useSettingsStore.setState({ warnUnsavedPreset: false })
      await renderWithUnsavedRig()
      await waitFor(() => expect(applyPresetMock).toHaveBeenCalledTimes(1))
      expect(screen.queryByRole('dialog', { name: 'Unsaved changes' })).toBeNull()
    })
  })
})
