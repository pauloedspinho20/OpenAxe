/**
 * Ink Collision - two inks poured into a tank of water (see ./definition.ts for
 * credit).
 *
 * The water is a coarse 3D velocity grid stored as a 2D atlas. The ink is a much
 * finer 3D texture, too big to move every frame: a flow map collects how far the
 * water has carried it, and the ink is resampled through that map a few slices
 * per frame, one full pass every BAKE_PERIOD. The picture is ray marched through
 * the ink, the flow map still pending and a small volume of light and shadow.
 */
import * as THREE from 'three'

import { newAttack } from '../../audio/attack'
import {
  GlslStage,
  HoverPointer,
  floatTarget,
  passMaterial,
  swap,
  type TargetPair,
} from '../../engine/glslStage'
import { GpuBudget } from '../../engine/gpuBudget'
import { ParamReader } from '../../sceneParams'
import type { SceneContext, SceneFrame, SceneInstance, ScenePointerEvent } from '../../types'
import { inkCollision } from './definition'
import { RAMP_SIZE, absorption, mixRamp, randomInks } from './pigments'
import { BAKE_PERIOD, SHADERS, VERTEX } from './shaders'

interface Quality {
  /** Voxels in the ink volume and in the flow grid. */
  readonly ink: number
  readonly flow: number
  /** Cell size of the light volume. */
  readonly light: number
  /** Pressure iterations. */
  readonly pressure: number
}

const HIGH: Quality = { ink: 13e6, flow: 7e5, light: 0.02, pressure: 22 }
const QUALITY: Readonly<Record<string, Quality>> = {
  Low: { ink: 3.2e6, flow: 2.2e5, light: 0.026, pressure: 16 },
  Medium: { ink: 6.5e6, flow: 3.8e5, light: 0.022, pressure: 18 },
  High: HIGH,
  Ultra: { ink: 22e6, flow: 1.1e6, light: 0.018, pressure: 26 },
}

/** Visible area at z = 0 in world units: height 1 at 16:9. */
const VIEW_AREA = 16 / 9
const TANK_DEPTH = 0.62
/** Hidden border around the frame, where the ink is poured. */
const TANK_MARGIN = 0.19
/** Longest simulation step and frame, in seconds. */
const MAX_SUBSTEP = 1 / 30
const MAX_FRAME = 1 / 15
/** Seconds the ink takes to dissolve at the end of a cycle, and on request. */
const DISSOLVE_TIME = 3.2
const QUICK_DISSOLVE = 1
/** Seconds to wait after a size change before rebuilding the tank. */
const REBUILD_DELAY = 0.2
const NOISE_SIZE = 64

interface Volumes {
  readonly box: THREE.Vector3
  readonly grid: THREE.Vector3
  readonly cols: number
  readonly inkSize: THREE.Vector3
  readonly lightSize: THREE.Vector3
  readonly quality: Quality
  readonly velocity: TargetPair
  readonly curl: THREE.WebGLRenderTarget
  readonly divergence: THREE.WebGLRenderTarget
  /** Newest first. */
  readonly pressure: THREE.WebGLRenderTarget[]
  /** Finished flow map, used while the ink is resampled. */
  map: THREE.WebGLRenderTarget
  /** Flow map of the previous resampling. */
  mapOld: THREE.WebGLRenderTarget
  /** Flow map that is still growing. */
  readonly mapNow: TargetPair
  inkShown: THREE.WebGL3DRenderTarget
  inkWritten: THREE.WebGL3DRenderTarget
  inkOld: THREE.WebGL3DRenderTarget
  readonly warp: THREE.WebGL3DRenderTarget
  readonly light: TargetPair
}

const clamp01 = (v: number) => Math.min(Math.max(v, 0), 1)
const smooth = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}

/** Smooth random value for uneven pouring. */
function wobble(x: number): number {
  const hash = (n: number) => {
    const s = Math.sin(n * 127.1) * 43758.5453
    return s - Math.floor(s)
  }
  const i = Math.floor(x)
  const u = smooth(0, 1, x - i)
  return hash(i) * (1 - u) + hash(i + 1) * u
}

