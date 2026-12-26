/**
 * The renderer both glass fractal scenes share: one fullscreen ray march with
 * refraction and thin film, then optional SMAA. Phases are integrated here, so
 * a modulated speed never makes the motion jump. A scene adds its own distance
 * function and the uniforms that drive it.
 */
import * as THREE from 'three'
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js'

import { DragSpin } from '../../engine/dragSpin'
import { GlslStage, floatTarget, passMaterial } from '../../engine/glslStage'
import { ParamReader } from '../../sceneParams'
import type {
  SceneContext,
  SceneDefinition,
  SceneFrame,
  SceneInstance,
  ScenePointerEvent,
} from '../../types'
import { VERT, glassFragment } from './shaders'

const val = (value = 0) => ({ value })

export interface GlassFractalSpec {
  readonly definition: SceneDefinition
  readonly sdf: string
  /** Uniforms the distance function adds. */
  readonly uniforms: Record<string, THREE.IUniform>
  readonly surfEps: number
  readonly stepFactor: number
  /** Moves the shape; `dt` already has the time scale and pause applied. */
  animate(p: ParamReader, dt: number): void
}

const WORLD_UP = new THREE.Vector3(0, 1, 0)

class GlassFractal implements SceneInstance {
  private readonly stage: GlslStage
  private readonly canvas: HTMLCanvasElement
  private readonly spec: GlassFractalSpec
  private readonly p: ParamReader
  private readonly spin = new DragSpin()
  private readonly material: THREE.RawShaderMaterial
  private readonly target: THREE.WebGLRenderTarget
  private readonly smaa: SMAAPass
  private readonly u
  private readonly phase = { rot: 0, holo: 0, sweep: 0 }

  private readonly rotX = new THREE.Matrix3()
  private readonly rotY = new THREE.Matrix3()
  private readonly drag3 = new THREE.Matrix3()
  private readonly drag4 = new THREE.Matrix4()

  constructor(ctx: SceneContext, spec: GlassFractalSpec) {
    const stage = new GlslStage(ctx.renderer, ctx.width, ctx.height)
    this.stage = stage
    this.canvas = ctx.canvas
    this.spec = spec
    this.p = new ParamReader(spec.definition.params, ctx.params)
    this.u = {
      uResolution: { value: new THREE.Vector2() },
      uCamPos: { value: new THREE.Vector3() },
      uCamRight: { value: new THREE.Vector3() },
      uCamUp: { value: new THREE.Vector3() },
      uCamForward: { value: new THREE.Vector3() },
      uFocal: val(1),
      uObjRot: { value: new THREE.Matrix3() },
      uMaxDist: val(8),
      uSurfEps: val(spec.surfEps),
      uStepFactor: val(spec.stepFactor),
      uFractalScale: val(1),
      uBoundRadius: val(1),
      uHoloFreq: val(1),
      uHoloPhase: val(),
      uHoloAmount: val(),
      uSweepY: val(-2.5),
      uScanlineAmt: val(),
      uGlowStrength: val(),
      uExposure: val(1),
      uGlassIor: val(1.45),
      uDispersion: val(),
      uGlassAbsorb: { value: new THREE.Vector3() },
      uBgColor: { value: new THREE.Color() },
    }
    const int = (key: string) => Math.max(1, Math.round(this.p.num(key)))
    this.material = stage.own(
      passMaterial(
        VERT,
        glassFragment(spec.sdf),
        { ...this.u, ...spec.uniforms },
        {
          MAX_STEPS: int('maxSteps'),
          FRACTAL_ITERS: int('fractalIters'),
          AO_SAMPLES: int('aoSamples'),
          INTERIOR_STEPS: int('interiorSteps'),
          AA: Number(this.p.str('supersampling')) || 1,
        },
      ),
    )
    this.target = stage.own(floatTarget(1, 1))
    this.smaa = stage.own(new SMAAPass())
    this.smaa.renderToScreen = true
    this.resize(ctx.width, ctx.height)
  }

