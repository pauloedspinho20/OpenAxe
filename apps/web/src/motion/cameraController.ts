/**
 * Singleton camera + vision controller (PRD §6.1 M1–M10, §9 A1–A6).
 *
 * - Off by default; loads MediaPipe WASM/models only on first start (M9).
 * - One frame in flight at a time; late frames are dropped so latency never builds up (A2).
 * - Auto quality steps down rate if inference latency exceeds budget (M10).
 * - Stopping camera calls `track.stop()` on every MediaStreamTrack so the OS camera LED turns off (M2).
 * - Video stays on-device; never uploaded, recorded, or exposed to scenes (D6).
 */
import { describeVirtualMidi, emitVirtualMidiMessage } from '../midi/midiAccess'
import { getShellKind } from '../native/openaxe'
import {
  setLatestFingertips,
  setLatestMotionFrame,
  useMotionStore,
  type CameraDeviceInfo,
  type MotionState,
} from '../state/motionStore'
import { buildCalibrationFromSamples, CALIBRATABLE_FEATURES } from './calibration'
import { requiredTasksForFeatures } from './features'
import { FRAMING_INTERVAL_MS, FramingMonitor, framingHint, meanBrightness } from './framing'
import { MediaPipeWorkerBackend } from './mediapipeBackend'
import { MotionEngine } from './motionEngine'
import { NeckDriftMonitor, projectFrettingHand } from './neckTracker'
import { evaluatePosture } from './postureObserver'
import { describeRigGesture, dispatchRigGesture, dispatchRigMotionFrame } from './rigControl'
import type {
  GestureId,
  MotionFeatureId,
  MotionFrame,
  QualityLevel,
  VisionBackend,
  VisionBackendStatus,
  VisionFrame,
  VisionTask,
} from './types'

const QUALITY_FPS: Record<Exclude<QualityLevel, 'auto'>, number> = {
  low: 15,
  medium: 24,
  high: 30,
}

const QUALITY_WIDTH: Record<Exclude<QualityLevel, 'auto'>, number> = {
  low: 480,
  medium: 640,
  high: 960,
}

/** Fixed CC numbers for virtual Camera gesture triggers (PRD §9 A6: CC-only, never notes). */
export const CAMERA_GESTURE_CC: Record<GestureId, number> = {
  openPalm: 102,
  fist: 103,
  point: 104,
  headNod: 105,
  raisedHand: 106,
}

/** Detection failures in a row before the user is told tracking stopped. */
const MAX_DETECT_FAILURES = 30

/** The vision models the saved settings need, whatever screen is open (M9). */
export function tasksForSettings(
  s: Pick<
    MotionState,
    | 'rigMappings'
    | 'rigPresetGesturesEnabled'
    | 'synthExpressionEnabled'
    | 'synthExpressionSource'
    | 'theoryNavEnabled'
    | 'postureObservationsEnabled'
    | 'neckCalibrations'
  >,
): VisionTask[] {
  const features: MotionFeatureId[] = s.rigMappings.map((m) => m.featureId)
  if (s.synthExpressionEnabled) features.push(s.synthExpressionSource)
  const tasks = new Set<VisionTask>(features.length > 0 ? requiredTasksForFeatures(features) : [])
  if (s.rigPresetGesturesEnabled || s.theoryNavEnabled) {
    tasks.add('hands')
    tasks.add('face')
  }
  if (s.postureObservationsEnabled) {
    tasks.add('hands')
    tasks.add('pose')
  }
  if (Object.keys(s.neckCalibrations).length > 0) tasks.add('hands')
  return [...tasks]
}

export type GestureTriggerListener = (gesture: GestureId, frame: MotionFrame) => void

/**
 * What a screen would do with a gesture now: the action's name, `null` when the
 * gesture is the screen's but does nothing at the moment, or `undefined` when
 * the screen doesn't use it.
 */
export type GestureDescriber = (gesture: GestureId) => string | null | undefined

