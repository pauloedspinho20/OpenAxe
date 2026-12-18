import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { toast } from '@openaxe/ui'
import type {
  GestureId,
  LostTrackingBehavior,
  MotionCalibrationMap,
  MotionFeatureId,
  MotionFrame,
  QualityLevel,
  VisionTask,
} from '../motion/types'
import { restMotionFeatures } from '../motion/calibration'
import { emptyGestureStates } from '../motion/gestures'
import type { CameraRigMapping, RigGestureAction } from '../motion/rigControl'
import type { NeckCalibration, ProjectedFingertip } from '../motion/neckTracker'
import type { FramingHint } from '../motion/framing'
import type { PostureBaseline, PostureObservation } from '../motion/postureObserver'

export type CameraStatus = 'off' | 'starting' | 'running' | 'error'

export interface CameraDeviceInfo {
  deviceId: string
  label: string
}

/**
 * Mutable high-frequency frame holder so 60fps consumers (VisualsEngine, preview canvas,
 * THEORY FretNeck overlay) read the latest smoothed motion features & landmarks with zero
 * React re-render overhead.
 */
let latestMotionFrame: MotionFrame = {
  timestampMs: 0,
  active: false,
  confidence: 0,
  frettingScore: 0,
  aspect: 1,
  features: restMotionFeatures(),
  gestures: emptyGestureStates(),
  landmarks: {
    frettingHand: null,
    pickingHand: null,
    headCenter: null,
    shoulders: null,
  },
}

let latestFingertips: ProjectedFingertip[] = []

export function getLatestMotionFrame(): Readonly<MotionFrame> {
  return latestMotionFrame
}

export function setLatestMotionFrame(frame: MotionFrame): void {
  latestMotionFrame = frame
}

export function getLatestFingertips(): readonly ProjectedFingertip[] {
  return latestFingertips
}

export function setLatestFingertips(tips: ProjectedFingertip[]): void {
  latestFingertips = tips
}

export interface CameraWindowRect {
  x: number
  y: number
  width: number
}

export interface MotionState {
  // ── Persisted user preferences (PRD §9 A8: never frames, landmarks, or face data) ──
  deviceId: string | null
  mirrored: boolean
  leftHanded: boolean
  quality: QualityLevel
  lostBehavior: LostTrackingBehavior
  gestureHoldMs: number
  gestureCooldownMs: number
  calibration: MotionCalibrationMap
  /** The floating camera window opens with the camera (header button menu). */
  windowEnabled: boolean
  /** Where the floating camera window was left, in CSS pixels. */
  windowRect: CameraWindowRect | null

  // ── Phase 4: RIG control (R1–R7) ───────────────────────────────────────────
  /** Armed per session (never persisted — PRD §6.4 R4). */
  rigArmed: boolean
  /** Preset/scene gesture switching — off until user enables it (R3). */
  rigPresetGesturesEnabled: boolean
  rigMappings: CameraRigMapping[]
  rigGestureBindings: Partial<Record<GestureId, RigGestureAction>>
  /** Synth expression CC forwarding (R7). */
  synthExpressionEnabled: boolean
  synthExpressionSource: MotionFeatureId
  synthExpressionCc: 1 | 11

  // ── Phase 5 & 6: THEORY neck calibration & navigation (T1–T7, G2) ──────────
  /** Stored per camera device id (or 'default'). */
  neckCalibrations: Record<string, NeckCalibration>
  theoryNavEnabled: boolean
  neckLost: boolean

  // ── Phase 7: Posture & technique observations (T8, off by default) ─────────
  postureObservationsEnabled: boolean
  postureBaseline: PostureBaseline | null
  postureObservations: PostureObservation[]

  // ── Ephemeral session state ────────────────────────────────────────────────
  status: CameraStatus
  error: string | null
  missingModels: string[]
  /** Why tracking isn't working although the camera is on. */
  trackingError: string | null
  backendName: string | null
  /** What would help the camera see the player better (M1). */
  framingHint: FramingHint | null
  availableDevices: CameraDeviceInfo[]
  activeTasks: VisionTask[]
  effectiveQuality: Exclude<QualityLevel, 'auto'>
  fps: number
  latencyMs: number
  /** Incremented at ~10 Hz while running for UI meters without thrashing 60fps loops. */
  uiTick: number

