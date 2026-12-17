import { useEffect } from 'react'
import { cameraController } from '../../motion/cameraController'
import { getShellKind } from '../../native/openaxe'
import { useMotionStore } from '../../state/motionStore'

export interface TheoryCameraNavHandlers {
  onNext?: () => void
  onPrev?: () => void
  onTogglePlay?: () => void
  onTempoDelta?: (deltaBpm: number) => void
}

/**
 * Hands-free THEORY navigation via camera gestures (PRD §6.5 T5).
 * Opt-in via `useMotionStore.theoryNavEnabled` (off by default).
 * - headNod / openPalm -> Next item / chord
 * - fist -> Previous item / chord
 * - raisedHand -> Play / Stop
 * - point -> Tempo +5 BPM
 */
export function useTheoryCameraNav(active: boolean, handlers: TheoryCameraNavHandlers): void {
  const enabled = useMotionStore((s) => s.theoryNavEnabled)

  useEffect(() => {
    if (!active || !enabled || getShellKind() === 'plugin') return
    return cameraController.onGestureTrigger((gesture) => {
      if (gesture === 'headNod' || gesture === 'openPalm') {
        handlers.onNext?.()
      } else if (gesture === 'fist') {
        handlers.onPrev?.()
      } else if (gesture === 'raisedHand') {
        handlers.onTogglePlay?.()
      } else if (gesture === 'point') {
        handlers.onTempoDelta?.(5)
      }
    })
  }, [active, enabled, handlers])
}