function resolveSelfHostedUrl(subpath: string): string {
  const base =
    typeof window !== 'undefined' && window.location
      ? new URL(import.meta.env.BASE_URL ?? './', window.location.href).href
      : 'http://localhost/'
  return new URL(subpath.replace(/^\//, ''), base).href
}

export function isCameraSupported(): boolean {
  if (getShellKind() === 'plugin') return false
  return (
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices) &&
    typeof navigator.mediaDevices.getUserMedia === 'function'
  )
}

function stopTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    track.onended = null
    track.stop()
  }
}

class CameraController {
  private stream: MediaStream | null = null
  private video: HTMLVideoElement | null = null
  private backend: VisionBackend | null = null
  private customBackendFactory: (() => VisionBackend) | null = null
  private readonly engine = new MotionEngine()
  private readonly neckDrift = new NeckDriftMonitor()
  private rafId: number | null = null
  private inFlight = false
  private running = false
  /** Changes on every start and stop, so a start that was cancelled can tell. */
  private session = 0
  private starting: Promise<boolean> | null = null
  private detectFailures = 0
  private readonly taskRequests = new Map<string, readonly VisionTask[]>()
  private calibrationSamples: Partial<Record<MotionFeatureId, number[]>> | null = null
  private lastCaptureMs = 0
  private lastUiTickMs = 0
  private frameCount = 0
  private fpsWindowStart = 0
  private slowFrameStreak = 0
  private fastFrameStreak = 0
  private effectiveQuality: Exclude<QualityLevel, 'auto'> = 'medium'
  private readonly gestureListeners = new Map<GestureTriggerListener, GestureDescriber | null>()
  private readonly framing = new FramingMonitor()
  private lastFramingMs = 0
  private brightnessCanvas: HTMLCanvasElement | null = null
  private readonly previewVideos = new Set<HTMLVideoElement>()

  constructor() {
    useMotionStore.subscribe((state, prev) => {
      if (
        state.leftHanded !== prev.leftHanded ||
        state.lostBehavior !== prev.lostBehavior ||
        state.calibration !== prev.calibration ||
        state.gestureHoldMs !== prev.gestureHoldMs ||
        state.gestureCooldownMs !== prev.gestureCooldownMs
      ) {
        this.engine.configure({
          leftHanded: state.leftHanded,
          lostBehavior: state.lostBehavior,
          calibration: state.calibration,
          holdMs: state.gestureHoldMs,
          cooldownMs: state.gestureCooldownMs,
        })
      }
      if (state.quality !== prev.quality && state.quality !== 'auto') {
        this.setEffectiveQuality(state.quality)
      }
      if (
        state.rigMappings !== prev.rigMappings ||
        state.rigPresetGesturesEnabled !== prev.rigPresetGesturesEnabled ||
        state.synthExpressionEnabled !== prev.synthExpressionEnabled ||
        state.synthExpressionSource !== prev.synthExpressionSource ||
        state.theoryNavEnabled !== prev.theoryNavEnabled ||
        state.postureObservationsEnabled !== prev.postureObservationsEnabled ||
        state.neckCalibrations !== prev.neckCalibrations
      ) {
        this.updateTasks()
      }
    })
    this.updateTasks()
  }

  /** Test seam: inject a deterministic fake VisionBackend. */
  setBackendFactory(factory: (() => VisionBackend) | null): void {
    this.customBackendFactory = factory
  }

  /**
   * Listens for gestures. A screen that acts on them also passes `describe`:
   * a gesture it claims there no longer reaches the rig, so one movement never
   * does two things.
   */
  onGestureTrigger(listener: GestureTriggerListener, describe?: GestureDescriber): () => void {
    this.gestureListeners.set(listener, describe ?? null)
    return () => this.gestureListeners.delete(listener)
  }

  private claimGesture(gesture: GestureId): { claimed: boolean; action: string | null } {
    let claimed = false
    for (const describe of this.gestureListeners.values()) {
      const action = describe?.(gesture)
      if (action) return { claimed: true, action }
      if (action === null) claimed = true
    }
    return { claimed, action: null }
  }

