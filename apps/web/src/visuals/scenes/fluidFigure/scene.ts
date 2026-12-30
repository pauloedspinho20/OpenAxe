/**
 * Fluid Figure - one fullscreen ray march through a glass bust (see
 * ./definition.ts for credit). The figure is traced once into distance volumes;
 * each frame writes the moving fluid into a small distance atlas, marches the
 * figure against both, then adds bloom and a film pass.
 */
import * as THREE from 'three'
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js'

import { GlslStage, floatTarget, passMaterial } from '../../engine/glslStage'
import { ParamReader } from '../../sceneParams'
import type { SceneContext, SceneFrame, SceneInstance, ScenePointerEvent } from '../../types'
import { fluidFigure } from './definition'
import {
  CELL_COUNT,
  EAR_MAX,
  EAR_MIN,
  EAR_RES,
  FLUID_RES,
  FLUID_TILES,
  PROFILE_SIZE,
  VOLUME_MAX,
  VOLUME_MIN,
  VOLUME_RES,
  bakeProfiles,
  type Triple,
} from './figure'
import { StudioLights } from './lights'
import { FigureMotion } from './motion'
import {
  FIGURE_BAKE_FRAGMENT,
  FIGURE_FRAGMENT,
  FILM_FRAGMENT,
  FLUID_MAP_FRAGMENT,
  VERT,
} from './shaders'

const BLOOM_RADIUS = 0.32
const BLOOM_THRESHOLD = 0.6

const val = (value = 0) => ({ value })
const vec3 = (v: Triple = [0, 0, 0]) => ({ value: new THREE.Vector3(...v) })
const color = () => ({ value: new THREE.Color() })

/** Distance (w) and normal (xyz) of the still figure. */
function volumeTarget([width, height, depth]: Triple) {
  const target = new THREE.WebGL3DRenderTarget(width, height, depth, { depthBuffer: false })
  const t = target.texture
  t.format = THREE.RGBAFormat
  t.type = THREE.HalfFloatType
  t.minFilter = t.magFilter = THREE.LinearFilter
  t.wrapS = t.wrapT = t.wrapR = THREE.ClampToEdgeWrapping
  t.generateMipmaps = false
  return target
}

class FluidFigure implements SceneInstance {
  private readonly stage: GlslStage
  private readonly canvas: HTMLCanvasElement
  private readonly p: ParamReader
  private readonly motion: FigureMotion
  private readonly lights: StudioLights
  private readonly camera = new THREE.PerspectiveCamera(26, 1, 0.1, 40)

  private readonly figureVolume = volumeTarget(VOLUME_RES)
  private readonly earVolume = volumeTarget(EAR_RES)
  private readonly fluidAtlas: THREE.WebGLRenderTarget
  private readonly frame: THREE.WebGLRenderTarget
  private readonly bloom: UnrealBloomPass

  private readonly bakeUniforms
  private readonly u
  private readonly filmUniforms
  private readonly materials
  private halfHeight = 1
  private filmTime = 0
  private lastX = NaN
  private lastY = NaN