const noTexture = () => ({ value: null as THREE.Texture | null })
const number = (value = 0) => ({ value })
const vec3 = () => ({ value: new THREE.Vector3() })
const vec4Pair = () => ({ value: [new THREE.Vector4(), new THREE.Vector4()] as const })

function volumeTarget(
  size: THREE.Vector3,
  format: THREE.PixelFormat,
  wrap: THREE.Wrapping = THREE.ClampToEdgeWrapping,
): THREE.WebGL3DRenderTarget {
  const target = new THREE.WebGL3DRenderTarget(size.x, size.y, size.z, { depthBuffer: false })
  const t = target.texture
  t.format = format
  t.type = THREE.HalfFloatType
  t.minFilter = t.magFilter = THREE.LinearFilter
  t.wrapS = t.wrapT = t.wrapR = wrap
  t.generateMipmaps = false
  return target
}

function gridFor(box: THREE.Vector3, voxels: number): THREE.Vector3 {
  const cell = Math.cbrt((box.x * box.y * box.z) / voxels)
  return box.clone().divideScalar(cell).round()
}

class InkCollision implements SceneInstance {
  private readonly stage: GlslStage
  private readonly p: ParamReader
  private readonly hover: HoverPointer
  private readonly budget: GpuBudget
  private readonly pressureType: THREE.TextureDataType

  private readonly shared
  private readonly own
  private readonly passes: Record<keyof typeof SHADERS, THREE.RawShaderMaterial>
  private readonly noise: THREE.WebGL3DRenderTarget
  private readonly image: THREE.WebGLRenderTarget
  private readonly ramp: THREE.DataTexture
  private volumes!: Volumes

  private readonly view = { width: VIEW_AREA, height: 1 }
  private quality = ''
  private rebuildIn = 0
  private entrySides: string
  private colorKey = ''
  private inkPair: [string, string]

  private readonly cycle = { time: 0, fadeStart: Infinity, fadeLength: DISSOLVE_TIME }
  private readonly jets = [0, 1].map(() => ({
    delay: 0,
    seed: 0,
    travel: 0,
    travelStart: 0,
    /** Extra ink pushed in by attacks: what is asked for, and what flows. */
    burst: 0,
    push: 0,
  }))
  private nextJet = 0
  private prevOnset = 0
  private bakeProgress = 0
  private bakedLayers = 0
  private readonly stirAt = new THREE.Vector2()

