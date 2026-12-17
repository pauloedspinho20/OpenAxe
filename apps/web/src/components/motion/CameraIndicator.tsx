import { useEffect } from 'react'
import { HardwareButton } from '@openaxe/ui'
import { CAMERA_MIDI_DEVICE_ID } from '../../midi/types'
import { cameraController } from '../../motion/cameraController'
import { getShellKind } from '../../native/openaxe'
import { useCameraModal } from '../../state/cameraModalStore'
import { useMidiStore } from '../../state/midiStore'
import { useMotionStore } from '../../state/motionStore'
import styles from './CameraIndicator.module.css'

/**
 * Global camera-active indicator shown in every view while the camera is on (PRD §6.1 M2, §6.4 R4).
 * - One click on Stop terminates all MediaStreamTracks immediately.
 * - When RIG mappings or preset gestures exist, exposes Arm/Disarm + Panic button and Alt+Shift+X hotkey.
 */
export function CameraIndicator() {
  const status = useMotionStore((s) => s.status)
  const rigArmed = useMotionStore((s) => s.rigArmed)
  const rigMappingsCount = useMotionStore((s) => s.rigMappings.length)
  const rigPresetGesturesEnabled = useMotionStore((s) => s.rigPresetGesturesEnabled)
  const cameraMidiMapped = useMidiStore((s) =>
    s.mappings.some((m) => m.match.deviceId === CAMERA_MIDI_DEVICE_ID),
  )
  const synthExpressionEnabled = useMotionStore((s) => s.synthExpressionEnabled)
  const setRigArmed = useMotionStore((s) => s.setRigArmed)
  const panicDisarmRig = useMotionStore((s) => s.panicDisarmRig)
  const openSetup = useCameraModal((s) => s.openSetup)

  // PRD §6.4 R4: global panic key (Alt+Shift+X) disarms camera sound control immediately.
  useEffect(() => {
    if (!rigArmed) return
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && e.shiftKey && e.code === 'KeyX') {
        e.preventDefault()
        panicDisarmRig()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [rigArmed, panicDisarmRig])

  if (getShellKind() === 'plugin') return null
  if (status !== 'running' && status !== 'starting') return null

  const hasRigControl =
    rigMappingsCount > 0 || rigPresetGesturesEnabled || synthExpressionEnabled || cameraMidiMapped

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
      {hasRigControl && (
        <HardwareButton
          size="small"
          label={rigArmed ? 'RIG ARMED' : 'Arm RIG'}
          active={rigArmed}
          tone="on"
          title={
            rigArmed
              ? 'Camera is controlling RIG sound (Alt+Shift+X for Panic disarm)'
              : 'Arm camera control of RIG parameters'
          }
          onClick={() => (rigArmed ? panicDisarmRig() : setRigArmed(true))}
        />
      )}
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
