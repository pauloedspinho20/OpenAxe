/**
 * Liquid Blobs - one fullscreen ray march through nested glass (see
 * ./definition.ts for credit). Blob centres, the spin and the studio light
 * frames are worked out here once per frame; the shader does the rest.
 */
import * as THREE from 'three'

import { DragSpin } from '../../engine/dragSpin'
import { GlslStage, passMaterial } from '../../engine/glslStage'
import { ParamReader } from '../../sceneParams'
import type { SceneContext, SceneFrame, SceneInstance, ScenePointerEvent } from '../../types'
import { liquidBlobs } from './definition'
import { FRAG, NUM_BLOBS, NUM_INNER, NUM_MID, VERT } from './shaders'

const val = (value = 0) => ({ value })
const vec4s = (n: number) => Array.from({ length: n }, () => new THREE.Vector4())

/** Orthonormal frame looking along a light's direction: columns right, up, forward. */
function lightFrame(x: number, y: number, z: number, up = new THREE.Vector3(0, 1, 0)) {
  const w = new THREE.Vector3(x, y, z).normalize()
  const u = new THREE.Vector3().crossVectors(up, w).normalize()
  const v = new THREE.Vector3().crossVectors(w, u)
  return { value: new THREE.Matrix3().set(u.x, v.x, w.x, u.y, v.y, w.y, u.z, v.z, w.z) }
}

class LiquidBlobs implements SceneInstance {
  private readonly stage: GlslStage
  private readonly canvas: HTMLCanvasElement
  private readonly p: ParamReader
  private readonly spin = new DragSpin()
  private readonly material: THREE.RawShaderMaterial
  private readonly u
  private time = 0

  private readonly spinA = new THREE.Matrix3()
  private readonly spinB = new THREE.Matrix3()
  private readonly drag3 = new THREE.Matrix3()
  private readonly drag4 = new THREE.Matrix4()

  constructor(ctx: SceneContext) {
    this.stage = new GlslStage(ctx.renderer, ctx.width, ctx.height)
    this.canvas = ctx.canvas
    this.p = new ParamReader(liquidBlobs.params, ctx.params)
    this.u = {
      uResolution: { value: new THREE.Vector2(this.stage.width, this.stage.height) },
      uTime: val(),
      uGrainTime: val(),
      uRot: { value: new THREE.Matrix3() },
      uBlobs: { value: vec4s(NUM_BLOBS) },
      uMid: { value: vec4s(NUM_MID) },
      uIn: { value: vec4s(NUM_INNER) },
      uKeyFrame: lightFrame(-0.65, 0.45, 0.6),
      uTopFrame: lightFrame(0.1, 1, -0.1, new THREE.Vector3(0, 0, 1)),
      uRimFrame: lightFrame(0, 0.85, -0.55),
      uFillFrame: lightFrame(0.8, 0.05, 0.6),
      uStripA: lightFrame(0.9, 0.15, -0.45),
      uStripB: lightFrame(-0.9, 0.1, -0.45),
      uCamDist: val(),
      uCamFocal: val(),
      uBlobSmooth: val(),
      uRippleAmp: val(),
      uRippleFreq: val(),
      uFilmThickness: val(),
      uFilmVariation: val(),
      uFilmLevelShift: val(),
      uFilmStrength: val(),
      uGlassIor: val(),
      uGlassFilm: val(),
      uGlassDispersion: val(),
      uInnerReflect: val(),
      uMirrorStrength: val(),
      uShellMirror: val(),
      uGlassAbsorb: { value: new THREE.Vector3() },
      uGlassGlow: { value: new THREE.Color() },
      uMidTint: { value: new THREE.Color() },
      uEnvIntensity: val(),
      uLightGlow: val(),
      uLightSoftness: val(),
      uWashIntensity: val(),
      uWashA: { value: new THREE.Color() },
      uWashB: { value: new THREE.Color() },
      uLightsA: { value: new THREE.Vector3() },
      uLightsB: { value: new THREE.Vector3() },
      uExposure: val(1),
      uVignette: val(),
      uGrain: val(),
      uBgColor: { value: new THREE.Color() },
    }
    this.material = this.stage.own(
      passMaterial(VERT, FRAG, this.u, {
        MAX_STEPS: Math.round(this.p.num('maxSteps')),
        REFL_STEPS: Math.round(this.p.num('reflSteps')),
        EDGE_AA: this.p.bool('edgeAA') ? 1 : 0,
      }),
    )
  }

  async init() {
    await this.stage.compile([this.material])
    this.render()
    this.stage.assertShaders()
  }