  async init() {
    await this.stage.compile([this.material])
    this.render(0)
    this.stage.assertShaders()
  }

  private sync(dt: number) {
    const { u, p, phase } = this
    const right = u.uCamRight.value
    const up = u.uCamUp.value
    const forward = u.uCamForward.value
    u.uCamPos.value.set(0, p.num('camHeight'), -p.num('camDistance'))
    forward.copy(u.uCamPos.value).negate().normalize()
    right.crossVectors(WORLD_UP, forward).normalize()
    up.crossVectors(forward, right)
    u.uFocal.value = 1 / Math.tan(THREE.MathUtils.degToRad(p.num('fov')) * 0.5)

    // The camera looks along +Z here, so a drag turns the other way.
    this.spin.up.copy(up).negate()
    this.spin.right.copy(right).negate()
    this.spin.update(dt, {
      sensitivity: (p.num('dragSensitivity') * 3) / Math.max(this.canvas.clientHeight, 1),
      damping: p.num('inertiaDamping'),
    })

    const t = p.bool('paused') ? 0 : dt * p.num('timeScale')
    phase.rot += t * p.num('rotSpeed')
    phase.holo += t * p.num('holoSpeed')
    phase.sweep = (phase.sweep + t * p.num('sweepSpeed')) % 5
    this.spec.animate(p, t)

    const ay = phase.rot
    const ax = 0.35 + 0.2 * Math.sin(phase.rot * 0.7)
    const [cy, sy, cx, sx] = [Math.cos(ay), Math.sin(ay), Math.cos(ax), Math.sin(ax)]
    this.rotY.set(cy, 0, sy, 0, 1, 0, -sy, 0, cy)
    this.rotX.set(1, 0, 0, 0, cx, -sx, 0, sx, cx)
    // World -> object: the automatic turn times the inverse of the drag.
    this.drag3.setFromMatrix4(this.drag4.makeRotationFromQuaternion(this.spin.quat)).transpose()
    u.uObjRot.value.multiplyMatrices(this.rotY, this.rotX).multiply(this.drag3)

    u.uHoloPhase.value = phase.holo
    u.uSweepY.value = phase.sweep - 2.5
    u.uFractalScale.value = p.num('fractalScale')
    u.uBoundRadius.value = p.num('boundRadius')
    u.uHoloFreq.value = p.num('holoFreq')
    u.uHoloAmount.value = p.num('holoAmount')
    u.uScanlineAmt.value = p.num('scanlines')
    u.uGlowStrength.value = p.num('glowStrength')
    u.uExposure.value = p.num('exposure')
    u.uGlassIor.value = p.num('glassIor')
    u.uDispersion.value = p.num('dispersion')
    u.uGlassAbsorb.value.set(p.num('absorbR'), p.num('absorbG'), p.num('absorbB'))
    // The shader composites the background in display space: no conversion.
    u.uBgColor.value.set(p.str('backgroundColor')).convertLinearToSRGB()
  }

  private render(dt: number) {
    this.sync(dt)
    const { stage } = this
    if (this.p.bool('smaa')) {
      stage.pass(this.material, this.target)
      this.smaa.render(stage.gl, this.target, this.target, dt, false)
    } else {
      stage.pass(this.material, null)
    }
    stage.present(this.p.num('hueShift'))
  }

  update(frame: SceneFrame) {
    this.p.set(frame.params)
    this.render(frame.dt)
  }

  resize(width: number, height: number) {
    this.stage.resize(width, height)
    this.u.uResolution.value.set(this.stage.width, this.stage.height)
    this.target.setSize(this.stage.width, this.stage.height)
    this.smaa.setSize(this.stage.width, this.stage.height)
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

export async function createGlassFractal(
  ctx: SceneContext,
  spec: GlassFractalSpec,
): Promise<SceneInstance> {
  const scene = new GlassFractal(ctx, spec)
  try {
    await scene.init()
  } catch (error) {
    scene.dispose()
    throw error
  }
  return scene
}