  constructor(ctx: SceneContext) {
    const stage = new GlslStage(ctx.renderer, ctx.width, ctx.height)
    this.stage = stage
    this.p = new ParamReader(inkCollision.params, ctx.params)
    this.hover = new HoverPointer(ctx.canvas)
    this.entrySides = this.p.str('entrySides')
    this.inkPair = randomInks()
    this.budget = stage.own(
      new GpuBudget(stage.gl.getContext() as WebGL2RenderingContext, this.p.num('renderScale')),
    )
    // Cleared volumes must read as no ink, in the alpha channel too
    stage.gl.setClearColor(0x000000, 0)
    this.pressureType = stage.gl.extensions.has('EXT_color_buffer_float')
      ? THREE.FloatType
      : THREE.HalfFloatType

    const size = new THREE.Vector3(NOISE_SIZE, NOISE_SIZE, NOISE_SIZE)
    this.noise = stage.own(volumeTarget(size, THREE.RGBAFormat, THREE.RepeatWrapping))
    this.image = stage.own(floatTarget(2, 2))
    this.ramp = stage.own(
      new THREE.DataTexture(
        new Uint16Array(RAMP_SIZE * 2 * 4),
        RAMP_SIZE,
        2,
        THREE.RGBAFormat,
        THREE.HalfFloatType,
      ),
    )
    this.ramp.minFilter = this.ramp.magFilter = THREE.LinearFilter

    this.shared = {
      uGrid: vec3(),
      uCols: number(1),
      uBox: { value: new THREE.Vector3(1, 1, 1) },
      uNoise: { value: this.noise.texture },
      uNozzlePos: { value: [new THREE.Vector3(), new THREE.Vector3()] as const },
      uNozzleDir: {
        value: [new THREE.Vector3(1, 0, 0), new THREE.Vector3(-1, 0, 0)] as const,
      },
      uTime: number(),
      uDt: number(1 / 60),
      uVelocity: noTexture(),
      uCurl: noTexture(),
      uInk: noTexture(),
      uWarp: noTexture(),
      uLight: noTexture(),
      uLightDir: { value: new THREE.Vector3(0, 1, 0) },
      uLayer: number(),
    }
    this.own = {
      velocity: {
        uNozzle: vec4Pair(),
        uDrift: number(),
        uSwirl: number(),
        uStir: number(),
        uBillow: number(),
        uViscosity: number(),
        uJetRadius: number(0.05),
        uStirPath: { value: new THREE.Vector4() },
        uStirVelocity: { value: new THREE.Vector2() },
        uStirPush: number(),
      },
      pressure: {
        uPressure: noTexture(),
        uPressureOld: noTexture(),
        uDivergence: noTexture(),
        uOmega: number(1),
      },
      project: { uPressure: noTexture() },
      map: { uMap: noTexture(), uTurbulence: number() },
      ink: {
        uMap: noTexture(),
        uKeep: number(1),
        uDiffusion: number(),
        uCrisp: number(),
        // Frozen while the ink is resampled
        uNozzle: vec4Pair(),
      },
      warp: { uMap: noTexture(), uMapNow: noTexture(), uSlice: number() },
      light: { uLightOld: noTexture(), uLightCell: vec3() },
      march: {
        uInkOld: noTexture(),
        uMapOld: noTexture(),
        uBlend: number(1),
        uMixRamp: { value: this.ramp },
        uInkCell: vec3(),
        uAbsorbA: vec3(),
        uAbsorbB: vec3(),
        uTanHalf: { value: new THREE.Vector2() },
        uDistance: number(2),
        uSkip: number(0.01),
        uDensity: number(100),
        uIntensity: number(1),
        uAmbient: number(),
        uShadow: number(1),
        uDetailShadow: number(1),
        uVeilGlow: number(),
        uDepthFade: number(),
        uHollow: number(),
      },
      final: {
        uImage: { value: this.image.texture },
        uBackground: { value: new THREE.Color() },
        uSaturation: number(1),
      },
      moveInk: { uOldBox: vec3() },
      moveVelocity: { uNewGrid: vec3(), uNewCols: number(1), uNewBox: vec3() },
    }

    const own: Partial<Record<keyof typeof SHADERS, Record<string, THREE.IUniform>>> = this.own
    const passes = {} as Record<keyof typeof SHADERS, THREE.RawShaderMaterial>
    for (const name of Object.keys(SHADERS) as (keyof typeof SHADERS)[]) {
      passes[name] = stage.own(
        passMaterial(VERTEX, SHADERS[name], { ...this.shared, ...own[name] }),
      )
    }
    this.passes = passes
  }

  async init() {
    await this.stage.compile(Object.values(this.passes))
    for (let i = 0; i < NOISE_SIZE; i++) {
      this.shared.uLayer.value = i / NOISE_SIZE
      this.stage.pass(this.passes.noise, this.noise, i)
    }
    this.layout()
    this.rebuildVolumes()
    this.startCycle()
    this.syncColors()
    this.syncLook()
    this.simulate(1 / 60)
    this.renderPicture()
    this.stage.assertShaders()
  }

  // ——— Targets ———

  private createVolumes(box: THREE.Vector3, quality: Quality): Volumes {
    const { stage } = this
    const grid = gridFor(box, quality.flow)
    const cols = Math.max(1, Math.round(Math.sqrt((grid.z * grid.y) / grid.x)))
    const width = grid.x * cols
    const height = grid.y * Math.ceil(grid.z / cols)
    const inkSize = gridFor(box, quality.ink)
    const lightSize = box.clone().divideScalar(quality.light).round()
    const cleared = <T extends THREE.WebGLRenderTarget>(target: T): T => {
      this.clear(stage.own(target))
      return target
    }
    const atlas = () => cleared(floatTarget(width, height))
    const scalar = () =>
      cleared(
        floatTarget(width, height, {
          format: THREE.RedFormat,
          type: this.pressureType,
          minFilter: THREE.NearestFilter,
          magFilter: THREE.NearestFilter,
        }),
      )
    const ink = () => cleared(volumeTarget(inkSize, THREE.RGFormat))
    const light = () => cleared(volumeTarget(lightSize, THREE.RGBAFormat))
    return {
      box,
      grid,
      cols,
      inkSize,
      lightSize,
      quality,
      velocity: { read: atlas(), write: atlas() },
      curl: atlas(),
      divergence: scalar(),
      pressure: [scalar(), scalar(), scalar()],
      map: atlas(),
      mapOld: atlas(),
      mapNow: { read: atlas(), write: atlas() },
      inkShown: ink(),
      inkWritten: ink(),
      inkOld: ink(),
      warp: cleared(volumeTarget(grid, THREE.RGBAFormat)),
      light: { read: light(), write: light() },
    }
  }

