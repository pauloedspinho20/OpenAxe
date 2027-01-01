// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react'
import { SettingsDialog } from './SettingsDialog'
import { getShellKind, shellOwnsAudioDevice } from '../../../native/openaxe'
import { useIOStore } from '../../../state/ioStore'
import { useTone3000Browser } from '../../../tone3000/browserStore'
import { useTone3000Auth } from '../../../tone3000/authStore'
import { useSettingsStore } from '../../../state/settingsStore'
import { downloadFactoryPack } from '../../../factory/factoryDownload'
import { refreshBanks, setFactorySetupDone } from '../../../factory/factorySetup'
import { clearAssetCache, getAssetCacheStats } from '../../../settings/dataBundle'
import { checkForUpdatesNow } from '../../../hooks/useUpdateCheck'
import { useTourStore } from '../../../onboarding/tourStore'
import { reloadThemeForTest } from '../../../hooks/useTheme'

vi.mock('../../../native/openaxe', () => ({
  getOpenAxe: vi.fn(() => null),
  getShellKind: vi.fn(() => 'web'),
  shellOwnsAudioDevice: vi.fn(() => false),
}))
vi.mock('../../../hooks/useUpdateCheck', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../hooks/useUpdateCheck')>()),
  checkForUpdatesNow: vi.fn(),
}))
vi.mock('../../../factory/factoryDownload', () => ({
  downloadFactoryPack: vi.fn(),
}))
vi.mock('../../../factory/factorySetup', () => ({
  refreshBanks: vi.fn().mockResolvedValue(undefined),
  setFactorySetupDone: vi.fn(),
}))
vi.mock('../../../settings/dataBundle', () => ({
  getAssetCacheStats: vi.fn().mockResolvedValue({ count: 3, bytes: 1024 }),
  clearAssetCache: vi.fn(),
  deleteAllData: vi.fn(),
  buildDataBundle: vi.fn(),
  downloadDataBundle: vi.fn(),
  importDataBundle: vi.fn(),
  readDataBundleFromFile: vi.fn(),
}))

function renderDialog(over: Record<string, unknown> = {}) {
  const onClose = vi.fn()
  const onPowerOff = vi.fn().mockResolvedValue(undefined)
  const onPowerOn = vi.fn().mockResolvedValue(undefined)
  const props = {
    open: true,
    onClose,
    rig: null,
    context: null,
    status: 'ready' as const,
    outputSelectionSupported: false,
    onPowerOff,
    onPowerOn,
    ...over,
  }
  const utils = render(<SettingsDialog {...props} />)
  return { ...utils, onClose, onPowerOff, onPowerOn }
}

