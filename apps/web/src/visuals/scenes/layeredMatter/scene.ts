/**
 * Layered Matter - a ray-marched solid with travelling cavities (see
 * ./definition.ts for credit). Each frame: bake the cavities and currents into a
 * small volume, draw a soft floor shadow, ray march at a reduced scale, rebuild
 * full detail from the previous frames, then bloom and tone map. Each shape is
 * its own small program; changing shape compiles a temporary one that blends
 * the two while the old shape keeps moving.
 */
import * as THREE from 'three'
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js'

import { DragSpin } from '../../engine/dragSpin'
import { GlslStage, floatTarget, passMaterial, swap, type TargetPair } from '../../engine/glslStage'
import { ParamReader } from '../../sceneParams'
import type { SceneContext, SceneFrame, SceneInstance, ScenePointerEvent } from '../../types'
import { layeredMatter } from './definition'
import { GpuBudget } from '../../engine/gpuBudget'
import { LAYER_WIDTH, buildLayers } from './layers'
import { PALETTES, type MatterPalette } from './palettes'
import * as GLSL from './shaders'
import { SHAPES, type Shape } from './shapes'

const { clamp, degToRad, lerp } = THREE.MathUtils

/** Invisible cutters, each with a wake of nodes that heals behind it. */
const CUTS = [
  {
    cavity: 0.8,
    f: [0.31, 0.23, 0.19],
    p: [0.4, 1.1, 0],
    a: [0.8, 0.6, 0.28],
    c: [0.05, 0.22, 0.86],
  },
  {
    cavity: 0.54,
    f: [0.27, 0.37, 0.22],
    p: [3.4, 4.2, 1.3],
    a: [0.95, 0.7, 0.45],
    c: [0, 0.05, 0.62],
  },
  {
    cavity: 0.35,
    f: [0.53, 0.44, 0.35],
    p: [1.9, 0.3, 2.6],
    a: [1, 0.85, 0.5],
    c: [0, 0.15, 0.66],
  },
  {
    cavity: 0.62,
    f: [0.21, 0.29, 0.26],
    p: [5.2, 2.7, 4.4],
    a: [1.05, 0.45, 0.8],
    c: [0, 0.62, -0.1],
  },
] as const
const TRAIL = 3

const MIN_DISTANCE = 3.2
const MAX_DISTANCE = 16
/** Radians per CSS pixel of drag. */
const DRAG_SENSITIVITY = 0.0055

const halton = (index: number, base: number) => {
  let f = 1
  let r = 0
  for (let i = index; i > 0; i = Math.floor(i / base)) {
    f /= base
    r += f * (i % base)
  }
  return r
}
const JITTER = Array.from(
  { length: 16 },
  (_, i) => [halton(i + 1, 2) - 0.5, halton(i + 1, 3) - 0.5] as const,
)

const val = (value = 0) => ({ value })
const tex = (value: THREE.Texture | null = null) => ({ value })

interface Program {
  readonly key: string
  readonly transition: boolean
  readonly floor: THREE.RawShaderMaterial
  readonly scene: THREE.RawShaderMaterial
}

class LayeredMatter implements SceneInstance {
  private readonly stage: GlslStage
  private readonly canvas: HTMLCanvasElement
  private readonly p: ParamReader
  private readonly spin = new DragSpin()
  private readonly budget: GpuBudget

  private readonly u
  private readonly temporal
  private readonly fieldMaterial: THREE.RawShaderMaterial
  private readonly temporalMaterial: THREE.RawShaderMaterial
  private readonly copyMaterial: THREE.RawShaderMaterial
  private readonly finalMaterial: THREE.RawShaderMaterial
  private readonly bloom: UnrealBloomPass

  private readonly layerData = new Uint8Array(LAYER_WIDTH * 4)
  private readonly layers: THREE.DataTexture
  private layersKey = ''

