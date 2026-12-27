import { createPortal } from 'react-dom'
import { cameraController } from '../../motion/cameraController'
import type { GestureState } from '../../motion/types'
import { getShellKind } from '../../native/openaxe'
import { getLatestMotionFrame, useMotionStore } from '../../state/motionStore'
import styles from './GestureIndicator.module.css'

/** Skips poses passed through on the way to something else. */
const MIN_PROGRESS = 0.12
/** How long the result stays on screen. */
const DONE_MS = 900

const RADIUS = 15
const LENGTH = 2 * Math.PI * RADIUS

interface Shown {
  gesture: GestureState
  action: string
  done: boolean
}

function gestureToShow(): Shown | null {
  const frame = getLatestMotionFrame()
  let best: Shown | null = null
  for (const gesture of Object.values(frame.gestures)) {
    const done = frame.timestampMs - gesture.lastTriggeredMs < DONE_MS
    const holding = gesture.active && gesture.progress >= MIN_PROGRESS && gesture.progress < 1
    if (!done && !holding) continue
    // A gesture that does nothing here isn't worth interrupting for.
    const action = cameraController.describeGesture(gesture.id)
    if (!action) continue
    const better =
      !best ||
      (done && !best.done) ||
      (done === best.done && gesture.progress > best.gesture.progress)
    if (better) best = { gesture, action, done }
  }
  return best
}

/**
 * The ring that fills while a camera gesture is held, with what it is about to
 * do (PRD §6.1 M7). Shown over every view, and only for gestures that do
 * something on the current one.
 */
export function GestureIndicator() {
  const running = useMotionStore((s) => s.status === 'running')
  if (!running || getShellKind() === 'plugin') return null
  return <Indicator />
}

function Indicator() {
  // ~10 Hz while the camera runs.
  useMotionStore((s) => s.uiTick)
  const shown = gestureToShow()
  if (!shown) return null
  const { gesture, action, done } = shown

  return createPortal(
    <div className={`${styles.indicator} ${done ? styles.done : ''}`} role="status">
      <svg className={styles.ring} viewBox="0 0 36 36" aria-hidden>
        <circle className={styles.track} cx="18" cy="18" r={RADIUS} />
        <circle
          className={styles.fill}
          cx="18"
          cy="18"
          r={RADIUS}
          strokeDasharray={LENGTH}
          strokeDashoffset={LENGTH * (1 - (done ? 1 : gesture.progress))}
        />
        {done && <path className={styles.check} d="M12 18.5l4 4 8-9" />}
      </svg>
      <span className={styles.text}>
        <span className={styles.action}>{action}</span>
        <span className={styles.gesture}>{done ? 'Done' : `Hold: ${gesture.label}`}</span>
      </span>
    </div>,
    // VISUALS and TABS go fullscreen with their own element, which hides the rest.
    document.fullscreenElement ?? document.body,
  )
}
