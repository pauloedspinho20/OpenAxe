/**
 * Aura Smoke - a 2D smoke simulation around the frame (see ./definition.ts for
 * credit). Each fixed step: build a divergence-free velocity field, add the air
 * the pointer moved (its own small pressure solve), then advect two sheets of
 * smoke that are fed at the edges. The display pass lights both sheets with the
 * aura. The field is a little larger than the canvas so smoke forms off-screen.
 */
import * as THREE from 'three'

import {
  GlslStage,
  HoverPointer,
  floatTarget,
  passMaterial,
  swap,
  type TargetPair,
} from '../../engine/glslStage'
import { ParamReader } from '../../sceneParams'
import type { SceneContext, SceneFrame, SceneInstance, ScenePointerEvent } from '../../types'
import { CUSTOM, auraSmoke } from './definition'
import { PALETTES } from './palettes'
import * as GLSL from './shaders'

const SIM_STEP = 1 / 60
const MAX_STEPS_PER_FRAME = 4
/** Hidden margin around the canvas, in short-side units. */
const DOMAIN_PADDING = 0.12
const VELOCITY_RESOLUTION = 320
/** The first frame already has developed smoke. */
const PREWARM_STEPS = 220
/** Larger steps fold the smoke edges into a comb pattern. */
const MAX_DT = 1 / 40
const PALETTE_SIZE = 256
const WAKE_RESOLUTION = 192
const WAKE_PRESSURE_STEPS = 14
/** Seconds without input before the wake solver stops. */
const WAKE_SLEEP_TIME = 7
const POINTER_FOLLOW = 16
/** Short sides per second. */
const POINTER_MAX_SPEED = 2.6
/** Resolution of each sheet relative to the setting: front smoke, deeper sheet. */
const LAYER_SCALES = [1, 0.5] as const

type Lab = [number, number, number]

function linearToOklab({ r, g, b }: THREE.Color): Lab {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}

