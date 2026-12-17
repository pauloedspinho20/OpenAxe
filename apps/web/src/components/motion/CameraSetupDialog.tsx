import { useEffect, useRef } from 'react'
import { Dialog, HardwareButton, Select, Toggle } from '@openaxe/ui'
import { cameraController, isCameraSupported } from '../../motion/cameraController'
import type {
  LostTrackingBehavior,
  MotionFeatureId,
  Point3D,
  QualityLevel,
} from '../../motion/types'
import { MOTION_FEATURE_BY_ID } from '../../motion/features'
import { getShellKind } from '../../native/openaxe'
import { useCameraModal } from '../../state/cameraModalStore'
import { getLatestMotionFrame, useMotionStore } from '../../state/motionStore'
import styles from './CameraSetupDialog.module.css'

const PREVIEW_FEATURES: readonly MotionFeatureId[] = [
  'headYaw',
  'headPitch',
  'mouthOpen',
  'handHeight',
  'handOpen',
  'presence',
]

function drawPoints(
  ctx: CanvasRenderingContext2D,
  points: Point3D[] | null,
  width: number,
  height: number,
  color: string,
): void {
  if (!points) return
  ctx.fillStyle = color
  for (const pt of points) {
    ctx.beginPath()
    ctx.arc(pt.x * width, pt.y * height, 4, 0, Math.PI * 2)
    ctx.fill()
  }
}

/**
 * Camera setup & calibration modal (PRD §6.1 M1–M10, D6).
 * The live camera picture is shown ONLY inside this setup preview and never
 * exposed to VISUALS scenes or recordings.
 */
export function CameraSetupDialog() {
  const open = useCameraModal((s) => s.open)
  if (!open || getShellKind() === 'plugin') return null
  return <CameraSetupDialogBody />
}

