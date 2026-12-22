// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useTheoryCameraNav } from '../media/theory/useTheoryCameraNav'
import { SceneNavigator } from '../scenes/sceneNavigator'
import { getLatestMotionFrame, useMotionStore } from '../state/motionStore'
import { useViewHistoryStore } from '../state/viewHistoryStore'
import { cameraController } from './cameraController'
import type { GestureId } from './types'

const fire = (g: GestureId) => cameraController.dispatchGesture(g, getLatestMotionFrame())

describe('one gesture does one thing', () => {
  const stepScene = vi.spyOn(SceneNavigator, 'stepPresetScene').mockReturnValue(undefined as never)

  beforeEach(() => {
    stepScene.mockClear()
    useMotionStore.setState({
      rigArmed: true,
      rigPresetGesturesEnabled: true,
      theoryNavEnabled: true,
      rigGestureBindings: { openPalm: 'nextSlot', raisedHand: 'nextSlot' },
    })
    useViewHistoryStore.setState({ activeView: 'theory' })
  })
  afterEach(() => {
    useMotionStore.setState({
      rigArmed: false,
      rigPresetGesturesEnabled: false,
      theoryNavEnabled: false,
    })
  })

  it('THEORY on screen keeps a gesture from the rig', () => {
    const onNext = vi.fn()
    const { unmount } = renderHook(() => useTheoryCameraNav({ onNext }))
    expect(cameraController.describeGesture('openPalm')).toBe('Next')
    fire('openPalm')
    expect(onNext).toHaveBeenCalledTimes(1)
    expect(stepScene).not.toHaveBeenCalled()
    // Nothing to play here: it does nothing rather than change the sound.
    expect(cameraController.describeGesture('raisedHand')).toBeNull()
    fire('raisedHand')
    expect(stepScene).not.toHaveBeenCalled()
    unmount()
  })

  it('names the action of the part of THEORY that has one', () => {
    const a = renderHook(() => useTheoryCameraNav({}))
    const b = renderHook(() => useTheoryCameraNav({ onTogglePlay: () => {} }))
    expect(cameraController.describeGesture('raisedHand')).toBe('Play / stop')
    a.unmount()
    b.unmount()
  })

  it('THEORY behind another view leaves gestures to the rig', () => {
    const onNext = vi.fn()
    const { unmount } = renderHook(() => useTheoryCameraNav({ onNext }))
    useViewHistoryStore.setState({ activeView: 'rig' })
    expect(cameraController.describeGesture('openPalm')).toBe('Next scene')
    fire('openPalm')
    expect(onNext).not.toHaveBeenCalled()
    expect(stepScene).toHaveBeenCalledTimes(1)
    unmount()
  })

  it('a screen that does not use a gesture passes it on', () => {
    const off = cameraController.onGestureTrigger(
      () => {},
      (g) => (g === 'openPalm' ? 'Next visual' : undefined),
    )
    useViewHistoryStore.setState({ activeView: 'visuals' })
    fire('openPalm')
    expect(stepScene).not.toHaveBeenCalled()
    fire('raisedHand')
    expect(stepScene).toHaveBeenCalledTimes(1)
    off()
  })

  it('says nothing for a disarmed rig', () => {
    useViewHistoryStore.setState({ activeView: 'rig' })
    useMotionStore.setState({ rigArmed: false })
    expect(cameraController.describeGesture('openPalm')).toBeNull()
  })
})