  private readonly field: THREE.WebGLRenderTarget
  private readonly floor: THREE.WebGLRenderTarget
  private readonly scene: THREE.WebGLRenderTarget
  private readonly output: THREE.WebGLRenderTarget
  private readonly history: TargetPair
  private frameIndex = 0
  private restartHistory = true

  private readonly programs = new Map<string, Program>()
  private from: string
  private to: string
  private morphT = 0
  private cutScale = 1
  private loading: { to: string; ready: boolean } | null = null

  private spinAngle = 0.72
  private cutTime = 0
  private trailReady = false
  private zoom = 1
  private distance: number
  private readonly touches = new Map<number, { x: number; y: number }>()
  private pinch = 0

  private readonly pose = new THREE.Quaternion()
  private readonly object = new THREE.Quaternion()
  private readonly inverse = new THREE.Quaternion()
  private readonly cameraQuat = new THREE.Quaternion()
  private readonly camWorld = new THREE.Vector3()
  private readonly q = new THREE.Quaternion()
  private readonly e = new THREE.Euler()
  private readonly m = new THREE.Matrix4()
  private readonly v = new THREE.Vector3()

  constructor(ctx: SceneContext) {
    const stage = new GlslStage(ctx.renderer, ctx.width, ctx.height)
    this.stage = stage
    this.canvas = ctx.canvas
    this.p = new ParamReader(layeredMatter.params, ctx.params)
    this.budget = stage.own(
      new GpuBudget(stage.gl.getContext() as WebGL2RenderingContext, this.p.num('renderScale')),
    )
    this.from = this.to = this.wantedShape()
    this.distance = this.p.num('camDistance')

    this.layers = stage.own(new THREE.DataTexture(this.layerData, LAYER_WIDTH, 1, THREE.RGBAFormat))
    this.layers.colorSpace = THREE.SRGBColorSpace
    this.layers.magFilter = THREE.LinearFilter
    this.layers.minFilter = THREE.LinearMipmapLinearFilter
    this.layers.generateMipmaps = true

    const fieldSize = GLSL.FIELD_SIZE * GLSL.FIELD_TILES
    const nearest = { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }
    this.field = stage.own(floatTarget(fieldSize, fieldSize, { count: 2 }))
    this.floor = stage.own(floatTarget(96, 96))
    this.scene = stage.own(floatTarget(1, 1, nearest))
    this.output = stage.own(floatTarget(1, 1))
    this.history = { read: stage.own(floatTarget(1, 1)), write: stage.own(floatTarget(1, 1)) }

    this.u = {
      uResolution: { value: new THREE.Vector2(1, 1) },
      uCamPos: { value: new THREE.Vector3() },
      uCamMat: { value: new THREE.Matrix3() },
      uObjToWorld: { value: new THREE.Matrix3() },
      uTanFov: val(0.25),
      uJitter: { value: new THREE.Vector2() },
      uDetail: val(1),
      uFieldCut: tex(this.field.textures[0]),
      uFieldFlow: tex(this.field.textures[1]),
      uFloor: tex(this.floor.texture),
      uVolume: { value: new THREE.Vector3(1, 1, 1) },
      uCavity: {
        value: Array.from({ length: CUTS.length * TRAIL }, () => new THREE.Vector4(0, 0, 9, 0.1)),
      },
      uRim: val(),
      uMorph: val(),
      uInner: { value: new THREE.Vector2(1, 1) },
      uScale: val(1),
      uBlend: val(0.34),
      uBound: { value: new THREE.Vector3(1, 1, 1) },
      uEdge: val(),
      uAbstract: val(1),
      uFlowScale: val(1),
      uFold: val(1),
      uFlowTime: val(),
      uSheets: val(11),
      uSheen: val(),
      uLayers: tex(this.layers),
      uCoat: val(1),
      uMetalRough: val(0.3),
      uRelief: val(0.5),
      uGlow: val(),
      uBackdrop: { value: new THREE.Color() },
      uKey: val(1),
      uRimLight: val(1),
      uFill: val(1),
      uShadow: val(1),
      uLightRot: { value: new THREE.Matrix3() },
    }
    this.temporal = {
      tScene: tex(this.scene.texture),
      tHistory: tex(),
      uResolution: this.u.uResolution,
      uOutput: { value: new THREE.Vector2(1, 1) },
      uJitter: this.u.uJitter,
      uCamPos: this.u.uCamPos,
      uCamMat: this.u.uCamMat,
      uTanFov: this.u.uTanFov,
      uPrevCamPos: { value: new THREE.Vector3() },
      uPrevCamMat: { value: new THREE.Matrix3() },
      uPrevTanFov: val(0.25),
      uKeep: val(),
    }
    const make = (
      fragment: string,
      uniforms: Record<string, THREE.IUniform>,
      defines: Record<string, number> = {},
    ) => stage.own(passMaterial(GLSL.FULLSCREEN_VERT, fragment, uniforms, defines))
    this.fieldMaterial = make(GLSL.FIELD_FRAG, this.u, {
      FIELD_SIZE: GLSL.FIELD_SIZE,
      FIELD_TILES: GLSL.FIELD_TILES,
      CAVITIES: CUTS.length * TRAIL,
    })
    this.temporalMaterial = make(GLSL.TEMPORAL_FRAG, this.temporal)
    this.copyMaterial = make(GLSL.COPY_FRAG, { tScene: tex() })
    this.finalMaterial = make(GLSL.FINAL_FRAG, {
      tDiffuse: tex(this.output.texture),
      uSharpen: val(),
      uSeed: val(),
      toneMappingExposure: val(1),
    })
    this.bloom = stage.own(new UnrealBloomPass(new THREE.Vector2(1, 1), 0, 0, 1))
    this.resize(ctx.width, ctx.height)
  }

