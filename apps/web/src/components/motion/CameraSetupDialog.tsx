import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { Dialog, HardwareButton, Select, Toggle, toast } from '@openaxe/ui'
import { cameraController, isCameraSupported } from '../../motion/cameraController'
import type {
  LostTrackingBehavior,
  MotionFeatureId,
  Point3D,
  QualityLevel,
} from '../../motion/types'
import { MOTION_FEATURE_BY_ID } from '../../motion/features'
import { buildFretOverlayLines, type NeckCalibration, type Point2D } from '../../motion/neckTracker'
import { capturePostureBaseline } from '../../motion/postureObserver'
import { applyReadyMadeRigSetup, READY_MADE_RIG_SETUPS } from '../../motion/rigControl'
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

const CORNER_PROMPTS = [
  '1/4: Click the LOW-string edge of the NUT',
  '2/4: Click the HIGH-string edge of the NUT',
  '3/4: Click the LOW-string edge of the 12th FRET',
  '4/4: Click the HIGH-string edge of the 12th FRET',
] as const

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

function drawNeckOverlay(
  ctx: CanvasRenderingContext2D,
  cal: NeckCalibration | null,
  pendingCorners: Point2D[],
  width: number,
  height: number,
): void {
  if (cal) {
    const lines = buildFretOverlayLines(cal)
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.75)'
    ctx.lineWidth = 1.5
    for (const line of lines) {
      ctx.beginPath()
      ctx.moveTo(line.a.x * width, line.a.y * height)
      ctx.lineTo(line.b.x * width, line.b.y * height)
      ctx.stroke()
    }
  }
  if (pendingCorners.length > 0) {
    ctx.fillStyle = '#f59e0b'
    for (const pt of pendingCorners) {
      ctx.beginPath()
      ctx.arc(pt.x * width, pt.y * height, 6, 0, Math.PI * 2)
      ctx.fill()
    }
  }
}