  private targets(v: Volumes): THREE.WebGLRenderTarget[] {
    return [
      v.velocity.read,
      v.velocity.write,
      v.curl,
      v.divergence,
      ...v.pressure,
      v.map,
      v.mapOld,
      v.mapNow.read,
      v.mapNow.write,
      v.inkShown,
      v.inkWritten,
      v.inkOld,
      v.warp,
      v.light.read,
      v.light.write,
    ]
  }

  private clear(target: THREE.WebGLRenderTarget) {
    const { gl } = this.stage
    const layers = target instanceof THREE.WebGL3DRenderTarget ? target.depth : 1
    for (let i = 0; i < layers; i++) {
      gl.setRenderTarget(target, i)
      gl.clear(true, false, false)
    }
  }

  private bindInk() {
    this.shared.uInk.value = this.volumes.inkShown.texture
    this.own.march.uInkOld.value = this.volumes.inkOld.texture
    this.own.march.uMapOld.value = this.volumes.mapOld.texture
  }

  private bindVolumes() {
    const { shared, own, volumes: v } = this
    shared.uGrid.value.copy(v.grid)
    shared.uCols.value = v.cols
    shared.uBox.value.copy(v.box)
    shared.uVelocity.value = v.velocity.read.texture
    shared.uCurl.value = v.curl.texture
    shared.uWarp.value = v.warp.texture
    shared.uLight.value = v.light.read.texture
    own.light.uLightCell.value.set(1, 1, 1).divide(v.lightSize)
    own.march.uInkCell.value.copy(v.box).divide(v.inkSize)
    own.march.uSkip.value = v.box.x / v.grid.x
    this.bindInk()
  }

  /** New volumes for the current size and quality, carrying the picture over. */
  private rebuildVolumes() {
    const { shared, own, passes, stage } = this
    this.quality = this.p.str('volumeQuality')
    this.rebuildIn = 0
    const box = new THREE.Vector3(
      this.view.width + 2 * TANK_MARGIN,
      this.view.height + 2 * TANK_MARGIN,
      TANK_DEPTH,
    )
    const old = this.volumes as Volumes | undefined
    const next = this.createVolumes(box, QUALITY[this.quality] ?? HIGH)
    if (old) {
      own.moveVelocity.uNewGrid.value.copy(next.grid)
      own.moveVelocity.uNewCols.value = next.cols
      own.moveVelocity.uNewBox.value.copy(next.box)
      stage.pass(passes.moveVelocity, next.velocity.read)
      // The nozzles follow the new frame edges
      const scale = next.box.clone().divide(old.box)
      for (const v of shared.uNozzlePos.value) v.multiply(scale)
      for (const v of shared.uNozzleDir.value) v.multiply(scale).normalize()
      own.moveInk.uOldBox.value.copy(old.box)
      shared.uBox.value.copy(next.box)
      for (let i = 0; i < next.inkSize.z; i++) {
        shared.uLayer.value = (i + 0.5) / next.inkSize.z
        stage.pass(passes.moveInk, next.inkShown, i)
        stage.pass(passes.moveInk, next.inkOld, i)
      }
    }
    this.volumes = next
    this.bakeProgress = 0
    this.bakedLayers = 0
    this.bindVolumes()
    if (old) for (const target of this.targets(old)) stage.release(target)
    this.budget.warmUp()
  }