  async init() {
    const { floor, scene } = this.programFor(this.from, this.to)
    await this.stage.compile([
      floor,
      scene,
      this.fieldMaterial,
      this.temporalMaterial,
      this.copyMaterial,
      this.finalMaterial,
    ])
    this.render(0)
    this.stage.assertShaders()
  }

  // ——— Shapes ———

  private wantedShape(): string {
    const name = this.p.str('shape')
    return name in SHAPES ? name : 'Cube'
  }

  private shape(name: string): Shape {
    return SHAPES[name as keyof typeof SHAPES]
  }

  private programFor(from: string, to: string): Program {
    const key = `${from}>${to}`
    const known = this.programs.get(key)
    if (known) return known
    const body = GLSL.bodyGlsl(this.shape(from), this.shape(to))
    const make = (fragment: string, defines: Record<string, number> = {}) =>
      this.stage.own(
        passMaterial(
          GLSL.FULLSCREEN_VERT,
          fragment.replace('//BODY', () => body),
          this.u,
          defines,
        ),
      )
    const program: Program = {
      key,
      transition: from !== to,
      floor: make(GLSL.FLOOR_FRAG),
      scene: make(GLSL.SCENE_FRAG, {
        FIELD_SIZE: GLSL.FIELD_SIZE,
        FIELD_TILES: GLSL.FIELD_TILES,
        RAY_STEPS: Math.round(this.p.num('raySteps')),
        REFLECT_STEPS: Math.round(this.p.num('reflectionSteps')),
      }),
    }
    this.programs.set(key, program)
    return program
  }

  /** Starts building what a morph needs, while the current shape keeps moving. */
  private load(to: string) {
    const loading = { to, ready: false }
    this.loading = loading
    const programs = [this.programFor(this.from, to), this.programFor(to, to)]
    this.stage.compile(programs.flatMap((x) => [x.floor, x.scene])).then(
      () => {
        loading.ready = true
      },
      (error: unknown) => console.error('[visuals] shape failed to compile', error),
    )
  }

  /** Frees finished transitions, unless a compile might still be using one. */
  private dropTransitions() {
    if (this.loading) return
    for (const [key, program] of this.programs) {
      if (!program.transition) continue
      this.stage.release(program.floor)
      this.stage.release(program.scene)
      this.programs.delete(key)
    }
  }

