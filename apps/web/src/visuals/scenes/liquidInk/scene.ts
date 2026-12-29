/**
 * Liquid Ink - a multigrid Navier-Stokes marbled paint simulation with
 * swelling pools, blooming lace cells, silk fibers and drifting metallic
 * glitter flakes (see ./definition.ts for credit).
 *
 * Each fixed step advances the velocity field with divergence-free currents,
 * buoyancy plumes, pointer stirring and pool/cell inflows, solves pressure
 * with a 6-level multigrid V-cycle, advects the glitter texture, and bakes
 * the high-resolution paint texture every 8 steps so thin threads stay sharp.
 */
import * as THREE from 'three'

import { newAttack } from '../../audio/attack'
import {
  GlslStage,
  HoverPointer,
  passMaterial,
  swap,
  type TargetPair,
} from '../../engine/glslStage'
import { ParamReader } from '../../sceneParams'
import type { SceneContext, SceneFrame, SceneInstance, ScenePointerEvent } from '../../types'
import { CUSTOM, liquidInk } from './definition'
import { PALETTES, randomPalette, toOklab, type InkPalette } from './palettes'
import {
  GLITTER_FRAGMENT,
  GLITTER_SIDE,
  GLITTER_VERTEX,
  MAX_LACES,
  MAX_POURS,
  SHADERS,
  VERTEX,
  WAVES,
} from './shaders'

const STEP = 1 / 60
const MAX_STEPS = 4
/** The paint is resampled once per 8 steps so thin marbled threads stay crisp. */
const BAKE_STEPS = 8
/** Simulated area is larger than the screen so its border stays hidden. */
const DOMAIN_SCALE = 1.16
const FLOW_HEIGHT = 256
/** Velocity grid width is a multiple of this for the 6 multigrid levels. */
const FLOW_SNAP = 32
const LEVELS = 6
/** Average current speed, screen heights per second. */
const BASE_FLOW = 0.052
/** A pool starts from an invisible seed of this radius. */
const SEED_RADIUS = 0.011
/** Fastest swelling per second, preventing sudden jumps at the start. */
const SWELL_LIMIT = 2.0
/** Minimum seconds between onset-triggered paint pours. */
const ONSET_POUR_COOLDOWN = 0.35

interface MultigridLevel {
  pressure: TargetPair
  source: THREE.WebGLRenderTarget
  invCell2: THREE.Vector2
}

interface PourSpot {
  active: boolean
  x: number
  y: number
  age: number
  duration: number
  area: number
  flux: number
}

interface LaceSpot {
  active: boolean
  x: number
  y: number
  age: number
}

const vec4Array = (count: number) =>
  Array.from({ length: count }, () => new THREE.Vector4(0, 0, 0, 0))
const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1)
  return t * t * (3 - 2 * t)
}

