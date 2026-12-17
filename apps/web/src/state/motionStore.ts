import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type {
  LostTrackingBehavior,
  MotionCalibrationMap,
  MotionFeatureId,
  MotionFrame,
  QualityLevel,
  VisionTask,
} from '../motion/types'
import { emptyMotionFeatures } from '../motion/features'
import { emptyGestureStates } from '../motion/gestures'

export type CameraStatus = 'off' | 'starting' | 'running' | 'error'

export interface CameraDeviceInfo {
  deviceId: string
  label: string
}

/**
 * Mutable high-frequency frame holder so 60fps consumers (VisualsEngine, preview canvas)
 * read the latest smoothed motion features & landmarks with zero React re-render overhead.
 */
let latestMotionFrame: MotionFrame = {
  timestampMs: 0,
  active: false,
  confidence: 0,
  features: emptyMotionFeatures(),
  gestures: emptyGestureStates(),
  landmarks: {
    frettingHand: null,
    pickingHand: null,
    headCenter: null,
    shoulders: null,
  },
}

export function getLatestMotionFrame(): Readonly<MotionFrame> {
  return latestMotionFrame
}

export function setLatestMotionFrame(frame: MotionFrame): void {
  latestMotionFrame = frame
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

  // ── Ephemeral session state ────────────────────────────────────────────────
  status: CameraStatus
  error: string | null
  missingModels: string[]
  backendName: string | null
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
  setQuality: (quality: QualityLevel) => void
  setLostBehavior: (behavior: LostTrackingBehavior) => void
  setGestureTiming: (holdMs: number, cooldownMs: number) => void
  setCalibration: (calibration: MotionCalibrationMap) => void
  clearCalibration: (featureId?: MotionFeatureId) => void

  setStatus: (status: CameraStatus, error?: string | null) => void
  setBackendInfo: (backendName: string | null, missingModels?: string[]) => void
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

      status: 'off',
      error: null,
      missingModels: [],
      backendName: null,
      availableDevices: [],
      activeTasks: ['hands', 'face'],
      effectiveQuality: 'medium',
      fps: 0,
      latencyMs: 0,
      uiTick: 0,

      setDeviceId: (deviceId) => set({ deviceId }),
      setMirrored: (mirrored) => set({ mirrored }),
      setLeftHanded: (leftHanded) => set({ leftHanded }),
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

      setStatus: (status, error = null) => set({ status, error }),
      setBackendInfo: (backendName, missingModels = []) => set({ backendName, missingModels }),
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
      }),
    },
  ),
)
