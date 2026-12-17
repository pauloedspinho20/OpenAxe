import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { HardwareButton, Select, Toggle, toast } from '@openaxe/ui'
import { cameraController, isCameraSupported } from '../../../../motion/cameraController'
import type {
  LostTrackingBehavior,
  MotionFeatureId,
  Point3D,
  QualityLevel,
} from '../../../../motion/types'
import { MOTION_FEATURE_BY_ID, MOTION_FEATURES } from '../../../../motion/features'
import { FRAMING_HINT_TEXT } from '../../../../motion/framing'
import { GESTURE_IDS, GESTURE_LABELS } from '../../../../motion/gestures'
import {
  buildFretOverlayLines,
  type NeckCalibration,
  type Point2D,
} from '../../../../motion/neckTracker'
import { capturePostureBaseline } from '../../../../motion/postureObserver'
import {
  applyReadyMadeRigSetup,
  READY_MADE_RIG_SETUPS,
  RIG_GESTURE_ACTIONS,
  type RigGestureAction,
} from '../../../../motion/rigControl'
import { CAMERA_MIDI_DEVICE_ID } from '../../../../midi/types'
import { useMidiManager } from '../../../../state/midiManager'
import { useMidiStore } from '../../../../state/midiStore'
import { getLatestMotionFrame, useMotionStore } from '../../../../state/motionStore'
import { useSettingsStore } from '../../../../state/settingsStore'
import styles from '../../../motion/camera.module.css'
import settingsStyles from '../SettingsDialog.module.css'

const PREVIEW_FEATURES: readonly MotionFeatureId[] = [
  'headYaw',
  'headPitch',
  'mouthOpen',
  'handHeight',
  'handOpen',
  'presence',
]

/** How long the player has to move through their range. */
const CALIBRATION_MS = 10_000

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
 * Settings → Camera (PRD §6.1–6.6, D6): preview, tracking, RIG and THEORY
 * control, posture and MIDI output. The camera picture is shown ONLY in this
 * preview and never reaches VISUALS scenes or recordings.
 */
