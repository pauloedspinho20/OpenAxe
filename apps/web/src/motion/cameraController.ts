/**
 * Singleton camera + vision controller (PRD §6.1 M1–M10, §9 A1–A6).
 *
 * - Off by default; loads MediaPipe WASM/models only on first start (M9).
 * - One frame in flight at a time; late frames are dropped so latency never builds up (A2).
 * - Auto quality steps down rate if inference latency exceeds budget (M10).
 * - Stopping camera calls `track.stop()` on every MediaStreamTrack so the OS camera LED turns off (M2).
 * - Video stays on-device; never uploaded, recorded, or exposed to scenes (D6).
 */
import { emitVirtualMidiMessage } from '../midi/midiAccess'
import { getShellKind } from '../native/openaxe'
import { useMidiStore } from '../state/midiStore'
import {
  setLatestFingertips,
  setLatestMotionFrame,
  useMotionStore,
  type CameraDeviceInfo,
} from '../state/motionStore'
import { MediaPipeWorkerBackend } from './mediapipeBackend'
import { MotionEngine } from './motionEngine'
import { NeckDriftMonitor, projectFrettingHand } from './neckTracker'
import { evaluatePosture } from './postureObserver'
import { dispatchRigGesture, dispatchRigMotionFrame } from './rigControl'
import type { GestureId, MotionFrame, QualityLevel, VisionBackend, VisionTask } from './types'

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

