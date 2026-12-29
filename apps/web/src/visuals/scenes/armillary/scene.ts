/**
 * Armillary - ray-marched nested rings (see ./definition.ts for credit). Two
 * passes: one sample per pixel into an HDR target, then a resolve that traces
 * extra rays only where that image has edges, and tone maps.
 */
import * as THREE from 'three'

import { GlslStage, HoverPointer, floatTarget, passMaterial } from '../../engine/glslStage'
import { ParamReader } from '../../sceneParams'
import type { SceneContext, SceneFrame, SceneInstance, ScenePointerEvent } from '../../types'
import { armillary } from './definition'
import { FRAG, RING_RADIUS, VERT } from './shaders'

const CAM_POS = new THREE.Vector3(0, 0.55, 4.75)
const val = (value = 0) => ({ value })

class Armillary implements SceneInstance {
  private readonly stage: GlslStage
  private readonly p: ParamReader
  private readonly hover: HoverPointer
  private readonly base: THREE.WebGLRenderTarget
  private readonly baseMaterial: THREE.RawShaderMaterial
  private readonly resolveMaterial: THREE.RawShaderMaterial
  private readonly u
  private spinPhase = 0.55
  private yaw = 0

  constructor(ctx: SceneContext) {
    const stage = new GlslStage(ctx.renderer, ctx.width, ctx.height)
    this.stage = stage
    this.p = new ParamReader(armillary.params, ctx.params)
    this.hover = new HoverPointer(ctx.canvas)
    this.base = stage.own(
      floatTarget(stage.width, stage.height, {
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
      }),
    )
    this.u = {
      uResolution: { value: new THREE.Vector2(stage.width, stage.height) },
      uSpin: val(),
      uYaw: val(),
      uTilt: { value: new THREE.Vector2() },
      uRingScale: val(),
      uRingWidth: val(),
      uRingThick: val(),
      uReach: val(),
      uBound: val(),
      uCoreRadius: val(),
      uFilmOuter: val(),
      uFilmInner: val(),
      uFilmIOR: val(),
      uHaze: val(),
      uHazeWidth: val(),
      uDispersion: val(),
      uCoreColor: { value: new THREE.Color() },
      uCorePower: val(),
      uHalo: val(),
      uEnvGain: val(),
      uCamPos: { value: new THREE.Vector3() },
      uFocal: val(),
      uExposure: val(),
      uGrain: val(),
      uBase: { value: this.base.texture as THREE.Texture | null },
      uAAThreshold: val(),
    }
    const defines = {
      AA: Number(this.p.str('aa')) || 1,
      RING_COUNT: Math.round(this.p.num('ringCount')),
      MARCH_STEPS: Number(this.p.str('marchSteps')) || 96,
      REFLECT_STEPS: Number(this.p.str('reflectSteps')) || 48,
    }
    const make = (extra: Record<string, number>) =>
      stage.own(passMaterial(VERT, FRAG, this.u, { ...defines, ...extra }))
    this.baseMaterial = make({ BASE_PASS: 1 })
    this.resolveMaterial = make({})
  }

  async init() {
    await this.stage.compile([this.baseMaterial, this.resolveMaterial])
    this.render(0)
    this.stage.assertShaders()
  }

  private sync(dt: number) {
    const { u, p, hover } = this
    const width = p.num('ringWidth')
    const thickness = p.num('ringThickness')
    const reach = thickness + 0.5 * width * width + 0.003
    u.uRingScale.value = p.num('ringScale')
    u.uRingWidth.value = width
    u.uRingThick.value = thickness
    u.uReach.value = reach
    u.uBound.value = RING_RADIUS * (1 + reach) + 0.01
    u.uCoreRadius.value = p.num('coreRadius')
    u.uFilmOuter.value = p.num('filmOuter')
    u.uFilmInner.value = p.num('filmInner')
    u.uFilmIOR.value = p.num('filmIOR')
    u.uHaze.value = p.num('haze')
    u.uHazeWidth.value = p.num('hazeWidth')
    u.uDispersion.value = p.num('dispersion')
    // The pen uses the colour as raw RGB: no conversion to linear.
    u.uCoreColor.value.set(p.str('coreColor')).convertLinearToSRGB()
    u.uCorePower.value = p.num('corePower')
    u.uHalo.value = p.num('coreHalo')
    u.uEnvGain.value = p.num('studioIntensity')
    u.uExposure.value = p.num('exposure')
    u.uGrain.value = p.num('grain')
    u.uAAThreshold.value = p.num('aaThreshold')
    u.uCamPos.value.copy(CAM_POS).multiplyScalar(p.num('distance'))
    u.uFocal.value = 1 / Math.tan(THREE.MathUtils.degToRad(p.num('fov')) * 0.5)

    if (!p.bool('paused')) {
      this.spinPhase += dt * p.num('spinSpeed')
      this.yaw += dt * p.num('tumbleSpeed')
    }
    u.uSpin.value = this.spinPhase - p.num('linger') * Math.sin(2 * this.spinPhase)
    u.uYaw.value = this.yaw

    const tilt = hover.inside ? p.num('mouseTilt') : 0
    const follow = 1 - Math.exp(-dt * p.num('mouseSmoothing'))
    const current = u.uTilt.value
    current.x += (-hover.y * tilt - current.x) * follow
    current.y += (hover.x * tilt - current.y) * follow
  }

  private render(dt: number) {
    this.sync(dt)
    this.stage.pass(this.baseMaterial, this.base)
    this.stage.pass(this.resolveMaterial, null)
    this.stage.present(this.p.num('hueShift'))
  }

  update(frame: SceneFrame) {
    this.p.set(frame.params)
    this.render(frame.dt)
  }

  resize(width: number, height: number) {
    this.stage.resize(width, height)
    this.base.setSize(this.stage.width, this.stage.height)
    this.u.uResolution.value.set(this.stage.width, this.stage.height)
  }

  pointer(e: ScenePointerEvent) {
    if (e.type === 'leave') this.hover.leave()
    else if (e.type !== 'up') this.hover.move(e.x, e.y)
  }

  dispose() {
    this.hover.dispose()
    this.stage.dispose()
  }
}

export async function createScene(ctx: SceneContext): Promise<SceneInstance> {
  const scene = new Armillary(ctx)
  try {
    await scene.init()
  } catch (error) {
    scene.dispose()
    throw error
  }
  return scene
}
