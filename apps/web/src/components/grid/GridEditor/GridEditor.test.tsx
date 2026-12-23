// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, fireEvent } from '@testing-library/react'
import { GridEditor } from './GridEditor'
import { useGraphStore } from '../../../state/graphStore'
import { useIOStore } from '../../../state/ioStore'
import { getShellKind } from '../../../native/openaxe'

vi.mock('../../../native/openaxe', () => ({
  getOpenAxe: vi.fn(() => null),
  getShellKind: vi.fn(() => 'web'),
}))

describe('components/GridEditor', () => {
  beforeEach(() => {
    useGraphStore.setState({ blocks: [], edges: [], masterMuted: false })
    useIOStore.setState({ inputChannel: 'l' })
    vi.mocked(getShellKind).mockReturnValue('web')
  })
  afterEach(() => {
    useIOStore.setState({ inputChannel: 'l' })
    vi.restoreAllMocks()
  })

  const baseProps = {
    rig: null,
    tunerAnalyser: null,
    outputSelectionSupported: false,
    context: null,
    engine: {
      status: 'off',
      error: null,
      rig: null,
      context: null,
      analyser: null,
      tunerAnalyser: null,
      micGranted: false,
      noSound: false,
      diPlaying: false,
      diSampleId: null,
      diError: null,
      powerOn: async () => {},
      powerOff: async () => {},
      playDI: async () => {},
      stopDI: () => {},
    } as never,
  }

  it('renders the block palette, the inspector placeholder, and the master output rail', () => {
    const { container } = render(<GridEditor {...baseProps} />)
    expect(container.textContent).toContain('Amp')
    expect(container.textContent).toContain('Cab')
    expect(container.textContent).toContain('Add a block to start')
    expect(screen.getByRole('button', { name: 'MUTE' })).toBeInTheDocument()
  })

  it('shows the letter of the channel a block is on, once there is a choice (#731)', () => {
    useGraphStore.getState().loadGraph([], [], 1, false, { hasChannels: true })
    const id = useGraphStore.getState().addBlock('amp', 0, 0)
    render(<GridEditor {...baseProps} />)
    expect(screen.getByRole('button', { name: /^Amp block - / })).toBeInTheDocument()
    act(() => useGraphStore.getState().selectChannel(id, 2))
    expect(screen.getByRole('button', { name: /^Amp block, channel C - / })).toBeInTheDocument()
    act(() => useGraphStore.getState().selectScene(1))
    expect(screen.getByRole('button', { name: /^Amp block, channel A - / })).toBeInTheDocument()
  })

  it('toggles master mute through the graph store', () => {
    const spy = vi.spyOn(useGraphStore.getState(), 'setMasterMuted')
    render(<GridEditor {...baseProps} />)
    fireEvent.click(screen.getByRole('button', { name: 'MUTE' }))
    expect(spy).toHaveBeenCalledWith(true)
  })

  describe('the IN/OUT rails in a plugin', () => {
    // A plugin has no devices of its own: the DAW routes a track in and takes
    // the result back, so a device picker there chooses nothing.
    it('offers device pickers on the web', () => {
      render(<GridEditor {...baseProps} />)
      const inButton = screen.getByRole('button', { name: 'INPUT' })
      expect(inButton).not.toBeDisabled()

      fireEvent.click(inButton)
      expect(screen.getByText('Default input')).toBeInTheDocument()
    })

    it('offers the channel but not the device in a plugin', () => {
      vi.mocked(getShellKind).mockReturnValue('plugin')
      render(<GridEditor {...baseProps} />)

      const inButton = screen.getByRole('button', { name: 'INPUT' })
      expect(inButton).toHaveAttribute('title', 'Input channel')

      fireEvent.click(inButton)
      // No device to pick — the DAW decides what feeds the plugin — but which
      // channel of that feed reaches the rig is the player's choice.
      expect(screen.queryByText('Default input')).not.toBeInTheDocument()
      const channelSelect = screen.getByRole('combobox', { name: 'Channel' })
      expect(channelSelect).toBeInTheDocument()
      fireEvent.click(channelSelect)
      expect(screen.getByRole('option', { name: 'Ch 1+2' })).toBeInTheDocument()
    })

    it('does not open an output device picker in a plugin either', () => {
      vi.mocked(getShellKind).mockReturnValue('plugin')
      render(<GridEditor {...baseProps} />)

      const outButton = screen.getByRole('button', { name: 'OUTPUT' })
      expect(outButton).toBeDisabled()
      fireEvent.click(outButton)
      expect(screen.queryByText('Default output')).not.toBeInTheDocument()
    })

    it('keeps the rails themselves, since they are still the jacks cables land on', () => {
      vi.mocked(getShellKind).mockReturnValue('plugin')
      render(<GridEditor {...baseProps} />)
      expect(screen.getByRole('button', { name: 'INPUT' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'OUTPUT' })).toBeInTheDocument()
    })
  })

  describe('the IN/OUT rail meters (issue #385)', () => {
    it('always shows the output rail as a stereo L/R pair', () => {
      render(<GridEditor {...baseProps} />)
      expect(screen.getAllByText('Output')).toHaveLength(2) // the knob and the meter
      // One stereo pair on the output rail only (input is mono 'l' here).
      expect(screen.getAllByText('L')).toHaveLength(1)
      expect(screen.getAllByText('R')).toHaveLength(1)
    })

    it('shows the input rail as mono unless a stereo input channel is in use', () => {
      render(<GridEditor {...baseProps} />)
      expect(screen.getByText('Input')).toBeInTheDocument()
      // Only the output pair contributes L/R captions.
      expect(screen.getAllByText('L')).toHaveLength(1)
    })

    it('shows the input rail as a stereo L/R pair for a stereo input channel', () => {
      useIOStore.setState({ inputChannel: 'stereo' })
      render(<GridEditor {...baseProps} />)
      expect(screen.getByText('Input')).toBeInTheDocument()
      expect(screen.getAllByText('Output')).toHaveLength(2) // the knob and the meter
      // Input pair + output pair.
      expect(screen.getAllByText('L')).toHaveLength(2)
      expect(screen.getAllByText('R')).toHaveLength(2)
    })
  })

  describe('mobile transposed layout', () => {
    it('sets data-transposed="true" and transposes cell coordinates on mobile viewports', () => {
      const originalMatchMedia = window.matchMedia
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

      try {
        useGraphStore.setState({
          blocks: [{ id: 'b1', kind: 'compressor', row: 1, col: 3, params: {} }],
          edges: [],
        })
        const { container } = render(<GridEditor {...baseProps} />)
        const grid = container.querySelector('[data-grid-bounds]') as HTMLElement
        expect(grid).toHaveAttribute('data-transposed', 'true')

        const card = screen.getByRole('button', { name: /Comp block/ })
        const cell = card.parentElement as HTMLElement
        expect(cell.style.gridRow).toBe('4')
        expect(cell.style.gridColumn).toBe('2')

        // Mobile rails use the compact medium meter variant rather than 12-segment bars
        expect(container.querySelectorAll('[class*="slimSegment"]')).toHaveLength(0)
        expect(container.querySelectorAll('[class*="segment"]')).toHaveLength(0)
        expect(container.querySelectorAll('[class*="mediumWrap"]')).toHaveLength(1)
        expect(container.querySelectorAll('[class*="stereoMediumBar"]')).toHaveLength(2)
        expect(screen.getByText('Input')).toBeInTheDocument()
        expect(screen.getAllByText('Output')).toHaveLength(2) // the knob and the meter
        expect(screen.getByText('L')).toBeInTheDocument()
        expect(screen.getByText('R')).toBeInTheDocument()
      } finally {
        Object.defineProperty(window, 'matchMedia', {
          configurable: true,
          writable: true,
          value: originalMatchMedia,
        })
      }
    })
  })
})