  private updateShape(dt: number) {
    const wanted = this.wantedShape()
    if (this.from === this.to && wanted !== this.from) {
      if (this.loading?.to !== wanted) this.load(wanted)
      else if (this.loading.ready) {
        this.loading = null
        this.to = wanted
        this.morphT = 0
        this.budget.warmUp()
      }
    }
    if (this.from !== this.to) {
      // A newer choice waits for the running morph, which then hurries up.
      const hurry = wanted === this.to ? 1 : 3
      this.morphT += (dt * hurry) / Math.max(0.05, this.p.num('morphTime'))
      if (this.morphT >= 1) {
        this.from = this.to
        this.morphT = 0
        this.dropTransitions()
      }
    }
    const { u, morphT: t } = this
    const from = this.shape(this.from)
    const to = this.shape(this.to)
    const k = t * t * t * (t * (t * 6 - 15) + 10)
    u.uMorph.value = k
    u.uInner.value.set(from.inner, to.inner)
    u.uScale.value = lerp(from.inner, to.inner, k)
    this.cutScale = lerp(from.cut, to.cut, k)
    u.uBlend.value = 0.34 * this.cutScale
    for (const i of [0, 1, 2] as const) {
      const size = Math.max(from.bound[i], to.bound[i])
      u.uBound.value.setComponent(i, size + 0.004)
      u.uVolume.value.setComponent(i, size + 0.06)
    }
    const poseOf = (shape: Shape, out: THREE.Quaternion) => {
      const [x, y, z] = shape.tilt
      return out.setFromEuler(this.e.set(degToRad(x), degToRad(y), degToRad(z)))
    }
    poseOf(from, this.pose).slerp(poseOf(to, this.q), k)
  }

  // ——— Motion ———

  private updateCamera(dt: number) {
    const { p, stage } = this
    const base = p.num('camDistance')
    this.zoom = clamp(this.zoom, MIN_DISTANCE / base, MAX_DISTANCE / base)
    this.distance += (base * this.zoom - this.distance) * (1 - Math.exp(-dt * 9))
    this.u.uTanFov.value = Math.tan(degToRad(p.num('fov')) * 0.5)
    // Keep the object inside narrow screens.
    const fit = clamp((0.98 * stage.height) / stage.width, 1, 2.1)
    this.cameraQuat.setFromEuler(this.e.set(-degToRad(p.num('camElevation')), 0, 0))
    this.camWorld.set(0, 0, this.distance * fit).applyQuaternion(this.cameraQuat)
    this.camWorld.y -= 0.12
    this.cameraQuat.multiply(this.q.setFromEuler(this.e.set(0, 0, degToRad(p.num('camRoll')))))
  }

  private updateOrientation(realDt: number, dt: number) {
    const { u, spin } = this
    spin.update(realDt, {
      sensitivity: DRAG_SENSITIVITY,
      damping: 1 / Math.max(0.05, this.p.num('dragInertia') * 0.6),
    })
    this.spinAngle += dt * this.p.num('spinSpeed')
    this.q.setFromAxisAngle(this.v.set(0, 1, 0), this.spinAngle)
    this.object.copy(spin.quat).multiply(this.q).multiply(this.pose)
    this.inverse.copy(this.object).invert()
    u.uObjToWorld.value.setFromMatrix4(this.m.makeRotationFromQuaternion(this.object))
    this.q.copy(this.inverse).multiply(this.cameraQuat)
    u.uCamMat.value.setFromMatrix4(this.m.makeRotationFromQuaternion(this.q))
    u.uCamPos.value.copy(this.camWorld).applyQuaternion(this.inverse)
  }

