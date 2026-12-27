import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { CameraIcon, HardwareButton, HardwareSwitch, Select, toast } from '@openaxe/ui'
import { cameraController, isCameraSupported } from '../../motion/cameraController'
import { FRAMING_HINT_TEXT } from '../../motion/framing'
import type { QualityLevel } from '../../motion/types'
import { getShellKind } from '../../native/openaxe'
import { useMotionStore } from '../../state/motionStore'
import { useSettingsStore } from '../../state/settingsStore'
import { useShortcutAction } from '../../shortcuts/useAppShortcuts'
import { useTriggerMenu } from '../global/useTriggerMenu'
import styles from './CameraControl.module.css'

async function toggleCamera(): Promise<void> {
  const { status } = useMotionStore.getState()
  if (status === 'running' || status === 'starting') {
    cameraController.stop()
    return
  }
  await cameraController.start()
  // The button is all there is to see here, so say it when something is wrong.
  const after = useMotionStore.getState()
  if (after.status === 'error') toast.error(after.error ?? 'The camera could not start.')
  else if (after.status === 'running' && after.backendName === 'unavailable') {
    toast.warning('The camera is on, but nothing can be tracked. See Settings → Camera.')
  }
}

/**
 * Header camera switch (PRD §6.1 M2, §6.4 R4). Click turns the camera on or off
 * and it stays lit while the camera is on; with "Show camera window" on, the
 * floating camera window opens with it. Right-click or long-press opens the
 * options used while playing. Everything else is in Settings → Camera.
 */
export function CameraControl({ isMobile = false }: { isMobile?: boolean }) {
  if (getShellKind() === 'plugin') return null
  return <CameraControlBody isMobile={isMobile} />
}

function CameraControlBody({ isMobile }: { isMobile: boolean }) {
  const status = useMotionStore((s) => s.status)
  const rigArmed = useMotionStore((s) => s.rigArmed)
  const hint = useMotionStore((s) => (s.framingHint === 'good' ? null : s.framingHint))
  const { triggerRef, menuRef, position, close, triggerProps, consumeLongPress } = useTriggerMenu()
  const { panicDisarmRig } = useMotionStore.getState()

  // PRD §6.4 R4: the panic key works in every view.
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

  const running = status === 'running'
  const starting = status === 'starting'
  const supported = isCameraSupported()
  useShortcutAction('camera', {
    run: () => {
      if (supported) void toggleCamera()
    },
  })

  return (
    <div ref={triggerRef} className={styles.group} role="group" aria-label="Camera control">
      <span
        className={`${styles.buttonWrap} ${starting ? styles.starting : ''} ${running && hint ? styles.needsHelp : ''}`}
        data-tour="header-camera"
        {...triggerProps}
      >
        <HardwareButton
          label="Camera"
          icon={<CameraIcon size={isMobile ? 14 : 16} />}
          iconOnly
          size={isMobile ? 'small' : 'medium'}
          active={running || starting}
          tone="on"
          disabled={!supported}
          title={
            !supported
              ? 'This browser gives no access to a camera'
              : running
                ? `${hint ? `${FRAMING_HINT_TEXT[hint]} ` : ''}Turn the camera off (V; right-click for options)`
                : starting
                  ? 'Starting the camera — click to cancel'
                  : 'Turn the camera on (V; right-click for options)'
          }
          onClick={() => {
            if (!consumeLongPress()) void toggleCamera()
          }}
        />
      </span>
      {running && rigArmed && (
        <HardwareButton
          size="small"
          label={isMobile ? 'RIG' : 'RIG armed'}
          ariaLabel="Disarm camera control of the rig"
          active
          tone="on"
          title="The camera is changing your sound. Click or press Alt+Shift+X to stop it."
          onClick={panicDisarmRig}
        />
      )}
      {position &&
        createPortal(
          <div
            ref={menuRef}
            role="dialog"
            aria-label="Camera options"
            className={styles.menu}
            style={{ left: position.x, top: position.y }}
          >
            <CameraMenu onClose={close} />
          </div>,
          document.body,
        )}
    </div>
  )
}

function CameraMenu({ onClose }: { onClose: () => void }) {
  const s = useMotionStore()
  const openSettings = useSettingsStore((st) => st.openSettings)
  const status =
    s.status === 'running'
      ? `${s.fps} fps`
      : s.status === 'starting'
        ? 'Starting'
        : s.status === 'error'
          ? 'Error'
          : 'Off'

  useEffect(() => {
    void cameraController.refreshDevices()
  }, [])

  const options: [string, boolean, (on: boolean) => void][] = [
    ['Show camera window', s.windowEnabled, s.setWindowEnabled],
    ['Control the rig', s.rigArmed, s.setRigArmed],
    ['Switch presets by gesture', s.rigPresetGesturesEnabled, s.setRigPresetGesturesEnabled],
    ['Hands-free THEORY', s.theoryNavEnabled, s.setTheoryNavEnabled],
    ['Left-handed player', s.leftHanded, s.setLeftHanded],
  ]

  return (
    <>
      <div className={styles.header}>
        <span className={`label ${styles.title}`}>Camera</span>
        <span className={styles.status}>{status}</span>
      </div>
      {s.framingHint && s.framingHint !== 'good' && (
        <p className={styles.hint} role="status">
          {FRAMING_HINT_TEXT[s.framingHint]}
        </p>
      )}
      <Select
        label="Camera"
        aria-label="Camera device"
        value={s.deviceId ?? ''}
        onChange={(e) => cameraController.selectDevice(e.target.value || null)}
      >
        <option value="">Default camera</option>
        {s.availableDevices.map((d) => (
          <option key={d.deviceId} value={d.deviceId}>
            {d.label}
          </option>
        ))}
      </Select>
      <Select
        label="Quality"
        aria-label="Tracking quality"
        value={s.quality}
        onChange={(e) => s.setQuality(e.target.value as QualityLevel)}
      >
        <option value="auto">Auto (adaptive)</option>
        <option value="low">Low (15 fps)</option>
        <option value="medium">Medium (24 fps)</option>
        <option value="high">High (30 fps)</option>
      </Select>
      {options.map(([label, checked, onChange]) => (
        <div key={label} className={styles.option}>
          <HardwareSwitch
            label={label}
            labelPosition="left"
            checked={checked}
            onChange={onChange}
          />
        </div>
      ))}
      <HardwareButton
        size="small"
        label="Camera settings"
        onClick={() => {
          onClose()
          openSettings('camera')
        }}
      />
    </>
  )
}