  /** Sends a finished gesture to the screen that uses it, or else to the rig. */
  dispatchGesture(gesture: GestureId, motionFrame: MotionFrame): void {
    // Asked first: the action may change what the screen does with it.
    const { claimed } = this.claimGesture(gesture)
    for (const listener of [...this.gestureListeners.keys()]) {
      listener(gesture, motionFrame)
    }
    if (!claimed) dispatchRigGesture(gesture)
    emitVirtualMidiMessage({
      channel: 0,
      number: CAMERA_GESTURE_CC[gesture],
      value: 127,
      normalizedValue: 1,
      // R4: the camera only changes the sound once it is armed, and not
      // with a gesture the screen has just used.
      rigAllowed: useMotionStore.getState().rigArmed && !claimed,
    })
  }

  /** What a gesture would do now, or null when it does nothing. */
  describeGesture(gesture: GestureId): string | null {
    const { claimed, action } = this.claimGesture(gesture)
    if (claimed) return action
    return (
      describeRigGesture(gesture) ??
      (useMotionStore.getState().rigArmed ? describeVirtualMidi(CAMERA_GESTURE_CC[gesture]) : null)
    )
  }

  /** Attaches the live camera stream to a preview video: Settings → Camera or the floating camera window (D6). */
  attachPreviewVideo(el: HTMLVideoElement | null): void {
    if (!el) return
    this.previewVideos.add(el)
    if (this.stream) {
      el.srcObject = this.stream
      void el.play().catch(() => {})
    }
  }

  detachPreviewVideo(el: HTMLVideoElement | null): void {
    if (!el) return
    this.previewVideos.delete(el)
    el.srcObject = null
  }

