// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { PowerGate } from './PowerGate'
import { useTone3000Auth } from '@/tone3000/authStore'
import { useIOStore } from '@/state/ioStore'
import { useGraphStore } from '@/state/graphStore'
import { clearStartMuted, isStartMuted } from '@/state/startMuted'
import { getOpenAxe, getShellKind, shellOwnsAudioDevice } from '@/native/openaxe'
import { useUpdateCheck } from '@/hooks/useUpdateCheck'
import { useSettingsStore } from '@/state/settingsStore'

vi.mock('@/native/openaxe', () => ({
  getOpenAxe: vi.fn(() => null),
  getShellKind: vi.fn(() => 'web'),
  shellOwnsAudioDevice: vi.fn(() => false),
}))

// The cymatics backdrop needs WebGPU/WebGL2, which jsdom has neither of.
vi.mock('@/visuals/hero/CymaticsBackdrop', () => ({ CymaticsBackdrop: () => null }))

vi.mock('@/hooks/useUpdateCheck', () => ({
  useUpdateCheck: vi.fn(() => ({
    latest: null,
    checking: false,
    dismiss: vi.fn(),
    refresh: vi.fn(),
  })),
}))

const baseProps = {
  status: 'off' as const,
  error: null,
  latencyHint: 'interactive' as const,
  onLatencyChange: () => {},
  outputSelectionSupported: true,
  onPowerOn: vi.fn(),
}

