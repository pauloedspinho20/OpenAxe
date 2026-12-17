import { HardwareButton } from '@openaxe/ui'
import { cameraController } from '../../motion/cameraController'
import { getShellKind } from '../../native/openaxe'
import { useCameraModal } from '../../state/cameraModalStore'
import { useMotionStore } from '../../state/motionStore'
import styles from './CameraIndicator.module.css'

/**
 * Global camera-active indicator shown in every view while the camera is on (PRD §6.1 M2).
 * One click on Stop terminates all MediaStreamTracks immediately.
 */
export function CameraIndicator() {
  const status = useMotionStore((s) => s.status)
  const openSetup = useCameraModal((s) => s.openSetup)

  if (getShellKind() === 'plugin') return null
  if (status !== 'running' && status !== 'starting') return null

  return (
    <div
      className={styles.indicator}
      role="status"
      aria-live="polite"
      data-testid="camera-indicator"
    >
      <button
        type="button"
        className={styles.statusBtn}
        onClick={openSetup}
        aria-label="Camera active — open camera setup"
        title="Camera is active. Click to open Camera Setup."
      >
        <span
          className={`${styles.dot} ${status === 'starting' ? styles.dotStarting : ''}`}
          aria-hidden="true"
        />
        <span>{status === 'starting' ? 'CAM…' : 'CAM ON'}</span>
      </button>
      <HardwareButton
        size="small"
        variant="danger"
        label="Stop"
        ariaLabel="Stop camera"
        onClick={() => cameraController.stop()}
      />
    </div>
  )
}