  async refreshDevices(): Promise<CameraDeviceInfo[]> {
    if (!isCameraSupported() || !navigator.mediaDevices.enumerateDevices) {
      useMotionStore.getState().setAvailableDevices([])
      return []
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices()
      const cameras: CameraDeviceInfo[] = devices
        .filter((d) => d.kind === 'videoinput')
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: d.label || `Camera ${idx + 1}`,
        }))
      useMotionStore.getState().setAvailableDevices(cameras)
      return cameras
    } catch {
      return []
    }
  }

  /**
   * Asks for the models a screen needs while it is open; `null` withdraws it.
   * What runs is the union of every request and of the saved settings, so one
   * screen can't switch off a model another one depends on.
   */
  requestTasks(owner: string, tasks: readonly VisionTask[] | null): void {
    if (tasks && tasks.length > 0) this.taskRequests.set(owner, tasks)
    else this.taskRequests.delete(owner)
    this.updateTasks()
  }

  private updateTasks(): void {
    const wanted = new Set<VisionTask>(tasksForSettings(useMotionStore.getState()))
    for (const tasks of this.taskRequests.values()) for (const t of tasks) wanted.add(t)
    const next: VisionTask[] = wanted.size > 0 ? [...wanted] : ['hands', 'face']
    const prev = useMotionStore.getState().activeTasks
    if (next.length === prev.length && next.every((t) => prev.includes(t))) return
    useMotionStore.getState().setActiveTasks(next)
    this.sendTasks(next)
  }

  private sendTasks(tasks: VisionTask[]): void {
    const backend = this.backend
    if (!backend || !this.running) return
    backend
      .setTasks(tasks)
      .then((status) => {
        if (status && this.backend === backend) this.reportBackend(status)
      })
      .catch(() => {})
  }

  private reportBackend(status: VisionBackendStatus): void {
    useMotionStore
      .getState()
      .setBackendInfo(
        status.backend,
        status.missingModels,
        status.errors.length > 0 ? status.errors.join('; ') : null,
      )
  }

  /** Starts learning the player's own range of movement (M6). */
  beginCalibration(): void {
    this.calibrationSamples = {}
  }

  /** Stores the learned ranges. Returns how many signals moved enough to learn. */
  finishCalibration(): number {
    const learned = buildCalibrationFromSamples(this.calibrationSamples ?? {})
    this.calibrationSamples = null
    const store = useMotionStore.getState()
    store.setCalibration({ ...store.calibration, ...learned })
    return Object.keys(learned).length
  }

  private sampleForCalibration(): void {
    if (!this.calibrationSamples) return
    const raw = this.engine.rawFeatures
    for (const id of CALIBRATABLE_FEATURES) {
      const value = raw[id]
      if (value !== undefined) (this.calibrationSamples[id] ??= []).push(value)
    }
  }

  async start(deviceIdOverride?: string | null): Promise<boolean> {
    if (getShellKind() === 'plugin') {
      useMotionStore.getState().setStatus('error', 'Camera control is not supported in the plugin.')
      return false
    }
    if (!isCameraSupported()) {
      useMotionStore
        .getState()
        .setStatus('error', 'Camera access is not available in this browser or environment.')
      return false
    }
    if (this.running) return true
    if (this.starting) return this.starting

    const attempt = this.open(deviceIdOverride)
    this.starting = attempt
    try {
      return await attempt
    } finally {
      if (this.starting === attempt) this.starting = null
    }
  }

  private async open(deviceIdOverride?: string | null): Promise<boolean> {
    const session = ++this.session
    // Stop pressed while the permission prompt or the models were loading.
    const cancelled = () => session !== this.session
    let opened: MediaStream | null = null

    const store = useMotionStore.getState()
    const targetDeviceId = deviceIdOverride !== undefined ? deviceIdOverride : store.deviceId
    store.setStatus('starting', null)

    this.effectiveQuality = store.quality === 'auto' ? 'medium' : store.quality
    const width = QUALITY_WIDTH[this.effectiveQuality]

    try {
      const videoConstraints: MediaTrackConstraints = {
        width: { ideal: width },
        height: { ideal: Math.round((width * 9) / 16) },
        frameRate: { ideal: 30, max: 30 },
        ...(targetDeviceId ? { deviceId: { exact: targetDeviceId } } : { facingMode: 'user' }),
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraints,
        audio: false,
      })
      opened = stream
      if (cancelled()) {
        stopTracks(stream)
        return false
      }

      // Handle unexpected camera unplug gracefully (M2).
      for (const track of stream.getVideoTracks()) {
        track.onended = () => {
          if (this.stream === stream) {
            this.stop()
            useMotionStore.getState().setStatus('error', 'Camera was disconnected.')
          }
        }
      }

      const video = document.createElement('video')
      video.muted = true
      video.playsInline = true
      video.srcObject = stream
      this.stream = stream
      await video.play()
      if (cancelled()) {
        stopTracks(stream)
        return false
      }

      this.video = video
      for (const preview of this.previewVideos) {
        preview.srcObject = stream
        void preview.play().catch(() => {})
      }

      await this.refreshDevices()
      if (cancelled()) return false

      // Initialize engine & backend lazily on first start (M9).
      this.engine.configure({
        leftHanded: store.leftHanded,
        lostBehavior: store.lostBehavior,
        calibration: store.calibration,
        holdMs: store.gestureHoldMs,
        cooldownMs: store.gestureCooldownMs,
      })
      this.engine.reset()

      const backend = this.customBackendFactory
        ? this.customBackendFactory()
        : new MediaPipeWorkerBackend()
      this.backend = backend

      const initInfo = await backend.init({
        tasks: useMotionStore.getState().activeTasks,
        quality: this.effectiveQuality,
        wasmBaseUrl: resolveSelfHostedUrl('mediapipe/wasm'),
        modelsBaseUrl: resolveSelfHostedUrl('mediapipe/models'),
      })
      if (cancelled()) return false
      this.reportBackend(initInfo)

      this.running = true
      this.detectFailures = 0
      this.inFlight = false
      this.frameCount = 0
      this.fpsWindowStart = performance.now()
      this.lastCaptureMs = 0
      this.lastUiTickMs = 0
      this.slowFrameStreak = 0
      this.fastFrameStreak = 0

      useMotionStore.getState().setStatus('running', null)
      // Models asked for while these were loading.
      this.sendTasks(useMotionStore.getState().activeTasks)
      this.scheduleNextFrame()
      return true
    } catch (err) {
      if (opened) stopTracks(opened)
      if (cancelled()) return false
      this.stop()
      const msg =
        err instanceof DOMException && err.name === 'NotAllowedError'
          ? 'Camera permission was denied. Allow camera access in your browser or OS settings and try again.'
          : err instanceof DOMException && err.name === 'NotFoundError'
            ? 'No camera was found on this device.'
            : err instanceof Error
              ? err.message
              : String(err)
      useMotionStore.getState().setStatus('error', msg)
      return false
    }
  }

  /** Changes camera, restarting if it is on. `null` is the system default. */
  selectDevice(deviceId: string | null): void {
    const { status, setDeviceId } = useMotionStore.getState()
    setDeviceId(deviceId)
    if (status !== 'running' && status !== 'starting') return
    this.stop()
    void this.start(deviceId)
  }

  stop(): void {
    this.session++
    this.starting = null
    this.calibrationSamples = null
    this.running = false
    this.inFlight = false
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
    if (this.backend) {
      this.backend.dispose()
      this.backend = null
    }
    if (this.video) {
      this.video.pause()
      this.video.srcObject = null
      this.video = null
    }
    for (const preview of this.previewVideos) {
      preview.srcObject = null
    }
    if (this.stream) {
      stopTracks(this.stream)
      this.stream = null
    }
    this.engine.reset()
    this.neckDrift.reset()
    this.framing.reset()
    this.lastFramingMs = 0
    setLatestMotionFrame(this.engine.emptyFrame(performance.now()))
    setLatestFingertips([])
    const store = useMotionStore.getState()
    store.setStatus('off', null)
    store.setRigArmed(false)
    store.setNeckLost(false)
    store.setFramingHint(null)
    store.setPostureObservations([])
    store.setTelemetry(0, 0, this.effectiveQuality)
    store.bumpUiTick()
  }

  private scheduleNextFrame(): void {
    if (!this.running) return
    this.rafId = requestAnimationFrame((now) => {
      this.rafId = null
      if (!this.running) return
      void this.tick(now)
      this.scheduleNextFrame()
    })
  }

  private async tick(now: number): Promise<void> {
    if (!this.running || this.inFlight || !this.video || !this.backend) return
    if (this.video.readyState < 2 || this.video.videoWidth === 0) return

    const minIntervalMs = 1000 / QUALITY_FPS[this.effectiveQuality]
    if (now - this.lastCaptureMs < minIntervalMs) return

    this.inFlight = true
    this.lastCaptureMs = now
    const startMs = performance.now()

    try {
      const bitmap = await createImageBitmap(this.video)
      if (!this.running || !this.backend) {
        bitmap.close()
        return
      }
      const visionFrame = await this.backend.detect(bitmap, startMs)
      if (!this.running) return

      this.detectFailures = 0
      const motionFrame = this.engine.process(visionFrame)
      this.sampleForCalibration()
      setLatestMotionFrame(motionFrame)
      this.checkFraming(visionFrame, now)

      const mState = useMotionStore.getState()

      // Phase 4 (R1–R7): continuous RIG control & synth expression (gated by rigArmed)
      dispatchRigMotionFrame(motionFrame)

      // Phase 5 (T1, T2, T6): project fretting hand onto calibrated fretboard & watch for neck drift
      const calKey = mState.deviceId ?? 'default'
      const neckCal = mState.neckCalibrations[calKey] ?? null
      if (neckCal && motionFrame.landmarks.frettingHand) {
        const tips = projectFrettingHand(
          motionFrame.landmarks.frettingHand,
          motionFrame.frettingScore,
          neckCal,
        )
        setLatestFingertips(tips)
        const lost = this.neckDrift.update(tips)
        if (lost !== mState.neckLost) mState.setNeckLost(lost)
      } else {
        setLatestFingertips([])
      }

      // Phase 7 (T8): optional non-medical posture observations against personal baseline
      if (mState.postureObservationsEnabled && mState.postureBaseline) {
        const obs = evaluatePosture(
          motionFrame.landmarks,
          mState.postureBaseline,
          motionFrame.aspect,
        )
        const ids = (list: readonly { id: string }[]) => list.map((o) => o.id).join()
        if (ids(obs) !== ids(mState.postureObservations)) {
          mState.setPostureObservations(obs)
        }
      }

      // Emit triggered gestures (to VISUALS, THEORY, RIG, and virtual Camera MIDI CC — A6).
      for (const gesture of Object.values(motionFrame.gestures)) {
        if (!gesture.triggered) continue
        this.dispatchGesture(gesture.id, motionFrame)
      }

      const latencyMs = performance.now() - startMs
      this.adaptQuality(latencyMs)

      this.frameCount++
      const windowElapsed = now - this.fpsWindowStart
      if (windowElapsed >= 1000) {
        const fps = Math.round((this.frameCount * 1000) / windowElapsed)
        this.frameCount = 0
        this.fpsWindowStart = now
        useMotionStore.getState().setTelemetry(fps, Math.round(latencyMs), this.effectiveQuality)
      }
      if (now - this.lastUiTickMs >= 100) {
        this.lastUiTickMs = now
        useMotionStore.getState().bumpUiTick()
      }
    } catch (err) {
      // One bad frame is nothing; a run of them means tracking has stopped.
      if (this.running && ++this.detectFailures === MAX_DETECT_FAILURES) {
        const store = useMotionStore.getState()
        store.setBackendInfo(
          store.backendName,
          store.missingModels,
          err instanceof Error ? err.message : String(err),
        )
      }
    } finally {
      this.inFlight = false
    }
  }

  /** Looks for reasons tracking may be poor: light, distance, hands in view (M1). */
  private checkFraming(frame: VisionFrame, now: number): void {
    if (now - this.lastFramingMs < FRAMING_INTERVAL_MS) return
    this.lastFramingMs = now
    const store = useMotionStore.getState()
    const hint = this.framing.update(
      framingHint(frame, this.measureBrightness(), store.activeTasks),
    )
    if (hint !== store.framingHint) store.setFramingHint(hint)
  }

  private measureBrightness(): number | null {
    if (!this.video) return null
    const canvas = (this.brightnessCanvas ??= document.createElement('canvas'))
    canvas.width = 32
    canvas.height = 18
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return null
    ctx.drawImage(this.video, 0, 0, 32, 18)
    return meanBrightness(ctx.getImageData(0, 0, 32, 18).data)
  }

  private setEffectiveQuality(quality: Exclude<QualityLevel, 'auto'>): void {
    this.effectiveQuality = quality
    const width = QUALITY_WIDTH[quality]
    for (const track of this.stream?.getVideoTracks() ?? []) {
      track
        .applyConstraints?.({
          width: { ideal: width },
          height: { ideal: Math.round((width * 9) / 16) },
        })
        .catch(() => {}) // Keeps the size it has; the frame rate still follows.
    }
  }

  private adaptQuality(latencyMs: number): void {
    if (useMotionStore.getState().quality !== 'auto') return
    if (latencyMs > 45) {
      this.slowFrameStreak++
      this.fastFrameStreak = 0
      if (this.slowFrameStreak >= 12) {
        this.slowFrameStreak = 0
        if (this.effectiveQuality === 'high') this.setEffectiveQuality('medium')
        else if (this.effectiveQuality === 'medium') this.setEffectiveQuality('low')
      }
    } else if (latencyMs < 22) {
      this.fastFrameStreak++
      this.slowFrameStreak = 0
      if (this.fastFrameStreak >= 90) {
        this.fastFrameStreak = 0
        if (this.effectiveQuality === 'low') this.setEffectiveQuality('medium')
        else if (this.effectiveQuality === 'medium') this.setEffectiveQuality('high')
      }
    } else {
      this.slowFrameStreak = 0
      this.fastFrameStreak = 0
    }
  }
}

export const cameraController = new CameraController()