  private updateCuts(dt: number) {
    this.cutTime += dt * this.p.num('cutSpeed')
    const t = this.cutTime
    const size = this.p.num('cavitySize') * this.cutScale
    const heal = this.p.num('healTime') * 0.42
    CUTS.forEach((cut, i) => {
      const at = (axis: 0 | 1 | 2) =>
        cut.c[axis] + cut.a[axis] * Math.sin(t * cut.f[axis] + cut.p[axis])
      this.v.set(at(0), at(1), at(2)).applyQuaternion(this.inverse)
      // The first node opens the material, the rest close slowly behind it.
      let lead: { x: number; y: number; z: number } = this.v
      for (let k = 0; k < TRAIL; k++) {
        const node = this.u.uCavity.value[i * TRAIL + k]!
        const lag = k === 0 ? 0.03 : heal
        const follow = this.trailReady ? 1 - Math.exp(-dt / Math.max(lag, 0.001)) : 1
        node.x += (lead.x - node.x) * follow
        node.y += (lead.y - node.y) * follow
        node.z += (lead.z - node.z) * follow
        node.w = cut.cavity * size * (1 - 0.2 * k)
        lead = node
      }
    })
    this.trailReady = true
  }

  // ——— Frame ———

  private palette(): MatterPalette {
    const { p } = this
    return (
      PALETTES[p.str('palette')] ?? {
        outerColor: p.str('outerColor'),
        stop1Color: p.str('stop1Color'),
        stop2Color: p.str('stop2Color'),
        stop3Color: p.str('stop3Color'),
        stop4Color: p.str('stop4Color'),
        metalColor: p.str('metalColor'),
        backdropColor: p.str('backdropColor'),
      }
    )
  }

  private sync() {
    const { u, p, bloom } = this
    const palette = this.palette()
    const sheets = Math.round(p.num('sheetCount'))
    const gold = p.num('goldAmount')
    const key = [...Object.values(palette), sheets, gold].join()
    if (key !== this.layersKey) {
      this.layersKey = key
      buildLayers(palette, sheets, gold, this.layerData)
      this.layers.needsUpdate = true
    }
    u.uSheets.value = sheets
    u.uRim.value = p.num('rimSoftness')
    u.uEdge.value = p.num('edgeRadius')
    u.uAbstract.value = p.num('abstraction')
    u.uFlowScale.value = p.num('flowScale')
    u.uFold.value = p.num('foldDepth')
    u.uSheen.value = p.num('silkSheen')
    u.uCoat.value = p.num('clearcoat')
    u.uMetalRough.value = p.num('metalRoughness')
    u.uRelief.value = p.num('inlayRelief')
    u.uGlow.value = p.num('innerGlow')
    u.uBackdrop.value.set(palette.backdropColor)
    u.uKey.value = p.num('keyLight')
    u.uRimLight.value = p.num('rimLight')
    u.uFill.value = p.num('fillLight')
    u.uShadow.value = p.num('shadowStrength')
    u.uLightRot.value.setFromMatrix4(this.m.makeRotationY(degToRad(p.num('lightAngle'))))
    bloom.strength = p.num('bloomStrength')
    bloom.radius = p.num('bloomRadius')
    bloom.threshold = p.num('bloomThreshold')
  }

