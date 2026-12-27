/**
 * The Navier-Stokes solver behind the Physarum scene's fluid. It reuses the
 * Fluid Simulation scene's passes (see ../fluidSim/scene.ts) and only owns
 * the render targets, the pass cache and the solver step order.
 */
import * as THREE from 'three/webgpu'

import type { ParamValues } from '../../types'
import {
  Double,
  type Pass,
  gridSize,
  makeAdvect,
  makeClear,
  makeCurl,
  makeDivergence,
  makeGradient,
  makePressure,
  makeSplat,
  makeTarget,
  makeVorticity,
  num,
} from '../fluidSim/scene'

export interface Color3 {
  r: number
  g: number
  b: number
}

export class FluidCore {
  velocity!: Double
  pressure!: Double
  dye!: Double
  divergence!: THREE.RenderTarget
  curl!: THREE.RenderTarget
  readonly simTexel = new THREE.Vector2(1, 1)
  readonly dyeTexel = new THREE.Vector2(1, 1)
  aspect = 1
  private readonly cache = new Map<string, { pass: Pass }>()

  private readonly renderer: THREE.WebGPURenderer
  private readonly simRes: number
  private readonly dyeRes: number

  constructor(renderer: THREE.WebGPURenderer, simRes: number, dyeRes: number) {
    this.renderer = renderer
    this.simRes = simRes
    this.dyeRes = dyeRes
  }

  /** The pass for a stage reading these exact textures, created on first use. */
  pass<T extends { pass: Pass }>(
    kind: string,
    textures: readonly THREE.Texture[],
    make: () => T,
  ): T {
    const key = `${kind}:${textures.map((t) => t.uuid).join(',')}`
    let p = this.cache.get(key)
    if (!p) {
      p = make()
      this.cache.set(key, p)
    }
    return p as T
  }

  passes(): Pass[] {
    return [...this.cache.values()].map((x) => x.pass)
  }

  build(width: number, height: number) {
    this.aspect = width / Math.max(1, height)
    const [sw, sh] = gridSize(this.simRes, this.aspect)
    const [dw, dh] = gridSize(this.dyeRes, this.aspect)
    this.velocity = new Double(sw, sh)
    this.pressure = new Double(sw, sh)
    this.dye = new Double(dw, dh)
    this.divergence = makeTarget(sw, sh)
    this.curl = makeTarget(sw, sh)
    this.simTexel.set(1 / sw, 1 / sh)
    this.dyeTexel.set(1 / dw, 1 / dh)
    this.clear()
  }

  dispose() {
    this.velocity.dispose()
    this.pressure.dispose()
    this.dye.dispose()
    this.divergence.dispose()
    this.curl.dispose()
    for (const { pass } of this.cache.values()) pass.dispose()
    this.cache.clear()
  }

  clear() {
    const r = this.renderer
    const prev = r.getRenderTarget()
    const clearColor = new THREE.Color()
    const clearVec = clearColor as unknown as Parameters<typeof r.getClearColor>[0]
    r.getClearColor(clearVec)
    const alpha = r.getClearAlpha()
    r.setClearColor(0x000000, 1)
    for (const t of [
      this.velocity.read,
      this.velocity.write,
      this.pressure.read,
      this.pressure.write,
      this.dye.read,
      this.dye.write,
      this.divergence,
      this.curl,
    ]) {
      r.setRenderTarget(t)
      r.clear()
    }
    r.setClearColor(clearColor, alpha)
    r.setRenderTarget(prev)
  }

  /** A gaussian splat of force (dx, dy) and dye colour at (x, y), 0..1, top-down (QuadMesh UV). */
  splat(x: number, y: number, dx: number, dy: number, color: Color3, radiusParam: number) {
    const r = this.renderer
    let radius = radiusParam / 100
    if (this.aspect > 1) radius *= this.aspect
    const apply = (field: Double, cx: number, cy: number, cz: number) => {
      const s = this.pass('splat', [field.read.texture], () => makeSplat(field.read.texture))
      s.radius.value = radius
      s.aspect.value = this.aspect
      s.point.value.set(x, y)
      s.color.value.set(cx, cy, cz)
      s.pass.render(r, field.write)
      field.swap()
    }
    apply(this.velocity, dx, dy, 0)
    apply(this.dye, color.r, color.g, color.b)
  }

  step(p: Readonly<ParamValues>, dt: number) {
    const r = this.renderer
    const tx = this.simTexel
    const vel = () => this.velocity.read.texture

    const curl = this.pass('curl', [vel()], () => makeCurl(vel(), tx))
    curl.pass.render(r, this.curl)

    const vort = this.pass('vort', [vel(), this.curl.texture], () =>
      makeVorticity(vel(), this.curl.texture, tx),
    )
    vort.strength.value = num(p.curl, 3)
    vort.dt.value = dt
    vort.pass.render(r, this.velocity.write)
    this.velocity.swap()

    const div = this.pass('div', [vel()], () => makeDivergence(vel(), tx))
    div.pass.render(r, this.divergence)

    const clear = this.pass('clear', [this.pressure.read.texture], () =>
      makeClear(this.pressure.read.texture),
    )
    clear.value.value = THREE.MathUtils.clamp(num(p.pressure, 0.8), 0, 1)
    clear.pass.render(r, this.pressure.write)
    this.pressure.swap()

    const iterations = Math.max(1, Math.round(num(p.pressureIterations, 12)))
    for (let i = 0; i < iterations; i++) {
      const pr = this.pass('pressure', [this.pressure.read.texture, this.divergence.texture], () =>
        makePressure(this.pressure.read.texture, this.divergence.texture, tx),
      )
      pr.pass.render(r, this.pressure.write)
      this.pressure.swap()
    }

    const grad = this.pass('grad', [this.pressure.read.texture, vel()], () =>
      makeGradient(this.pressure.read.texture, vel(), tx),
    )
    grad.pass.render(r, this.velocity.write)
    this.velocity.swap()

    const advectVel = this.pass('advV', [vel()], () => makeAdvect(vel(), vel(), tx))
    advectVel.dt.value = dt
    advectVel.dissipation.value = num(p.velocityDissipation, 0.2)
    advectVel.pass.render(r, this.velocity.write)
    this.velocity.swap()

    const advectDye = this.pass('advD', [vel(), this.dye.read.texture], () =>
      makeAdvect(vel(), this.dye.read.texture, tx),
    )
    advectDye.dt.value = dt
    advectDye.dissipation.value = num(p.densityDissipation, 0.6)
    advectDye.pass.render(r, this.dye.write)
    this.dye.swap()
  }

  /** Run every stage in both ping-pong orientations so pipelines exist before the first visible frame. */
  warm(p: Readonly<ParamValues>) {
    const warm = { ...p, pressureIterations: 1 }
    this.step(warm, 1 / 60)
    this.step({ ...warm, pressureIterations: 2 }, 1 / 60)
    this.splat(0.5, 0.5, 0, 0, { r: 0, g: 0, b: 0 }, 0.25)
    this.splat(0.5, 0.5, 0, 0, { r: 0, g: 0, b: 0 }, 0.25)
  }
}
