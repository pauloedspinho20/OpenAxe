import { useEffect, useRef } from 'react'
import { cameraController } from '../../motion/cameraController'
import { getShellKind } from '../../native/openaxe'
import { useMotionStore } from '../../state/motionStore'
import { useViewHistoryStore } from '../../state/viewHistoryStore'

export interface TheoryCameraNavHandlers {
  onNext?: () => void
  onPrev?: () => void
  onTogglePlay?: () => void
  onTempoDelta?: (deltaBpm: number) => void
}

/**
 * Hands-free THEORY navigation by camera gesture (PRD §6.5 T5), off until
 * turned on in Settings → Camera. THEORY stays mounted behind the other views, so
 * gestures only count while it is the one on screen.
 * - head nod, open palm: next
 * - fist: previous
 * - raised hand: play / stop
 * - point: tempo +5 BPM
 *
 * While it is on, THEORY keeps all five for itself, so none also changes the rig.
 */
export function useTheoryCameraNav(handlers: TheoryCameraNavHandlers): void {
  const enabled = useMotionStore((s) => s.theoryNavEnabled)
  const latest = useRef(handlers)
  useEffect(() => {
    latest.current = handlers
  })

  useEffect(() => {
    if (!enabled || getShellKind() === 'plugin') return
    const onScreen = () => useViewHistoryStore.getState().activeView === 'theory'
    return cameraController.onGestureTrigger(
      (gesture) => {
        if (!onScreen()) return
        const h = latest.current
        if (gesture === 'headNod' || gesture === 'openPalm') h.onNext?.()
        else if (gesture === 'fist') h.onPrev?.()
        else if (gesture === 'raisedHand') h.onTogglePlay?.()
        else if (gesture === 'point') h.onTempoDelta?.(5)
      },
      (gesture) => {
        if (!onScreen()) return undefined
        const h = latest.current
        if (gesture === 'headNod' || gesture === 'openPalm') return h.onNext ? 'Next' : null
        if (gesture === 'fist') return h.onPrev ? 'Previous' : null
        if (gesture === 'raisedHand') return h.onTogglePlay ? 'Play / stop' : null
        return h.onTempoDelta ? 'Tempo +5 BPM' : null
      },
    )
  }, [enabled])
}