  private draw(dt: number) {
    const { stage, u, temporal, scene, history } = this
    const scale = this.budget.scale
    const taa = this.p.bool('temporalAA')

    // Scale changes only move the viewport: nothing is reallocated.
    const w = Math.max(16, Math.round(stage.width * scale))
    const h = Math.max(16, Math.round(stage.height * scale))
    u.uResolution.value.set(w, h)
    scene.viewport.set(0, 0, w, h)
    scene.scissor.set(0, 0, w, h)

    const [jx, jy] = taa ? JITTER[this.frameIndex % JITTER.length]! : [0, 0]
    u.uJitter.value.set(jx, jy)
    u.uDetail.value = taa ? Math.sqrt(scale) : 1
    temporal.uKeep.value = taa && !this.restartHistory ? 1 : 0
    this.restartHistory = false

    const program = this.programFor(this.from, this.to)
    stage.pass(this.fieldMaterial, this.field)
    stage.pass(program.floor, this.floor)
    stage.pass(program.scene, scene)

    temporal.tHistory.value = history.read.texture
    stage.pass(this.temporalMaterial, history.write)
    this.copyMaterial.uniforms.tScene!.value = history.write.texture
    stage.pass(this.copyMaterial, this.output)
    swap(history)
    temporal.uPrevCamPos.value.copy(u.uCamPos.value)
    temporal.uPrevCamMat.value.copy(u.uCamMat.value)
    temporal.uPrevTanFov.value = u.uTanFov.value

    if (this.bloom.strength > 0) {
      this.bloom.render(stage.gl, this.output, this.output, dt, false)
    }

    const final = this.finalMaterial.uniforms
    final.uSharpen!.value = taa ? 0.12 + 0.16 * (1 - scale) : 0
    final.uSeed!.value = (this.frameIndex++ % 64) * 1.37
    final.toneMappingExposure!.value = this.p.num('exposure')
    stage.gl.toneMappingExposure = this.p.num('exposure')
    stage.pass(this.finalMaterial, null)
  }

  private render(realDt: number) {
    const dt = realDt * this.p.num('timeScale')
    this.sync()
    this.updateShape(realDt)
    this.updateCamera(realDt)
    this.updateOrientation(realDt, dt)
    this.updateCuts(dt)
    this.u.uFlowTime.value += dt * this.p.num('flowSpeed')
    this.budget.update(this.p.bool('adaptiveQuality'), this.p.num('renderScale'))
    this.budget.measure(() => this.draw(realDt))
    this.stage.present(this.p.num('hueShift'))
  }

  update(frame: SceneFrame) {
    this.p.set(frame.params)
    this.render(frame.dt)
  }

  resize(width: number, height: number) {
    this.stage.resize(width, height)
    const { width: w, height: h } = this.stage
    for (const t of [this.scene, this.output, this.history.read, this.history.write])
      t.setSize(w, h)
    this.temporal.uOutput.value.set(w, h)
    this.bloom.setSize(w, h)
    this.restartHistory = true
  }

  // ——— Input ———

  /** The wheel arrives through the host canvas's own listener (see createScene). */
  readonly onWheel = (e: WheelEvent) => {
    e.preventDefault()
    const pixels = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1)
    // Trackpad pinches arrive as ctrl + wheel with small steps.
    this.zoom *= Math.exp(clamp(pixels * (e.ctrlKey ? 0.01 : 0.0011), -0.35, 0.35))
  }

  private spread() {
    const [a, b] = [...this.touches.values()]
    return a && b ? Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)) : 0
  }

  pointer(e: ScenePointerEvent) {
    if (e.type === 'down') this.touches.set(e.id, { x: e.x, y: e.y })
    else if (e.type === 'up') this.touches.delete(e.id)
    else if (this.touches.has(e.id)) this.touches.set(e.id, { x: e.x, y: e.y })

    if (this.touches.size >= 2) {
      // A second finger zooms instead of turning.
      const spread = this.spread()
      if (e.type === 'move' && this.pinch > 0) this.zoom *= this.pinch / spread
      this.pinch = spread
      this.spin.cancel()
      return
    }
    this.pinch = 0
    this.spin.pointer(e)
    // The finger that stays goes on turning from where it is.
    if (e.type === 'up')
      for (const [id, at] of this.touches) this.spin.pointer({ type: 'down', id, ...at })
  }

  action(key: string) {
    if (key !== 'resetView') return
    this.zoom = 1
    this.spin.reset()
  }

  dispose() {
    this.canvas.removeEventListener('wheel', this.onWheel)
    this.stage.dispose()
  }
}

export async function createScene(ctx: SceneContext): Promise<SceneInstance> {
  const scene = new LayeredMatter(ctx)
  try {
    await scene.init()
  } catch (error) {
    scene.dispose()
    throw error
  }
  ctx.canvas.addEventListener('wheel', scene.onWheel, { passive: false })
  return scene
}