  /** The visible area stays constant, so the ink keeps its scale on any aspect ratio. */
  private layout() {
    const aspect = this.stage.width / this.stage.height
    this.view.height = Math.sqrt(VIEW_AREA / aspect)
    this.view.width = this.view.height * aspect
  }

  private sizeImage() {
    const { scale } = this.budget
    const width = Math.max(2, Math.round(this.stage.width * scale))
    const height = Math.max(2, Math.round(this.stage.height * scale))
    if (this.image.width !== width || this.image.height !== height) {
      this.image.setSize(width, height)
    }
  }

  // ——— Pouring ———

  /** Two nozzles on opposite sides of the frame. */
  private pickSides() {
    const spread = (width: number) => (Math.random() - 0.5) * width
    const flip = () => (Math.random() < 0.5 ? -1 : 1)
    let angle: number
    if (this.entrySides === 'Left / Right') angle = spread(0.7)
    else if (this.entrySides === 'Top / Bottom') angle = Math.PI / 2 + spread(0.7)
    else if (this.entrySides === 'Diagonal') angle = flip() * (Math.PI / 4 + spread(0.3))
    else angle = Math.random() * Math.PI
    if (Math.random() < 0.5) angle += Math.PI

    // The first nozzle sits where this direction leaves the frame, the second exactly opposite
    const x = Math.cos(angle)
    const y = Math.sin(angle)
    const reach = 0.94 / Math.max(Math.abs(x), Math.abs(y)) / 2
    const sideways = Math.abs(x) > Math.abs(y)
    const edgeX = x * reach * this.view.width + (sideways ? Math.sign(x) * 0.1 : 0)
    const edgeY = y * reach * this.view.height + (sideways ? 0 : Math.sign(y) * 0.1)
    // The jets pass side by side and wrap around each other
    const miss = flip() * (0.05 + Math.random() * 0.06)
    for (const i of [0, 1] as const) {
      const sign = i === 0 ? 1 : -1
      const position = this.shared.uNozzlePos.value[i]
      position.set(sign * edgeX, sign * edgeY, sign * Math.random() * 0.05)
      this.shared.uNozzleDir.value[i]
        .set(-y * sign * miss - position.x, x * sign * miss - position.y, -position.z)
        .normalize()
    }
  }

  private get dissolving() {
    return this.cycle.fadeStart !== Infinity
  }

  /** Each attack pushes a burst of ink in, from the two sides in turn. */
  private pourOnAttack(onset: number) {
    const hit = newAttack(onset, this.prevOnset)
    this.prevOnset = onset
    if (hit <= 0 || this.dissolving || !this.p.bool('attackPour')) return
    this.jets[this.nextJet]!.burst = 0.45 + 0.55 * hit
    this.nextJet = 1 - this.nextJet
  }

  private updateNozzles(dt: number) {
    const duration = this.p.num('pourDuration')
    const pourSpeed = this.p.num('pourSpeed')
    const amount = this.p.num('inkAmount')
    for (const i of [0, 1] as const) {
      const jet = this.jets[i]!
      const time = this.cycle.time - jet.delay
      const open = smooth(0, 0.35, time) * (1 - smooth(duration - 0.8, duration, time))
      const pulse = wobble(time * 0.95 + jet.seed)
      const gust = wobble(time * 2.3 + jet.seed * 1.7)
      // A long first pour, then separate puffs that break through the older ink
      const pause = 0.42 * smooth(3, 7, time)
      const first = 0.5 * (1 - smooth(0.8, 1.6, time))
      const poured = open * smooth(0.12 + pause, 0.5 + pause, pulse * 0.75 + gust * 0.35 + first)
      // Opening faster than the ink is resampled would show as a grid by the nozzle
      jet.push += (jet.burst - jet.push) * (1 - Math.exp(-dt / BAKE_PERIOD))
      jet.burst *= Math.exp(-dt / 0.45)
      const flow = Math.max(poured, jet.push > 0.02 ? jet.push : 0)
      // The pattern must never outrun the liquid
      const speed = pourSpeed * (0.12 + 1.03 * flow) * Math.max(open, clamp01(jet.push * 4))
      jet.travel += speed * dt
      this.own.velocity.uNozzle.value[i].set(
        amount * Math.sqrt(flow) * (0.8 + 0.4 * gust),
        speed,
        jet.travel,
        0,
      )
    }
  }

