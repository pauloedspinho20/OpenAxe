import { FEATURE_BY_ID, type AudioFeatures, type FeatureId } from './audio/features'
import { follow } from './audio/FeatureEngine'
import { CENTERED_FEATURES } from '../motion/calibration'
import { isMotionFeatureId, MOTION_FEATURE_BY_ID } from '../motion/features'
import type { MotionFeatureId, MotionFrame } from '../motion/types'
import type {
  ModCurve,
  ModSourceId,
  Modulation,
  NumberParam,
  ParamValues,
  SceneParam,
} from './types'

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v)

export const CURVES: readonly { value: ModCurve; label: string }[] = [
  { value: 'linear', label: 'Linear' },
  { value: 'ease', label: 'Ease' },
  { value: 'expo', label: 'Expo' },
  { value: 'gate', label: 'Gate' },
]

export interface ModSourceInfo {
  readonly id: ModSourceId
  readonly label: string
  readonly description: string
  readonly kind: 'audio' | 'motion'
  readonly cyclic?: boolean
}

export function getModSourceInfo(source: ModSourceId): ModSourceInfo {
  if (isMotionFeatureId(source)) {
    const m = MOTION_FEATURE_BY_ID[source]
    return {
      id: m.id,
      label: m.label,
      description: m.description,
      kind: 'motion',
    }
  }
  const a = FEATURE_BY_ID[source as FeatureId]
  return {
    id: a.id,
    label: a.label,
    description: a.description,
    kind: 'audio',
    ...(a.cyclic !== undefined ? { cyclic: a.cyclic } : {}),
  }
}

export function shape(curve: ModCurve, x: number): number {
  const v = clamp01(x)
  switch (curve) {
    case 'ease':
      return v * v * (3 - 2 * v)
    case 'expo':
      return v * v * v
    case 'gate':
      return v > 0.5 ? 1 : 0
    default:
      return v
  }
}

/** Shortest signed distance from a to b on a 0..1 wheel. */
function wrapDelta(a: number, b: number) {
  let d = (b - a) % 1
  if (d > 0.5) d -= 1
  if (d < -0.5) d += 1
  return d
}

/**
 * Scales the audio routes by the scene's Reaction. Camera routes keep their
 * amounts, and a note's place on the wheel is never pushed past it, so notes
 * still land where the scene puts them.
 */
export function scaleReaction(mods: readonly Modulation[], reaction: number): Modulation[] {
  return mods.map((m) => {
    if (isMotionFeatureId(m.source)) return m
    const cyclic = FEATURE_BY_ID[m.source as FeatureId]?.cyclic ?? false
    return { ...m, amount: m.amount * (cyclic ? Math.min(1, reaction) : reaction) }
  })
}

/**
 * Applies audio and motion routes to a scene's base values, once per frame.
 * Motion routes rest at zero effect whenever the camera is off or out of view
 * (PRD §6.3 V2). Keeps per-route smoothing state between frames; drop it with
 * `reset()` when the scene changes.
 */
export class Modulator {
  private readonly state = new Map<string, number>()

  reset() {
    this.state.clear()
  }

  apply(
    params: readonly SceneParam[],
    base: Readonly<ParamValues>,
    mods: readonly Modulation[],
    audio: Readonly<AudioFeatures>,
    dt: number,
    out: ParamValues,
    motion?: Readonly<MotionFrame>,
  ): ParamValues {
    for (const key in out) delete out[key]
    Object.assign(out, base)
    if (mods.length === 0) return out

    const byKey = new Map<string, NumberParam>()
    for (const p of params) if (p.type === 'number' && !p.rebuild) byKey.set(p.key, p)

    for (const m of mods) {
      if (!m.enabled || m.amount === 0) continue
      const p = byKey.get(m.param)
      if (!p) continue

      const isMotion = isMotionFeatureId(m.source)
      const cyclic = isMotion ? false : (FEATURE_BY_ID[m.source as FeatureId]?.cyclic ?? false)
      // PRD §6.3 V2: motion routes rest at zero effect when camera is off or person is out of view.
      // Head, lean and neck angle go both ways from their middle, so sitting
      // straight is zero too and turning the camera on moves nothing.
      const centered = isMotion && CENTERED_FEATURES.has(m.source as MotionFeatureId)
      const raw = isMotion
        ? motion?.active && motion.confidence > 0
          ? centered
            ? (motion.features[m.source as MotionFeatureId] - 0.5) * 2
            : (motion.features[m.source] ?? 0)
          : 0
        : (audio[m.source as FeatureId] ?? 0)

      let s = this.state.get(m.id)
      if (s === undefined) s = raw
      else if (cyclic) {
        const tau = m.attack
        s = tau > 0 ? s + wrapDelta(s, raw) * (1 - Math.exp(-dt / tau)) : raw
        s -= Math.floor(s)
      } else if (raw < 0 || (raw === 0 && s < 0)) {
        // Attack is moving away from zero, on either side of it.
        s = -follow(-s, -raw, dt, m.attack, m.release)
      } else s = follow(s, raw, dt, m.attack, m.release)
      this.state.set(m.id, s)

      // A cyclic source's value already is a position on the wheel: no curve.
      const v = cyclic ? s : s < 0 ? -shape(m.curve, -s) : shape(m.curve, s)
      const current = out[p.key]
      if (typeof current !== 'number') continue
      out[p.key] = current + m.amount * v * (p.max - p.min)
    }

    for (const p of byKey.values()) {
      const v = out[p.key]
      if (typeof v !== 'number') continue
      if (p.wrap) {
        const span = p.max - p.min
        out[p.key] = p.min + ((((v - p.min) % span) + span) % span)
      } else out[p.key] = Math.min(p.max, Math.max(p.min, v))
    }
    return out
  }
}