export function CameraPanel() {
  const closeSettings = useSettingsStore((s) => s.closeSettings)
  const openManager = useMidiManager((s) => s.openManager)
  const midiEnabled = useMidiStore((s) => s.devices[CAMERA_MIDI_DEVICE_ID]?.enabled ?? true)
  const setDeviceEnabled = useMidiStore((s) => s.setDeviceEnabled)

  const status = useMotionStore((s) => s.status)
  const error = useMotionStore((s) => s.error)
  const missingModels = useMotionStore((s) => s.missingModels)
  const trackingError = useMotionStore((s) => s.trackingError)
  const backendName = useMotionStore((s) => s.backendName)
  const framingHint = useMotionStore((s) => s.framingHint)
  const calibration = useMotionStore((s) => s.calibration)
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
  const rigGestureBindings = useMotionStore((s) => s.rigGestureBindings)
  const setRigGestureBinding = useMotionStore((s) => s.setRigGestureBinding)
  const synthExpressionSource = useMotionStore((s) => s.synthExpressionSource)
  const synthExpressionCc = useMotionStore((s) => s.synthExpressionCc)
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

  const [calibrating, setCalibrating] = useState(false)
  // The picture's own shape: cropping it would shift the points drawn on it
  // and the neck corners clicked on it.
  const [aspect, setAspect] = useState(16 / 9)
  const [markingNeck, setMarkingNeck] = useState(false)
  const [pendingCorners, setPendingCorners] = useState<Point2D[]>([])

  const videoRef = useRef<HTMLVideoElement | null>(null)
  const previewRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const calKey = deviceId ?? 'default'
  const activeNeckCal = neckCalibrations[calKey] ?? null

  useEffect(() => {
    useMidiStore.getState().ensureCameraDevice()
    void cameraController.refreshDevices()
    // The preview shows every kind of tracking.
    cameraController.requestTasks('setup', ['hands', 'face', 'pose'])
    return () => cameraController.requestTasks('setup', null)
  }, [])

  useEffect(() => {
    if (!calibrating) return
    if (status !== 'running') {
      setCalibrating(false)
      return
    }
    cameraController.beginCalibration()
    const timer = setTimeout(() => {
      const learned = cameraController.finishCalibration()
      setCalibrating(false)
      if (learned > 0) toast.success(`Learned your range for ${learned} movements.`)
      else toast.info('No clear movement was seen. Check the light and try again.')
    }, CALIBRATION_MS)
    return () => clearTimeout(timer)
  }, [calibrating, status])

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
    const frame = getLatestMotionFrame()
    const baseline = capturePostureBaseline(frame.landmarks, frame.aspect)
    if (!baseline) {
      toast.info('Sit in view of the camera first so your baseline posture can be captured.')
      return
    }
    setPostureBaseline(baseline)
    toast.success('Captured personal posture baseline.')
  }

  return (
    <>
      <section className={settingsStyles.section} data-tour="settings-camera">
        <span className={`label ${settingsStyles.sectionLabel}`}>Camera</span>
        <div ref={previewRef} className={styles.previewWrap} style={{ aspectRatio: aspect }}>
          <video
            ref={videoRef}
            className={`${styles.previewVideo} ${mirrored ? styles.mirrored : ''}`}
            muted
            playsInline
            onLoadedMetadata={(e) => {
              const { videoWidth, videoHeight } = e.currentTarget
              if (videoWidth > 0 && videoHeight > 0) setAspect(videoWidth / videoHeight)
            }}
            aria-label="Camera preview"
          />
          <canvas
            ref={canvasRef}
            width={640}
            height={Math.round(640 / aspect)}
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
                : calibrating
                  ? 'Start still, then turn, tilt, lean, open your mouth and move your hands…'
                  : `${fps} fps · ${latencyMs} ms · ${effectiveQuality} · ${backendName ?? ''}`}
            </div>
          )}
        </div>

        {running && framingHint && backendName !== 'unavailable' && !trackingError && (
          <p
            className={framingHint === 'good' ? styles.hintText : styles.framingHint}
            role="status"
          >
            {FRAMING_HINT_TEXT[framingHint]}
          </p>
        )}

        <div className={styles.row}>
          <HardwareButton
            label={running ? 'Stop Camera' : starting ? 'Cancel' : 'Start Camera'}
            variant={running ? 'danger' : 'default'}
            tone={running ? 'selected' : 'on'}
            disabled={!supported}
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
            label={calibrating ? 'Learning…' : 'Learn my range'}
            active={calibrating}
            tone="on"
            disabled={!running || calibrating}
            title="Ten seconds: sit still, then move as far as is comfortable"
            onClick={() => setCalibrating(true)}
          />
          <HardwareButton
            size="small"
            label="Reset Calibration"
            disabled={Object.keys(calibration).length === 0}
            onClick={() => clearCalibration()}
          />
        </div>

        {error && (
          <p className={styles.errorText} role="alert">
            {error}
          </p>
        )}

        {running && (missingModels.length > 0 || trackingError) && (
          <p className={styles.errorText} role="alert">
            The camera is on, but{' '}
            {backendName === 'unavailable' ? 'nothing can be tracked' : 'some tracking is missing'}.{' '}
            {missingModels.length > 0
              ? `This build does not include: ${missingModels.join(', ')}.`
              : trackingError}
          </p>
        )}

        <div className={styles.controlsGrid}>
          <Select
            label="Camera"
            value={deviceId ?? ''}
            aria-label="Camera device"
            onChange={(e) => cameraController.selectDevice(e.target.value || null)}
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
      </section>

      <section className={settingsStyles.section}>
        <span className={`label ${settingsStyles.sectionLabel}`}>Live signals</span>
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
      </section>

      <section className={settingsStyles.section}>
        <span className={`label ${settingsStyles.sectionLabel}`}>RIG control</span>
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
        {rigPresetGesturesEnabled && (
          <div className={styles.controlsGrid}>
            {GESTURE_IDS.map((id) => (
              <Select
                key={id}
                label={GESTURE_LABELS[id]}
                value={rigGestureBindings[id] ?? ''}
                aria-label={`${GESTURE_LABELS[id]} action`}
                onChange={(e) =>
                  setRigGestureBinding(id, (e.target.value || null) as RigGestureAction | null)
                }
              >
                <option value="">Nothing</option>
                {RIG_GESTURE_ACTIONS.map((a) => (
                  <option key={a.value} value={a.value}>
                    {a.label}
                  </option>
                ))}
              </Select>
            ))}
          </div>
        )}
        {synthExpressionEnabled && (
          <div className={styles.controlsGrid}>
            <Select
              label="Expression movement"
              value={synthExpressionSource}
              aria-label="Synth expression movement"
              onChange={(e) => setSynthExpression(true, e.target.value as MotionFeatureId)}
            >
              {MOTION_FEATURES.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
            </Select>
            <Select
              label="Sends"
              value={String(synthExpressionCc)}
              aria-label="Synth expression controller"
              onChange={(e) => setSynthExpression(true, undefined, e.target.value === '1' ? 1 : 11)}
            >
              <option value="11">Expression (CC 11)</option>
              <option value="1">Mod wheel (CC 1)</option>
            </Select>
          </div>
        )}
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
      </section>

      <section className={settingsStyles.section}>
        <span className={`label ${settingsStyles.sectionLabel}`}>THEORY &amp; posture</span>
        <div className={styles.row}>
          <HardwareButton
            size="small"
            label={markingNeck ? 'Cancel neck marking' : 'Mark 4 neck corners'}
            active={markingNeck}
            tone="on"
            disabled={!running}
            onClick={() => {
              setMarkingNeck(!markingNeck)
              // The corners are clicked on the picture, further up.
              if (!markingNeck) previewRef.current?.scrollIntoView({ block: 'nearest' })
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
        <p className={styles.hintText}>
          The marked neck stays where you clicked. Mark it again if you or the guitar move.
        </p>
        {theoryNavEnabled && (
          <p className={styles.hintText}>
            Use your picking hand: open palm or a nod for next, fist for previous, raised hand for
            play or stop, point for a faster tempo.
          </p>
        )}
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
      </section>

      <section className={settingsStyles.section}>
        <span className={`label ${settingsStyles.sectionLabel}`}>MIDI</span>
        <div className={styles.row}>
          <Toggle
            label="Send gestures as MIDI"
            checked={midiEnabled}
            onChange={(on) => setDeviceEnabled(CAMERA_MIDI_DEVICE_ID, on)}
          />
          <HardwareButton
            size="small"
            label="Open MIDI Mappings…"
            onClick={() => {
              closeSettings()
              openManager()
            }}
          />
        </div>
        <p className={styles.hintText}>
          In MIDI Mappings, press Learn and make a gesture to map it. It only changes the rig while
          camera control is armed.
        </p>
        <p className={styles.privacyNote}>
          <strong>On-device only:</strong> Video is processed locally and discarded immediately.
          Nothing is uploaded, and VISUALS scenes only receive numeric motion signals and smoothed
          points — never the camera picture.
        </p>
      </section>
    </>
  )
}