  private startCycle() {
    for (const target of this.targets(this.volumes)) this.clear(target)
    this.bakeProgress = 0
    this.bakedLayers = 0
    this.cycle.time = 0
    this.cycle.fadeStart = Infinity
    if (this.p.bool('randomColors')) this.inkPair = randomInks()
    this.pickSides()
    for (const i of [0, 1] as const) {
      const jet = this.jets[i]!
      jet.delay = 0.15 + i * this.p.num('secondInkDelay')
      jet.seed = Math.random() * 100
      jet.travel = jet.travelStart = Math.random() * 10
      jet.burst = jet.push = 0
      this.own.velocity.uNozzle.value[i].set(0, 0, jet.travel, 0)
      this.own.ink.uNozzle.value[i].set(0, 0, jet.travel, jet.travel)
    }
  }

  /** Dissolves the current ink first, so nothing disappears abruptly. */
  private requestNewInk() {
    if (this.dissolving) return
    this.cycle.fadeStart = this.cycle.time
    this.cycle.fadeLength = QUICK_DISSOLVE
  }

  private updateCycle(dt: number) {
    const { cycle } = this
    cycle.time += dt
    const end = this.p.num('cycleDuration') - DISSOLVE_TIME
    if (!this.dissolving && this.p.bool('autoCycle') && cycle.time > end) {
      cycle.fadeStart = cycle.time
      cycle.fadeLength = DISSOLVE_TIME
    }
    if (cycle.time - cycle.fadeStart > cycle.fadeLength) this.startCycle()
  }

  // ——— Simulation ———

  /** Follows the pointer with a short lag, in world units at the middle of the tank. */
  private updateStir(dt: number) {
    const u = this.own.velocity
    const stir = this.p.num('stir')
    u.uStirPush.value = 0
    if (!this.hover.inside || stir <= 0 || dt <= 0) return
    const at = this.stirAt
    const k = 1 - Math.exp(-12 * dt)
    const dx = (this.pointerX() - at.x) * k
    const dy = (this.pointerY() - at.y) * k
    u.uStirPath.value.set(at.x, at.y, at.x + dx, at.y + dy)
    at.x += dx
    at.y += dy
    const speed = Math.hypot(dx, dy) / dt
    const limit = Math.min(1, 1 / Math.max(speed, 1e-5)) / dt
    u.uStirVelocity.value.set(dx * limit, dy * limit)
    u.uStirPush.value = Math.min(0.35 * stir, 1) * smooth(0.02, 0.2, speed)
  }

  private pointerX() {
    return (this.hover.x * this.view.width) / 2 / this.p.num('zoom')
  }

  private pointerY() {
    return (this.hover.y * this.view.height) / 2 / this.p.num('zoom')
  }

  private solveFlow(dt: number) {
    const { shared, own, passes, stage, volumes: v } = this
    const { time } = this.cycle
    shared.uDt.value = dt
    shared.uTime.value += dt
    this.updateNozzles(dt)

    // The currents take over after the pour
    const calm = smooth(8, 14, time)
    const swirl = this.p.num('swirl')
    own.velocity.uDrift.value = this.p.num('drift') * (1 - 0.75 * calm)
    own.velocity.uSwirl.value = swirl
    own.velocity.uStir.value = swirl * (0.05 + 0.07 * calm)
    own.velocity.uBillow.value = this.p.num('billow') * 2 * (1 - 0.6 * smooth(4, 12, time))
    own.velocity.uViscosity.value = 0.00025 + 0.0003 * calm
    own.velocity.uJetRadius.value = this.p.num('inkAmount')
    shared.uVelocity.value = v.velocity.read.texture
    stage.pass(passes.velocity, v.velocity.write)
    shared.uVelocity.value = v.velocity.write.texture
    stage.pass(passes.divergence, v.divergence)

    // Jacobi iterations with Chebyshev acceleration
    const [p, u] = [v.pressure, own.pressure]
    u.uDivergence.value = v.divergence.texture
    const radius2 = 0.975 ** 2
    let omega = 1
    for (let i = 0; i < v.quality.pressure; i++) {
      if (i === 1) omega = 2 / (2 - radius2)
      else if (i > 1) omega = 4 / (4 - radius2 * omega)
      u.uOmega.value = omega
      u.uPressure.value = p[0]!.texture
      u.uPressureOld.value = p[i === 0 ? 0 : 1]!.texture
      stage.pass(passes.pressure, p[2]!)
      p.unshift(p.pop()!)
    }
    own.project.uPressure.value = p[0]!.texture
    stage.pass(passes.project, v.velocity.read)
    shared.uVelocity.value = v.velocity.read.texture
    stage.pass(passes.curl, v.curl)

    own.map.uMap.value = v.mapNow.read.texture
    own.map.uTurbulence.value = this.p.num('turbulence') * (1 - 0.7 * smooth(3, 11, time))
    stage.pass(passes.map, v.mapNow.write)
    swap(v.mapNow)
  }