describe('components/SettingsDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // Explicit, not just clearAllMocks: these are vi.fn(() => ) from the
    // module factory, so a return value set by one test survives into the
    // next one and quietly changes which branch renders.
    vi.mocked(getShellKind).mockReturnValue('web')
    vi.mocked(shellOwnsAudioDevice).mockReturnValue(false)
    useSettingsStore.setState({ settingsTab: 'audio' })
  })
  afterEach(() => vi.restoreAllMocks())

  describe('tabs', () => {
    it('shows one tab at a time, Audio first', () => {
      renderDialog()
      expect(screen.getByRole('tab', { name: 'Audio' })).toHaveAttribute('aria-selected', 'true')
      expect(screen.getByRole('tabpanel', { name: 'Audio' })).toBeVisible()
      // Hidden tabs are out of the accessibility tree.
      expect(screen.queryByRole('tabpanel', { name: 'Sound' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Clear Cache' })).toBeNull()
    })

    it('switches tab on click and remembers it for next time', () => {
      renderDialog()
      fireEvent.click(screen.getByRole('tab', { name: 'Storage' }))
      expect(screen.getByRole('tab', { name: 'Storage' })).toHaveAttribute('aria-selected', 'true')
      expect(screen.getByRole('button', { name: 'Clear Cache' })).toBeInTheDocument()
      expect(screen.queryByLabelText('Input device')).not.toBeVisible()
      expect(useSettingsStore.getState().settingsTab).toBe('storage')
    })

    it('has a Camera tab, except in a plugin', () => {
      useSettingsStore.setState({ settingsTab: 'camera' })
      const { unmount } = renderDialog()
      expect(screen.getByRole('tabpanel', { name: 'Camera' })).toBeVisible()
      expect(screen.getByRole('button', { name: 'Start Camera' })).toBeInTheDocument()
      unmount()

      vi.mocked(getShellKind).mockReturnValue('plugin')
      renderDialog()
      expect(screen.queryByRole('tab', { name: 'Camera' })).toBeNull()
      expect(screen.getByRole('tabpanel', { name: 'Audio' })).toBeVisible()
    })

    it('moves between tabs with the arrow keys', () => {
      renderDialog()
      const audio = screen.getByRole('tab', { name: 'Audio' })
      audio.focus()
      fireEvent.keyDown(audio, { key: 'ArrowRight' })
      expect(useSettingsStore.getState().settingsTab).toBe('sound')
      expect(screen.getByRole('tabpanel', { name: 'Sound' })).toBeVisible()
    })

    it('keeps a half-finished confirmation when the user looks at another tab', () => {
      useSettingsStore.setState({ settingsTab: 'storage' })
      renderDialog()
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
      fireEvent.click(screen.getByRole('tab', { name: 'Audio' }))
      fireEvent.click(screen.getByRole('tab', { name: 'Storage' }))
      expect(screen.getByRole('button', { name: 'Yes, Delete Everything' })).toBeInTheDocument()
    })
  })

  it('renders the panel when open', () => {
    const { container } = renderDialog()
    expect(container.textContent).toContain('Settings')
    expect(container.textContent).toContain('Neural Amp Modeler Quality')
  })

  it('turns Match on for new blocks from the Sound tab', () => {
    useSettingsStore.setState({ settingsTab: 'sound', matchNewBlocks: false })
    renderDialog()
    fireEvent.click(screen.getByRole('switch', { name: 'Match new blocks' }))
    expect(useSettingsStore.getState().matchNewBlocks).toBe(true)
    expect(screen.getByText(/you add starts with Match on/)).toBeInTheDocument()
    useSettingsStore.setState({ matchNewBlocks: false })
  })

  it('turns oversampling on from the Sound tab', () => {
    useSettingsStore.setState({ settingsTab: 'sound', oversampleCaptures: false })
    renderDialog()
    fireEvent.click(screen.getByRole('switch', { name: '2x oversampling' }))
    expect(useSettingsStore.getState().oversampleCaptures).toBe(true)
    expect(screen.queryByText(/Saved with your project/)).not.toBeInTheDocument()
    useSettingsStore.setState({ oversampleCaptures: false })
  })

  it('renders nothing when closed', () => {
    const { container } = renderDialog({ open: false })
    expect(container.textContent).not.toContain('Settings')
  })

  it('closes on Escape', () => {
    const { onClose } = renderDialog()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })

  it('restarts the audio engine through the power callbacks', async () => {
    // The buffer/latency section (and with it "Restart Audio Engine") only
    // exists where this shell owns the audio device — a plugin has neither.
    vi.mocked(shellOwnsAudioDevice).mockReturnValue(true)
    const { onPowerOff, onPowerOn } = renderDialog()
    const btn = screen.getByRole('button', { name: 'Restart Audio Engine' })
    await act(async () => {
      fireEvent.click(btn)
    })
    expect(onPowerOff).toHaveBeenCalled()
    expect(onPowerOn).toHaveBeenCalled()
  })

  describe('audio device sections', () => {
    it('offers an input device picker and channel pickers on the web', () => {
      const { container } = renderDialog()
      expect(container.textContent).toContain('Audio Input')
      expect(screen.getByLabelText('Input device')).toBeInTheDocument()
      expect(screen.getByLabelText('Input channel')).toBeInTheDocument()
      expect(screen.getByLabelText('Output channel')).toBeInTheDocument()

      fireEvent.click(screen.getByRole('combobox', { name: 'Output channel' }))
      fireEvent.click(screen.getByRole('option', { name: 'Ch 1 (Mono)' }))
      expect(useIOStore.getState().outputChannel).toBe('l')
    })

    it('offers input and output pickers and multi-channel options on the desktop', () => {
      vi.mocked(shellOwnsAudioDevice).mockReturnValue(true)
      useIOStore.setState({
        inputDevices: [{ deviceId: '1', label: 'FM3', groupId: 'CoreAudio', inputChannels: 4 }],
        outputDevices: [{ deviceId: '1', label: 'FM3', groupId: 'CoreAudio', outputChannels: 4 }],
        inputDeviceId: '1',
        outputDeviceId: '1',
        inputChannel: 'l',
        outputChannel: 'stereo',
      })
      renderDialog()
      expect(screen.getByLabelText('Input device')).toBeInTheDocument()
      expect(screen.getByLabelText('Output device')).toBeInTheDocument()
      expect(screen.getByLabelText('Input channel')).toBeInTheDocument()
      expect(screen.getByLabelText('Output channel')).toBeInTheDocument()

      fireEvent.click(screen.getByRole('combobox', { name: 'Output channel' }))
      expect(screen.getByRole('option', { name: 'Stereo (Ch 3+4)' })).toBeInTheDocument()
      expect(screen.getByRole('option', { name: 'Ch 3 (Mono)' })).toBeInTheDocument()
      fireEvent.click(screen.getByRole('option', { name: 'Stereo (Ch 3+4)' }))
      expect(useIOStore.getState().outputChannel).toBe('pair3-4')

      // Reset shared store state for subsequent tests
      useIOStore.setState({
        inputDevices: [],
        outputDevices: [],
        inputDeviceId: '',
        outputDeviceId: '',
        inputChannel: 'l',
        outputChannel: 'stereo',
      })
    })

    it('offers no device pickers in a plugin, but keeps the channel choice', () => {
      // The DAW routes a track in and takes the result back, so an input
      // device picker selects nothing and the output section would otherwise
      // claim device selection "isn't supported in this browser" inside a
      // DAW. Which channel of that track the rig hears is a real choice,
      // though - a guitar is one cable on a stereo bus.
      vi.mocked(getShellKind).mockReturnValue('plugin')
      const { container } = renderDialog()

      expect(screen.queryByLabelText('Input device')).not.toBeInTheDocument()
      expect(screen.queryByLabelText('Output device')).not.toBeInTheDocument()
      expect(container.textContent).not.toContain('Audio Output')
      expect(container.textContent).not.toContain("isn't supported in this browser")

      expect(screen.getByLabelText('Input channel')).toBeInTheDocument()

      // The rest of Settings is untouched.
      expect(container.textContent).toContain('Neural Amp Modeler Quality')
    })

    it('sends a channel change to the plugin through the store', () => {
      vi.mocked(getShellKind).mockReturnValue('plugin')
      renderDialog()
      fireEvent.click(screen.getByRole('combobox', { name: 'Input channel' }))
      fireEvent.click(screen.getByRole('option', { name: 'Ch 2' }))
      // useNativeAudioEngine watches this and pushes it over the bridge; the
      // store is the single place both the plugin and the web read it from.
      expect(useIOStore.getState().inputChannel).toBe('r')
    })
  })

  it('opens the catalog of every type above itself, and stays open under it', () => {
    useSettingsStore.setState({ settingsTab: 'tone3000' })
    const { container } = renderDialog()
    fireEvent.click(screen.getByRole('button', { name: 'Browse All Models' }))
    expect(useTone3000Browser.getState()).toMatchObject({ open: true, previewGear: 'all' })
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(container.textContent).toContain('Factory Pack')
    act(() => useTone3000Browser.getState().closeBrowser())
  })

  describe('the factory pack', () => {
    const connect = () => useTone3000Auth.setState({ status: 'connected' })

    beforeEach(() => {
      useSettingsStore.setState({ settingsTab: 'tone3000' })
    })

    afterEach(() => {
      useTone3000Auth.setState({ status: 'anonymous' })
    })

    it('offers the pack, since the first-run dialog is shown once and never again', () => {
      connect()
      const { container } = renderDialog()
      expect(container.textContent).toContain('Factory Pack')
      expect(screen.getByRole('button', { name: 'Download Factory Pack' })).toBeEnabled()
    })

    it('is disabled without a Tone3000 connection, and says why', () => {
      const { container } = renderDialog()
      expect(screen.getByRole('button', { name: 'Download Factory Pack' })).toBeDisabled()
      expect(container.textContent).toContain('Connect your Tone3000 account above to download')
    })

    it('says where the presets go and asks before downloading', async () => {
      connect()
      renderDialog()
      fireEvent.click(screen.getByRole('button', { name: 'Download Factory Pack' }))

      expect(screen.getByText(/first empty places of your preset list/i)).toBeInTheDocument()
      expect(downloadFactoryPack).not.toHaveBeenCalled()
    })

    it('downloads on confirm, then re-reads the banks so the presets appear', async () => {
      connect()
      vi.mocked(downloadFactoryPack).mockResolvedValue({
        downloaded: 4,
        skipped: 2,
        failed: [],
        placedPresets: 6,
      })
      const { container } = renderDialog()

      fireEvent.click(screen.getByRole('button', { name: 'Download Factory Pack' }))
      const buttons = screen.getAllByRole('button', { name: 'Download Factory Pack' })
      await act(async () => {
        fireEvent.click(buttons[buttons.length - 1]!)
      })

      expect(downloadFactoryPack).toHaveBeenCalled()
      expect(container.textContent).toContain('4 downloaded, 2 already cached, 6 preset(s) placed')
      // Without these the pack lands on disk but the UI keeps showing the old
      // banks until a reload.
      expect(setFactorySetupDone).toHaveBeenCalled()
      expect(refreshBanks).toHaveBeenCalled()
    })

    it('reports per-model failures instead of claiming success', async () => {
      connect()
      vi.mocked(downloadFactoryPack).mockResolvedValue({
        downloaded: 1,
        skipped: 0,
        failed: [{ name: 'Twin', error: 'network' }],
        placedPresets: 1,
      })
      const { container } = renderDialog()

      fireEvent.click(screen.getByRole('button', { name: 'Download Factory Pack' }))
      const buttons = screen.getAllByRole('button', { name: 'Download Factory Pack' })
      await act(async () => {
        fireEvent.click(buttons[buttons.length - 1]!)
      })

      expect(container.textContent).toContain('1 failed')
      expect(container.textContent).toContain('Twin: network')
    })

    it('explains an auth failure rather than showing the raw error', async () => {
      connect()
      vi.mocked(downloadFactoryPack).mockRejectedValue(new Error('Not authenticated'))
      const { container } = renderDialog()

      fireEvent.click(screen.getByRole('button', { name: 'Download Factory Pack' }))
      const buttons = screen.getAllByRole('button', { name: 'Download Factory Pack' })
      await act(async () => {
        fireEvent.click(buttons[buttons.length - 1]!)
      })

      expect(container.textContent).toContain('needs a Tone3000 account connection')
    })

    it('keeps showing a download in progress after the dialog is closed and reopened', async () => {
      // The download keeps running when Settings closes. Reopening must show
      // its progress and keep the button disabled, not offer a second one.
      connect()
      let finish: (v: Awaited<ReturnType<typeof downloadFactoryPack>>) => void = () => {}
      vi.mocked(downloadFactoryPack).mockImplementation((onProgress) => {
        onProgress?.({ done: 2, total: 9, name: 'Deluxe' } as Parameters<
          NonNullable<typeof onProgress>
        >[0])
        return new Promise((resolve) => (finish = resolve))
      })
      const { rerender, onClose, onPowerOff, onPowerOn } = renderDialog()
      const props = {
        onClose,
        onPowerOff,
        onPowerOn,
        rig: null,
        context: null,
        status: 'ready' as const,
        outputSelectionSupported: false,
      }

      fireEvent.click(screen.getByRole('button', { name: 'Download Factory Pack' }))
      const buttons = screen.getAllByRole('button', { name: 'Download Factory Pack' })
      await act(async () => {
        fireEvent.click(buttons[buttons.length - 1]!)
      })

      rerender(<SettingsDialog {...props} open={false} />)
      rerender(<SettingsDialog {...props} open />)
      expect(screen.getByText('Downloading Deluxe, 2 of 9 files done')).toBeInTheDocument()
      const running = screen.getByRole('button', { name: 'Download Factory Pack' })
      expect(running).toHaveAttribute('aria-busy', 'true')
      fireEvent.click(running)
      expect(downloadFactoryPack).toHaveBeenCalledTimes(1)

      await act(async () => {
        finish({ downloaded: 9, skipped: 0, failed: [], placedPresets: 3 })
      })
      expect(screen.getByRole('button', { name: 'Download Factory Pack' })).toBeEnabled()
    })
  })

  describe('result messages', () => {
    it('reports an engine restart in the buffer section, not under User Data', async () => {
      vi.mocked(shellOwnsAudioDevice).mockReturnValue(true)
      renderDialog()
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Restart Audio Engine' }))
      })
      const message = screen.getByText('Audio engine restarted.')
      expect(message.closest('section')?.textContent).toContain('Buffer Size / Latency')
    })

    it('reports a cache clear in the cache section and recounts the files', async () => {
      useSettingsStore.setState({ settingsTab: 'storage' })
      vi.mocked(getAssetCacheStats)
        .mockResolvedValueOnce({ count: 3, bytes: 1024 })
        .mockResolvedValueOnce({ count: 0, bytes: 0 })
      renderDialog()
      const clear = await screen.findByRole('button', { name: 'Clear Cache' })
      // The button stays disabled until the cache count has loaded; clicking
      // it any earlier does nothing (this raced, and lost, on CI).
      await waitFor(() => expect(clear).toBeEnabled())
      await act(async () => {
        fireEvent.click(clear)
      })
      expect(clearAssetCache).toHaveBeenCalled()
      const message = screen.getByText('Cache cleared.')
      expect(message.closest('section')?.textContent).toContain('0 file(s)')
    })
  })

  describe('the General tab', () => {
    it('turns the unsaved-preset warning off and back on', () => {
      useSettingsStore.setState({ settingsTab: 'general', warnUnsavedPreset: true })
      renderDialog()
      const toggle = screen.getByRole('switch', { name: 'Warn about unsaved changes' })
      expect(toggle).toHaveAttribute('aria-checked', 'true')
      fireEvent.click(toggle)
      expect(useSettingsStore.getState().warnUnsavedPreset).toBe(false)
      expect(screen.getByText(/discards unsaved changes without asking/)).toBeInTheDocument()
      fireEvent.click(toggle)
      expect(useSettingsStore.getState().warnUnsavedPreset).toBe(true)
    })

    function openGeneral() {
      useSettingsStore.setState({ settingsTab: 'general' })
      renderDialog()
    }

    it('switches the finish, the same theme the header uses', () => {
      localStorage.setItem('openaxe:theme', 'dark')
      reloadThemeForTest()
      openGeneral()
      const finish = screen.getByRole('combobox', { name: 'Finish' })
      expect(finish).toHaveTextContent('Carbon (dark)')
      fireEvent.click(finish)
      fireEvent.click(screen.getByRole('option', { name: 'Aluminum (light)' }))
      expect(document.documentElement.dataset.theme).toBe('light')
      expect(localStorage.getItem('openaxe:theme')).toBe('light')
    })

    it('sets Power on muted, which a plugin does not offer', () => {
      useSettingsStore.setState({ powerOnMuted: false })
      openGeneral()
      fireEvent.click(screen.getByRole('switch', { name: 'Power on muted' }))
      expect(useSettingsStore.getState().powerOnMuted).toBe(true)
      expect(screen.getByText(/POWER ON starts with the output muted/)).toBeInTheDocument()
    })

    it('has no Power on muted in a plugin', () => {
      vi.mocked(getShellKind).mockReturnValue('plugin')
      openGeneral()
      expect(screen.queryByRole('switch', { name: 'Power on muted' })).toBeNull()
    })

    it('turns update checks off', () => {
      useSettingsStore.setState({ checkForUpdates: true })
      openGeneral()
      fireEvent.click(screen.getByRole('switch', { name: 'Check for updates' }))
      expect(useSettingsStore.getState().checkForUpdates).toBe(false)
      expect(screen.getByText(/never asks for updates on its own/)).toBeInTheDocument()
    })

    it('Check now reports a newer version with a download link', async () => {
      vi.mocked(checkForUpdatesNow).mockResolvedValue({
        status: 'available',
        release: { tag: 'v99.0.0', htmlUrl: 'x', publishedAt: null },
      })
      openGeneral()
      fireEvent.click(screen.getByRole('button', { name: 'Check now' }))
      expect(await screen.findByText(/Version v99.0.0 is available/)).toBeInTheDocument()
      expect(screen.getByRole('link', { name: 'Download' })).toHaveAttribute('target', '_blank')
    })

    it('Check now reports being up to date, or a failure', async () => {
      vi.mocked(checkForUpdatesNow).mockResolvedValueOnce({ status: 'current' })
      openGeneral()
      fireEvent.click(screen.getByRole('button', { name: 'Check now' }))
      expect(await screen.findByText(/You have the latest version/)).toBeInTheDocument()

      vi.mocked(checkForUpdatesNow).mockResolvedValueOnce({ status: 'failed' })
      fireEvent.click(screen.getByRole('button', { name: 'Check now' }))
      expect(await screen.findByText(/Could not reach the update server/)).toBeInTheDocument()
      expect(screen.queryByText(/You have the latest version/)).toBeNull()
    })

    it('resets the guided tours', () => {
      const reset = vi.spyOn(useTourStore.getState(), 'resetProgress')
      openGeneral()
      fireEvent.click(screen.getByRole('button', { name: 'Reset guided tours' }))
      expect(reset).toHaveBeenCalledTimes(1)
      expect(screen.getByText(/Guided tours reset/)).toBeInTheDocument()
    })
  })

  describe('header', () => {
    it('renders the performance widget in the dialog header next to the help button', () => {
      const { container } = renderDialog()
      const perf = container.querySelector('[data-tour="header-perf"]')
      const helpBtn = screen.getByRole('button', { name: 'Tour this dialog' })
      expect(perf).toBeInTheDocument()
      expect(perf?.parentElement).toBe(helpBtn.parentElement)
      expect(perf).toHaveTextContent('CPU')
      expect(perf).toHaveTextContent('MEM')
      expect(perf).toHaveTextContent('LAT')
    })
  })
})
