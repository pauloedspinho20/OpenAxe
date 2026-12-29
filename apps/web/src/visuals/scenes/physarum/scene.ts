/**
 * Physarum - TSL port of Domenicobrz's Physarum-experiments #7 (see
 * ./definition.ts for credit).
 *
 *   agents (pos.xy, dir.zw in a storage buffer)
 *     -> compute: three sensors read the trail map, steer to the strongest,
 *        get nudged by the fluid velocity, step and wrap
 *     -> additive sprites deposit trail into the trail render target
 *     -> blur (3x3 box) + decay, copied back
 *     -> display: density -> colour, tinted by flow, plus the fluid's dye
 *   fluid: Pavel Dobryakov's solver (../fluidSim), stirred by the pointer and
 *   by the same audio inputs the Fluid Simulation scene has (attack bursts,
 *   continuous splats, audio brushes), and read by the agents every frame.
 *
 * Porting notes:
 * - The original deposits with vertex-texture-fetch points; here a compute
 *   pass updates the agents and additive sprites (1 cell wide) read them.
 * - The original runs once per frame; steps are scaled by dt * 60 so motion
 *   and decay are the same at any refresh rate.
 * - The fluid velocity is copied into a fixed texture each frame: a compute
 *   node bound to a ping-ponged texture would keep sampling a stale one.
 * - The original's final clamp has its arguments swapped; the intended
 *   clamp to 0..1 is used.
 */
