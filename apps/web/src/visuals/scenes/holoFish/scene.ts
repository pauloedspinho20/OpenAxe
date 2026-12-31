/**
 * Holo Fish - a betta built from parametric surfaces (see ./definition.ts for
 * credit). Every mesh is a flat grid or a sphere that its vertex shader wraps
 * into body, eyes and fins along the swimming spine; ./swim.ts moves it.
 */
import * as THREE from 'three'
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js'
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js'

import { GlslStage, HoverPointer, floatTarget } from '../../engine/glslStage'
import { ParamReader } from '../../sceneParams'
import type { SceneContext, SceneFrame, SceneInstance, ScenePointerEvent } from '../../types'
import { holoFish } from './definition'
import { FIN_DEFS, type FinDef } from './fins'
import * as GLSL from './shaders'
import { Pulse, Swimmer } from './swim'

const { clamp, degToRad } = THREE.MathUtils
const TAU = Math.PI * 2
/** Mesh resolution for each Fin detail option. */
const DETAIL: Readonly<Record<string, number>> = { Low: 0.45, Medium: 0.7, High: 1 }
const MAX_DT = 1 / 20
const WHITE = new THREE.Color(1, 1, 1)
const X_AXIS = new THREE.Vector3(1, 0, 0)

const val = (value = 0) => ({ value })
const color = () => ({ value: new THREE.Color() })

/** Both eyes in one mesh, told apart by `aSide`. */
function eyesGeometry(): THREE.BufferGeometry {
  const sphere = new THREE.SphereGeometry(1, 32, 24)
  const twice = (name: 'position' | 'normal') => {
    const src = sphere.getAttribute(name).array
    const out = new Float32Array(src.length * 2)
    out.set(src, 0)
    out.set(src, src.length)
    return new THREE.BufferAttribute(out, 3)
  }
  const n = sphere.getAttribute('position').count
  const index = [...sphere.getIndex()!.array]
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', twice('position'))
  g.setAttribute('normal', twice('normal'))
  g.setAttribute(
    'aSide',
    new THREE.BufferAttribute(new Float32Array(n * 2).fill(1, 0, n).fill(-1, n), 1),
  )
  g.setIndex([...index, ...index.map((i) => i + n)])
  sphere.dispose()
  return g
}

function finUniforms(def: FinDef, side: 1 | -1): Record<string, THREE.IUniform> {
  const axisY = new THREE.Vector3(...(def.axisY ?? [0, 1, 0]))
  axisY.z *= side
  const anchor = def.anchor
    ? new THREE.Vector4(def.anchor[0], def.anchor[1], def.anchor[2] * side, 1)
    : new THREE.Vector4(0, 0, 0, 0)
  return {
    uAnchor: { value: anchor },
    uAxisX: { value: new THREE.Vector3(1, 0, 0) },
    uAxisY: { value: axisY.normalize() },
    uBase: { value: new THREE.Vector4(...def.base) },
    uFollow: val(def.follow),
    uAng: { value: new THREE.Vector2(degToRad(def.ang[0]), degToRad(def.ang[1])) },
    uLen: { value: new THREE.Vector3(...def.len) },
    uCurl: val(def.curl),
    uTaper: val(def.taper),
    uFolds: val(def.folds),
    uFoldAmp: val(def.foldAmp),
    uBillow: val(def.billow),
    uFlex: val(def.flex),
    uWave: { value: new THREE.Vector4(...def.wave) },
    uDrag: val(def.drag),
    uSeed: val(def.seed + (side < 0 ? 0.37 : 0)),
    uPeach: val(def.peach),
    uRootMix: { value: new THREE.Vector2(...def.rootMix) },
    uRootLen: val(def.rootLen),
  }
}