describe('PowerGate', () => {
  beforeEach(() => {
    // Reset the shell mocks too, not just getOpenAxe: a test that switches to
    // the plugin shell would otherwise leak into every test after it, and in
    // plugin mode the gate renders nothing at all — so the failures land
    // somewhere unrelated and look like a different bug.
    vi.mocked(getOpenAxe).mockReturnValue(null)
    vi.mocked(getShellKind).mockReturnValue('web')
    vi.mocked(shellOwnsAudioDevice).mockReturnValue(false)
    useTone3000Auth.setState({ status: 'anonymous', user: null, error: null, pendingFlow: false })
    useIOStore.setState({
      inputDeviceId: '',
      outputDeviceId: '',
      inputDevices: [],
      outputDevices: [],
      micFeedbackAckedPairs: [],
    })
    useSettingsStore.setState({ powerOnMuted: false })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('renders nothing once the engine is ready', () => {
    render(<PowerGate {...baseProps} status="ready" />)
    expect(screen.queryByLabelText('Power on')).toBeNull()
  })

  it('powers on normally', () => {
    const onPowerOn = vi.fn()
    render(<PowerGate {...baseProps} onPowerOn={onPowerOn} />)
    fireEvent.click(screen.getByRole('button', { name: 'POWER ON' }))
    expect(onPowerOn).toHaveBeenCalledWith()
  })

  it('starts muted, flagging the master mute first', () => {
    const onPowerOn = vi.fn()
    useGraphStore.getState().setMasterMuted(false)
    render(<PowerGate {...baseProps} onPowerOn={onPowerOn} />)
    fireEvent.click(screen.getByRole('button', { name: 'Start muted' }))
    expect(useGraphStore.getState().masterMuted).toBe(true)
    // Armed so the boot preset restore can't overwrite the mute.
    expect(isStartMuted()).toBe(true)
    expect(onPowerOn).toHaveBeenCalledTimes(1)
    clearStartMuted()
  })

  describe('Enter', () => {
    beforeEach(() => useGraphStore.getState().setMasterMuted(false))
    afterEach(() => {
      clearStartMuted()
      useGraphStore.getState().setMasterMuted(false)
    })
    const muted = () => useGraphStore.getState().masterMuted

    it('powers on, and with Shift starts muted', () => {
      const onPowerOn = vi.fn()
      render(<PowerGate {...baseProps} onPowerOn={onPowerOn} />)
      fireEvent.keyDown(document.body, { key: 'Enter' })
      expect(onPowerOn).toHaveBeenCalledTimes(1)
      expect(muted()).toBe(false)
      fireEvent.keyDown(document.body, { key: 'Enter', shiftKey: true })
      expect(onPowerOn).toHaveBeenCalledTimes(2)
      expect(muted()).toBe(true)
      expect(isStartMuted()).toBe(true)
    })

    it('follows the "Power on muted" setting', () => {
      useSettingsStore.setState({ powerOnMuted: true })
      render(<PowerGate {...baseProps} />)
      fireEvent.keyDown(document.body, { key: 'Enter' })
      expect(muted()).toBe(true)
    })

    it('leaves Enter to a focused control, and Shift+Enter on POWER ON starts muted', () => {
      const onPowerOn = vi.fn()
      render(<PowerGate {...baseProps} onPowerOn={onPowerOn} />)
      fireEvent.keyDown(screen.getByRole('button', { name: 'Connect TONE3000' }), { key: 'Enter' })
      fireEvent.keyDown(screen.getByRole('combobox', { name: 'Input device' }), { key: 'Enter' })
      expect(onPowerOn).not.toHaveBeenCalled()
      fireEvent.keyDown(screen.getByRole('button', { name: 'POWER ON' }), {
        key: 'Enter',
        shiftKey: true,
      })
      expect(onPowerOn).toHaveBeenCalledTimes(1)
      expect(muted()).toBe(true)
    })

    it('does nothing while starting, once ready, or when held down', () => {
      const onPowerOn = vi.fn()
      const { rerender } = render(<PowerGate {...baseProps} onPowerOn={onPowerOn} />)
      fireEvent.keyDown(document.body, { key: 'Enter', repeat: true })
      rerender(<PowerGate {...baseProps} status="starting" onPowerOn={onPowerOn} />)
      fireEvent.keyDown(document.body, { key: 'Enter' })
      rerender(<PowerGate {...baseProps} status="ready" onPowerOn={onPowerOn} />)
      fireEvent.keyDown(document.body, { key: 'Enter' })
      expect(onPowerOn).not.toHaveBeenCalled()
    })
  })

  describe('built-in mic + speakers (issue #422)', () => {
    const builtIn = () =>
      useIOStore.setState({
        inputDevices: [{ deviceId: 'mic', label: 'MacBook Pro Microphone', groupId: 'g' }],
        outputDevices: [{ deviceId: 'spk', label: 'MacBook Pro Speakers', groupId: 'g' }],
      })

    it('warns, and POWER ON unmutes the pair for the session', () => {
      builtIn()
      const onPowerOn = vi.fn()
      render(<PowerGate {...baseProps} onPowerOn={onPowerOn} />)
      expect(screen.getByText(/built-in mic will pick up the speakers/)).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Unmute anyway' })).toBeNull()

      fireEvent.click(screen.getByRole('button', { name: 'POWER ON' }))
      expect(onPowerOn).toHaveBeenCalledWith()
      expect(useIOStore.getState().micFeedbackAckedPairs).toHaveLength(1)
    })

    it('Start muted hands the mute to the output rail', () => {
      builtIn()
      useGraphStore.getState().setMasterMuted(false)
      render(<PowerGate {...baseProps} />)
      fireEvent.click(screen.getByRole('button', { name: 'Start muted' }))
      // One mute, lifted by the output MUTE button - no hidden mic hold left.
      expect(useGraphStore.getState().masterMuted).toBe(true)
      expect(useIOStore.getState().micFeedbackAckedPairs).toHaveLength(1)
      clearStartMuted()
      useGraphStore.getState().setMasterMuted(false)
    })

    it('stays quiet and acknowledges nothing for other devices', () => {
      render(<PowerGate {...baseProps} />)
      expect(screen.queryByText(/built-in mic will pick up/)).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'POWER ON' }))
      expect(useIOStore.getState().micFeedbackAckedPairs).toEqual([])
    })
  })

  it('shows the error text when in the error state', () => {
    render(<PowerGate {...baseProps} status="error" error="Boom" />)
    expect(screen.getByText('Boom')).toBeInTheDocument()
  })

  it('disables the power buttons while starting', () => {
    const onPowerOn = vi.fn()
    render(<PowerGate {...baseProps} status="starting" onPowerOn={onPowerOn} />)
    const power = screen.getByRole('button', { name: 'POWER ON' })
    expect(power).toHaveAttribute('aria-busy', 'true')
    fireEvent.click(power)
    expect(onPowerOn).not.toHaveBeenCalled()
  })

  it('reports a latency change', () => {
    const onLatencyChange = vi.fn()
    render(<PowerGate {...baseProps} onLatencyChange={onLatencyChange} />)
    fireEvent.click(screen.getByRole('combobox', { name: 'Latency mode' }))
    fireEvent.click(screen.getByRole('option', { name: 'Balanced' }))
    expect(onLatencyChange).toHaveBeenCalledWith('balanced')
  })

  it('connects to Tone3000 when not connected', () => {
    const connect = vi.spyOn(useTone3000Auth.getState(), 'connect')
    render(<PowerGate {...baseProps} />)
    fireEvent.click(screen.getByRole('button', { name: 'Connect TONE3000' }))
    expect(connect).toHaveBeenCalled()
  })

  it('hides the Tone3000 connect button when already connected', () => {
    useTone3000Auth.setState({ status: 'connected', user: { username: 'bob' } as never })
    render(<PowerGate {...baseProps} />)
    expect(screen.queryByRole('button', { name: 'Connect TONE3000' })).not.toBeInTheDocument()
  })

  it('shows an auth error hint', () => {
    useTone3000Auth.setState({ status: 'error', error: 'denied' })
    render(<PowerGate {...baseProps} />)
    expect(screen.getByText(/Couldn't connect to Tone3000 \(denied\)/)).toBeInTheDocument()
  })

  it('updates the input device selection', () => {
    const setInputDevice = vi.spyOn(useIOStore.getState(), 'setInputDevice')
    useIOStore.setState({
      inputDevices: [{ deviceId: 'd1', label: 'Mic', groupId: 'grp' }],
      outputDevices: [],
    })
    render(<PowerGate {...baseProps} />)
    fireEvent.click(screen.getByRole('combobox', { name: 'Input device' }))
    fireEvent.click(screen.getByRole('option', { name: 'Mic' }))
    expect(setInputDevice).toHaveBeenCalledWith('d1')
  })

  it('hides the output selector when output selection is unsupported', () => {
    render(<PowerGate {...baseProps} outputSelectionSupported={false} />)
    expect(screen.queryByLabelText('Output device')).toBeNull()
  })

  it('always shows the output selector in the native (desktop) shell', () => {
    vi.mocked(getOpenAxe).mockReturnValue({} as never)
    vi.mocked(getShellKind).mockReturnValue('desktop')
    vi.mocked(shellOwnsAudioDevice).mockReturnValue(true)
    useIOStore.setState({
      inputDevices: [{ deviceId: 'i', label: 'In', groupId: 'grp' }],
      outputDevices: [{ deviceId: 'o', label: 'Out', groupId: 'grp' }],
    })
    render(<PowerGate {...baseProps} outputSelectionSupported={false} />)
    expect(screen.getByLabelText('Output device')).toBeInTheDocument()
  })

  it('renders nothing at all in the plugin shell', () => {
    // A plugin has no power switch to offer: the DAW owns the transport and App
    // powers the engine on automatically, so the gate would only flash up and
    // dismiss itself. Previously it rendered device pickers here; now it
    // renders nothing.
    vi.mocked(getOpenAxe).mockReturnValue({} as never)
    vi.mocked(getShellKind).mockReturnValue('plugin')
    vi.mocked(shellOwnsAudioDevice).mockReturnValue(false)
    useIOStore.setState({
      inputDevices: [{ deviceId: 'i', label: 'In', groupId: 'grp' }],
      outputDevices: [{ deviceId: 'o', label: 'Out', groupId: 'grp' }],
    })
    const { container } = render(<PowerGate {...baseProps} outputSelectionSupported={false} />)
    expect(container).toBeEmptyDOMElement()
    expect(screen.queryByLabelText('Input device')).toBeNull()
    expect(screen.queryByLabelText('Output device')).toBeNull()
    expect(screen.queryByRole('button', { name: /power/i })).toBeNull()
  })

  it('still surfaces a failure in the plugin shell, with a retry rather than a power switch', () => {
    // Rendering nothing on error would leave a blank editor with no
    // explanation, so the gate stays for that one case — but retry is the only
    // action that means anything when the host owns the transport.
    vi.mocked(getOpenAxe).mockReturnValue({} as never)
    vi.mocked(getShellKind).mockReturnValue('plugin')
    vi.mocked(shellOwnsAudioDevice).mockReturnValue(false)
    render(<PowerGate {...baseProps} status="error" error="engine failed to start" />)
    expect(screen.getByText('engine failed to start')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /power on/i })).toBeNull()
  })

  it('shows the download link via the hero wordmark', () => {
    render(<PowerGate {...baseProps} />)
    expect(screen.getByRole('link', { name: 'Download' })).toBeInTheDocument()
  })

  it('shows update banner when a newer version exists', () => {
    vi.mocked(useUpdateCheck).mockReturnValue({
      latest: {
        tag: 'v0.3.0',
        htmlUrl: 'https://github.com/pauloedspinho20/OpenAxe/releases/tag/v0.3.0',
        publishedAt: null,
      },
      checking: false,
      dismiss: vi.fn(),
      refresh: vi.fn(),
    } as never)
    render(<PowerGate {...baseProps} />)
    const banner = screen.getByRole('status')
    expect(within(banner).getByText('New version v0.3.0 available')).toBeInTheDocument()
    expect(within(banner).getByRole('link', { name: 'Download' })).toBeInTheDocument()
  })

  it('dismisses the update banner', () => {
    const dismiss = vi.fn()
    vi.mocked(useUpdateCheck).mockReturnValue({
      latest: { tag: 'v0.3.0', htmlUrl: '', publishedAt: null },
      checking: false,
      dismiss,
      refresh: vi.fn(),
    } as never)
    render(<PowerGate {...baseProps} />)
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss update notification' }))
    expect(dismiss).toHaveBeenCalled()
  })

  describe('with Power on muted set (Settings → General)', () => {
    beforeEach(() => useSettingsStore.setState({ powerOnMuted: true }))

    it('POWER ON starts muted', () => {
      const onPowerOn = vi.fn()
      useGraphStore.getState().setMasterMuted(false)
      render(<PowerGate {...baseProps} onPowerOn={onPowerOn} />)
      fireEvent.click(screen.getByRole('button', { name: 'POWER ON' }))
      expect(useGraphStore.getState().masterMuted).toBe(true)
      expect(isStartMuted()).toBe(true)
      expect(onPowerOn).toHaveBeenCalledTimes(1)
      clearStartMuted()
    })

    it('offers Start live in place of Start muted', () => {
      const onPowerOn = vi.fn()
      useGraphStore.getState().setMasterMuted(false)
      render(<PowerGate {...baseProps} onPowerOn={onPowerOn} />)
      expect(screen.queryByRole('button', { name: 'Start muted' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Start live' }))
      expect(useGraphStore.getState().masterMuted).toBe(false)
      expect(isStartMuted()).toBe(false)
      expect(onPowerOn).toHaveBeenCalledTimes(1)
    })
  })

  it('puts the turnable logo knob in the hero', () => {
    render(<PowerGate {...baseProps} />)
    const knob = screen.getByRole('slider', { name: 'Plate frequency' })
    const before = Number(knob.getAttribute('aria-valuenow'))
    fireEvent.keyDown(knob, { key: 'Home' })
    expect(Number(knob.getAttribute('aria-valuenow'))).toBe(0)
    expect(before).not.toBe(0)
  })

  it('keeps the static logo in the plugin, which has no backdrop', () => {
    vi.mocked(getShellKind).mockReturnValue('plugin')
    render(<PowerGate {...baseProps} status="error" error="boom" />)
    expect(screen.queryByRole('slider', { name: 'Plate frequency' })).toBeNull()
  })
})
