// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { MidiManager } from './MidiManager'
import { useMidiManager } from '../../../state/midiManager'
import { useMidiStore } from '../../../state/midiStore'
import { useGraphStore } from '../../../state/graphStore'
import * as midiAccess from '../../../midi/midiAccess'

function openManager(state: Partial<ReturnType<typeof useMidiStore.getState>> = {}) {
  act(() => {
    useMidiManager.setState({ open: true })
    useMidiStore.setState({
      supported: true,
      permission: 'granted',
      inputs: [{ id: 'i1', name: 'Device 1' }],
      selectedInputId: 'i1',
      mappings: [],
      lastMessage: null,
      learning: null,
      ...state,
    })
  })
}

describe('MidiManager', () => {
  beforeEach(() => {
    vi.spyOn(midiAccess, 'armLearn').mockImplementation(() => {})
    vi.spyOn(midiAccess, 'requestMidiAccess').mockImplementation(() => Promise.resolve())
  })

  afterEach(() => {
    act(() => {
      useMidiManager.setState({ open: false })
      useMidiStore.setState({ supported: false, permission: 'unknown', inputs: [], mappings: [] })
    })
    vi.restoreAllMocks()
  })

  it('renders nothing when the manager is closed', () => {
    act(() => useMidiManager.setState({ open: false }))
    render(<MidiManager />)
    expect(screen.queryByText('MIDI CONTROL')).toBeNull()
  })

  it('has the Looper actions for a rig with a Looper, and says when hold will not work', () => {
    openManager()
    render(<MidiManager />)
    expect(screen.queryByText('Looper Cycle')).toBeNull()
    const learnCycle = (type: 'cc' | 'pc', hasRelease = false) =>
      act(() =>
        useMidiStore.setState({
          mappings: [
            {
              id: 'l',
              match: { type, channel: 0, number: 1 },
              action: { kind: 'looper', command: 'cycle' },
              hasRelease,
            },
          ],
        }),
      )
    learnCycle('pc')
    for (const label of ['Record', 'Undo / Redo', 'Half Speed', 'Cycle']) {
      expect(screen.getByText(`Looper ${label}`)).toBeInTheDocument()
    }
    expect(screen.getByText(/a Program Change has no release message/)).toBeInTheDocument()
    learnCycle('cc')
    expect(screen.getByText(/has not sent a release message/)).toBeInTheDocument()
    learnCycle('cc', true)
    expect(screen.queryByText(/Hold is not available/)).toBeNull()
  })

  it('prompts to use a supported browser when Web MIDI is unsupported', () => {
    openManager({ supported: false })
    render(<MidiManager />)
    expect(screen.getByText(/doesn't support the Web MIDI API/)).toBeInTheDocument()
  })

  it('shows an enable button when supported but not yet granted', () => {
    openManager({ permission: 'unknown' })
    render(<MidiManager />)
    fireEvent.click(screen.getByRole('button', { name: 'Enable MIDI' }))
    expect(midiAccess.requestMidiAccess).toHaveBeenCalled()
  })

  it('shows enabled device summary, Settings link, and renders mapping rows when connected', () => {
    openManager()
    render(<MidiManager />)
    expect(screen.getByText('1 of 1 hardware device enabled')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'MIDI Device Settings' })).toBeInTheDocument()
    // Slot 0 trigger row is present.
    expect(screen.getByRole('button', { name: 'Clear Scene 1' })).toBeInTheDocument()
  })

  it('cancels active learn when closed (#396)', () => {
    openManager({
      learning: { actionKey: 'slot:0', action: { kind: 'slot', slot: 0 } },
    })
    const { unmount } = render(<MidiManager />)
    expect(useMidiStore.getState().learning).not.toBeNull()
    unmount()
    expect(useMidiStore.getState().learning).toBeNull()
  })

  it('arms learn when a mapping row Learn button is clicked', () => {
    openManager()
    render(<MidiManager />)
    fireEvent.click(screen.getAllByRole('button', { name: 'Learn' })[0]!)
    expect(midiAccess.armLearn).toHaveBeenCalled()
  })

  it('shows a formatted binding and clears it via the Clear button', () => {
    const clearSpy = vi.spyOn(useMidiStore.getState(), 'clearMappingForAction')
    openManager({
      mappings: [
        {
          id: 'm1',
          action: { kind: 'slot', slot: 0 },
          match: { type: 'cc', channel: 0, number: 10 },
        },
      ],
    })
    render(<MidiManager />)
    // formatMidiMatch renders 'CC 10 (ch 1)' for the slot 0 binding.
    expect(screen.getByText('CC 10 (ch 1)')).toBeInTheDocument()
    const clear = screen.getByRole('button', { name: 'Clear Scene 1' })
    expect(clear).toBeEnabled()
    fireEvent.click(clear)
    expect(clearSpy).toHaveBeenCalled()
  })

  it('cancels an in-progress learn when the Learn button is clicked again', () => {
    const cancelSpy = vi.spyOn(useMidiStore.getState(), 'cancelLearn')
    openManager({
      learning: { actionKey: 'slot:0', action: { kind: 'slot', slot: 0 } },
    })
    render(<MidiManager />)
    fireEvent.click(screen.getByRole('button', { name: 'Listening' }))
    expect(cancelSpy).toHaveBeenCalled()
  })

  it('resets all mappings via the danger button', () => {
    const resetSpy = vi.spyOn(useMidiStore.getState(), 'resetAll')
    openManager()
    render(<MidiManager />)
    fireEvent.click(screen.getByRole('button', { name: 'Reset all mappings' }))
    expect(resetSpy).toHaveBeenCalled()
  })

  it('lists knob mappings in a parameter section with block and param names', () => {
    act(() => {
      useGraphStore.setState({
        blocks: [{ id: 'b1', kind: 'delay', row: 0, col: 0, params: {} }],
        edges: [],
      })
    })
    openManager({
      mappings: [
        {
          id: 'm1',
          action: { kind: 'param', blockId: 'b1', paramKey: 'feedback' },
          match: { type: 'cc', channel: 0, number: 20 },
        },
      ],
    })
    render(<MidiManager />)
    expect(screen.getByText('Parameter Mappings')).toBeInTheDocument()
    // delay.feedback resolves to the schema label, not the raw key.
    expect(screen.getByText('CC 20 (ch 1)')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Clear Delay.*Feedback/ })).toBeInTheDocument()
    act(() => useGraphStore.setState({ blocks: [], edges: [] }))
  })

  it('names orphaned knob mappings whose block is gone', () => {
    act(() => useGraphStore.setState({ blocks: [], edges: [] }))
    openManager({
      mappings: [
        {
          id: 'm1',
          action: { kind: 'param', blockId: 'gone', paramKey: 'mix' },
          match: { type: 'cc', channel: 0, number: 20 },
        },
      ],
    })
    render(<MidiManager />)
    expect(screen.getByText('Parameter Mappings')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Clear Removed block/ })).toBeInTheDocument()
  })
})
