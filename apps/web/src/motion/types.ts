/**
 * Core types for the on-device motion engine (PRD §6.1, §7, §9).
 * Backend-agnostic: landmarks in, motion features + gestures + smoothed points out.
 */

export interface Point3D {
  x: number
  y: number
  z: number
  visibility?: number
}

export interface HandLandmarks {
  /** 21 MediaPipe-style hand landmarks in normalized [0..1] image coordinates. */
  landmarks: Point3D[]
  handedness: 'Left' | 'Right'
  score: number
}

export interface FaceLandmarks {
  /** Face mesh landmarks (subset or full 478 points) in normalized [0..1] coordinates. */
  landmarks: Point3D[]
  /** Named expression blendshape scores in [0..1] (e.g. jawOpen, browOuterUpLeft). */
  blendshapes: Record<string, number>
  /** Head orientation in radians (approximate: yaw left/right, pitch up/down, roll tilt). */
  yaw: number
  pitch: number
  roll: number
  score: number
}

export interface PoseLandmarks {
  /** 33 upper/full body landmarks in normalized [0..1] coordinates. */
  landmarks: Point3D[]
  score: number
}

/** One backend-agnostic vision inference output (PRD §9 A3). */
export interface VisionFrame {
  timestampMs: number
  /**
   * Image width / height. Landmarks are normalized per axis, so a distance
   * across both axes is only right after scaling x by this. Default 1.
   */
  aspect?: number
  hands: HandLandmarks[]
  face: FaceLandmarks | null
  pose: PoseLandmarks | null
}

export type VisionTask = 'hands' | 'face' | 'pose'

export type QualityLevel = 'auto' | 'low' | 'medium' | 'high'

export type LostTrackingBehavior = 'rest' | 'hold'

export type GestureId = 'openPalm' | 'fist' | 'point' | 'headNod' | 'raisedHand'

export interface GestureState {
  id: GestureId
  label: string
  active: boolean
  /** 0..1 hold progress towards triggering (used for on-screen progress ring). */
  progress: number
  /** True on the single frame the gesture fired. */
  triggered: boolean
  lastTriggeredMs: number
}

/** Shipped motion feature IDs (PRD §7) — never rename once shipped. */
export const MOTION_FEATURE_IDS = [
  'headYaw',
  'headPitch',
  'headRoll',
  'headNod',
  'headMotion',
  'mouthOpen',
  'browRaise',
  'leanX',
  'leanForward',
  'shoulderTilt',
  'bodyMotion',
  'strumSpeed',
  'strumHeight',
  'fretHandPosition',
  'fretHandSpread',
  'neckAngle',
  'guitarMotion',
  'handHeight',
  'handX',
  'pinch',
  'handOpen',
  'presence',
] as const

export type MotionFeatureId = (typeof MOTION_FEATURE_IDS)[number]

export type MotionFeatureGroup = 'head' | 'face' | 'body' | 'hands' | 'guitar' | 'general'

export interface MotionFeatureInfo {
  id: MotionFeatureId
  label: string
  group: MotionFeatureGroup
  description: string
  impulse?: boolean
  /** Vision models needed to compute this feature (PRD §6.1 M9). */
  tasks: readonly VisionTask[]
}

export type MotionFeatures = Record<MotionFeatureId, number>

/** Smoothed, privacy-safe keypoints exposed to VISUALS scenes (PRD §6.3 V5, D6). */
export interface SmoothedLandmarks {
  frettingHand: Point3D[] | null
  /** Elbow of the fretting arm (needs the pose model). */
  frettingElbow?: Point3D | null
  pickingHand: Point3D[] | null
  headCenter: Point3D | null
  shoulders: [Point3D, Point3D] | null
}

export interface MotionFrame {
  timestampMs: number
  active: boolean
  confidence: number
  /** Detection score of the fretting hand, 0 when it isn't seen. */
  frettingScore: number
  /** Image width / height (see `VisionFrame.aspect`). */
  aspect: number
  features: MotionFeatures
  gestures: Record<GestureId, GestureState>
  landmarks: SmoothedLandmarks
}

export interface FeatureCalibration {
  min: number
  max: number
  rest: number
}

export type MotionCalibrationMap = Partial<Record<MotionFeatureId, FeatureCalibration>>

export interface MotionEngineOptions {
  leftHanded?: boolean
  lostBehavior?: LostTrackingBehavior
  holdMs?: number
  cooldownMs?: number
  calibration?: MotionCalibrationMap
}

export interface VisionBackendOptions {
  tasks: VisionTask[]
  quality: Exclude<QualityLevel, 'auto'>
  wasmBaseUrl: string
  modelsBaseUrl: string
}

/** What a backend managed to load. */
export interface VisionBackendStatus {
  /** Where inference runs ("GPU", "CPU"), or "unavailable" when nothing loaded. */
  backend: string
  missingModels: string[]
  errors: string[]
}

/** Swappable vision runtime interface (PRD §9 A3). */
export interface VisionBackend {
  init(options: VisionBackendOptions): Promise<VisionBackendStatus>
  detect(source: ImageBitmap, timestampMs: number): Promise<VisionFrame>
  setTasks(tasks: VisionTask[]): Promise<VisionBackendStatus | null>
  dispose(): void
}