/**
 * Camera setup, RIG control, neck calibration, and posture modal (PRD §6.1–6.6, D6).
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

  // Phase 4 (RIG)
  const rigArmed = useMotionStore((s) => s.rigArmed)
  const rigPresetGesturesEnabled = useMotionStore((s) => s.rigPresetGesturesEnabled)
  const rigMappings = useMotionStore((s) => s.rigMappings)
  const synthExpressionEnabled = useMotionStore((s) => s.synthExpressionEnabled)

  // Phase 5 & 7 (THEORY neck + Posture)
  const neckCalibrations = useMotionStore((s) => s.neckCalibrations)
  const neckLost = useMotionStore((s) => s.neckLost)
  const theoryNavEnabled = useMotionStore((s) => s.theoryNavEnabled)
  const postureObservationsEnabled = useMotionStore((s) => s.postureObservationsEnabled)
  const postureBaseline = useMotionStore((s) => s.postureBaseline)
  const postureObservations = useMotionStore((s) => s.postureObservations)

  // Subscribe to uiTick (~10 Hz) so live meters update while running.
  useMotionStore((s) => s.uiTick)

  const setDeviceId = useMotionStore((s) => s.setDeviceId)
  const setMirrored = useMotionStore((s) => s.setMirrored)
  const setLeftHanded = useMotionStore((s) => s.setLeftHanded)
  const setQuality = useMotionStore((s) => s.setQuality)
  const setLostBehavior = useMotionStore((s) => s.setLostBehavior)
  const clearCalibration = useMotionStore((s) => s.clearCalibration)
  const setRigArmed = useMotionStore((s) => s.setRigArmed)
  const panicDisarmRig = useMotionStore((s) => s.panicDisarmRig)
  const setRigPresetGesturesEnabled = useMotionStore((s) => s.setRigPresetGesturesEnabled)
  const removeRigMapping = useMotionStore((s) => s.removeRigMapping)
  const setSynthExpression = useMotionStore((s) => s.setSynthExpression)
  const setNeckCalibration = useMotionStore((s) => s.setNeckCalibration)
  const clearNeckCalibration = useMotionStore((s) => s.clearNeckCalibration)
  const setTheoryNavEnabled = useMotionStore((s) => s.setTheoryNavEnabled)
  const setPostureObservationsEnabled = useMotionStore((s) => s.setPostureObservationsEnabled)
  const setPostureBaseline = useMotionStore((s) => s.setPostureBaseline)

  const [markingNeck, setMarkingNeck] = useState(false)
  const [pendingCorners, setPendingCorners] = useState<Point2D[]>([])

  const videoRef = useRef<HTMLVideoElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const calKey = deviceId ?? 'default'
  const activeNeckCal = neckCalibrations[calKey] ?? null

  useEffect(() => {
    void cameraController.refreshDevices()
  }, [])

  useEffect(() => {
    const el = videoRef.current
    if (!el) return
    cameraController.attachPreviewVideo(el)
    return () => cameraController.detachPreviewVideo(el)
  }, [status])

  // Draw landmarks + calibrated fret wireframe on preview canvas while camera is running.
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
          drawNeckOverlay(ctx, activeNeckCal, pendingCorners, w, h)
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
  }, [status, activeNeckCal, pendingCorners])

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

  const handlePreviewClick = (e: MouseEvent<HTMLCanvasElement>) => {
    if (!markingNeck) return
    const rect = e.currentTarget.getBoundingClientRect()
    let x = (e.clientX - rect.left) / Math.max(1, rect.width)
    const y = (e.clientY - rect.top) / Math.max(1, rect.height)
    if (mirrored) x = 1 - x
    const next = [...pendingCorners, { x, y }]
    if (next.length >= 4) {
      setNeckCalibration(calKey, {
        corners: {
          nutLow: next[0]!,
          nutHigh: next[1]!,
          fret12Low: next[2]!,
          fret12High: next[3]!,
        },
        stringCount: 6,
        maxFrets: 24,
        calibratedAt: Date.now(),
        source: 'manual',
      })
      setMarkingNeck(false)
      setPendingCorners([])
      toast.success('Guitar neck calibrated — fret lines overlaid to confirm.')
    } else {
      setPendingCorners(next)
    }
  }

  const handleCaptureBaseline = () => {
    const baseline = capturePostureBaseline(getLatestMotionFrame().landmarks)
    if (!baseline) {
      toast.info('Sit in view of the camera first so your baseline posture can be captured.')
      return
    }
    setPostureBaseline(baseline)
    toast.success('Captured personal posture baseline.')
  }

  return (
    <Dialog
      open={true}
      onClose={closeSetup}
      title="CAMERA CONTROL"
      width="min(660px, 94vw)"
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
            style={{ cursor: markingNeck ? 'crosshair' : 'default' }}
            onClick={handlePreviewClick}
            aria-hidden={!markingNeck}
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
              {markingNeck
                ? CORNER_PROMPTS[pendingCorners.length]
                : `${fps} fps · ${latencyMs} ms · ${effectiveQuality}`}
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

        {/* Phase 4: RIG Control (R1–R7) */}
        <details>
          <summary className={styles.hintText}>RIG Control &amp; Ready-Made Setups</summary>
          <div className={styles.layout} style={{ marginTop: 8 }}>
            <div className={styles.row}>
              <Toggle
                label="Arm RIG sound control (per session)"
                checked={rigArmed}
                onChange={setRigArmed}
              />
              {rigArmed && (
                <HardwareButton
                  size="small"
                  variant="danger"
                  label="Panic Disarm"
                  onClick={panicDisarmRig}
                />
              )}
            </div>
            <div className={styles.row}>
              <Toggle
                label="Gesture preset switching"
                checked={rigPresetGesturesEnabled}
                onChange={setRigPresetGesturesEnabled}
              />
              <Toggle
                label="Synth expression CC"
                checked={synthExpressionEnabled}
                onChange={(on) => setSynthExpression(on)}
              />
            </div>
            <div className={styles.row}>
              {READY_MADE_RIG_SETUPS.map((setup) => (
                <HardwareButton
                  key={setup.id}
                  size="small"
                  label={setup.label}
                  title={setup.description}
                  onClick={() => {
                    const res = applyReadyMadeRigSetup(setup.id)
                    if (res.ok) toast.success(res.message)
                    else toast.info(res.message)
                  }}
                />
              ))}
            </div>
            {rigMappings.length > 0 && (
              <div className={styles.layout}>
                {rigMappings.map((m) => (
                  <div key={m.id} className={styles.row}>
                    <span className={styles.hintText}>
                      {MOTION_FEATURE_BY_ID[m.featureId]?.label ?? m.featureId} → {m.paramLabel} (
                      {Math.round(m.min * 100)}–{Math.round(m.max * 100)}%)
                    </span>
                    <HardwareButton
                      size="small"
                      variant="danger"
                      label="Remove"
                      onClick={() => removeRigMapping(m.id)}
                    />
                  </div>
                ))}
              </div>
            )}
          </div>
        </details>

        {/* Phase 5 & 7: THEORY Neck Calibration, Hands-Free Nav & Posture Observations */}
        <details>
          <summary className={styles.hintText}>THEORY Neck Calibration &amp; Posture</summary>
          <div className={styles.layout} style={{ marginTop: 8 }}>
            <div className={styles.row}>
              <HardwareButton
                size="small"
                label={markingNeck ? 'Cancel neck marking' : 'Mark 4 neck corners'}
                active={markingNeck}
                tone="on"
                disabled={!running}
                onClick={() => {
                  setMarkingNeck(!markingNeck)
                  setPendingCorners([])
                }}
              />
              {activeNeckCal && (
                <HardwareButton
                  size="small"
                  label="Clear neck calibration"
                  onClick={() => clearNeckCalibration(calKey)}
                />
              )}
              <Toggle
                label="Hands-free THEORY gestures"
                checked={theoryNavEnabled}
                onChange={setTheoryNavEnabled}
              />
            </div>
            {neckLost && (
              <p className={styles.errorText}>
                Neck position drifted out of view — click &ldquo;Mark 4 neck corners&rdquo; to
                recalibrate.
              </p>
            )}
            <div className={styles.row}>
              <Toggle
                label="Posture observations (non-medical)"
                checked={postureObservationsEnabled}
                onChange={setPostureObservationsEnabled}
              />
              <HardwareButton
                size="small"
                label={postureBaseline ? 'Recapture baseline' : 'Capture baseline'}
                disabled={!running}
                onClick={handleCaptureBaseline}
              />
            </div>
            {postureObservationsEnabled && postureObservations.length > 0 && (
              <ul className={styles.hintText}>
                {postureObservations.map((o) => (
                  <li key={o.id}>{o.message}</li>
                ))}
              </ul>
            )}
          </div>
        </details>

        <p className={styles.privacyNote}>
          <strong>On-device only:</strong> Video is processed locally and discarded immediately.
          Nothing is uploaded, and VISUALS scenes only receive numeric motion signals and smoothed
          points — never the camera picture.
        </p>
      </div>
    </Dialog>
  )
}