function createRandom(seed: number): () => number {
  let a = (seed * 2654435761) >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

class LiquidInk implements SceneInstance {
  private readonly stage: GlslStage
  private readonly canvas: HTMLCanvasElement
  private readonly p: ParamReader
  private readonly hover: HoverPointer
  private readonly pressureType: THREE.TextureDataType

  private readonly shared
  private readonly own
  private readonly passes: Record<keyof typeof SHADERS, THREE.RawShaderMaterial>
  private readonly glitterUniforms
  private readonly glitterMaterial: THREE.RawShaderMaterial
  private readonly glitterGeometry: THREE.BufferGeometry
  private readonly glitterScene: THREE.Scene

  private readonly grain: THREE.WebGLRenderTarget
  private readonly glitter: TargetPair
  private velocity: TargetPair | null = null
  private paint: TargetPair | null = null
  private grid: MultigridLevel[] = []

  private aspect = 1
  private lastDetail = 1440
  private lastSwirlSize = -1
  private seed = 3
  private random = createRandom(3)
  private readonly waveBase = Array.from({ length: WAVES }, () => ({
    angle: 0,
    length: 1,
    weight: 1,
  }))

  private readonly pours: PourSpot[] = Array.from({ length: MAX_POURS }, () => ({
    active: false,
    x: 0,
    y: 0,
    age: 0,
    duration: 1,
    area: 0,
    flux: 0,
  }))
  private readonly laces: LaceSpot[] = Array.from({ length: MAX_LACES }, () => ({
    active: false,
    x: 0,
    y: 0,
    age: 0,
  }))
  private pourTimer = 0
  private laceTimer = 0
  private inkCounter = 0

  private readonly colorUniforms: THREE.Vector3[]
  private readonly colorTargets: THREE.Vector3[]
  private paletteKey = ''
  private randomOverride: InkPalette | null = null
  private overrideAnchor = ''

  private readonly stirState = { sx: 0, sy: 0, downId: -1, downX: 0, downY: 0 }
  private time = 0
  private stepsSinceBake = 0
  private accumulator = 0
  private prevOnset = 0
  private onsetCooldown = 0

  constructor(ctx: SceneContext) {
    const stage = new GlslStage(ctx.renderer, ctx.width, ctx.height)
    this.stage = stage
    this.canvas = ctx.canvas
    this.p = new ParamReader(liquidInk.params, ctx.params)
    this.hover = new HoverPointer(ctx.canvas)

    const floatTargets = stage.gl.extensions.has('EXT_color_buffer_float')
    this.pressureType = floatTargets ? THREE.FloatType : THREE.HalfFloatType

    this.shared = {
      uDomain: { value: new THREE.Vector2(1, 1) },
      uFlowSize: { value: new THREE.Vector2(1, 1) },
      uCell: { value: new THREE.Vector2(1, 1) },
      uSeed: { value: 0 },
      uWaves: { value: vec4Array(WAVES) },
      uWaveSpeed: { value: new Float32Array(WAVES) },
      uFlow: { value: 0 },
      uTime: { value: 0 },
      uTau: { value: 0 },
      uStreaks: { value: 1 },
      uFibers: { value: 1 },
      tGrain: { value: null as THREE.Texture | null },
      uPaintAge: { value: 0 },
      uPourPlace: { value: vec4Array(MAX_POURS) },
      uPourState: { value: vec4Array(MAX_POURS) },
      uPourInk: { value: vec4Array(MAX_POURS) },
      uLacePlace: { value: vec4Array(MAX_LACES) },
      uLaceInk: { value: vec4Array(MAX_LACES) },
      tVelocity: { value: null as THREE.Texture | null },
      tPaint: { value: null as THREE.Texture | null },
      tPressure: { value: null as THREE.Texture | null },
      tGlitter: { value: null as THREE.Texture | null },
    }

    this.own = {
      resize: {
        tMap: { value: null as THREE.Texture | null },
        tAround: { value: null as THREE.Texture | null },
        uScale: { value: new THREE.Vector2(1, 1) },
      },
      velocity: {
        uStep: { value: STEP },
        uDrag: { value: 0.7 },
        uPlumes: { value: 0 },
        uViscosity: { value: 0.6 },
        uGravity: { value: new THREE.Vector2(0, -1) },
        uStir: { value: 0 },
        uStirPath: { value: new THREE.Vector4() },
        uStirVelocity: { value: new THREE.Vector2() },
      },
      glitterMove: { uStep: { value: STEP } },
      divergence: { uCellGrowth: { value: 0.36 } },
      smooth: {
        tSource: { value: null as THREE.Texture | null },
        uInvCell2: { value: new THREE.Vector2() },
        uFromZero: { value: 0 },
      },
      restrict: {
        tSource: { value: null as THREE.Texture | null },
        uInvCell2: { value: new THREE.Vector2() },
      },
      prolong: { tCoarse: { value: null as THREE.Texture | null } },
      display: {
        uView: { value: new THREE.Vector2(1, 1) },
        uColorShift: { value: 0 },
        uSaturation: { value: 1 },
        uContrast: { value: 1 },
        uRelief: { value: 0 },
        uGloss: { value: 0 },
        uEdgeInk: { value: 0 },
        uStops: { value: Array.from({ length: 7 }, () => new THREE.Vector3()) },
        uAccent: { value: new THREE.Vector3() },
        uDeep: { value: new THREE.Vector3() },
        uLight: { value: new THREE.Vector3() },
      },
    }

    this.colorUniforms = [
      ...this.own.display.uStops.value,
      this.own.display.uAccent.value,
      this.own.display.uDeep.value,
      this.own.display.uLight.value,
    ]
    this.colorTargets = this.colorUniforms.map(() => new THREE.Vector3())

    const ownMap: Partial<Record<keyof typeof SHADERS, Record<string, THREE.IUniform>>> = this.own
    const passes = {} as Record<keyof typeof SHADERS, THREE.RawShaderMaterial>
    for (const name of Object.keys(SHADERS) as (keyof typeof SHADERS)[]) {
      passes[name] = stage.own(
        passMaterial(VERTEX, SHADERS[name], { ...this.shared, ...(ownMap[name] ?? {}) }),
      )
    }
    this.passes = passes

    this.glitterUniforms = {
      uDomain: this.shared.uDomain,
      uFlowSize: this.shared.uFlowSize,
      tVelocity: this.shared.tVelocity,
      tGlitter: this.shared.tGlitter,
      uView: this.own.display.uView,
      uTime: this.shared.uTime,
      uLead: { value: 0 },
      uTwinkle: { value: 0 },
      uPixels: { value: 1 },
      uSize: { value: 1 },
      uBrightness: { value: 1 },
      uColor: { value: new THREE.Color() },
    }
    this.glitterMaterial = stage.own(
      new THREE.RawShaderMaterial({
        glslVersion: THREE.GLSL3,
        vertexShader: GLITTER_VERTEX,
        fragmentShader: GLITTER_FRAGMENT,
        uniforms: this.glitterUniforms,
        transparent: true,
        depthTest: false,
        depthWrite: false,
        blending: THREE.CustomBlending,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneMinusSrcAlphaFactor,
      }),
    )
    this.glitterGeometry = stage.own(new THREE.BufferGeometry())
    this.glitterGeometry.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(GLITTER_SIDE * GLITTER_SIDE * 3), 3),
    )
    const glitterPoints = new THREE.Points(this.glitterGeometry, this.glitterMaterial)
    glitterPoints.frustumCulled = false
    this.glitterScene = new THREE.Scene()
    this.glitterScene.add(glitterPoints)

    this.grain = this.createTarget(
      512,
      512,
      THREE.RGBAFormat,
      THREE.HalfFloatType,
      THREE.LinearFilter,
    )
    this.grain.texture.wrapS = THREE.RepeatWrapping
    this.grain.texture.wrapT = THREE.RepeatWrapping
    this.shared.tGrain.value = this.grain.texture

    this.glitter = this.createPair(
      GLITTER_SIDE,
      GLITTER_SIDE,
      THREE.RGBAFormat,
      this.pressureType,
      THREE.NearestFilter,
    )
  }

  async init() {
    await this.stage.compile(Object.values(this.passes))
    this.stage.pass(this.passes.grain, this.grain)
    this.syncPalette(true)
    this.syncLook()
    this.layout()
    this.startComposition()
    this.showPaint()
    this.stage.assertShaders()
  }

  // ——— Targets ———

  private createTarget(
    width: number,
    height: number,
    format: THREE.PixelFormat,
    type: THREE.TextureDataType,
    filter: THREE.MagnificationTextureFilter & THREE.MinificationTextureFilter,
  ): THREE.WebGLRenderTarget {
    return this.stage.own(
      new THREE.WebGLRenderTarget(width, height, {
        format,
        type,
        minFilter: filter,
        magFilter: filter,
        wrapS: THREE.ClampToEdgeWrapping,
        wrapT: THREE.ClampToEdgeWrapping,
        depthBuffer: false,
        stencilBuffer: false,
        generateMipmaps: false,
      }),
    )
  }

  private createPair(
    width: number,
    height: number,
    format: THREE.PixelFormat,
    type: THREE.TextureDataType,
    filter: THREE.MagnificationTextureFilter & THREE.MinificationTextureFilter,
  ): TargetPair {
    return {
      read: this.createTarget(width, height, format, type, filter),
      write: this.createTarget(width, height, format, type, filter),
    }
  }

  private releasePair(pair: TargetPair | null) {
    if (!pair) return
    this.stage.release(pair.read)
    this.stage.release(pair.write)
  }

  private buildFlowTargets(width: number) {
    this.releasePair(this.velocity)
    for (const level of this.grid) {
      this.releasePair(level.pressure)
      this.stage.release(level.source)
    }
    this.velocity = this.createPair(
      width,
      FLOW_HEIGHT,
      THREE.RGBAFormat,
      THREE.HalfFloatType,
      THREE.LinearFilter,
    )
    this.grid = []
    for (let i = 0; i < LEVELS; i++) {
      const w = width >> i
      const h = FLOW_HEIGHT >> i
      this.grid.push({
        pressure: this.createPair(w, h, THREE.RedFormat, this.pressureType, THREE.NearestFilter),
        source: this.createTarget(w, h, THREE.RedFormat, this.pressureType, THREE.NearestFilter),
        invCell2: new THREE.Vector2(),
      })
    }
    this.shared.uFlowSize.value.set(width, FLOW_HEIGHT)
  }

  private updateGlitterCount() {
    const count = Math.round(this.p.num('glitter') * this.aspect * (9 / 16))
    this.glitterGeometry.setDrawRange(0, Math.max(0, Math.min(count, GLITTER_SIDE * GLITTER_SIDE)))
  }

  private layout() {
    const width = Math.max(this.stage.width, 1)
    const height = Math.max(this.stage.height, 1)
    const previousDomain = this.shared.uDomain.value.clone()
    this.aspect = width / height
    this.glitterUniforms.uPixels.value = height
    this.updateGlitterCount()

    this.shared.uDomain.value.set(this.aspect * DOMAIN_SCALE, DOMAIN_SCALE)
    this.own.display.uView.value.set(1 / DOMAIN_SCALE, 1 / DOMAIN_SCALE)

    // Velocity grid
    const flowWidth =
      Math.min(Math.max(Math.round((FLOW_HEIGHT * this.aspect) / FLOW_SNAP), 2), 32) * FLOW_SNAP
    const rebuildFlow = !this.velocity || this.velocity.read.width !== flowWidth
    if (rebuildFlow) this.buildFlowTargets(flowWidth)
    this.shared.uCell.value.set(
      this.shared.uDomain.value.x / flowWidth,
      this.shared.uDomain.value.y / FLOW_HEIGHT,
    )
    this.grid.forEach((level, i) => {
      const s = 1 << i
      level.invCell2.set(
        1 / (this.shared.uCell.value.x * s) ** 2,
        1 / (this.shared.uCell.value.y * s) ** 2,
      )
    })

    // Paint keeps its place on the screen when the window or detail changes
    const detail = Number(this.p.str('detail')) || 1440
    this.lastDetail = detail
    const maxSize = Math.min(this.stage.gl.capabilities.maxTextureSize, 4608)
    let paintHeight = Math.round(detail * DOMAIN_SCALE)
    let paintWidth = Math.round(paintHeight * this.aspect)
    if (paintWidth > maxSize) {
      paintHeight = Math.round((paintHeight * maxSize) / paintWidth)
      paintWidth = maxSize
    }
    if (paintHeight > maxSize) {
      paintWidth = Math.round((paintWidth * maxSize) / paintHeight)
      paintHeight = maxSize
    }
    paintWidth = Math.max(2, paintWidth)
    paintHeight = Math.max(2, paintHeight)

    if (!this.paint) {
      this.paint = this.createPair(
        paintWidth,
        paintHeight,
        THREE.RGBAFormat,
        THREE.HalfFloatType,
        THREE.LinearFilter,
      )
      return
    }
    if (this.paint.read.width !== paintWidth || this.paint.read.height !== paintHeight) {
      const next = this.createPair(
        paintWidth,
        paintHeight,
        THREE.RGBAFormat,
        THREE.HalfFloatType,
        THREE.LinearFilter,
      )
      this.stage.pass(this.passes.startPaint, next.write)
      this.own.resize.tMap.value = this.paint.read.texture
      this.own.resize.tAround.value = next.write.texture
      this.own.resize.uScale.value.set(
        this.shared.uDomain.value.x / previousDomain.x,
        this.shared.uDomain.value.y / previousDomain.y,
      )
      this.stage.pass(this.passes.resize, next.read)
      this.releasePair(this.paint)
      this.paint = next
      this.shared.tPaint.value = this.paint.read.texture
    }
    if (rebuildFlow) this.startVelocity()
  }

  // ——— Composition & currents ———

  private between(a: number, b: number): number {
    return a + (b - a) * this.random()
  }

  private createWaves() {
    this.waveBase.forEach((wave, i) => {
      const t = i / (WAVES - 1)
      wave.angle = (i * 0.61803 + 0.25 * this.random()) * Math.PI * 2
      wave.length = 1.75 * Math.pow(0.3, t) * this.between(0.9, 1.1)
      wave.weight = Math.pow(wave.length, 0.55)
      this.shared.uWaves.value[i]!.z = this.between(0, Math.PI * 2)
      this.shared.uWaveSpeed.value[i] = (this.random() < 0.5 ? -1 : 1) * this.between(0.08, 0.22)
    })
    const norm = Math.sqrt(2 / this.waveBase.reduce((sum, wave) => sum + wave.weight ** 2, 0))
    for (const wave of this.waveBase) wave.weight *= norm
    this.updateWaveSize(this.p.num('swirlSize'))
  }

  private updateWaveSize(swirlSize: number) {
    this.lastSwirlSize = swirlSize
    const safeSize = Math.max(swirlSize, 0.1)
    this.waveBase.forEach((wave, i) => {
      const k = (Math.PI * 2) / (wave.length * safeSize)
      const w = this.shared.uWaves.value[i]!
      w.x = Math.cos(wave.angle) * k
      w.y = Math.sin(wave.angle) * k
      w.w = wave.weight
    })
  }

  // ——— Pools & lace cells ———

  private startPour(x?: number, y?: number, scale = 1) {
    const index = this.pours.findIndex((pour) => !pour.active)
    if (index < 0) return
    const pour = this.pours[index]!
    let px = x
    let py = y
    if (px === undefined || py === undefined) {
      let best = -1
      px = 0
      py = 0
      for (let i = 0; i < 10; i++) {
        const cx = this.between(-0.52, 0.52) * this.aspect
        const cy = this.between(-0.52, 0.52)
        let distance = 1
        for (const other of this.pours) {
          if (other.age > 0) distance = Math.min(distance, Math.hypot(other.x - cx, other.y - cy))
        }
        if (distance > best) {
          best = distance
          px = cx
          py = cy
        }
      }
    }
    const radius = this.p.num('poolSize') * this.between(0.6, 1.35) * scale
    pour.active = true
    pour.x = px
    pour.y = py
    pour.age = 0
    pour.duration = this.between(7, 12) * Math.sqrt(Math.max(scale, 0.25))
    pour.area = Math.PI * SEED_RADIUS ** 2
    pour.flux = (Math.PI * radius * radius) / Math.max(pour.duration - 2.8, 0.5)

    // The golden ratio spreads colours evenly along the palette
    this.inkCounter = (this.inkCounter + 0.61803) % 1
    const kind = this.random()
    const tone =
      kind < 0.36
        ? this.between(-1.0, -0.65)
        : kind < 0.62
          ? this.between(0.25, 0.7)
          : this.between(-0.25, 0.2)
    this.shared.uPourInk.value[index]!.set(
      0.04 + 0.92 * this.inkCounter,
      tone,
      this.random() < 0.18 ? 0.75 : 0.05,
      this.between(0.3, 1),
    )
    this.shared.uPourState.value[index]!.set(0, this.between(0, 90), 0, this.between(0.4, 1))
  }

  private startLace() {
    const index = this.laces.findIndex((lace) => !lace.active)
    if (index < 0) return
    const lace = this.laces[index]!
    lace.active = true
    lace.age = 0
    lace.x = this.between(-0.45, 0.45) * this.aspect
    lace.y = this.between(-0.42, 0.42)
    this.shared.uLacePlace.value[index]!.set(lace.x, lace.y, this.between(0.12, 0.22), 0)
    this.shared.uLaceInk.value[index]!.set(
      Math.floor(this.between(1, 900)),
      this.p.num('cellSize') * this.between(0.75, 1.3),
      this.random() < 0.6 ? this.between(-0.1, 0.22) : this.random(),
      this.random() < 0.65 ? this.between(-0.72, -0.35) : this.between(0.2, 0.6),
    )
  }

  private floatSpot(spot: { x: number; y: number }, dt: number) {
    const speed = 0.9 * BASE_FLOW * this.p.num('swirl') * dt
    let ux = 0
    let uy = 0
    for (let i = 0; i < WAVES; i++) {
      const w = this.shared.uWaves.value[i]!
      const k = Math.hypot(w.x, w.y)
      if (k <= 0) continue
      const a = (w.w * Math.cos(w.x * spot.x + w.y * spot.y + w.z)) / k
      ux += a * w.y
      uy -= a * w.x
    }
    spot.x += ux * speed
    spot.y += uy * speed
  }

  private updatePours(dt: number) {
    const pools = this.p.num('pools')
    if (pools > 0) {
      this.pourTimer -= dt
      if (this.pourTimer <= 0) {
        this.startPour()
        this.pourTimer = (8 / pools) * this.between(0.6, 1.4)
      }
    }
    this.pours.forEach((pour, i) => {
      const place = this.shared.uPourPlace.value[i]!
      const state = this.shared.uPourState.value[i]!
      if (pour.active && pour.age >= pour.duration) pour.active = false
      if (!pour.active) {
        place.w = 0
        state.z = 0
        return
      }
      pour.age += dt
      this.floatSpot(pour, dt)
      const fade = 1 - smoothstep(pour.duration - 2.2, pour.duration, pour.age)
      const swelling =
        (smoothstep(0, 0.6, pour.age) * fade) / (1 / SWELL_LIMIT + pour.area / pour.flux)
      pour.area *= Math.exp(swelling * dt)
      place.set(pour.x, pour.y, Math.sqrt(pour.area / Math.PI), Math.max(swelling, 1e-5))
      state.x = pour.age
      state.z = (0.45 + 2.4 * Math.exp(-0.5 * pour.age)) * smoothstep(0, 0.9, pour.age) * fade
    })

    const cells = this.p.num('cells')
    if (cells > 0) {
      this.laceTimer -= dt
      if (this.laceTimer <= 0) {
        this.startLace()
        this.laceTimer = (6 / cells) * this.between(0.6, 1.4)
      }
    }
    this.laces.forEach((lace, i) => {
      const place = this.shared.uLacePlace.value[i]!
      if (!lace.active) {
        place.z = 0
        return
      }
      lace.age += dt
      this.floatSpot(lace, dt)
      place.x = lace.x
      place.y = lace.y
      place.w = lace.age
      if (lace.age > 15) lace.active = false
    })
  }

  private updateStir(dt: number) {
    const u = this.own.velocity
    const stir = this.p.num('stir')
    if (!this.hover.inside || stir <= 0) {
      u.uStir.value = 0
      return
    }
    const px = this.hover.x * 0.5 * this.aspect
    const py = this.hover.y * 0.5
    const k = 1 - Math.exp(-9 * dt)
    const dx = (px - this.stirState.sx) * k
    const dy = (py - this.stirState.sy) * k
    u.uStirPath.value.set(
      this.stirState.sx,
      this.stirState.sy,
      this.stirState.sx + dx,
      this.stirState.sy + dy,
    )
    this.stirState.sx += dx
    this.stirState.sy += dy
    const speed = Math.hypot(dx, dy) / dt
    const limit = Math.min(1, 0.55 / Math.max(speed, 1e-5))
    u.uStirVelocity.value.set((dx / dt) * limit, (dy / dt) * limit)
    u.uStir.value = Math.min(stir * 0.22, 1) * smoothstep(0.01, 0.12, speed)
  }

  // ——— Multigrid solver & simulation ———

  private relax(level: MultigridLevel, times: number, fromZero: boolean) {
    const u = this.own.smooth
    u.tSource.value = level.source.texture
    u.uInvCell2.value.copy(level.invCell2)
    for (let i = 0; i < times; i++) {
      u.uFromZero.value = fromZero && i === 0 ? 1 : 0
      this.shared.tPressure.value = level.pressure.read.texture
      this.stage.pass(this.passes.smooth, level.pressure.write)
      swap(level.pressure)
    }
  }

  private solvePressure(fromZero: boolean) {
    const last = LEVELS - 1
    this.relax(this.grid[0]!, 2, fromZero)
    for (let i = 0; i < last; i++) {
      const fine = this.grid[i]!
      const coarse = this.grid[i + 1]!
      this.shared.tPressure.value = fine.pressure.read.texture
      this.own.restrict.tSource.value = fine.source.texture
      this.own.restrict.uInvCell2.value.copy(fine.invCell2)
      this.stage.pass(this.passes.restrict, coarse.source)
      this.relax(coarse, i + 1 === last ? 8 : 2, true)
    }
    for (let i = last - 1; i >= 0; i--) {
      const fine = this.grid[i]!
      const coarse = this.grid[i + 1]!
      this.shared.tPressure.value = fine.pressure.read.texture
      this.own.prolong.tCoarse.value = coarse.pressure.read.texture
      this.stage.pass(this.passes.prolong, fine.pressure.write)
      swap(fine.pressure)
      this.relax(fine, 2, false)
    }
  }

  private projectVelocity(cycles = 1) {
    if (!this.velocity) return
    this.shared.tVelocity.value = this.velocity.read.texture
    this.stage.pass(this.passes.divergence, this.grid[0]!.source)
    for (let i = 0; i < cycles; i++) this.solvePressure(i === 0)
    this.shared.tPressure.value = this.grid[0]!.pressure.read.texture
    this.stage.pass(this.passes.project, this.velocity.write)
    swap(this.velocity)
    this.shared.tVelocity.value = this.velocity.read.texture
  }

  private bakePaint(tau: number) {
    if (!this.paint) return
    this.shared.uTau.value = tau
    this.shared.tPaint.value = this.paint.read.texture
    this.stage.pass(this.passes.bake, this.paint.write)
    swap(this.paint)
    this.shared.tPaint.value = this.paint.read.texture
  }

  private simulate() {
    if (!this.velocity || !this.paint) return
    this.time += STEP
    this.shared.uTime.value = this.time
    for (let i = 0; i < WAVES; i++) {
      this.shared.uWaves.value[i]!.z += this.shared.uWaveSpeed.value[i]! * STEP
    }
    this.updatePours(STEP)
    this.updateStir(STEP)

    const turn = 0.09 * this.time + this.seed
    this.own.velocity.uGravity.value.set(Math.cos(turn), Math.sin(turn))
    this.own.velocity.uPlumes.value = 0.045 * this.p.num('plumes')
    this.shared.uFlow.value = BASE_FLOW * this.p.num('swirl')
    this.shared.uPaintAge.value = this.stepsSinceBake * STEP
    this.shared.uFibers.value = this.p.num('fibers') * smoothstep(0, 12, this.time)
    this.shared.tVelocity.value = this.velocity.read.texture
    this.shared.tPaint.value = this.paint.read.texture
    this.stage.pass(this.passes.velocity, this.velocity.write)
    swap(this.velocity)
    this.projectVelocity()

    if (this.p.num('glitter') > 0) {
      this.shared.tGlitter.value = this.glitter.read.texture
      this.stage.pass(this.passes.glitterMove, this.glitter.write)
      swap(this.glitter)
    }

    this.stepsSinceBake++
    if (this.stepsSinceBake >= BAKE_STEPS) {
      this.bakePaint(this.stepsSinceBake * STEP)
      this.stepsSinceBake = 0
    }
  }

  private startVelocity() {
    if (!this.velocity || !this.paint) return
    this.shared.uFlow.value = BASE_FLOW * this.p.num('swirl')
    this.shared.tPaint.value = this.paint.read.texture
    this.stage.pass(this.passes.startVelocity, this.velocity.read)
    this.projectVelocity(3)
  }

  private startComposition() {
    if (!this.paint) return
    this.random = createRandom(this.seed)
    this.shared.uSeed.value = this.seed % 97
    this.time = 0
    this.stepsSinceBake = 0
    this.accumulator = 0
    this.shared.uPaintAge.value = 0
    this.inkCounter = this.random()
    this.pourTimer = 0
    this.laceTimer = 1.5
    for (const pour of this.pours) {
      pour.active = false
      pour.age = 0
    }
    for (const lace of this.laces) lace.active = false
    for (let i = 0; i < MAX_POURS; i++) {
      this.shared.uPourPlace.value[i]!.set(0, 0, 0, 0)
      this.shared.uPourState.value[i]!.set(0, 0, 0, 0)
    }
    for (let i = 0; i < MAX_LACES; i++) {
      this.shared.uLacePlace.value[i]!.set(0, 0, 0, 0)
    }
    this.createWaves()
    this.stage.pass(this.passes.glitterStart, this.glitter.read)
    this.stage.pass(this.passes.startPaint, this.paint.read)
    this.startVelocity()
  }

  // ——— Colours & look ———

  private paletteAnchor(): string {
    const name = this.p.str('palette')
    if (name !== CUSTOM) return name
    return [
      CUSTOM,
      this.p.str('color1'),
      this.p.str('color2'),
      this.p.str('color3'),
      this.p.str('color4'),
      this.p.str('color5'),
      this.p.str('color6'),
      this.p.str('color7'),
      this.p.str('accent'),
      this.p.str('deep'),
      this.p.str('light'),
    ].join('|')
  }

  private currentPalette(): InkPalette {
    const anchor = this.paletteAnchor()
    if (this.randomOverride && anchor !== this.overrideAnchor) {
      this.randomOverride = null
    }
    if (this.randomOverride) return this.randomOverride
    const name = this.p.str('palette')
    if (name !== CUSTOM && PALETTES[name]) return PALETTES[name]!
    return {
      stops: [
        this.p.str('color1'),
        this.p.str('color2'),
        this.p.str('color3'),
        this.p.str('color4'),
        this.p.str('color5'),
        this.p.str('color6'),
        this.p.str('color7'),
      ],
      accent: this.p.str('accent'),
      deep: this.p.str('deep'),
      light: this.p.str('light'),
    }
  }

  private syncPalette(snap = false) {
    const palette = this.currentPalette()
    const key = [...palette.stops, palette.accent, palette.deep, palette.light].join('|')
    if (key !== this.paletteKey) {
      this.paletteKey = key
      const hexes = [...palette.stops, palette.accent, palette.deep, palette.light]
      hexes.forEach((hex, i) => toOklab(hex, this.colorTargets[i]!))
    }
    if (snap) {
      this.colorUniforms.forEach((c, i) => c.copy(this.colorTargets[i]!))
    }
  }

  private easeColors(dt: number) {
    const k = 1 - Math.exp(-4 * dt)
    this.colorUniforms.forEach((color, i) => color.lerp(this.colorTargets[i]!, k))
  }

  private syncLook() {
    const u = this.own.display
    u.uColorShift.value = this.p.num('colorShift')
    u.uSaturation.value = this.p.num('saturation')
    u.uContrast.value = this.p.num('contrast')
    u.uRelief.value = this.p.num('relief')
    u.uGloss.value = this.p.num('gloss')
    u.uEdgeInk.value = this.p.num('edgeInk')
    this.shared.uStreaks.value = this.p.num('streaks')

    const g = this.glitterUniforms
    g.uSize.value = this.p.num('glitterSize')
    g.uBrightness.value = this.p.num('glitterBrightness')
    // Blended directly onto the display-space sRGB canvas.
    g.uColor.value.set(this.p.str('glitterColor')).convertLinearToSRGB()
    this.updateGlitterCount()

    const swirlSize = this.p.num('swirlSize')
    if (Math.abs(swirlSize - this.lastSwirlSize) > 1e-4) {
      this.updateWaveSize(swirlSize)
    }
  }

  private showPaint() {
    if (!this.velocity || !this.paint) return
    this.shared.uTau.value = this.stepsSinceBake * STEP + this.accumulator
    this.shared.tVelocity.value = this.velocity.read.texture
    this.shared.tPaint.value = this.paint.read.texture
    this.stage.pass(this.passes.display, null)
    if (this.p.num('glitter') > 0) {
      this.shared.tGlitter.value = this.glitter.read.texture
      this.glitterUniforms.uLead.value = this.accumulator
      this.stage.gl.render(this.glitterScene, this.stage.camera)
    }
    this.stage.present(this.p.num('hueShift'))
  }

  // ——— SceneInstance ———

  update(frame: SceneFrame) {
    this.p.set(frame.params)
    const detail = Number(this.p.str('detail')) || 1440
    if (detail !== this.lastDetail) this.layout()

    this.syncPalette(false)
    this.syncLook()

    const dt = Math.min(Math.max(frame.dt, 0), 0.066)

    // Pour a fresh pool of paint on strong pick attacks or strums.
    this.onsetCooldown = Math.max(0, this.onsetCooldown - dt)
    const onset = frame.audio.onset
    if (
      this.p.bool('onsetPour') &&
      newAttack(onset, this.prevOnset) > 0.55 &&
      this.onsetCooldown <= 0
    ) {
      this.startPour(undefined, undefined, 0.65 + 0.55 * frame.audio.volume)
      this.onsetCooldown = ONSET_POUR_COOLDOWN
    }
    this.prevOnset = onset

    this.accumulator = Math.min(this.accumulator + dt * this.p.num('flowSpeed'), MAX_STEPS * STEP)
    while (this.accumulator >= STEP) {
      this.simulate()
      this.accumulator -= STEP
    }
    this.easeColors(dt)
    this.glitterUniforms.uTwinkle.value += dt * this.p.num('twinkle')
    this.showPaint()
  }

  resize(width: number, height: number) {
    this.stage.resize(width, height)
    this.layout()
  }

  action(key: string) {
    if (key === 'pourPaint') {
      this.startPour()
    } else if (key === 'newComposition') {
      this.seed = 1 + Math.floor(Math.random() * 9999)
      this.startComposition()
    } else if (key === 'randomPalette') {
      this.randomOverride = randomPalette()
      this.overrideAnchor = this.paletteAnchor()
      this.syncPalette(false)
    }
  }

  pointer(e: ScenePointerEvent) {
    if (e.type === 'down') {
      const entering = !this.hover.inside
      this.hover.move(e.x, e.y)
      if (entering) {
        this.stirState.sx = this.hover.x * 0.5 * this.aspect
        this.stirState.sy = this.hover.y * 0.5
      }
      this.stirState.downId = e.id
      this.stirState.downX = e.x
      this.stirState.downY = e.y
    } else if (e.type === 'move') {
      const entering = !this.hover.inside
      this.hover.move(e.x, e.y)
      if (entering) {
        this.stirState.sx = this.hover.x * 0.5 * this.aspect
        this.stirState.sy = this.hover.y * 0.5
      }
    } else if (e.type === 'up') {
      const moved = Math.hypot(e.x - this.stirState.downX, e.y - this.stirState.downY)
      if (e.id === this.stirState.downId && this.p.bool('clickToPour') && moved < 6) {
        const px = (e.x / Math.max(1, this.canvas.clientWidth) - 0.5) * this.aspect
        const py = 0.5 - e.y / Math.max(1, this.canvas.clientHeight)
        this.startPour(px, py, 0.8)
      }
      if (e.id === this.stirState.downId) this.stirState.downId = -1
    } else this.hover.leave()
  }

  dispose() {
    this.hover.dispose()
    this.stage.dispose()
  }
}

export async function createScene(ctx: SceneContext): Promise<SceneInstance> {
  const scene = new LiquidInk(ctx)
  try {
    await scene.init()
  } catch (error) {
    scene.dispose()
    throw error
  }
  return scene
}