export type GestureTriggerListener = (gesture: GestureId, frame: MotionFrame) => void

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
  private lastCaptureMs = 0
  private lastUiTickMs = 0
  private frameCount = 0
  private fpsWindowStart = 0
  private slowFrameStreak = 0
  private fastFrameStreak = 0
  private effectiveQuality: Exclude<QualityLevel, 'auto'> = 'medium'
  private readonly gestureListeners = new Set<GestureTriggerListener>()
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
        this.effectiveQuality = state.quality
      }
    })
  }

  /** Test seam: inject a deterministic fake VisionBackend. */
  setBackendFactory(factory: (() => VisionBackend) | null): void {
    this.customBackendFactory = factory
  }

  onGestureTrigger(listener: GestureTriggerListener): () => void {
    this.gestureListeners.add(listener)
    return () => this.gestureListeners.delete(listener)
  }

  /** Attaches the live camera stream to the Camera Setup preview video element (D6: setup only). */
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

  async setRequiredTasks(tasks: VisionTask[]): Promise<void> {
    const unique = [...new Set(tasks)]
    const prev = useMotionStore.getState().activeTasks
    if (unique.length === prev.length && unique.every((t) => prev.includes(t))) return
    useMotionStore.getState().setActiveTasks(unique)
    if (this.backend && this.running) {
      await this.backend.setTasks(unique).catch(() => {})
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

      // Handle unexpected camera unplug gracefully (M2).
      for (const track of stream.getVideoTracks()) {
        track.onended = () => {
          if (this.running) {
            this.stop()
            useMotionStore.getState().setStatus('error', 'Camera was disconnected.')
          }
        }
      }

      const video = document.createElement('video')
      video.muted = true
      video.playsInline = true
      video.srcObject = stream
      await video.play()

      this.stream = stream
      this.video = video
      for (const preview of this.previewVideos) {
        preview.srcObject = stream
        void preview.play().catch(() => {})
      }

      await this.refreshDevices()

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
        tasks: store.activeTasks,
        quality: this.effectiveQuality,
        wasmBaseUrl: resolveSelfHostedUrl('mediapipe/wasm'),
        modelsBaseUrl: resolveSelfHostedUrl('mediapipe/models'),
      })
      useMotionStore.getState().setBackendInfo(initInfo.backend, initInfo.missingModels)

      this.running = true
      this.inFlight = false
      this.frameCount = 0
      this.fpsWindowStart = performance.now()
      this.lastCaptureMs = 0
      this.lastUiTickMs = 0
      this.slowFrameStreak = 0
      this.fastFrameStreak = 0

      useMotionStore.getState().setStatus('running', null)
      this.scheduleNextFrame()
      return true
    } catch (err) {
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

  stop(): void {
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
      for (const track of this.stream.getTracks()) {
        track.onended = null
        track.stop()
      }
      this.stream = null
    }
    this.engine.reset()
    this.neckDrift.reset()
    setLatestMotionFrame(this.engine.emptyFrame(performance.now()))
    setLatestFingertips([])
    const store = useMotionStore.getState()
    store.setStatus('off', null)
    store.setRigArmed(false)
    store.setNeckLost(false)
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

      const motionFrame = this.engine.process(visionFrame)
      setLatestMotionFrame(motionFrame)

      const mState = useMotionStore.getState()

      // Phase 4 (R1–R7): continuous RIG control & synth expression (gated by rigArmed)
      dispatchRigMotionFrame(motionFrame)

      // Phase 4 (R2): during MIDI Learn, if learnOnlyFeature is set, emit ONLY that movement's CC
      if (useMidiStore.getState().learning && mState.learnOnlyFeature) {
        const val = motionFrame.features[mState.learnOnlyFeature] ?? 0
        emitVirtualMidiMessage({
          channel: 0,
          number: 20,
          value: Math.round(val * 127),
          normalizedValue: val,
        })
      }

      // Phase 5 (T1, T2, T6): project fretting hand onto calibrated fretboard & watch for neck drift
      const calKey = mState.deviceId ?? 'default'
      const neckCal = mState.neckCalibrations[calKey] ?? null
      if (neckCal && motionFrame.landmarks.frettingHand) {
        const frettingSide = mState.leftHanded ? 'Right' : 'Left'
        const frettingRaw =
          visionFrame.hands.find((h) => h.handedness === frettingSide) ??
          visionFrame.hands[0] ??
          null
        const tips = projectFrettingHand(frettingRaw, neckCal)
        setLatestFingertips(tips)
        const lost = this.neckDrift.update(tips)
        if (lost !== mState.neckLost) mState.setNeckLost(lost)
      } else {
        setLatestFingertips([])
      }

      // Phase 7 (T8): optional non-medical posture observations against personal baseline
      if (mState.postureObservationsEnabled && mState.postureBaseline) {
        const obs = evaluatePosture(motionFrame.landmarks, mState.postureBaseline)
        if (obs.length !== mState.postureObservations.length) {
          mState.setPostureObservations(obs)
        }
      }

      // Emit triggered gestures (to VISUALS, THEORY, RIG, and virtual Camera MIDI CC — A6).
      for (const gesture of Object.values(motionFrame.gestures)) {
        if (!gesture.triggered) continue
        for (const listener of this.gestureListeners) {
          listener(gesture.id, motionFrame)
        }
        dispatchRigGesture(gesture.id)
        if (!mState.learnOnlyFeature) {
          emitVirtualMidiMessage({
            channel: 0,
            number: CAMERA_GESTURE_CC[gesture.id],
            value: 127,
            normalizedValue: 1,
          })
        }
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
    } catch {
      // Transient frame capture error; continue on next animation frame.
    } finally {
      this.inFlight = false
    }
  }

  private adaptQuality(latencyMs: number): void {
    if (useMotionStore.getState().quality !== 'auto') return
    if (latencyMs > 45) {
      this.slowFrameStreak++
      this.fastFrameStreak = 0
      if (this.slowFrameStreak >= 12) {
        this.slowFrameStreak = 0
        if (this.effectiveQuality === 'high') this.effectiveQuality = 'medium'
        else if (this.effectiveQuality === 'medium') this.effectiveQuality = 'low'
      }
    } else if (latencyMs < 22) {
      this.fastFrameStreak++
      this.slowFrameStreak = 0
      if (this.fastFrameStreak >= 90) {
        this.fastFrameStreak = 0
        if (this.effectiveQuality === 'low') this.effectiveQuality = 'medium'
        else if (this.effectiveQuality === 'medium') this.effectiveQuality = 'high'
      }
    } else {
      this.slowFrameStreak = 0
      this.fastFrameStreak = 0
    }
  }
}

export const cameraController = new CameraController()
