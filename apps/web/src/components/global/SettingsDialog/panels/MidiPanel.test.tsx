import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MidiPanel } from './MidiPanel'
import { useMidiStore } from '../../../../state/midiStore'
import { CAMERA_MIDI_DEVICE_ID } from '../../../../midi/types'
import { messageMatches } from '../../../../midi/message'
import * as midiAccess from '../../../../midi/midiAccess'

describe('Settings → MidiPanel & virtual Camera MIDI isolation', () => {
  beforeEach(() => {
    useMidiStore.setState({
      supported: false,
      permission: 'unknown',
      error: null,
      inputs: [{ id: 'hw-1', name: 'USB Pedal' }],
      devices: {
        'hw-1': {
          id: 'hw-1',
          name: 'USB Pedal',
          enabled: true,
          channel: null,
          role: 'both',
        },
        'hw-old': {
          id: 'hw-old',
          name: 'Old Controller',
          enabled: false,
          channel: 2,
          role: 'rig',
        },
      },
      mappings: [],
      monitorEntries: [],
      monitorPaused: false,
      deviceActivity: {},
      loaded: true,
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('lists the virtual Camera device, connected hardware, and disconnected hardware', () => {
    render(<MidiPanel />)
    expect(screen.getByText('Camera')).toBeInTheDocument()
    expect(screen.getByText('USB Pedal')).toBeInTheDocument()
    expect(screen.getByText('Old Controller')).toBeInTheDocument()
    expect(screen.getByText('Disconnected')).toBeInTheDocument()
  })

  it('triggers sendAllNotesOff when clicking All Notes Off', () => {
    const spy = vi.spyOn(midiAccess, 'sendAllNotesOff').mockImplementation(() => {})
    render(<MidiPanel />)
    fireEvent.click(screen.getByRole('button', { name: 'All Notes Off' }))
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('isolates virtual Camera CC messages from hardware-wildcard mappings (I4)', () => {
    const hwWildcard = { type: 'cc' as const, channel: 0, number: 20 }
    const cameraScoped = {
      type: 'cc' as const,
      channel: 0,
      number: 20,
      deviceId: CAMERA_MIDI_DEVICE_ID,
    }
    const cameraMsg = {
      type: 'cc' as const,
      channel: 0,
      number: 20,
      value: 100,
      deviceId: CAMERA_MIDI_DEVICE_ID,
    }
    const hwMsg = {
      type: 'cc' as const,
      channel: 0,
      number: 20,
      value: 100,
      deviceId: 'hw-1',
    }

    // Hardware wildcard matches hardware, NEVER matches Camera
    expect(messageMatches(hwMsg, hwWildcard)).toBe(true)
    expect(messageMatches(cameraMsg, hwWildcard)).toBe(false)

    // Camera-scoped mapping matches Camera, NEVER matches hardware
    expect(messageMatches(cameraMsg, cameraScoped)).toBe(true)
    expect(messageMatches(hwMsg, cameraScoped)).toBe(false)
  })
})