class HoloFish implements SceneInstance {
  private readonly stage: GlslStage
  private readonly p: ParamReader
  private readonly hover: HoverPointer
  private readonly pointerNdc = new THREE.Vector2()
  private readonly scene = new THREE.Scene()
  private readonly camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100)
  private readonly fish = new THREE.Group()
  private readonly target: THREE.WebGLRenderTarget
  private readonly bloom: UnrealBloomPass
  private readonly output: OutputPass
  private readonly swimmer: Swimmer
  private readonly blink = new Pulse(
    { rise: 0.07, hold: 0.04, fall: 0.12, repeatChance: 0.2, gap: 0.09 },
    1.5 + Math.random() * 2,
  )
  private readonly gulp = new Pulse(
    { rise: 0.35, hold: 0.3, fall: 0.45, repeatChance: 0.25, gap: 0.25 },
    3 + Math.random() * 3,
  )
  private readonly roll = new THREE.Quaternion()
  private readonly u
  private readonly background

  constructor(ctx: SceneContext) {
    const stage = new GlslStage(ctx.renderer, ctx.width, ctx.height)
    this.stage = stage
    this.p = new ParamReader(holoFish.params, ctx.params)
    this.hover = new HoverPointer(ctx.canvas)
    stage.gl.toneMapping = THREE.NeutralToneMapping

    this.u = {
      uSwimPhase: val(),
      uSwimAmp: val(),
      uTurn: val(),
      uPitch: val(),
      uFinTurn: val(),
      uFinPitch: val(),
      uFinDrag: val(),
      uFlow: val(),
      uFlowBig: val(),
      uTailFlex: val(),
      uTailFreq: val(),
      uBlink: val(),
      uMouthOpen: val(),
      uSpeedN: val(),
      uFinLength: val(),
      uFinSpread: val(),
      uFoldScale: val(),
      uRuffle: val(),
      uFishScale: val(1),
      uKeyDir: { value: new THREE.Vector3() },
      uKeyInt: val(),
      uEnvInt: val(),
      uRimInt: val(),
      uSkyColor: color(),
      uGroundColor: color(),
      uSpec: val(),
      uIrid: val(),
      uFinOpacity: val(),
      uMicro: val(),
      uScaleRelief: val(),
      uPearl: color(),
      uPeachColor: color(),
      uBackBlue: color(),
      uEyeRing: color(),
    }
    this.background = {
      uBgCenter: color(),
      uBgEdge: color(),
      uVignette: val(),
      uAspect: val(1),
    }
    this.build()

    this.target = stage.own(
      floatTarget(1, 1, { depthBuffer: true, samples: Number(this.p.str('msaa')) || 0 }),
    )
    this.bloom = stage.own(new UnrealBloomPass(new THREE.Vector2(1, 1), 0, 0, 1))
    this.output = stage.own(new OutputPass())
    this.output.renderToScreen = true
    this.resize(ctx.width, ctx.height)
    this.updateCamera()
    this.swimmer = new Swimmer(this.camera, this.p)
  }

  private add(
    parent: THREE.Object3D,
    geometry: THREE.BufferGeometry,
    material: THREE.ShaderMaterialParameters,
    order = 0,
  ) {
    const mesh = new THREE.Mesh(geometry, this.stage.own(new THREE.ShaderMaterial(material)))
    // The shaders place every vertex, so the geometry's bounds mean nothing.
    mesh.frustumCulled = false
    mesh.renderOrder = order
    parent.add(mesh)
  }

  private build() {
    const { stage, u } = this
    const detail = DETAIL[this.p.str('finDetail')] ?? 1
    const grid = (nu: number, nv: number) =>
      stage.own(new THREE.PlaneGeometry(1, 1, Math.round(nu * detail), Math.round(nv * detail)))

    this.add(
      this.scene,
      stage.triangle,
      {
        uniforms: this.background,
        vertexShader: GLSL.BG_VERT,
        fragmentShader: GLSL.BG_FRAG,
        depthTest: false,
        depthWrite: false,
      },
      -1000,
    )
    this.scene.add(this.fish)
    this.add(this.fish, grid(300, 128), {
      uniforms: u,
      vertexShader: GLSL.BODY_VERT,
      fragmentShader: GLSL.BODY_FRAG,
    })
    this.add(this.fish, stage.own(eyesGeometry()), {
      uniforms: u,
      vertexShader: GLSL.EYE_VERT,
      fragmentShader: GLSL.EYE_FRAG,
    })
    for (const def of FIN_DEFS) {
      const geometry = grid(...def.seg)
      for (const side of def.paired ? ([1, -1] as const) : ([1] as const)) {
        this.add(
          this.fish,
          geometry,
          {
            uniforms: { ...u, ...finUniforms(def, side) },
            vertexShader: GLSL.FIN_VERT,
            fragmentShader: GLSL.FIN_FRAG,
            transparent: true,
            depthWrite: false,
            side: THREE.DoubleSide,
            // The shader outputs premultiplied colour.
            blending: THREE.CustomBlending,
            blendSrc: THREE.OneFactor,
            blendDst: THREE.OneMinusSrcAlphaFactor,
            blendSrcAlpha: THREE.OneFactor,
            blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
            premultipliedAlpha: true,
          },
          def.order,
        )
      }
    }
  }

  init() {
    this.render(0)
    this.stage.assertShaders()
  }

  private updateCamera() {
    const { camera, p } = this
    camera.fov = p.num('fov')
    camera.aspect = this.stage.width / this.stage.height
    camera.position.set(0, 0, p.num('distance'))
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld()
  }

  private sync() {
    const { u, p, background: bg, bloom } = this
    u.uFinDrag.value = p.num('finDrag')
    u.uTailFlex.value = p.num('tailFlex')
    u.uTailFreq.value = p.num('tailFreq')
    u.uFinLength.value = p.num('finLength')
    u.uFinSpread.value = p.num('finSpread')
    u.uFoldScale.value = p.num('foldDepth')
    u.uRuffle.value = p.num('edgeRuffle')
    u.uFishScale.value = p.num('fishScale')
    u.uFinOpacity.value = p.num('finOpacity')
    u.uSpec.value = p.num('gloss')
    u.uIrid.value = p.num('iridescence')
    u.uMicro.value = p.num('rayRidges')
    u.uScaleRelief.value = p.num('scaleRelief')

    bg.uBgCenter.value.set(p.str('bgCenter'))
    bg.uBgEdge.value.set(p.str('bgEdge'))
    bg.uVignette.value = p.num('vignette')
    bg.uAspect.value = this.camera.aspect
    u.uPearl.value.set(p.str('pearl'))
    u.uPeachColor.value.set(p.str('peach'))
    u.uBackBlue.value.set(p.str('backBlue'))
    u.uEyeRing.value.set(p.str('eyeRing'))
    // Reflections follow the backdrop.
    const sky = u.uSkyColor.value.copy(bg.uBgCenter.value).multiplyScalar(1.3)
    sky.setRGB(sky.r + 0.1, sky.g + 0.1, sky.b + 0.1)
    u.uGroundColor.value.copy(bg.uBgEdge.value).lerp(WHITE, 0.3)

    const az = degToRad(p.num('keyAzimuth'))
    const el = degToRad(p.num('keyElevation'))
    u.uKeyDir.value.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az))
    u.uKeyInt.value = p.num('key')
    u.uEnvInt.value = p.num('environment')
    u.uRimInt.value = p.num('rim')
    this.stage.gl.toneMappingExposure = p.num('exposure')
    bloom.strength = p.num('bloomStrength')
    bloom.radius = p.num('bloomRadius')
    bloom.threshold = p.num('bloomThreshold')
  }

  private swim(dt: number) {
    const { u, p, swimmer, hover } = this
    const follow = hover.inside && p.bool('followMouse')
    swimmer.step(dt, follow ? this.pointerNdc.set(hover.x, hover.y) : null)
    const effort = swimmer.effort

    u.uBlink.value = this.blink.step(dt, p.num('blinkInterval'))
    u.uMouthOpen.value = Math.max(this.gulp.step(dt, p.num('mouthInterval')), p.num('mouth'))
    u.uSwimPhase.value += dt * TAU * p.num('tailBeat') * (0.35 + 0.75 * Math.min(effort, 1.6))
    const flow = dt * p.num('finFlow') * (0.8 + 0.4 * Math.min(effort, 1.5))
    u.uFlow.value += flow
    u.uFlowBig.value += flow * 1.35 * p.num('tailFreq')
    u.uSwimAmp.value = p.num('bodyWave') * (0.45 + 0.55 * Math.min(effort, 1.3))
    u.uSpeedN.value = clamp(effort / 1.2, 0, 1)
    u.uTurn.value = swimmer.turn
    u.uPitch.value = swimmer.pitch
    u.uFinTurn.value = swimmer.finTurn.value
    u.uFinPitch.value = swimmer.finPitch.value

    this.roll.setFromAxisAngle(X_AXIS, clamp(-swimmer.yawRate * 0.12, -0.2, 0.2))
    this.fish.position.copy(swimmer.position)
    this.fish.quaternion.copy(swimmer.heading).multiply(this.roll)
    this.fish.scale.setScalar(p.num('fishScale'))
  }

  private render(dt: number) {
    const { stage, target } = this
    this.updateCamera()
    this.sync()
    if (dt > 0) this.swim(dt)
    stage.gl.setRenderTarget(target)
    stage.gl.clear()
    stage.gl.render(this.scene, this.camera)
    if (this.bloom.strength > 0) this.bloom.render(stage.gl, target, target, dt, false)
    this.output.render(stage.gl, target, target, dt, false)
    stage.present(this.p.num('hueShift'))
  }

  update(frame: SceneFrame) {
    this.p.set(frame.params)
    this.render(Math.min(frame.dt, MAX_DT))
  }

  resize(width: number, height: number) {
    this.stage.resize(width, height)
    this.target.setSize(this.stage.width, this.stage.height)
    this.bloom.setSize(this.stage.width, this.stage.height)
  }

  action(key: string) {
    if (key === 'newDirection') this.swimmer.newDirection()
    if (key === 'blink') this.blink.trigger()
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

export function createScene(ctx: SceneContext): SceneInstance {
  const scene = new HoloFish(ctx)
  try {
    scene.init()
  } catch (error) {
    scene.dispose()
    throw error
  }
  return scene
}