  constructor(ctx: SceneContext) {
    const stage = new GlslStage(ctx.renderer, ctx.width, ctx.height)
    this.stage = stage
    this.canvas = ctx.canvas
    this.p = new ParamReader(fluidFigure.params, ctx.params)
    this.motion = new FigureMotion(this.p)
    this.lights = new StudioLights(this.p)

    stage.own(this.figureVolume)
    stage.own(this.earVolume)
    this.fluidAtlas = stage.own(
      floatTarget(FLUID_RES[0] * FLUID_TILES[0], FLUID_RES[1] * FLUID_TILES[1], {
        format: THREE.RedFormat,
      }),
    )
    this.frame = stage.own(floatTarget(1, 1))
    this.bloom = stage.own(
      new UnrealBloomPass(new THREE.Vector2(1, 1), 0, BLOOM_RADIUS, BLOOM_THRESHOLD),
    )

    this.bakeUniforms = {
      uProfile: { value: null as THREE.Texture | null },
      uVolumeMin: vec3(),
      uVolumeMax: vec3(),
      uSlice: val(),
      uNormalStep: val(),
    }
    this.u = {
      uFluidMap: { value: this.fluidAtlas.texture },
      uFigure: { value: this.figureVolume.texture },
      uEar: { value: this.earVolume.texture },
      uVolumeMin: vec3(VOLUME_MIN),
      uVolumeSize: {
        value: new THREE.Vector3(...VOLUME_MAX).sub(new THREE.Vector3(...VOLUME_MIN)),
      },
      uVolumeHalfTexel: vec3([0.5 / VOLUME_RES[0], 0.5 / VOLUME_RES[1], 0.5 / VOLUME_RES[2]]),
      uCameraPosition: { value: this.camera.position },
      uInverseViewProjection: { value: new THREE.Matrix4() },
      uPixel: val(0.001),
      uBodyInverse: { value: this.motion.bodyInverse },
      uBodyRotation: { value: this.motion.bodyRotation },
      uNeckRotation: { value: this.motion.neckRotation },
      uNeckShift: { value: this.motion.neckShift },
      uCells: { value: Array.from({ length: CELL_COUNT }, () => new THREE.Vector4()) },
      uCellBlend: val(),
      uGap: val(),
      uIor: val(),
      uDispersion: val(),
      uReflection: val(),
      uOutlineWidth: val(),
      uOutline: color(),
      uShellDetail: val(),
      uBackground: color(),
      ...this.lights.uniforms,
    }
    this.filmUniforms = {
      tDiffuse: { value: this.frame.texture },
      uTexel: { value: new THREE.Vector2() },
      uAspect: val(1),
      uFrame: val(),
      uAberration: val(),
      uSharpen: val(),
      uGrain: val(),
    }
    const make = (fragment: string, uniforms: Record<string, THREE.IUniform>) =>
      stage.own(passMaterial(VERT, fragment, uniforms))
    this.materials = {
      bake: make(FIGURE_BAKE_FRAGMENT, this.bakeUniforms),
      fluidMap: make(FLUID_MAP_FRAGMENT, this.u),
      figure: make(FIGURE_FRAGMENT, this.u),
      film: make(FILM_FRAGMENT, this.filmUniforms),
    }
    this.sizeFrame()
  }

  async init() {
    await this.stage.compile(Object.values(this.materials))
    this.bakeFigure()
    this.render(0, 0, 0)
    this.stage.assertShaders()
  }

  private bakeFigure() {
    const { stage, bakeUniforms: b } = this
    const profile = new THREE.DataTexture(
      bakeProfiles(),
      PROFILE_SIZE,
      2,
      THREE.RGBAFormat,
      THREE.FloatType,
    )
    profile.needsUpdate = true
    b.uProfile.value = profile
    const bake = (target: THREE.WebGL3DRenderTarget, min: Triple, max: Triple, step: number) => {
      b.uVolumeMin.value.set(...min)
      b.uVolumeMax.value.set(...max)
      b.uNormalStep.value = step
      for (let i = 0; i < target.depth; i++) {
        b.uSlice.value = (i + 0.5) / target.depth
        stage.pass(this.materials.bake, target, i)
      }
    }
    bake(this.figureVolume, VOLUME_MIN, VOLUME_MAX, 0.01)
    bake(this.earVolume, EAR_MIN, EAR_MAX, 0.0025)
    b.uProfile.value = null
    profile.dispose()
  }

  private syncCamera() {
    const { camera, p, u, stage } = this
    const aspect = stage.width / stage.height
    const zoom = p.num('zoom')
    const slope = Math.tan(THREE.MathUtils.degToRad(p.num('fov')) / 2)
    // Landscape frames are 2 units tall. Narrow ones keep the shoulders readable.
    this.halfHeight = Math.max(1.03, 0.92 / aspect) / zoom
    // The extra height of a narrow frame goes above the head.
    const y = p.num('height') + (this.halfHeight - 1.03 / zoom) * 0.55
    camera.fov = p.num('fov')
    camera.aspect = aspect
    camera.position.set(0, y, this.halfHeight / slope)
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld()
    u.uInverseViewProjection.value
      .multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
      .invert()
    u.uPixel.value = (2 * slope) / this.frame.height
  }