function CameraSetupDialogBody() {
  const closeSetup = useCameraModal((s) => s.closeSetup)

  const status = useMotionStore((s) => s.status)
  const error = useMotionStore((s) => s.error)
  const missingModels = useMotionStore((s) => s.missingModels)
  const availableDevices = useMotionStore((s) => s.availableDevices)
  const deviceId = useMotionStore((s) => s.deviceId)
  const mirrored = useMotionStore((s) => s.mirrored)
  const leftHanded = useMotionStore((s) => s.leftHanded)
  const quality = useMotionStore((s) => s.quality)
  const effectiveQuality = useMotionStore((s) => s.effectiveQuality)
  const lostBehavior = useMotionStore((s) => s.lostBehavior)
  const fps = useMotionStore((s) => s.fps)
  const latencyMs = useMotionStore((s) => s.latencyMs)
  // Subscribe to uiTick (~10 Hz) so live meters update while running.
  useMotionStore((s) => s.uiTick)

  const setDeviceId = useMotionStore((s) => s.setDeviceId)
  const setMirrored = useMotionStore((s) => s.setMirrored)
  const setLeftHanded = useMotionStore((s) => s.setLeftHanded)
  const setQuality = useMotionStore((s) => s.setQuality)
  const setLostBehavior = useMotionStore((s) => s.setLostBehavior)
  const clearCalibration = useMotionStore((s) => s.clearCalibration)

  const videoRef = useRef<HTMLVideoElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    void cameraController.refreshDevices()
  }, [])

  useEffect(() => {
    const el = videoRef.current
    if (!el) return
    cameraController.attachPreviewVideo(el)
    return () => cameraController.detachPreviewVideo(el)
  }, [status])

  // Draw landmarks overlay on preview canvas while camera is running.
  useEffect(() => {
    if (status !== 'running') return
    let rafId = 0
    const renderOverlay = () => {
      const canvas = canvasRef.current
      if (canvas) {
        const ctx = canvas.getContext('2d')
        if (ctx) {
          const w = canvas.width
          const h = canvas.height
          ctx.clearRect(0, 0, w, h)
          const frame = getLatestMotionFrame()
          drawPoints(ctx, frame.landmarks.frettingHand, w, h, '#38bdf8')
          drawPoints(ctx, frame.landmarks.pickingHand, w, h, '#f59e0b')
          if (frame.landmarks.headCenter) {
            drawPoints(ctx, [frame.landmarks.headCenter], w, h, '#22c55e')
          }
          if (frame.landmarks.shoulders) {
            drawPoints(ctx, [...frame.landmarks.shoulders], w, h, '#a855f7')
          }
        }
      }
      rafId = requestAnimationFrame(renderOverlay)
    }
    rafId = requestAnimationFrame(renderOverlay)
    return () => cancelAnimationFrame(rafId)
  }, [status])

  const supported = isCameraSupported()
  const running = status === 'running'
  const starting = status === 'starting'
  const frame = getLatestMotionFrame()

  const handleToggleCamera = () => {
    if (running || starting) {
      cameraController.stop()
    } else {
      void cameraController.start()
    }
  }

  const handleCameraChange = (nextId: string) => {
    const resolved = nextId || null
    setDeviceId(resolved)
    if (running) {
      cameraController.stop()
      void cameraController.start(resolved)
    }
  }

  return (
    <Dialog
      open={true}
      onClose={closeSetup}
      title="CAMERA CONTROL"
      width="min(640px, 94vw)"
      zIndex={310}
      mobilePresentation="fullscreen"
    >
      <div className={styles.layout}>
        <div className={styles.previewWrap}>
          <video
            ref={videoRef}
            className={`${styles.previewVideo} ${mirrored ? styles.mirrored : ''}`}
            muted
            playsInline
            aria-label="Camera setup preview"
          />
          <canvas
            ref={canvasRef}
            width={640}
            height={360}
            className={`${styles.previewCanvas} ${mirrored ? styles.mirrored : ''}`}
            aria-hidden="true"
          />
          {!running && (
            <div className={styles.previewPlaceholder}>
              <span>
                {starting
                  ? 'Starting camera…'
                  : 'Camera is off. Sit 0.6–1.5 m away facing the camera with even front light.'}
              </span>
            </div>
          )}
          {running && (
            <div className={styles.overlayBadge}>
              {fps} fps · {latencyMs} ms · {effectiveQuality}
            </div>
          )}
        </div>

        <div className={styles.row}>
          <HardwareButton
            label={running ? 'Stop Camera' : starting ? 'Starting…' : 'Start Camera'}
            variant={running ? 'danger' : 'default'}
            tone={running ? 'selected' : 'on'}
            disabled={!supported || starting}
            onClick={handleToggleCamera}
          />
          <HardwareButton
            size="small"
            label="Refresh Cameras"
            disabled={!supported}
            onClick={() => void cameraController.refreshDevices()}
          />
          <HardwareButton
            size="small"
            label="Reset Calibration"
            onClick={() => clearCalibration()}
          />
        </div>

        {error && (
          <p className={styles.errorText} role="alert">
            {error}
          </p>
        )}

        {missingModels.length > 0 && (
          <p className={styles.hintText}>
            Local vision models not found ({missingModels.join(', ')}). Run{' '}
            <code>node scripts/fetch-mediapipe-models.mjs</code> to download self-hosted models.
          </p>
        )}

        <div className={styles.controlsGrid}>
          <Select
            label="Camera"
            value={deviceId ?? ''}
            aria-label="Camera device"
            onChange={(e) => handleCameraChange(e.target.value)}
          >
            <option value="">Default camera</option>
            {availableDevices.map((d) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label}
              </option>
            ))}
          </Select>

          <Select
            label="Quality"
            value={quality}
            aria-label="Tracking quality"
            onChange={(e) => setQuality(e.target.value as QualityLevel)}
          >
            <option value="auto">Auto (adaptive)</option>
            <option value="low">Low (15 fps)</option>
            <option value="medium">Medium (24 fps)</option>
            <option value="high">High (30 fps)</option>
          </Select>

          <Select
            label="When tracking is lost"
            value={lostBehavior}
            aria-label="Lost tracking behavior"
            onChange={(e) => setLostBehavior(e.target.value as LostTrackingBehavior)}
          >
            <option value="rest">Ease to rest</option>
            <option value="hold">Hold last value</option>
          </Select>
        </div>

        <div className={styles.row}>
          <Toggle label="Mirror preview" checked={mirrored} onChange={setMirrored} />
          <Toggle label="Left-handed player" checked={leftHanded} onChange={setLeftHanded} />
        </div>

        <div className={styles.metersGrid} aria-label="Live motion signals">
          {PREVIEW_FEATURES.map((id) => {
            const info = MOTION_FEATURE_BY_ID[id]
            const val = frame.active ? frame.features[id] : 0
            return (
              <div key={id} className={styles.meterItem}>
                <div className={styles.meterLabel}>
                  <span>{info.label}</span>
                  <span>{Math.round(val * 100)}%</span>
                </div>
                <div className={styles.meterTrack}>
                  <div
                    className={styles.meterFill}
                    style={{ width: `${Math.round(val * 100)}%` }}
                  />
                </div>
              </div>
            )
          })}
        </div>

        <p className={styles.privacyNote}>
          <strong>On-device only:</strong> Video is processed locally and discarded immediately.
          Nothing is uploaded, and VISUALS scenes only receive numeric motion signals and smoothed
          points — never the camera picture.
        </p>
      </div>
    </Dialog>
  )
}