  // ── Actions ────────────────────────────────────────────────────────────────
  setDeviceId: (deviceId: string | null) => void
  setMirrored: (mirrored: boolean) => void
  setLeftHanded: (leftHanded: boolean) => void
  setWindowEnabled: (windowEnabled: boolean) => void
  setWindowRect: (windowRect: CameraWindowRect | null) => void
  setQuality: (quality: QualityLevel) => void
  setLostBehavior: (behavior: LostTrackingBehavior) => void
  setGestureTiming: (holdMs: number, cooldownMs: number) => void
  setCalibration: (calibration: MotionCalibrationMap) => void
  clearCalibration: (featureId?: MotionFeatureId) => void

  setRigArmed: (armed: boolean) => void
  panicDisarmRig: () => void
  setRigPresetGesturesEnabled: (enabled: boolean) => void
  upsertRigMapping: (mapping: CameraRigMapping) => void
  removeRigMapping: (id: string) => void
  clearRigMappings: () => void
  setRigGestureBinding: (gesture: GestureId, action: RigGestureAction | null) => void
  setSynthExpression: (enabled: boolean, source?: MotionFeatureId, cc?: 1 | 11) => void

  setNeckCalibration: (cameraKey: string, cal: NeckCalibration) => void
  clearNeckCalibration: (cameraKey: string) => void
  setTheoryNavEnabled: (enabled: boolean) => void
  setNeckLost: (lost: boolean) => void

  setPostureObservationsEnabled: (enabled: boolean) => void
  setPostureBaseline: (baseline: PostureBaseline | null) => void
  setPostureObservations: (obs: PostureObservation[]) => void

  setStatus: (status: CameraStatus, error?: string | null) => void
  setBackendInfo: (
    backendName: string | null,
    missingModels?: string[],
    trackingError?: string | null,
  ) => void
  setFramingHint: (hint: FramingHint | null) => void
  setAvailableDevices: (devices: CameraDeviceInfo[]) => void
  setActiveTasks: (tasks: VisionTask[]) => void
  setTelemetry: (
    fps: number,
    latencyMs: number,
    effectiveQuality: Exclude<QualityLevel, 'auto'>,
  ) => void
  bumpUiTick: () => void
}

