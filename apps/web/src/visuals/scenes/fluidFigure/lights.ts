/** The studio around the Fluid Figure: ten drifting colour panels (see ./definition.ts for credit). */
import * as THREE from 'three'

import type { ParamReader } from '../../sceneParams'
import { PANELS } from './figure'

const DEG = Math.PI / 180
const WHITE = new THREE.Color(0.9, 0.97, 1)
const PALETTE_KEYS = ['lightA', 'lightB', 'lightC', 'lightD', 'lightE'] as const
/** Palette index per beat. */
const SEQUENCE = [0, 2, 3, 0, 4, 1, 0, 4] as const

const vec4s = () => PANELS.map(() => new THREE.Vector4())

interface LightInput {
  /** Seconds with the time scale applied. */
  readonly dt: number
  readonly beat: number
  /** 0 dancing, 1 calm. */
  readonly calm: number
  readonly accent: number
}

export class StudioLights {
  readonly uniforms = {
    /** Direction, softness. */
    uPanelDir: { value: vec4s() },
    /** Tangent, half width. */
    uPanelU: { value: vec4s() },
    /** Bitangent, half height. */
    uPanelV: { value: vec4s() },
    uPanelColor: { value: PANELS.map(() => new THREE.Vector3()) },
  }

  private readonly p: ParamReader
  private drift = 0
  private colorPhase = 0
  private readonly base = new THREE.Color()
  private readonly palette = PALETTE_KEYS.map(() => new THREE.Color())
  private readonly danceColor = new THREE.Color()
  private readonly calmColor = new THREE.Color()
  private readonly dir = new THREE.Vector3()
  private readonly u = new THREE.Vector3()
  private readonly v = new THREE.Vector3()
  private readonly spin = new THREE.Quaternion()

  constructor(p: ParamReader) {
    this.p = p
  }

  /** Colour at a moment of the sequence; `fade` is the part of a step spent crossfading. */
  private sequence(target: THREE.Color, step: number, slot: number, fade: number) {
    const n = SEQUENCE.length
    const index = Math.floor(step)
    const at = (i: number) => this.palette[SEQUENCE[(((i + slot * 3) % n) + n) % n]!]!
    const mix = THREE.MathUtils.smoothstep(step - index, 0, fade)
    return target.copy(at(index - 1)).lerp(at(index), mix)
  }

  update({ dt, beat, calm, accent }: LightInput) {
    const { p, dir, u, v, spin, uniforms } = this
    const drifting = p.num('lightDrift')
    this.drift += dt * 0.22 * drifting
    this.colorPhase += dt / p.num('colorTime')
    this.base.set(p.str('lightBase'))
    PALETTE_KEYS.forEach((key, i) => this.palette[i]!.set(p.str(key)))

    const { drift } = this
    const step = beat / (Number(p.str('colorBeats')) || 1)
    const gain = p.num('lightIntensity') * (1 + p.num('beatPulse') * (accent - 0.4))
    PANELS.forEach((panel, i) => {
      const az = panel.az * DEG + 0.45 * Math.sin(drift * (1 + 0.13 * i) + i * 1.7) * drifting
      const el = panel.el * DEG + 0.22 * Math.sin(drift * (1.3 + 0.09 * i) + i * 2.9) * drifting
      // 0, 0 points away from the camera.
      dir.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el))
      u.set(Math.cos(az), 0, Math.sin(az))
      v.crossVectors(dir, u)
      if (v.y < 0) v.negate()
      spin.setFromAxisAngle(dir, 0.35 * Math.sin(drift * 0.9 + i * 2.1))
      u.applyQuaternion(spin)
      v.applyQuaternion(spin)
      const soft = Math.max(panel.soft * p.num('lightSoftness'), 0.004)
      uniforms.uPanelDir.value[i]!.set(dir.x, dir.y, dir.z, soft)
      uniforms.uPanelU.value[i]!.set(u.x, u.y, u.z, panel.w)
      uniforms.uPanelV.value[i]!.set(v.x, v.y, v.z, panel.h)

      let color = panel.slot === -2 ? WHITE : this.base
      if (panel.slot >= 0) {
        // Dancing: a quick change on the beat. Calm: a slow crossfade, each panel in its own time.
        color = this.sequence(this.danceColor, step, panel.slot, 0.35)
        if (calm > 0) {
          const slow = this.sequence(this.calmColor, this.colorPhase + i * 0.37, panel.slot, 0.8)
          color.lerp(slow, calm)
        }
      }
      uniforms.uPanelColor.value[i]!.set(color.r, color.g, color.b).multiplyScalar(
        panel.gain * gain,
      )
    })
  }
}