/** Bakes five stops into a cyclic half-float OKLab gradient. */
function bakePalette(stops: readonly string[], out: Uint16Array) {
  const color = new THREE.Color()
  const lab = stops.map((hex) => linearToOklab(color.set(hex)))
  const half = (v: number) => THREE.DataUtils.toHalfFloat(Math.max(0, v))
  for (let x = 0; x < PALETTE_SIZE; x++) {
    // Runs 1-2-3-4-5-4-3-2, so the loop closes without a harsh 5-to-1 jump.
    const t = 4 - Math.abs(((x + 0.5) / PALETTE_SIZE) * 8 - 4)
    const i = Math.min(3, Math.floor(t))
    const f = t - i
    const w = f * f * (3 - 2 * f)
    const a = lab[i]!
    const b = lab[i + 1]!
    const L = a[0] + (b[0] - a[0]) * w
    const A = a[1] + (b[1] - a[1]) * w
    const B = a[2] + (b[2] - a[2]) * w
    const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3
    const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3
    const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3
    out[x * 4] = half(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s)
    out[x * 4 + 1] = half(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s)
    out[x * 4 + 2] = half(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
    out[x * 4 + 3] = half(1)
  }
}

const tex = (value: THREE.Texture | null = null) => ({ value })
const val = (value = 0) => ({ value })

class AuraSmoke implements SceneInstance {
  private readonly stage: GlslStage
  private readonly p: ParamReader
  private readonly hover: HoverPointer
  private readonly palettePixels = new Uint16Array(PALETTE_SIZE * 4)
  private readonly palette: THREE.DataTexture
  private paletteKey = ''
  private simResolution = 0

  private readonly u
  private readonly materials
  private velocity: THREE.WebGLRenderTarget | null = null
  private layers: TargetPair[] = []
  private wake: TargetPair | null = null
  private pressure: TargetPair | null = null

  private accumulator = 0
  private colorPhase = 0
  private readonly pointerTarget = new THREE.Vector2(9, 9)
  /** 0..1, fades in and out so nothing snaps. */
  private presence = 0
  private idleTime = Infinity

  constructor(ctx: SceneContext) {
    const stage = new GlslStage(ctx.renderer, ctx.width, ctx.height)
    this.stage = stage
    this.p = new ParamReader(auraSmoke.params, ctx.params)
    this.hover = new HoverPointer(ctx.canvas)

    this.palette = stage.own(
      new THREE.DataTexture(
        this.palettePixels,
        PALETTE_SIZE,
        1,
        THREE.RGBAFormat,
        THREE.HalfFloatType,
      ),
    )
    this.palette.wrapS = THREE.RepeatWrapping
    this.palette.magFilter = THREE.LinearFilter
    this.palette.minFilter = THREE.LinearFilter

    this.u = {
      uCanvas: { value: new THREE.Vector2(1, 1) },
      uDomain: { value: new THREE.Vector2(1, 1) },
      uSmoke: tex(),
      uSmokeFront: tex(),
      uSmokeBack: tex(),
      uLayer: val(),
      uVelocity: tex(),
      uPalette: tex(this.palette),
      uTime: val(),
      uDt: val(SIM_STEP),
      uLead: val(),
      uFrame: val(),
      uColorPhase: val(),
      uColorSpread: val(1),
      uSwirlScale: val(1),
      uTurbulence: val(1),
      uInward: val(1),
      uOrbit: val(1),
      uLength: val(1),
      uSmoothness: val(),
      uWake: tex(),
      uPressure: tex(),
      uPointer: { value: new THREE.Vector2(9, 9) },
      uPointerPrevious: { value: new THREE.Vector2(9, 9) },
      uPointerVelocity: { value: new THREE.Vector2() },
      uPointerRadius: val(0.1),
      uPointerGrip: val(),
      uPointerPush: val(),
      uSoftness: val(),
      uDensity: val(1),
      uRelief: val(1),
      uAura: val(1),
      uAuraWidth: val(0.1),
      uBreathing: val(),
      uSelfShadow: val(),
      uExposure: val(1),
      uGrain: val(),
      uSaturation: val(1),
      uTransparent: val(),
      uBackground: { value: new THREE.Color() },
    }
    const make = (fragment: string) => stage.own(passMaterial(GLSL.VERTEX, fragment, this.u))
    this.materials = {
      velocity: make(GLSL.VELOCITY_FRAGMENT),
      wake: make(GLSL.WAKE_FRAGMENT),
      wakeDivergence: make(GLSL.WAKE_DIVERGENCE_FRAGMENT),
      wakePressure: make(GLSL.WAKE_PRESSURE_FRAGMENT),
      wakeProject: make(GLSL.WAKE_PROJECT_FRAGMENT),
      advect: make(GLSL.ADVECT_FRAGMENT),
      display: make(GLSL.DISPLAY_FRAGMENT),
      copy: make(GLSL.COPY_FRAGMENT),
    }
  }

  async init() {
    await this.stage.compile(Object.values(this.materials))
    this.sync()
    this.resizeSimulation()
    this.restart()
    this.draw()
    this.stage.assertShaders()
  }

  // ——— Targets ———

  private target(width: number, height: number) {
    return this.stage.own(floatTarget(width, height))
  }

  private pair(width: number, height: number): TargetPair {
    return { read: this.target(width, height), write: this.target(width, height) }
  }

  private releasePair(pair: TargetPair | null | undefined) {
    if (!pair) return
    this.stage.release(pair.read)
    this.stage.release(pair.write)
  }

  private clear(target: THREE.WebGLRenderTarget) {
    this.stage.gl.setRenderTarget(target)
    this.stage.gl.setClearColor(0x000000, 0)
    this.stage.gl.clear()
  }

  private resizeSimulation() {
    const { stage, u } = this
    const short = Math.min(stage.width, stage.height)
    u.uCanvas.value.set(stage.width / short, stage.height / short)
    const domain = u.uDomain.value.copy(u.uCanvas.value).addScalar(DOMAIN_PADDING * 2)
    const size = (cells: number): [number, number] => [
      Math.round(domain.x * cells),
      Math.round(domain.y * cells),
    ]
    const fits = (t: THREE.WebGLRenderTarget | null | undefined, [w, h]: [number, number]) =>
      t?.width === w && t.height === h

    this.layers = LAYER_SCALES.map((scale, i) => {
      const dims = size(this.simResolution * scale)
      const old = this.layers[i]
      if (old && fits(old.read, dims)) return old
      const next = this.pair(...dims)
      if (old) {
        // Keep the current smoke instead of restarting it.
        u.uSmoke.value = old.read.texture
        stage.pass(this.materials.copy, next.read)
        this.releasePair(old)
      }
      return next
    })

    const wakeSize = size(WAKE_RESOLUTION)
    if (!fits(this.wake?.read, wakeSize)) {
      this.releasePair(this.wake)
      this.releasePair(this.pressure)
      this.wake = this.pair(...wakeSize)
      this.pressure = this.pair(...wakeSize)
      this.clearWake()
    }

    const velocitySize = size(VELOCITY_RESOLUTION)
    if (!fits(this.velocity, velocitySize)) {
      if (this.velocity) stage.release(this.velocity)
      this.velocity = this.target(...velocitySize)
      u.uVelocity.value = this.velocity.texture
      stage.pass(this.materials.velocity, this.velocity)
    }
  }

  private clearWake() {
    if (!this.wake || !this.pressure) return
    this.clear(this.wake.read)
    this.clear(this.pressure.read)
    this.u.uWake.value = this.wake.read.texture
  }

  private restart() {
    for (const layer of this.layers) this.clear(layer.read)
    for (let i = 0; i < PREWARM_STEPS; i++) this.step(MAX_DT, SIM_STEP)
  }

  // ——— Simulation ———

  private updatePointer(dt: number, realDt: number) {
    const { u, p } = this
    const position = u.uPointer.value
    const previous = u.uPointerPrevious.value
    const velocity = u.uPointerVelocity.value
    previous.copy(position)
    position.lerp(this.pointerTarget, 1 - Math.exp(-realDt * POINTER_FOLLOW))
    velocity.subVectors(position, previous).divideScalar(realDt).clampLength(0, POINTER_MAX_SPEED)
    const speed = velocity.length()
    // Smoke time can run slower than real time, the pointer does not.
    velocity.multiplyScalar((0.8 * realDt) / Math.max(dt, realDt * 0.35))

    const force = p.num('mouseForce')
    const goal = this.hover.inside && force > 0 ? 1 : 0
    this.presence += (goal - this.presence) * (1 - Math.exp(-realDt * 5))
    const strength = this.presence * force
    // The grip follows the pointer's speed, so a resting one doesn't freeze the air.
    u.uPointerGrip.value = 1 - Math.exp(-realDt * 14 * strength * Math.min(speed / 0.25, 1))
    u.uPointerPush.value = 0.07 * strength

    const wasAwake = this.idleTime < WAKE_SLEEP_TIME
    this.idleTime = strength > 0.01 && speed > 0.01 ? 0 : this.idleTime + dt
    if (wasAwake && this.idleTime >= WAKE_SLEEP_TIME) this.clearWake()
  }

  private stepWake() {
    const { stage, u, materials, wake, pressure } = this
    if (!wake || !pressure) return
    const run = (material: THREE.Material, pair: TargetPair) => {
      u.uWake.value = wake.read.texture
      u.uPressure.value = pressure.read.texture
      stage.pass(material, pair.write)
      swap(pair)
    }
    run(materials.wake, wake)
    run(materials.wakeDivergence, pressure)
    for (let i = 0; i < WAKE_PRESSURE_STEPS; i++) run(materials.wakePressure, pressure)
    run(materials.wakeProject, wake)
    u.uWake.value = wake.read.texture
  }

  private step(dt: number, realDt: number) {
    const { stage, u, materials } = this
    u.uTime.value += dt
    this.colorPhase = (this.colorPhase + dt * this.p.num('colorDrift') * 0.06) % 1
    u.uColorPhase.value = this.colorPhase + this.p.num('colorShift')
    u.uDt.value = dt
    this.updatePointer(dt, realDt)
    if (this.idleTime < WAKE_SLEEP_TIME) this.stepWake()
    stage.pass(materials.velocity, this.velocity)
    this.layers.forEach((layer, i) => {
      u.uLayer.value = i
      u.uSmoke.value = layer.read.texture
      stage.pass(materials.advect, layer.write)
      swap(layer)
    })
  }

  private sync() {
    const { u, p } = this
    u.uColorSpread.value = p.num('colorSpread')
    u.uSwirlScale.value = p.num('swirlScale')
    u.uTurbulence.value = p.num('turbulence')
    u.uInward.value = p.num('inwardFlow')
    u.uOrbit.value = p.num('orbitFlow')
    u.uLength.value = p.num('smokeLength')
    u.uSmoothness.value = p.num('shapeSmoothness')
    u.uPointerRadius.value = p.num('mouseRadius')
    u.uSoftness.value = p.num('smokeSoftness')
    u.uDensity.value = p.num('smokeDensity')
    u.uRelief.value = p.num('relief')
    u.uAura.value = p.num('auraIntensity')
    u.uAuraWidth.value = p.num('auraWidth')
    u.uBreathing.value = p.num('breathing')
    u.uSelfShadow.value = p.num('selfShadow')
    u.uExposure.value = p.num('exposure')
    u.uGrain.value = p.num('grain')
    u.uSaturation.value = p.num('saturation')
    u.uBackground.value.set(p.str('background'))

    const name = p.str('palette')
    const stops =
      (name === CUSTOM ? undefined : PALETTES[name]) ??
      [1, 2, 3, 4, 5].map((i) => p.str(`color${i}`))
    const key = stops.join()
    if (key !== this.paletteKey) {
      this.paletteKey = key
      bakePalette(stops, this.palettePixels)
      this.palette.needsUpdate = true
    }
    this.simResolution = Number(p.str('smokeResolution')) || 720
  }

  private draw() {
    const { u, layers } = this
    u.uSmokeFront.value = layers[0]!.read.texture
    u.uSmokeBack.value = layers[1]!.read.texture
    u.uLead.value = this.accumulator * this.p.num('speed')
    u.uFrame.value = (u.uFrame.value + 1) % 1024
    this.stage.pass(this.materials.display, null)
    this.stage.present()
  }

  update(frame: SceneFrame) {
    this.p.set(frame.params)
    const resolution = this.simResolution
    this.sync()
    if (resolution !== this.simResolution) this.resizeSimulation()

    if (this.hover.inside) {
      const canvas = this.u.uCanvas.value
      this.pointerTarget.set((this.hover.x * canvas.x) / 2, (this.hover.y * canvas.y) / 2)
    }
    const speed = this.p.num('speed')
    this.accumulator += Math.min(frame.dt, SIM_STEP * MAX_STEPS_PER_FRAME)
    while (this.accumulator >= SIM_STEP) {
      this.accumulator -= SIM_STEP
      if (speed <= 0) continue
      const dt = SIM_STEP * speed
      const substeps = Math.ceil(dt / MAX_DT)
      for (let i = 0; i < substeps; i++) this.step(dt / substeps, SIM_STEP / substeps)
    }
    this.draw()
  }

  resize(width: number, height: number) {
    this.stage.resize(width, height)
    this.resizeSimulation()
  }

  action(key: string) {
    if (key === 'restart') for (const layer of this.layers) this.clear(layer.read)
  }

  pointer(e: ScenePointerEvent) {
    if (e.type === 'leave') this.hover.leave()
    if (e.type === 'up' || e.type === 'leave') return
    const entering = !this.hover.inside
    this.hover.move(e.x, e.y)
    if (!entering) return
    // Entering at a new place must not count as a fast stroke.
    const canvas = this.u.uCanvas.value
    this.pointerTarget.set((this.hover.x * canvas.x) / 2, (this.hover.y * canvas.y) / 2)
    this.u.uPointer.value.copy(this.pointerTarget)
  }

  dispose() {
    this.hover.dispose()
    this.stage.dispose()
  }
}

export async function createScene(ctx: SceneContext): Promise<SceneInstance> {
  const scene = new AuraSmoke(ctx)
  try {
    await scene.init()
  } catch (error) {
    scene.dispose()
    throw error
  }
  return scene
}