export const useMotionStore = create<MotionState>()(
  persist(
    (set) => ({
      deviceId: null,
      mirrored: true,
      leftHanded: false,
      quality: 'auto',
      lostBehavior: 'rest',
      gestureHoldMs: 550,
      gestureCooldownMs: 1200,
      calibration: {},
      windowEnabled: true,
      windowRect: null,

      rigArmed: false,
      rigPresetGesturesEnabled: false,
      rigMappings: [],
      rigGestureBindings: {
        openPalm: 'nextSlot',
        fist: 'prevSlot',
      },
      synthExpressionEnabled: false,
      synthExpressionSource: 'mouthOpen',
      synthExpressionCc: 11,

      neckCalibrations: {},
      theoryNavEnabled: false,
      neckLost: false,

      postureObservationsEnabled: false,
      postureBaseline: null,
      postureObservations: [],

      status: 'off',
      error: null,
      missingModels: [],
      trackingError: null,
      backendName: null,
      framingHint: null,
      availableDevices: [],
      activeTasks: ['hands', 'face'],
      effectiveQuality: 'medium',
      fps: 0,
      latencyMs: 0,
      uiTick: 0,

      setDeviceId: (deviceId) => set({ deviceId }),
      setMirrored: (mirrored) => set({ mirrored }),
      setLeftHanded: (leftHanded) => set({ leftHanded }),
      setWindowEnabled: (windowEnabled) => set({ windowEnabled }),
      setWindowRect: (windowRect) => set({ windowRect }),
      setQuality: (quality) =>
        set({
          quality,
          effectiveQuality: quality === 'auto' ? 'medium' : quality,
        }),
      setLostBehavior: (lostBehavior) => set({ lostBehavior }),
      setGestureTiming: (gestureHoldMs, gestureCooldownMs) =>
        set({
          gestureHoldMs: Math.max(150, Math.min(2000, Math.round(gestureHoldMs))),
          gestureCooldownMs: Math.max(300, Math.min(5000, Math.round(gestureCooldownMs))),
        }),
      setCalibration: (calibration) => set({ calibration }),
      clearCalibration: (featureId) =>
        set((state) => {
          if (!featureId) return { calibration: {} }
          const { [featureId]: _removed, ...rest } = state.calibration
          return { calibration: rest }
        }),

      setRigArmed: (rigArmed) => set({ rigArmed }),
      panicDisarmRig: () => {
        set({ rigArmed: false })
        toast.info('Camera RIG control disarmed (Panic).')
      },
      setRigPresetGesturesEnabled: (rigPresetGesturesEnabled) => set({ rigPresetGesturesEnabled }),
      upsertRigMapping: (mapping) =>
        set((state) => ({
          rigMappings: [
            ...state.rigMappings.filter(
              (m) =>
                m.id !== mapping.id &&
                !(m.blockId === mapping.blockId && m.paramKey === mapping.paramKey),
            ),
            mapping,
          ],
        })),
      removeRigMapping: (id) =>
        set((state) => ({
          rigMappings: state.rigMappings.filter((m) => m.id !== id),
        })),
      clearRigMappings: () => set({ rigMappings: [] }),
      setRigGestureBinding: (gesture, action) =>
        set((state) => {
          const next = { ...state.rigGestureBindings }
          if (action) next[gesture] = action
          else delete next[gesture]
          return { rigGestureBindings: next }
        }),
      setSynthExpression: (enabled, source, cc) =>
        set((state) => ({
          synthExpressionEnabled: enabled,
          synthExpressionSource: source ?? state.synthExpressionSource,
          synthExpressionCc: cc ?? state.synthExpressionCc,
        })),

      setNeckCalibration: (cameraKey, cal) =>
        set((state) => ({
          neckCalibrations: { ...state.neckCalibrations, [cameraKey]: cal },
          neckLost: false,
        })),
      clearNeckCalibration: (cameraKey) =>
        set((state) => {
          const { [cameraKey]: _removed, ...rest } = state.neckCalibrations
          return { neckCalibrations: rest, neckLost: false }
        }),
      setTheoryNavEnabled: (theoryNavEnabled) => set({ theoryNavEnabled }),
      setNeckLost: (neckLost) => set({ neckLost }),

      setPostureObservationsEnabled: (postureObservationsEnabled) =>
        set({ postureObservationsEnabled }),
      setPostureBaseline: (postureBaseline) => set({ postureBaseline }),
      setPostureObservations: (postureObservations) => set({ postureObservations }),

      setStatus: (status, error = null) => set({ status, error }),
      setBackendInfo: (backendName, missingModels = [], trackingError = null) =>
        set({ backendName, missingModels, trackingError }),
      setFramingHint: (framingHint) => set({ framingHint }),
      setAvailableDevices: (availableDevices) => set({ availableDevices }),
      setActiveTasks: (activeTasks) => set({ activeTasks }),
      setTelemetry: (fps, latencyMs, effectiveQuality) => set({ fps, latencyMs, effectiveQuality }),
      bumpUiTick: () => set((s) => ({ uiTick: (s.uiTick + 1) & 0xffff })),
    }),
    {
      name: 'openaxe:motion',
      partialize: (state) => ({
        deviceId: state.deviceId,
        mirrored: state.mirrored,
        leftHanded: state.leftHanded,
        quality: state.quality,
        lostBehavior: state.lostBehavior,
        gestureHoldMs: state.gestureHoldMs,
        gestureCooldownMs: state.gestureCooldownMs,
        calibration: state.calibration,
        windowEnabled: state.windowEnabled,
        windowRect: state.windowRect,
        rigPresetGesturesEnabled: state.rigPresetGesturesEnabled,
        rigMappings: state.rigMappings,
        rigGestureBindings: state.rigGestureBindings,
        synthExpressionEnabled: state.synthExpressionEnabled,
        synthExpressionSource: state.synthExpressionSource,
        synthExpressionCc: state.synthExpressionCc,
        neckCalibrations: state.neckCalibrations,
        theoryNavEnabled: state.theoryNavEnabled,
        postureObservationsEnabled: state.postureObservationsEnabled,
        postureBaseline: state.postureBaseline,
      }),
    },
  ),
)
