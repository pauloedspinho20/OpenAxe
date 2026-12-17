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
 */
export function useTheoryCameraNav(handlers: TheoryCameraNavHandlers): void {
  const enabled = useMotionStore((s) => s.theoryNavEnabled)
  const latest = useRef(handlers)
  useEffect(() => {
    latest.current = handlers
  })

  useEffect(() => {
    if (!enabled || getShellKind() === 'plugin') return
    return cameraController.onGestureTrigger((gesture) => {
      if (useViewHistoryStore.getState().activeView !== 'theory') return
      const h = latest.current
      if (gesture === 'headNod' || gesture === 'openPalm') h.onNext?.()
      else if (gesture === 'fist') h.onPrev?.()
      else if (gesture === 'raisedHand') h.onTogglePlay?.()
      else if (gesture === 'point') h.onTempoDelta?.(5)
    })
  }, [enabled])
}
