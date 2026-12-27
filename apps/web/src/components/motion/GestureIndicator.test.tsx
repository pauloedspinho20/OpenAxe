import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { emptyGestureStates } from '../../motion/gestures'
import type { GestureState } from '../../motion/types'
import { getLatestMotionFrame, setLatestMotionFrame, useMotionStore } from '../../state/motionStore'
import { GestureIndicator } from './GestureIndicator'

const actions = vi.hoisted(() => ({ openPalm: 'Next preset' }) as Record<string, string>)
vi.mock('../../motion/cameraController', () => ({
  cameraController: { describeGesture: (id: string) => actions[id] ?? null },
}))

function show(id: 'openPalm' | 'fist', state: Partial<GestureState>) {
  const gestures = emptyGestureStates()
  gestures[id] = { ...gestures[id], ...state }
  setLatestMotionFrame({ ...getLatestMotionFrame(), timestampMs: 5000, gestures })
  render(<GestureIndicator />)
}

describe('gesture progress ring', () => {
  beforeEach(() => useMotionStore.setState({ status: 'running' }))
  afterEach(() => {
    cleanup()
    useMotionStore.setState({ status: 'off' })
  })

  it('shows what a held gesture is about to do', () => {
    show('openPalm', { active: true, progress: 0.5 })
    expect(screen.getByRole('status')).toHaveTextContent('Next preset')
    expect(screen.getByRole('status')).toHaveTextContent('Hold: Open Palm')
  })

  it('confirms it for a moment', () => {
    show('openPalm', { active: true, progress: 1, lastTriggeredMs: 4500 })
    expect(screen.getByRole('status')).toHaveTextContent('Done')
  })

  it('stays away once confirmed, and for gestures that do nothing', () => {
    show('openPalm', { active: true, progress: 1, lastTriggeredMs: 1000 })
    expect(screen.queryByRole('status')).toBeNull()
    cleanup()
    show('fist', { active: true, progress: 0.5 })
    expect(screen.queryByRole('status')).toBeNull()
  })
})