  private sync() {
    const { u, p } = this
    u.uCamDist.value = p.num('camDist')
    u.uCamFocal.value = p.num('camFocal')
    u.uBlobSmooth.value = p.num('blobSmooth')
    u.uRippleAmp.value = p.num('rippleAmp')
    u.uRippleFreq.value = p.num('rippleFreq')
    u.uFilmThickness.value = p.num('filmThickness')
    u.uFilmVariation.value = p.num('filmVariation')
    u.uFilmLevelShift.value = p.num('filmLevelShift')
    u.uFilmStrength.value = p.num('filmStrength')
    u.uGlassIor.value = p.num('glassIor')
    u.uGlassFilm.value = p.num('glassFilm')
    u.uGlassDispersion.value = p.num('glassDispersion')
    u.uInnerReflect.value = p.num('innerReflect')
    u.uMirrorStrength.value = p.num('mirrorStrength')
    u.uShellMirror.value = p.num('shellMirror')
    u.uGlassAbsorb.value.set(p.num('absorbR'), p.num('absorbG'), p.num('absorbB'))
    // The pen uses its colours as raw RGB: no conversion to linear.
    const raw = (color: THREE.Color, key: string) => color.set(p.str(key)).convertLinearToSRGB()
    raw(u.uGlassGlow.value, 'glowColor').multiplyScalar(p.num('glowStrength'))
    raw(u.uMidTint.value, 'midTint')
    raw(u.uWashA.value, 'washPink')
    raw(u.uWashB.value, 'washBlue')
    raw(u.uBgColor.value, 'bgColor')
    u.uEnvIntensity.value = p.num('envIntensity')
    u.uLightGlow.value = p.num('lightGlow')
    u.uLightSoftness.value = p.num('lightSoftness')
    u.uWashIntensity.value = p.num('washIntensity')
    u.uLightsA.value.set(p.num('keyLight'), p.num('topLight'), p.num('rimLight'))
    u.uLightsB.value.set(p.num('fillCard'), p.num('rightStrip'), p.num('leftStrip'))
    u.uExposure.value = p.num('exposure')
    u.uVignette.value = p.num('vignette')
    u.uGrain.value = p.num('grain')
  }

  private placeBlobs(t: number) {
    const { sin, cos } = Math
    this.u.uBlobs.value.forEach((blob, i) =>
      blob.set(
        sin(t * (1.1 + 0.13 * i) + i * 1.7) * 0.75,
        sin(t * (0.9 + 0.11 * i) + i * 2.3) * 0.6,
        cos(t * (1.3 - 0.09 * i) + i * 1.1) * 0.75,
        0.32 + 0.12 * sin(t * 1.7 + i * 3.1),
      ),
    )
    const inner = this.u.uIn.value
    this.u.uMid.value.forEach((mid, i) => {
      const a = t * 0.8 + (i * Math.PI * 2) / 3
      mid.set(
        cos(a) * 0.32,
        sin(t * 0.7 + i * 2.1) * 0.18,
        sin(a) * 0.32,
        0.24 + 0.03 * sin(t * 1.9 + i * 2.7),
      )
      // Two chrome blobs orbit inside each middle blob.
      const b = t * 1.6 + i * 1.3
      const [ox, oy, oz] = [cos(b) * 0.075, 0.6 * sin(b * 1.3) * 0.075, sin(b) * 0.075]
      inner[2 * i]!.set(mid.x + ox, mid.y + oy, mid.z + oz, 0.1)
      inner[2 * i + 1]!.set(mid.x - ox, mid.y - oy, mid.z - oz, 0.09)
    })
  }

  private render() {
    const t = this.time
    this.sync()
    this.placeBlobs(t)
    this.u.uTime.value = t

    const a = t * 0.6
    const b = Math.sin(t * 0.4) * 0.35
    const [ca, sa, cb, sb] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b)]
    this.spinA.set(ca, 0, -sa, 0, 1, 0, sa, 0, ca)
    this.spinB.set(cb, -sb, 0, sb, cb, 0, 0, 0, 1)
    this.drag3.setFromMatrix4(this.drag4.makeRotationFromQuaternion(this.spin.quat)).transpose()
    this.u.uRot.value.multiplyMatrices(this.spinB, this.spinA).multiply(this.drag3)

    this.stage.pass(this.material, null)
    this.stage.present(this.p.num('hueShift'))
  }

  update(frame: SceneFrame) {
    this.p.set(frame.params)
    this.time += frame.dt * this.p.num('animSpeed')
    this.u.uGrainTime.value += frame.dt
    this.spin.update(frame.dt, {
      sensitivity: (this.p.num('dragSpeed') * Math.PI) / Math.max(this.canvas.clientHeight, 1),
      damping: 1 / Math.max(this.p.num('inertia'), 0.02),
    })
    this.render()
  }

  resize(width: number, height: number) {
    this.stage.resize(width, height)
    this.u.uResolution.value.set(this.stage.width, this.stage.height)
  }

  action(key: string) {
    if (key === 'resetRotation') this.spin.reset()
  }

  pointer(e: ScenePointerEvent) {
    this.spin.pointer(e)
  }

  dispose() {
    this.stage.dispose()
  }
}

export async function createScene(ctx: SceneContext): Promise<SceneInstance> {
  const scene = new LiquidBlobs(ctx)
  try {
    await scene.init()
  } catch (error) {
    scene.dispose()
    throw error
  }
  return scene
}