  /** The large ink volume is resampled a few slices per frame, so the load stays even. */
  private resampleInk(dt: number) {
    const { volumes: v } = this
    const layers = v.inkSize.z
    this.bakeProgress += dt / BAKE_PERIOD
    const goal = Math.min(layers, Math.ceil(this.bakeProgress * layers))
    this.own.ink.uMap.value = v.map.texture
    for (; this.bakedLayers < goal; this.bakedLayers++) {
      this.shared.uLayer.value = (this.bakedLayers + 0.5) / layers
      this.stage.pass(this.passes.ink, v.inkWritten, this.bakedLayers)
    }
    if (this.bakedLayers < layers) return
    const previous = v.inkOld
    v.inkOld = v.inkShown
    v.inkShown = v.inkWritten
    v.inkWritten = previous
    this.startResample()
    this.bindInk()
  }

  /** Freezes the current flow map and nozzle state for the next resampling. */
  private startResample() {
    const { volumes: v } = this
    const spare = v.mapOld
    v.mapOld = v.map
    v.map = v.mapNow.read
    v.mapNow.read = spare
    this.clear(spare)
    this.bakeProgress = 0
    this.bakedLayers = 0
    const u = this.own.ink
    u.uDiffusion.value = this.p.num('softness')
    u.uCrisp.value = this.p.num('crispness')
    u.uKeep.value = Math.exp(-this.p.num('dilution') * BAKE_PERIOD)
    for (const i of [0, 1] as const) {
      const jet = this.jets[i]!
      const frozen = u.uNozzle.value[i].copy(this.own.velocity.uNozzle.value[i])
      frozen.w = jet.travelStart
      jet.travelStart = jet.travel
    }
  }

  private updateWarp() {
    const { volumes: v } = this
    const u = this.own.warp
    u.uMap.value = v.map.texture
    u.uMapNow.value = v.mapNow.read.texture
    for (let i = 0; i < v.grid.z; i++) {
      u.uSlice.value = i
      this.stage.pass(this.passes.warp, v.warp, i)
    }
  }

  private updateLight() {
    const { light, lightSize } = this.volumes
    this.own.light.uLightOld.value = light.read.texture
    for (let i = 0; i < lightSize.z; i++) {
      this.shared.uLayer.value = (i + 0.5) / lightSize.z
      this.stage.pass(this.passes.light, light.write, i)
    }
    swap(light)
    this.shared.uLight.value = light.read.texture
  }

  private simulate(dt: number) {
    if (dt <= 0) return
    this.updateCycle(dt)
    const steps = Math.max(1, Math.ceil(dt / MAX_SUBSTEP - 1e-6))
    for (let i = 0; i < steps; i++) this.solveFlow(dt / steps)
    this.resampleInk(dt)
    this.updateWarp()
    this.updateLight()
  }

  // ——— Picture ———

