/**
 * Pure animation timeline and device-capability helpers for the PLAYER turntable
 * visualizer. Audiophile turntable kinematics and groove-driven visual sync
 * inspired by rauchg/vinyl (Guillermo Rauch, MIT license), adapted for
 * OpenAxe's live backing-track playback, speed, transpose, meter, and A-B loop.
 */

export interface TurntableInput {
  playing: boolean
  position: number
  duration: number
  speed: number
  semitones: number
  meter: number
  loopStart: number | null
  loopEnd: number | null
  loopEnabled: boolean
}

export interface TurntableState {
  /** Platter & vinyl rotation in radians [0, 2*PI). */
  spinAngle: number
  /** Current angular velocity in rad/s (smooth platter inertia). */
  spinVelocity: number
  /** Tonearm sweep: 0 = parked on rest, 0.22..1.0 = outer..inner groove tracking position/duration. */
  armSweep: number
  /** Cueing lever / stylus drop: 0 = lifted, 1 = seated in groove. */
  armDrop: number
  /** Subtle cantilever/stylus deflection amplitude driven by live audio meter [0, 1]. */
  stylusDeflection: number
  /** Smoothed audio-meter glow energy [0, 1]. */
  glowEnergy: number
  /** Smoothed transposition tint shift [-1, 1] (-12..+12 semitones). */
  pitchHue: number
  /** True when paused and all motion has settled (safe to sleep rAF). */
  settled: boolean
}

export type StageModePref = 'auto' | '3d' | 'simple'

const STAGE_MODE_STORAGE_KEY = 'openaxe:player:stageMode'
const TWO_PI = Math.PI * 2
/** 33 1/3 RPM in rad/s at 1.0x speed. */
const BASE_PLATTER_RAD_PER_SEC = (33.333 / 60) * TWO_PI

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const damp = (cur: number, target: number, lambda: number, dt: number) =>
  cur + (target - cur) * (1 - Math.exp(-lambda * dt))

export function createTurntableState(): TurntableState {
  return {
    spinAngle: 0,
    spinVelocity: 0,
    armSweep: 0,
    armDrop: 0,
    stylusDeflection: 0,
    glowEnergy: 0,
    pitchHue: 0,
    settled: true,
  }
}

export function stepTurntableState(
  state: TurntableState,
  input: TurntableInput,
  rawDt: number,
): TurntableState {
  const dt = clamp(rawDt, 0, 0.05)
  const safeSpeed = clamp(Number.isFinite(input.speed) ? input.speed : 1, 0.25, 2)
  const safePos = Math.max(0, Number.isFinite(input.position) ? input.position : 0)
  const safeDur = Math.max(0, Number.isFinite(input.duration) ? input.duration : 0)

  const targetSpinVel = input.playing ? BASE_PLATTER_RAD_PER_SEC * safeSpeed : 0
  const spinVelocity = damp(state.spinVelocity, targetSpinVel, input.playing ? 5 : 3.2, dt)
  const spinAngle = (state.spinAngle + spinVelocity * dt) % TWO_PI

  const progress = safeDur > 0 ? clamp(safePos / safeDur, 0, 1) : 0
  const targetArmSweep = input.playing || safePos > 0 ? 0.22 + progress * 0.78 : 0
  const armSweep = damp(state.armSweep, targetArmSweep, 6, dt)

  const targetArmDrop = input.playing ? 1 : 0
  const armDrop = damp(state.armDrop, targetArmDrop, input.playing ? 8 : 5, dt)

  const safeMeter = clamp(Number.isFinite(input.meter) ? input.meter : 0, 0, 1)
  const targetStylus = input.playing ? safeMeter : 0
  const stylusDeflection = damp(state.stylusDeflection, targetStylus, 14, dt)

  const targetGlow = input.playing ? safeMeter : 0
  const glowEnergy = damp(state.glowEnergy, targetGlow, 10, dt)

  const targetPitch = clamp((Number.isFinite(input.semitones) ? input.semitones : 0) / 12, -1, 1)
  const pitchHue = damp(state.pitchHue, targetPitch, 6, dt)

  const settled =
    !input.playing &&
    spinVelocity < 0.005 &&
    armDrop < 0.005 &&
    glowEnergy < 0.005 &&
    stylusDeflection < 0.005 &&
    Math.abs(armSweep - targetArmSweep) < 0.005 &&
    Math.abs(pitchHue - targetPitch) < 0.005

  return {
    spinAngle,
    spinVelocity,
    armSweep,
    armDrop,
    stylusDeflection,
    glowEnergy,
    pitchHue,
    settled,
  }
}

export function loadStageModePref(): StageModePref {
  try {
    const v =
      typeof localStorage === 'undefined' ? null : localStorage.getItem(STAGE_MODE_STORAGE_KEY)
    return v === '3d' || v === 'simple' || v === 'auto' ? v : 'auto'
  } catch {
    return 'auto'
  }
}

export function saveStageModePref(mode: StageModePref): void {
  try {
    localStorage.setItem(STAGE_MODE_STORAGE_KEY, mode)
  } catch {
    // Private mode / quota: ignore.
  }
}

/**
 * Returns true on reduced-motion, low-core/low-RAM/save-data devices, or
 * environments without WebGL support so the Player defaults to the lightweight 2D stage.
 */
export function detectSimpleDevice(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return true
  try {
    if (
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      return true
    }
  } catch {
    // Ignore matchMedia errors.
  }
  const nav =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & {
          deviceMemory?: number
          connection?: { saveData?: boolean }
        })
      : null
  if (nav) {
    if (typeof nav.hardwareConcurrency === 'number' && nav.hardwareConcurrency <= 2) return true
    if (typeof nav.deviceMemory === 'number' && nav.deviceMemory <= 2) return true
    if (nav.connection?.saveData === true) return true
  }
  try {
    const probe = document.createElement('canvas')
    const gl = probe.getContext('webgl2')
    if (!gl) return true
  } catch {
    return true
  }
  return false
}