  private syncParams() {
    const { u, filmUniforms: f, p } = this
    u.uCellBlend.value = p.num('cellBlend')
    u.uGap.value = p.num('glassGap')
    u.uIor.value = p.num('ior')
    u.uDispersion.value = p.num('dispersion')
    u.uReflection.value = p.num('reflection')
    u.uOutlineWidth.value = p.num('outlineWidth')
    u.uShellDetail.value = p.num('shellDetail')
    u.uBackground.value.set(p.str('background'))
    u.uOutline.value.set(p.str('outline')).multiplyScalar(p.num('outlineStrength'))
    this.bloom.strength = p.num('bloom')
    f.uAberration.value = p.num('aberration')
    f.uSharpen.value = p.num('sharpen')
    f.uGrain.value = p.num('grain')
  }

  private render(realDt: number, onset: number, activity: number) {
    const { stage, p, motion, materials, u, frame } = this
    const running = !p.bool('paused')
    const timeScale = running ? p.num('timeScale') : 0
    this.syncParams()
    this.sizeFrame()
    this.syncCamera()
    if (running) {
      motion.update(
        {
          dt: realDt,
          onset,
          activity,
          halfHeight: this.halfHeight,
          aspect: this.camera.aspect,
          cameraY: this.camera.position.y,
        },
        timeScale,
      )
      this.filmTime += realDt
    }
    motion.placeCells(u.uCells.value)
    this.lights.update({
      dt: realDt * timeScale,
      beat: motion.beat,
      calm: motion.calm,
      accent: motion.accent,
    })
    this.filmUniforms.uFrame.value = Math.floor(this.filmTime * 24) % 997

    stage.pass(materials.fluidMap, this.fluidAtlas)
    stage.pass(materials.figure, frame)
    if (this.bloom.strength > 0) this.bloom.render(stage.gl, frame, frame, realDt, false)
    stage.pass(materials.film, null)
    stage.present(p.num('hueShift'))
  }

  update({ dt, params, audio }: SceneFrame) {
    this.p.set(params)
    this.render(dt, audio.onset, audio.activity)
  }

  resize(width: number, height: number) {
    this.stage.resize(width, height)
    this.sizeFrame()
  }

  /** The figure renders below the stage's size; the film pass scales it up. */
  private sizeFrame() {
    const { stage, frame, filmUniforms: f } = this
    const scale = Number(this.p.str('renderScale')) || 1
    const width = Math.max(1, Math.round(stage.width * scale))
    const height = Math.max(1, Math.round(stage.height * scale))
    f.uAspect.value = stage.width / stage.height
    if (width === frame.width && height === frame.height) return
    frame.setSize(width, height)
    this.bloom.setSize(width / 2, height / 2)
    f.uTexel.value.set(1 / width, 1 / height)
  }

  action(key: string) {
    if (key === 'syncBeat') this.motion.syncBeat()
    else if (key === 'lookNow') this.motion.lookNow()
  }

  pointer(e: ScenePointerEvent) {
    if (e.type === 'leave') {
      this.motion.leavePointer()
      return
    }
    // A resting mouse still reports tiny moves.
    if (Math.hypot(e.x - this.lastX, e.y - this.lastY) < 2) return
    this.lastX = e.x
    this.lastY = e.y
    const { clientWidth, clientHeight } = this.canvas
    this.motion.movePointer(
      (e.x / Math.max(1, clientWidth)) * 2 - 1,
      1 - (e.y / Math.max(1, clientHeight)) * 2,
    )
  }

  dispose() {
    this.stage.dispose()
  }
}

export async function createScene(ctx: SceneContext): Promise<SceneInstance> {
  const scene = new FluidFigure(ctx)
  try {
    await scene.init()
  } catch (error) {
    scene.dispose()
    throw error
  }
  return scene
}