  private syncColors() {
    if (!this.p.bool('randomColors')) {
      this.inkPair = [this.p.str('inkColorA'), this.p.str('inkColorB')]
    }
    const [a, b] = this.inkPair
    const key = `${a}|${b}`
    if (key === this.colorKey) return
    this.colorKey = key
    const data = this.ramp.image.data as Uint16Array
    mixRamp(a, b).forEach((v, i) => {
      data[i] = THREE.DataUtils.toHalfFloat(v)
    })
    this.ramp.needsUpdate = true
    this.own.march.uAbsorbA.value.set(...absorption(a))
    this.own.march.uAbsorbB.value.set(...absorption(b))
  }

  private syncLook() {
    const { march, final } = this.own
    const azimuth = THREE.MathUtils.degToRad(this.p.num('lightAzimuth'))
    const elevation = THREE.MathUtils.degToRad(this.p.num('lightElevation'))
    this.shared.uLightDir.value.set(
      Math.sin(azimuth) * Math.cos(elevation),
      Math.sin(elevation),
      Math.cos(azimuth) * Math.cos(elevation),
    )
    march.uIntensity.value = this.p.num('lightIntensity')
    march.uAmbient.value = this.p.num('ambientLight')
    march.uShadow.value = this.p.num('shadowStrength')
    march.uDetailShadow.value = this.p.num('detailShadow')
    march.uVeilGlow.value = this.p.num('veilGlow')
    march.uDepthFade.value = this.p.num('depthFade')
    final.uSaturation.value = this.p.num('saturation')
    final.uBackground.value.set(this.p.str('backgroundColor'))

    const tan = Math.tan(THREE.MathUtils.degToRad(this.p.num('fieldOfView')) / 2)
    march.uTanHalf.value.set((tan * this.view.width) / this.view.height, tan)
    march.uDistance.value = this.view.height / 2 / tan / this.p.num('zoom')
  }

  private renderPicture() {
    const { march } = this.own
    const { time, fadeStart, fadeLength } = this.cycle
    const fade = clamp01((time - fadeStart) / fadeLength)
    // The ink slowly thins out into translucent veils; at the end the thin parts vanish first
    const age = smooth(5, this.p.num('cycleDuration') * 0.9, time) * this.p.num('veils')
    march.uDensity.value = this.p.num('inkDensity') * (1 - 0.6 * age) * (1 - fade) ** 4
    march.uHollow.value = 0.92 * age
    march.uBlend.value = Math.min(this.bakeProgress, 1)
    this.budget.update(this.p.bool('adaptiveQuality'), this.p.num('renderScale'))
    this.sizeImage()
    this.budget.measure(() => this.stage.pass(this.passes.march, this.image))
    this.stage.pass(this.passes.final, null)
    this.stage.present(this.p.num('hueShift'))
  }

  // ——— SceneInstance ———

  update(frame: SceneFrame) {
    this.p.set(frame.params)
    if (this.rebuildIn > 0) {
      this.rebuildIn -= frame.dt
      if (this.rebuildIn <= 0) this.rebuildVolumes()
    }
    if (this.p.str('volumeQuality') !== this.quality) this.rebuildVolumes()
    const sides = this.p.str('entrySides')
    if (sides !== this.entrySides) {
      this.entrySides = sides
      this.requestNewInk()
    }

    this.pourOnAttack(frame.audio.onset)
    this.updateStir(frame.dt)
    this.syncLook()
    this.simulate(Math.min(frame.dt, MAX_FRAME) * this.p.num('speed'))
    this.syncColors()
    this.renderPicture()
  }

  resize(width: number, height: number) {
    this.stage.resize(width, height)
    const before = this.view.width
    this.layout()
    if (Math.abs(this.view.width - before) > 1e-4) this.rebuildIn = REBUILD_DELAY
  }

  action(key: string) {
    if (key === 'newInk') this.requestNewInk()
  }

  pointer(e: ScenePointerEvent) {
    if (e.type === 'leave') {
      this.hover.leave()
      return
    }
    const entering = !this.hover.inside
    this.hover.move(e.x, e.y)
    if (entering) this.stirAt.set(this.pointerX(), this.pointerY())
  }

  dispose() {
    this.hover.dispose()
    this.stage.dispose()
  }
}

export async function createScene(ctx: SceneContext): Promise<SceneInstance> {
  const scene = new InkCollision(ctx)
  try {
    await scene.init()
  } catch (error) {
    scene.dispose()
    throw error
  }
  return scene
}