import * as THREE from 'three/webgpu'
import {
  Fn,
  If,
  clamp,
  cos,
  cross,
  dot,
  exp,
  float,
  floor,
  fract,
  hash,
  instanceIndex,
  instancedArray,
  length,
  max,
  min,
  mix,
  normalize,
  pow,
  sin,
  smoothstep,
  texture,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'

import { newAttack } from '../../audio/attack'
import type {
  ParamValues,
  SceneContext,
  SceneFrame,
  SceneInstance,
  ScenePointerEvent,
} from '../../types'
import { Pass, gridSize, hexToRgb, hsvToRgb, num, pointerToUv } from '../fluidSim/scene'
import { type Color3, FluidCore } from './fluidCore'

/* eslint-disable @typescript-eslint/no-explicit-any */
// TSL node types are too dynamic for useful static typing here.
type N = any

/** Rotate `c` around the grey axis by `turns` of the colour wheel. */
function hueRotate(c: N, turns: N): N {
  const k = vec3(0.57735027)
  const a = turns.mul(Math.PI * 2)
  const ca = cos(a)
  return c
    .mul(ca)
    .add(cross(k, c).mul(sin(a)))
    .add(k.mul(dot(k, c)).mul(float(1).sub(ca)))
}

function makeTrail(w: number, h: number): THREE.RenderTarget {
  const rt = new THREE.RenderTarget(w, h, {
    type: THREE.HalfFloatType,
    format: THREE.RGBAFormat,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthBuffer: false,
    stencilBuffer: false,
  })
  rt.texture.generateMipmaps = false
  rt.texture.wrapS = THREE.RepeatWrapping
  rt.texture.wrapT = THREE.RepeatWrapping
  return rt
}

function makeUniforms() {
  return {
    size: uniform(new THREE.Vector2(1, 1)),
    invSize: uniform(new THREE.Vector2(1, 1)),
    stepScale: uniform(1),
    time: uniform(0),
    seed: uniform(0),
    senseLength: uniform(10.7),
    senseAngle: uniform(0.3927),
    speed: uniform(1),
    boost: uniform(0.15),
    fluid: uniform(0.01),
    deposit: uniform(1),
  }
}
type Uniforms = ReturnType<typeof makeUniforms>

/** Agents: init, step (reads the trail and velocity textures) and the deposit sprites. */
function buildAgents(count: number, u: Uniforms, trailTex: THREE.Texture, velTex: THREE.Texture) {
  const state = instancedArray(count, 'vec4')
  const trail: N = texture(trailTex)
  const vel: N = texture(velTex)

  const init = Fn(() => {
    const s = state.element(instanceIndex)
    const i = instanceIndex.toFloat().add(u.seed)
    const ang = hash(i).mul(Math.PI * 2)
    const rad = hash(i.add(1.5e6)).mul(min(u.size.x, u.size.y)).mul(0.42)
    const dir = vec2(cos(ang), sin(ang))
    const pos = u.size.mul(0.5).add(dir.mul(rad))
    s.assign(vec4(pos, dir))
  })().compute(count)

  // GLSL mat2(c, -s, s, c) * v
  const rotate = (v: N, a: N) => {
    const sn = sin(a)
    const cs = cos(a)
    return vec2(cs.mul(v.x).add(sn.mul(v.y)), sn.negate().mul(v.x).add(cs.mul(v.y)))
  }
  const wrapUv = (p: N) => fract(p.mul(u.invSize))

  const step = Fn(() => {
    const s = state.element(instanceIndex)
    const pos = s.xy.toVar()
    const dir = s.zw.toVar()
    const idx = instanceIndex.toFloat()

    // A stalled agent gets a fresh heading.
    If(length(dir).lessThan(1e-4), () => {
      dir.assign(vec2(cos(idx), sin(idx)))
    })

    const senseLength = u.senseLength.mul(sin(idx.mul(0.757)).mul(0.22).add(1))
    const cDir = normalize(dir).toVar()
    const lDir = normalize(rotate(cDir, u.senseAngle)).toVar()
    const rDir = normalize(rotate(cDir, u.senseAngle.negate())).toVar()

    const sense = (d: N) => trail.sample(wrapUv(pos.add(d.mul(senseLength)))).level(0).x
    const c = sense(cDir).toVar()
    const l = sense(lDir).toVar()
    const r = sense(rDir).toVar()

    const highest = c.toVar()
    const newDir = cDir.toVar()
    If(l.greaterThan(c), () => {
      newDir.assign(lDir)
      highest.assign(l)
    })
    If(r.greaterThan(highest), () => {
      newDir.assign(rDir)
    })
    // A tie between the sides: pick one at random.
    If(r.equal(l).and(r.greaterThan(c).or(l.greaterThan(c))), () => {
      If(fract(idx.mul(0.3242).add(u.time)).greaterThan(0.5), () => {
        newDir.assign(rDir)
      }).Else(() => {
        newDir.assign(lDir)
      })
    })

    // The denser the trail found, the faster it goes.
    const moveStep = float(1)
      .add(sin(idx.mul(0.333)).mul(0.35))
      .add(highest.mul(u.boost))
      .mul(u.speed)
      .mul(u.stepScale)

    // Fluid displacement; the heading never grows past 4 cells per step.
    newDir.addAssign(vel.sample(wrapUv(pos)).level(0).xy.mul(u.fluid).mul(u.stepScale))
    newDir.mulAssign(min(float(1), float(4).div(length(newDir).add(1e-5))))

    const np = pos.add(newDir.mul(moveStep)).toVar()
    np.assign(np.sub(floor(np.mul(u.invSize)).mul(u.size)))
    s.assign(vec4(np, newDir))
  })().compute(count)

  // One cell wide additive sprites: each lands on exactly one trail cell.
  const attr = state.toAttribute()
  const depositMat = new THREE.SpriteNodeMaterial()
  depositMat.positionNode = vec3(attr.xy, 0)
  depositMat.scaleNode = float(1)
  depositMat.colorNode = vec3(u.deposit)
  depositMat.opacityNode = float(1)
  depositMat.transparent = true
  depositMat.blending = THREE.AdditiveBlending
  depositMat.depthWrite = false
  depositMat.depthTest = false

  return { init, step, depositMat }
}

const makeBlur = (trailTex: THREE.Texture) => {
  const vUv = uv()
  const src = texture(trailTex)
  const tx = uniform(new THREE.Vector2(1, 1))
  const decay = uniform(0.8)
  const pass = new Pass(() => {
    let sum: N = float(0)
    for (let j = -1; j <= 1; j++) {
      for (let i = -1; i <= 1; i++) {
        sum = sum.add(src.sample(fract(vUv.add(vec2(tx.x.mul(i), tx.y.mul(j))))).x)
      }
    }
    return vec4(sum.div(9).mul(decay), 0, 0, 1)
  })
  return { pass, tx, decay }
}

const makeCopy = (srcTex: THREE.Texture) => {
  const vUv = uv()
  const src = texture(srcTex)
  const pass = new Pass(() => src.sample(vUv))
  return { pass }
}

const makeDisplay = (trailTex: THREE.Texture, velTex: THREE.Texture, dyeTex: THREE.Texture) => {
  const vUv = uv()
  const trail = texture(trailTex)
  const vel = texture(velTex)
  const dye = texture(dyeTex)
  const colorA = uniform(new THREE.Vector3(0.1, 0.4, 1))
  const colorB = uniform(new THREE.Vector3(1, 0.9, 0.95))
  const hue = uniform(0)
  const bg = uniform(new THREE.Vector3())
  const exposure = uniform(0.15)
  const brightness = uniform(1)
  const dyeGlow = uniform(1)
  const tint = uniform(1)
  const pass = new Pass(() => {
    const density = trail.sample(vUv).x
    const mapped = float(1).sub(exp(density.negate().mul(exposure)))
    const base = mix(colorA, colorB, smoothstep(0.2, 1, mapped))
      .mul(mapped)
      .mul(2.6)
    let col: N = hueRotate(base, hue)
    // Flow direction shifts the colour a little, as the original's velocity term did.
    const v = vel.sample(vUv).xy.mul(0.01).mul(tint)
    col = col.mul(max(vec3(1).add(vec3(v.x, v.y, v.x.add(v.y).mul(-0.5))), vec3(0)))
    col = col.add(dye.sample(vUv).xyz.mul(dyeGlow))
    col = clamp(col.mul(brightness), 0, 1)
    const cover = clamp(max(col.x, max(col.y, col.z)), 0, 1)
    const out = col.add(bg.mul(float(1).sub(cover)))
    // Display-space -> linear, so the renderer's sRGB encode restores it.
    return vec4(pow(max(out, vec3(0)), vec3(2.2)), 1)
  })
  return { pass, colorA, colorB, hue, bg, exposure, brightness, dyeGlow, tint }
}

interface Brush {
  x: number
  y: number
  angle: number
  phase: number
  color: Color3
  colorAge: number
}

class Physarum implements SceneInstance {
  private readonly renderer: THREE.WebGPURenderer
  private readonly canvas: HTMLCanvasElement
  private readonly agentCount: number
  private readonly trailRes: number
  private readonly u = makeUniforms()
  private fluid: FluidCore
  private trail!: THREE.RenderTarget
  private trailTmp!: THREE.RenderTarget
  private velCopy!: THREE.RenderTarget
  private agents!: ReturnType<typeof buildAgents>
  private depositScene = new THREE.Scene()
  private readonly depositCamera = new THREE.OrthographicCamera(0, 1, 1, 0, -1, 1)
  private sprite!: THREE.Sprite
  private readonly ownPasses = new Map<string, { pass: Pass }>()

  private aspect = 1
  private time = 0
  private emitAcc = 0
  private colorPhase = 0
  private prevOnset = 0
  private prevNoteChange = 0
  private brushes: Brush[] = []
  private latest: ParamValues
  private readonly pointers = new Map<
    number,
    { x: number; y: number; color: Color3; moved: boolean; dx: number; dy: number }
  >()

  constructor(ctx: SceneContext) {
    this.renderer = ctx.renderer
    this.canvas = ctx.canvas
    this.latest = ctx.params
    this.agentCount = Math.max(1024, Math.round(num(Number(ctx.params.agentCount), 262144)))
    this.trailRes = Math.round(num(Number(ctx.params.trailResolution), 720))
    this.fluid = new FluidCore(
      ctx.renderer,
      Math.round(num(Number(ctx.params.simResolution), 128)),
      256,
    )
    this.build(ctx.width, ctx.height)
  }

  private ownPass<T extends { pass: Pass }>(
    kind: string,
    textures: readonly THREE.Texture[],
    make: () => T,
  ): T {
    const key = `${kind}:${textures.map((t) => t.uuid).join(',')}`
    let p = this.ownPasses.get(key)
    if (!p) {
      p = make()
      this.ownPasses.set(key, p)
    }
    return p as T
  }

  private build(width: number, height: number) {
    this.aspect = width / Math.max(1, height)
    const [tw, th] = gridSize(this.trailRes, this.aspect)
    this.trail = makeTrail(tw, th)
    this.trailTmp = makeTrail(tw, th)

    this.fluid.build(width, height)
    const vw = this.fluid.velocity.width
    const vh = this.fluid.velocity.height
    this.velCopy = new THREE.RenderTarget(vw, vh, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    })
    this.velCopy.texture.generateMipmaps = false
    this.velCopy.texture.wrapS = THREE.ClampToEdgeWrapping
    this.velCopy.texture.wrapT = THREE.ClampToEdgeWrapping

    this.u.size.value.set(tw, th)
    this.u.invSize.value.set(1 / tw, 1 / th)
    this.depositCamera.right = tw
    this.depositCamera.top = th
    this.depositCamera.updateProjectionMatrix()

    this.agents = buildAgents(this.agentCount, this.u, this.trail.texture, this.velCopy.texture)
    this.sprite = new THREE.Sprite(this.agents.depositMat)
    this.sprite.count = this.agentCount
    this.sprite.frustumCulled = false
    this.depositScene = new THREE.Scene()
    this.depositScene.add(this.sprite)
    this.clearTrail()
  }

  private disposeResources() {
    this.trail.dispose()
    this.trailTmp.dispose()
    this.velCopy.dispose()
    this.fluid.dispose()
    for (const { pass } of this.ownPasses.values()) pass.dispose()
    this.ownPasses.clear()
    this.agents.depositMat.dispose()
    this.agents.init.dispose()
    this.agents.step.dispose()
  }

  private clearTrail() {
    const r = this.renderer
    const prev = r.getRenderTarget()
    const clearColor = new THREE.Color()
    r.getClearColor(clearColor as unknown as Parameters<typeof r.getClearColor>[0])
    const alpha = r.getClearAlpha()
    r.setClearColor(0x000000, 1)
    for (const t of [this.trail, this.trailTmp, this.velCopy]) {
      r.setRenderTarget(t)
      r.clear()
    }
    r.setClearColor(clearColor, alpha)
    r.setRenderTarget(prev)
  }

  async init() {
    this.u.seed.value = Math.floor(Math.random() * 1e6)
    await this.renderer.computeAsync(this.agents.init)
    // Run one full frame so every pipeline (both ping-pong orientations) exists.
    this.fluid.warm(this.latest)
    this.frame(this.latest, 1 / 60)
    this.frame(this.latest, 1 / 60)
    this.renderer.setRenderTarget(null)
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
    await Promise.all([
      ...[...this.fluid.passes(), ...[...this.ownPasses.values()].map((x) => x.pass)].map((p) =>
        p.compile(this.renderer, camera),
      ),
      this.renderer.compileAsync(this.depositScene, this.depositCamera),
    ])
    this.fluid.clear()
    this.clearTrail()
    await this.renderer.computeAsync(this.agents.init)
  }

  resize(width: number, height: number) {
    const aspect = width / Math.max(1, height)
    // Same aspect: the grids already fit. Otherwise rebuild (clears the trails).
    if (Math.abs(aspect - this.aspect) < 0.02) return
    this.disposeResources()
    this.build(width, height)
    this.u.seed.value = Math.floor(Math.random() * 1e6)
    this.renderer.compute(this.agents.init)
  }

  action(key: string) {
    if (key === 'clearAll') {
      this.fluid.clear()
      this.clearTrail()
    } else if (key === 'respawnAgents') {
      this.u.seed.value = Math.floor(Math.random() * 1e6)
      this.renderer.compute(this.agents.init)
    } else if (key === 'splatNow') {
      this.multipleSplats(Math.max(3, Math.round(num(this.latest.onsetSplats, 4))))
    }
  }

  pointer(e: ScenePointerEvent) {
    const w = this.canvas.clientWidth
    const h = this.canvas.clientHeight
    if (e.type === 'down') {
      const [x, y] = pointerToUv(e.x, e.y, w, h)
      this.pointers.set(e.id, {
        x,
        y,
        color: this.pickColor(),
        moved: false,
        dx: 0,
        dy: 0,
      })
    } else if (e.type === 'move') {
      const p = this.pointers.get(e.id)
      if (!p) return
      const [nx, ny] = pointerToUv(e.x, e.y, w, h)
      p.dx = (nx - p.x) * (this.aspect < 1 ? 1 : this.aspect)
      p.dy = (ny - p.y) * (this.aspect > 1 ? 1 : 1 / this.aspect)
      p.x = nx
      p.y = ny
      p.moved = p.moved || Math.abs(p.dx) > 0 || Math.abs(p.dy) > 0
    } else {
      this.pointers.delete(e.id)
    }
  }

  /** A fresh dye colour from the current colour params, at dye strength. */
  private pickColor(): Color3 {
    const p = this.latest
    let rgb: [number, number, number]
    if (p.colorMode === 'palette') {
      const a = hexToRgb(String(p.colorA ?? '#1b6dff'))
      const b = hexToRgb(String(p.colorB ?? '#ffe9f4'))
      const k = Math.random()
      rgb = [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]
    } else {
      const spread = num(p.hueSpread, 1)
      const hue = num(p.hueShift, 0) + this.colorPhase + (Math.random() - 0.5) * spread
      rgb = hsvToRgb(hue - Math.floor(hue), 1, 1)
    }
    return { r: rgb[0] * 0.15, g: rgb[1] * 0.15, b: rgb[2] * 0.15 }
  }

  private splat(x: number, y: number, dx: number, dy: number, color: Color3) {
    this.fluid.splat(x, y, dx, dy, color, num(this.latest.splatRadius, 0.25))
  }

  private multipleSplats(count: number, strength = 1) {
    const force = num(this.latest.splatForce, 6000) / 6000
    for (let i = 0; i < count; i++) {
      const c = this.pickColor()
      const k = 10 * strength
      this.splat(
        Math.random(),
        Math.random(),
        1000 * force * (Math.random() - 0.5) * strength,
        1000 * force * (Math.random() - 0.5) * strength,
        { r: c.r * k, g: c.g * k, b: c.b * k },
      )
    }
  }

  private applyInputs(frame: SceneFrame, dt: number) {
    const p = frame.params
    const force = num(p.splatForce, 6000)

    for (const ptr of this.pointers.values()) {
      if (!ptr.moved) continue
      ptr.moved = false
      this.splat(ptr.x, ptr.y, ptr.dx * force, ptr.dy * force, ptr.color)
    }

    this.runBrushes(frame, dt)

    // Burst on every attack (rising edge), scaled by how hard it was; a new
    // note (even legato) adds a smaller one.
    const n = Math.round(num(p.onsetSplats, 4))
    const onset = frame.audio.onset
    if (newAttack(onset, this.prevOnset) > 0 && n > 0) {
      this.multipleSplats(n, 0.5 + frame.audio.volume)
    }
    this.prevOnset = onset
    const change = frame.audio.noteChange
    if (change > 0.5 && this.prevNoteChange <= 0.5 && n > 0) {
      this.multipleSplats(Math.max(1, Math.round(n / 2)), 0.4 + frame.audio.volume * 0.6)
    }
    this.prevNoteChange = change

    this.emitAcc += dt * Math.max(0, num(p.emitRate, 0))
    while (this.emitAcc >= 1) {
      this.emitAcc -= 1
      this.multipleSplats(1, 0.4 + frame.audio.volume * 0.6)
    }
  }

  /**
   * Audio brushes: virtual pointers that sweep through the fluid while there
   * is signal, exactly like a dragged mouse. Level (volume, with sustain
   * building it up) drives push and dye, so playing harder paints stronger.
   */
  private runBrushes(frame: SceneFrame, dt: number) {
    const p = frame.params
    const count = Math.max(0, Math.min(8, Math.round(num(p.brushCount, 2))))
    while (this.brushes.length > count) this.brushes.pop()
    while (this.brushes.length < count) {
      this.brushes.push({
        x: Math.random(),
        y: Math.random(),
        angle: Math.random() * Math.PI * 2,
        phase: Math.random() * 100,
        color: this.pickColor(),
        colorAge: 0,
      })
    }
    const level = Math.min(1, Math.max(frame.audio.volume, frame.audio.sustain * 0.8))
    if (count === 0 || level < 0.02) return
    const gain = num(p.brushIntensity, 1) * (0.25 + 1.75 * level)
    const force = num(p.splatForce, 6000)
    const speed = num(p.brushSpeed, 0.5) * (0.3 + level)
    const wander = num(p.brushWander, 0.5)

    for (const b of this.brushes) {
      b.phase += dt
      // Smooth, non-repeating steering from two slow sines.
      b.angle += (Math.sin(b.phase * 1.3) + Math.sin(b.phase * 0.7 + 2)) * wander * 2.5 * dt
      let dx = Math.cos(b.angle) * speed * dt
      let dy = Math.sin(b.angle) * speed * dt
      let nx = b.x + dx
      let ny = b.y + dy
      // Bounce off the walls.
      if (nx < 0 || nx > 1) {
        b.angle = Math.PI - b.angle
        nx = Math.min(1, Math.max(0, nx))
        dx = -dx
      }
      if (ny < 0 || ny > 1) {
        b.angle = -b.angle
        ny = Math.min(1, Math.max(0, ny))
        dy = -dy
      }
      b.x = nx
      b.y = ny
      b.colorAge += dt
      if (b.colorAge > 0.6) {
        b.color = this.pickColor()
        b.colorAge = 0
      }
      const c = { r: b.color.r * gain, g: b.color.g * gain, b: b.color.b * gain }
      const ax = this.aspect < 1 ? 1 : this.aspect
      const ay = this.aspect > 1 ? 1 : 1 / this.aspect
      this.splat(b.x, b.y, dx * ax * force * gain, dy * ay * force * gain, c)
    }
  }

  private syncUniforms(p: Readonly<ParamValues>, sim: number) {
    const u = this.u
    u.stepScale.value = sim * 60
    u.time.value = this.time
    u.senseLength.value = num(p.senseLength, 10.7)
    u.senseAngle.value = THREE.MathUtils.degToRad(num(p.senseAngle, 22.5))
    u.speed.value = num(p.agentSpeed, 1)
    u.boost.value = num(p.densityBoost, 0.15)
    u.fluid.value = num(p.fluidInfluence, 1) * 0.01
    u.deposit.value = num(p.depositAmount, 1)
  }

  /** One simulation + render step. */
  private frame(p: Readonly<ParamValues>, sim: number) {
    const r = this.renderer
    this.syncUniforms(p, sim)

    if (sim > 0) {
      this.fluid.step(p, Math.min(sim, 1 / 60))

      // Fixed-texture copy of the (ping-ponged) velocity for the agents.
      const vtex = this.fluid.velocity.read.texture
      this.ownPass('velcopy', [vtex], () => makeCopy(vtex)).pass.render(r, this.velCopy)

      r.compute(this.agents.step)

      // Deposit onto the trail, on top of last frame's result.
      const prevAuto = r.autoClear
      r.autoClear = false
      r.setRenderTarget(this.trail)
      r.render(this.depositScene, this.depositCamera)
      r.autoClear = prevAuto

      // Blur + decay into the scratch target, then copy back.
      const blur = this.ownPass('blur', [this.trail.texture], () => makeBlur(this.trail.texture))
      blur.tx.value.set(1 / this.trail.width, 1 / this.trail.height)
      blur.decay.value = Math.pow(THREE.MathUtils.clamp(num(p.trailDecay, 0.8), 0, 1), sim * 60)
      blur.pass.render(r, this.trailTmp)
      this.ownPass('trailcopy', [this.trailTmp.texture], () =>
        makeCopy(this.trailTmp.texture),
      ).pass.render(r, this.trail)
    }

    this.drawDisplay(p)
  }

  private drawDisplay(p: Readonly<ParamValues>) {
    const dyeTex = this.fluid.dye.read.texture
    const d = this.ownPass('display', [this.trail.texture, this.velCopy.texture, dyeTex], () =>
      makeDisplay(this.trail.texture, this.velCopy.texture, dyeTex),
    )
    d.colorA.value.fromArray(hexToRgb(String(p.colorA ?? '#1b6dff')))
    d.colorB.value.fromArray(hexToRgb(String(p.colorB ?? '#ffe9f4')))
    d.hue.value = num(p.hueShift, 0) + this.colorPhase
    const [br, bg, bb] = hexToRgb(String(p.backgroundColor ?? '#000000'))
    d.bg.value.set(br, bg, bb)
    d.exposure.value = num(p.exposure, 0.15)
    d.brightness.value = num(p.brightness, 1)
    d.dyeGlow.value = num(p.dyeGlow, 0.3)
    d.tint.value = num(p.velocityTint, 1)
    d.pass.render(this.renderer, null)
  }

  update(frame: SceneFrame) {
    const p = frame.params
    this.latest = p
    const sim = p.paused === true ? 0 : Math.min(frame.dt, 0.05) * num(p.timeScale, 1)
    this.time += sim
    this.colorPhase += sim * num(p.colorSpeed, 0.02)
    if (sim > 0) this.applyInputs(frame, sim)
    this.frame(p, sim)
  }

  dispose() {
    this.disposeResources()
    this.renderer.setRenderTarget(null)
  }
}

export async function createScene(ctx: SceneContext): Promise<SceneInstance> {
  const scene = new Physarum(ctx)
  await scene.init()
  return scene
}
