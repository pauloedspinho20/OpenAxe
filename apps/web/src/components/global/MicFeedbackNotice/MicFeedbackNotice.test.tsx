// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { MicFeedbackNotice } from './MicFeedbackNotice'
import { useIOStore } from '@/state/ioStore'
import { isMicFeedbackMuted } from '@/audio/micFeedbackGuard'

const mic = { deviceId: 'mic', label: 'MacBook Pro Microphone', groupId: 'g' }
const speakers = { deviceId: 'spk', label: 'MacBook Pro Speakers', groupId: 'g' }
const headphones = { deviceId: 'hp', label: 'External Headphones', groupId: 'g' }

describe('MicFeedbackNotice', () => {
  beforeEach(() => {
    useIOStore.setState({
      inputDeviceId: 'mic',
      outputDeviceId: 'spk',
      inputDevices: [mic],
      outputDevices: [speakers, headphones],
      micFeedbackAckedPairs: [],
    })
  })

  it('explains the mute and unmutes the pair for the session', () => {
    render(<MicFeedbackNotice />)
    expect(screen.getByText(/Live input muted/)).toBeInTheDocument()
    expect(isMicFeedbackMuted(useIOStore.getState())).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Unmute anyway' }))
    expect(screen.queryByText(/Live input muted/)).toBeNull()
    expect(isMicFeedbackMuted(useIOStore.getState())).toBe(false)
    expect(useIOStore.getState().micFeedbackAckedPairs).toHaveLength(1)
  })

  it('is text only on the power gate, where POWER ON is the unmute', () => {
    render(<MicFeedbackNotice variant="gate" />)
    expect(
      screen.getByText(/press Start muted and unmute from the output MUTE button/),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Unmute anyway' })).toBeNull()
  })

  it('stays hidden when the output is not the built-in speakers', () => {
    useIOStore.setState({ outputDeviceId: 'hp' })
    render(<MicFeedbackNotice />)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('comes back for a different pair', () => {
    useIOStore.getState().acknowledgeMicFeedbackPair('some other mic -> some other speakers')
    render(<MicFeedbackNotice />)
    expect(screen.getByText(/Live input muted/)).toBeInTheDocument()
  })
})
