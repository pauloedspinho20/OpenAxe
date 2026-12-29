/**
 * Ferrofluid - TSL port of Robert Leitl's ferrofluid (see ./definition.ts for
 * credit).
 *
 *   SPH particles (pos.xy, vel.xy in storage buffers)
 *     density/pressure -> pressure + viscosity + boundary force -> integrate
 *   -> smooth-Voronoi height map of the particles (compute, one cell per thread)
 *   -> a plane displaced by the map, shaded as glossy iridescent fluid
 *
 * Porting notes:
 * - The original builds a neighbour grid and bitonic-sorts particle indices so
 *   each particle only visits nearby ones. At 1k particles a direct loop over
 *   all of them is cheaper than the sort, so it is used instead (same maths).
 * - The height map is a storage texture written by a compute pass, instead
 *   of a render target.
 * - The original reflects an equirectangular photo of a dark warehouse with a
 *   grid of gridded ceiling light panels and a glossy floor. No image ships
 *   here: the same room is ray-traced analytically per pixel (ceiling panel
 *   lattice, mirrored on the floor), antialiased by its screen footprint
 *   the way the photo's mipmaps blurred it.
 * - Timing follows the original: a step never covers more than 16 ms, so a
 *   slow frame slows the fluid down instead of destabilising it.
 * - Pitch drives the spike density through the original's spring and returns
 *   to rest when no note sounds.
 * - Helpers that read uniforms are plain JS builders, not `setLayout`
 *   functions (see docs/known-issues.md).
 */
import * as THREE from 'three/webgpu'
import {
  Fn,
  If,
  Loop,
  abs,
  cameraPosition,
  clamp,
  cos,
  cross,
  dot,
  float,
  floor,
  fract,
  fwidth,
  hash,
  instanceIndex,
  instancedArray,
  ivec2,
  length,
  max,
  min,
  mix,
  normalize,
  positionGeometry,
  pow,
  reflect,
  select,
  sin,
  textureLoad,
  textureStore,
  smoothstep,
  uniform,
  uvec2,
  varying,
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
import { MAX_BRUSHES } from './definition'

/* eslint-disable @typescript-eslint/no-explicit-any */
// TSL node types are too dynamic for useful static typing here.
type N = any

const num = (v: unknown, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback

/** The domain the particles live in is [-1, 1]; forces are computed at this scale. */
const DOMAIN = 8
// Smoothing radius is 1 (as in the original), which fixes the kernel constants.
const POLY6 = 315 / (64 * Math.PI)
const SPIKY_GRAD = -45 / Math.PI
const VISC_LAP = 45 / Math.PI

/** Poke slots: 0 = pointer, then the brushes, then one-step bursts. */
const BURST_SLOTS = 7
const SLOTS = 1 + MAX_BRUSHES + BURST_SLOTS

// Zoom remaps from the original (https://www.desmos.com/calculator/lac2i0bgum).
const heightForZoom = (z: number) => -0.36 * z * z - 0.02 * z + 0.38
const scaleForZoom = (z: number) => 2 * z * z + z + 1
const smoothForZoom = (z: number) => 0.3 * z * z - 0.07 * z + 0.02
const spikeForZoom = (z: number) => 12 * z * z - 36 * z + 25

// The original's intro curves (utils.js), replayed off-screen while loading.
const easeInOutExpo = (x: number) =>
  x <= 0
    ? 0
    : x >= 1
      ? 1
      : x < 0.5
        ? Math.pow(2, 20 * x - 10) / 2
        : (2 - Math.pow(2, -20 * x + 10)) / 2
const easeInOutCubic = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2)

/** The original's intro zoom at frame f: flat, rise to the peak, settle at 0.5. */
export function introZoom(f: number): number {
  const delay = 120
  const duration = 420
  if (f < delay) return 1
  const g = f - delay
  const part1 = duration * 0.7
  if (g < part1) return 1 - easeInOutExpo(g / part1)
  return 0.5 * easeInOutCubic(Math.min(1, (g - part1) / (duration - part1)))
}
export const INTRO_FRAMES = 540

const rand = (n: N) => fract(sin(dot(n, vec2(12.9898, 4.1414))).mul(43758.5453))
const noise = (p: N) => {
  const ip = floor(p)
  const f = fract(p)
  const u = f.mul(f).mul(float(3).sub(f.mul(2)))
  const res = mix(
    mix(rand(ip), rand(ip.add(vec2(1, 0))), u.x),
    mix(rand(ip.add(vec2(0, 1))), rand(ip.add(vec2(1, 1))), u.x),
    u.y,
  )
  return res.mul(res)
}

/** Display-space -> linear, so the renderer's sRGB output restores it. */
const toLinear = (c: N) => pow(max(c, vec3(0)), vec3(2.2))

function makeUniforms() {
  return {
    dt: uniform(0.016),
    frames: uniform(0),
    seed: uniform(0),
    mass: uniform(1),
    restDensity: uniform(1.8),
    gas: uniform(40),
    visc: uniform(5.5),
    pointerRadius: uniform(1.1),
    pointerStrength: uniform(15),
    wiggle: uniform(1),
    zoom: uniform(0.5),
    // height map
    hScale: uniform(2),
    hSmooth: uniform(0.1),
    hSpike: uniform(10),
    hHeight: uniform(0.2),
    // look
    hue: uniform(0),
    iridescence: uniform(1),
    specular: uniform(1),
    fresnel: uniform(1),
    envLight: uniform(1),
  }
}
type Uniforms = ReturnType<typeof makeUniforms>

/*
 * The original's environment photo, rebuilt analytically: a dark warehouse
 * with a lattice of gridded ceiling light panels and a glossy grey floor.
 * Units are the ceiling height. The lattice, panel size and fade were fitted
 * to the photo's brightness per elevation band (black overhead, panels from
 * 10 to 60 degrees up peaking at 40-50, a ~0.22 floor whose reflections are
 * strongest at grazing angles), so the fluid reflects the same light layout
 * without shipping the image.
 */
const PX = 1.8
const PZ = 0.9
const PANEL_X = 0.65
const PANEL_Z = 0.4

function ceilingPanels(D: N): N {
  const hit = D.xz.div(max(D.y, 0.02))
  const period = vec2(PX, PZ)
  const q = fract(hit.div(period)).sub(0.5).mul(period)
  // Screen footprint of the lookup: the photo's mipmaps blurred at this scale.
  const aa = clamp(length(fwidth(hit)), 0.002, 0.3)
  const inX = float(1).sub(
    smoothstep(float(PANEL_X / 2).sub(aa), float(PANEL_X / 2).add(aa), abs(q.x)),
  )
  const inZ = float(1).sub(
    smoothstep(float(PANEL_Z / 2).sub(aa), float(PANEL_Z / 2).add(aa), abs(q.y)),
  )
  // 4 x 4 lights per panel, split by thin dark bars.
  const g = q.div(vec2(PANEL_X, PANEL_Z)).add(0.5).mul(4)
  const gd = abs(fract(g).sub(0.5))
  const gaa = aa.mul(4 / PANEL_Z)
  const bars = smoothstep(float(0.44).sub(gaa), float(0.47).add(gaa), max(gd.x, gd.y))
  const fade = float(1).sub(smoothstep(8, 20, length(hit)))
  return inX
    .mul(inZ)
    .mul(float(1).sub(bars.mul(0.9)))
    .mul(fade)
}

function environment(R: N): N {
  const above = smoothstep(-0.01, 0.01, R.y)
  const ceiling = ceilingPanels(R)
  const down = R.y.negate()
  const mirrored = ceilingPanels(vec3(R.x, down, R.z))
  const floorBase = mix(float(0.12), float(0.22), smoothstep(0, 0.35, down))
  // Glossy floor: reflections strongest at grazing angles, as in the photo.
  const gloss = mix(float(0.45), float(0.1), smoothstep(0.2, 0.8, down))
  const floorColor = floorBase.add(mirrored.mul(gloss))
  return vec3(mix(floorColor, ceiling, above))
}

/** Port of fluidShading from the original (fluid-shading.glsl). */
function fluidShading(u: Uniforms, V: N, Nrm: N, P: N): N {
  const L = normalize(vec3(2, 1, 1))
  const R = reflect(L, Nrm)

  // specular, with the original's cheap power approximation
  const base = max(dot(R, V.negate()), 0)
  const specularValue = base.div(float(1).sub(50).mul(base).add(50))

  const ambient = environment(R)

  // fresnel
  const ft = dot(Nrm, vec3(0, 0, 1))
  let fresnelValue: N = smoothstep(0.6, 1, min(float(1), pow(float(1).sub(ft), 2)))
  fresnelValue = fresnelValue.mul(smoothstep(0.6, 2, float(1).sub(P.z)).mul(0.7).add(0.3))
  const fresnel = fresnelValue.mul(vec3(0.9, 1, 1))

  // iridescence: cosine palette, hue-shifted
  const phase = vec3(0, 0.33, 0.67).add(u.hue)
  const pal = vec3(0.5).add(vec3(0.5).mul(cos(vec3(ft.mul(3)).add(phase).mul(6.28318))))
  let iridescence: N = pal.mul(float(1).sub(ft))
  const center = P.xz.mul(1.6)
  const edgeMask = float(1).sub(smoothstep(0, 0.8, dot(center, center)))
  iridescence = iridescence
    .mul(edgeMask)
    .mul(0.05)
    .mul(float(2).sub(u.zoom.mul(2)))

  return ambient
    .mul(0.2)
    .mul(u.envLight)
    .add(fresnel.mul(0.3).mul(u.fresnel))
    .add(specularValue.mul(1.2).mul(u.specular))
    .add(iridescence.mul(u.iridescence))
}

function build(count: number, heightRes: number) {
  const u = makeUniforms()
  const pos = instancedArray(count, 'vec4')
  const vel = instancedArray(count, 'vec4')
  const dens = instancedArray(count, 'vec2')
  const force = instancedArray(count, 'vec2')
  // Pokes (x, y, push x, push y), written from the CPU before each step. A
  // storage buffer, not Vector4 uniforms: twelve vec4 uniforms here could keep
  // stale values on the GPU that the CPU had already cleared.
  const pokes = instancedArray(SLOTS, 'vec4')
  const heightTex = new THREE.StorageTexture(heightRes, heightRes)
  heightTex.type = THREE.HalfFloatType
  heightTex.minFilter = THREE.LinearFilter
  heightTex.magFilter = THREE.LinearFilter
  heightTex.generateMipmaps = false

  const poly6 = (r2: N) => {
    const t = max(float(1).sub(r2), 0)
    return t.mul(t).mul(t).mul(POLY6)
  }

  const init = Fn(() => {
    const i = instanceIndex.toFloat().add(u.seed)
    const x = hash(i).mul(2).sub(1)
    const y = hash(i.add(1.5e6)).mul(2).sub(1)
    pos.element(instanceIndex).assign(vec4(x, y, 0, 0))
    vel.element(instanceIndex).assign(vec4(0))
  })().compute(count)

  const density = Fn(() => {
    const pi = pos.element(instanceIndex).xy.mul(DOMAIN)
    const rho = u.mass.mul(poly6(float(0))).toVar()
    Loop(count, ({ i }: { i: N }) => {
      const pj = pos.element(i).xy.mul(DOMAIN)
      const d = pj.sub(pi)
      const r2 = dot(d, d)
      If(r2.lessThan(1), () => {
        rho.addAssign(u.mass.mul(poly6(r2)))
      })
    })
    const pressure = max(u.gas.mul(rho.sub(u.restDensity)), 0)
    dens.element(instanceIndex).assign(vec2(rho, pressure))
  })().compute(count)

  const forces = Fn(() => {
    const pi = pos.element(instanceIndex).xy.mul(DOMAIN)
    const vi = vel.element(instanceIndex).xy
    const ri = dens.element(instanceIndex)
    const piRho = ri.x
    const piPressure = ri.y
    const f = vec2(0).toVar()

    Loop(count, ({ i }: { i: N }) => {
      const pj = pos.element(i).xy.mul(DOMAIN)
      const pij = pj.sub(pi)
      const r2 = dot(pij, pij)
      If(r2.lessThan(1).and(r2.greaterThan(1e-10)), () => {
        const r = r2.sqrt()
        const rj = dens.element(i)
        const vj = vel.element(i).xy
        const t = max(float(1).sub(r), 0)
        const spiky = t.mul(t).mul(SPIKY_GRAD).div(r)
        const pF = u.mass.mul(piPressure.add(rj.y).div(rj.x.mul(2))).mul(spiky)
        const viscW = float(1).sub(r).mul(VISC_LAP)
        const viscF = vj.sub(vi).mul(u.visc.mul(u.mass).mul(viscW).div(rj.x))
        f.addAssign(pij.mul(pF).add(viscF))
      })
    })

    // Boundary forces, as in the original.
    const bf = u.mass.div(piRho.add(1e-10)).mul(piPressure)
    // spiky(r) * r simplifies to t^2 * SPIKY_GRAD, which needs no division.
    const wall = (p: N, axis: 'x' | 'y') => {
      const lo = float(-DOMAIN)
      const hi = float(DOMAIN)
      const push = (r: N) => {
        const t = max(float(1).sub(max(r, 0)), 0)
        return bf.mul(t).mul(t).mul(SPIKY_GRAD)
      }
      If(p.lessThan(lo.add(1)), () => {
        f[axis].subAssign(push(p.sub(lo)))
      }).ElseIf(p.greaterThan(hi.sub(1)), () => {
        f[axis].addAssign(push(hi.sub(p)))
      })
    }
    wall(pi.x, 'x')
    wall(pi.y, 'y')

    force.element(instanceIndex).assign(f)
  })().compute(count)

  const integrate = Fn(() => {
    const p = pos.element(instanceIndex).xy.toVar()
    const v = vel.element(instanceIndex).xy.toVar()
    const fi = force.element(instanceIndex)
    const rho = dens.element(instanceIndex).x.add(1e-9)
    const ai = fi.div(rho)
    v.addAssign(ai.mul(u.dt))

    // Pokes: the pointer, the audio brushes and one-step bursts.
    for (let k = 0; k < SLOTS; k++) {
      const slot = pokes.element(k)
      const pr = length(slot.xy.sub(p).mul(DOMAIN))
      If(pr.lessThan(u.pointerRadius), () => {
        v.addAssign(slot.zw.mul(u.pointerStrength).mul(float(1).sub(pr.div(u.pointerRadius))))
      })
    }

    // Idle force, so a resting pool still shimmers.
    If(length(vec2(0, -0.1).sub(p)).lessThan(0.25), () => {
      v.x.addAssign(u.frames.mul(0.01).cos().mul(0.005))
    })

    p.addAssign(v.add(ai.mul(u.dt).mul(0.5)).mul(u.dt))

    // Nervous wiggle: stronger with taller spikes.
    const wiggle = noise(p.mul(1000).add(500))
    p.addAssign(
      wiggle
        .mul(0.008)
        .mul(max(float(0), float(1).sub(u.zoom.mul(2.5))))
        .mul(u.wiggle),
    )

    // Damp the movement on the edges.
    const damping = float(1).sub(max(length(p).sub(0.9), 0))
    const nv = v.mul(damping).toVar()
    // A particle that went non-finite would poison the height map: respawn it.
    If(length(p).lessThan(1.5).not().or(length(nv).lessThan(1e4).not()), () => {
      const k = instanceIndex.toFloat().add(u.frames.mul(7.31))
      p.assign(
        vec2(hash(k), hash(k.add(1.5e6)))
          .mul(1.6)
          .sub(0.8),
      )
      nv.assign(vec2(0))
    })
    pos.element(instanceIndex).assign(vec4(p, 0, 0))
    vel.element(instanceIndex).assign(vec4(nv, 0, 0))
  })().compute(count)

  // Smooth voronoi of the particles (https://iquilezles.org/articles/smoothvoronoi/)
  const heightMap = Fn(() => {
    const fi = instanceIndex.toFloat()
    const y = floor(fi.div(heightRes))
    const x = fi.sub(y.mul(heightRes))
    const cell = vec2(x, y).add(0.5).div(heightRes).mul(2).sub(1)
    const w = u.hSmooth
    const res = float(1).toVar()
    Loop(count, ({ i }: { i: N }) => {
      const pj = pos.element(i).xy.mul(u.hScale)
      const d = length(pj.sub(cell))
      const h = smoothstep(-1, 1, res.sub(d).div(w)).toVar()
      res.assign(mix(res, d, h).sub(h.mul(float(1).sub(h)).mul(w.div(float(1).add(w.mul(3))))))
    })
    // Taller spikes where the particles are denser, with rounded peaks.
    const s = clamp(res.mul(u.hSpike), 0, 1)
    const m = 0.1
    const n = 0.04
    const t = s.div(m)
    const rounded = float(2 * n - m)
      .mul(t)
      .add(2 * m - 3 * n)
      .mul(t)
      .mul(t)
      .add(n)
    const shaped = select(s.greaterThan(m), s, rounded)
    const xi = instanceIndex.mod(heightRes)
    const yi = instanceIndex.div(heightRes)
    textureStore(heightTex, uvec2(xi, yi), vec4(float(1).sub(shaped).mul(u.hHeight), 0, 0, 1))
  })().compute(heightRes * heightRes)

  // ---------- Surface ----------
  // Explicit bilinear filtering, as the original's linear sampler does, so the
  // surface doesn't depend on how the storage texture's sampler is set up.
  const sampleHeight = (uvv: N) => {
    const c = uvv.mul(heightRes).sub(0.5)
    const i0 = floor(c)
    const f = c.sub(i0)
    const at = (dx: number, dy: number) =>
      (
        textureLoad(
          heightTex,
          ivec2(clamp(i0.x.add(dx), 0, heightRes - 1), clamp(i0.y.add(dy), 0, heightRes - 1)),
        ) as N
      ).x
    return mix(mix(at(0, 0), at(1, 0), f.x), mix(at(0, 1), at(1, 1), f.x), f.y)
  }
  const distort = (p: N) => {
    const res = sampleHeight(p.xz.mul(0.5).add(0.5))
    // smooth out the edges
    const edge = smoothstep(0.5, float(1).sub(u.zoom).mul(0.2).add(0.8), float(1).sub(length(p)))
    const sp = normalize(p.sub(vec3(0, -0.4, 0))).mul(res.mul(edge))
    return p.add(sp)
  }

  // The undisplaced vertex. Not positionLocal: the material copies
  // positionNode into positionLocal before it builds varyings, so the normal's
  // neighbour samples would be displaced twice.
  const p0 = positionGeometry
  const eps = 2 / heightRes
  const p = distort(p0)
  const tp = distort(p0.add(vec3(eps, 0, 0)))
  const bp = distort(p0.add(vec3(0, 0, eps)))
  const vNormal = varying(normalize(cross(tp.sub(p), p.sub(bp))))
  const vPos = varying(p)

  const surface = new THREE.MeshBasicNodeMaterial()
  surface.positionNode = p
  const V = normalize(cameraPosition.sub(vPos))
  surface.colorNode = vec4(toLinear(fluidShading(u, V, normalize(vNormal), vPos)), 1)
  surface.side = THREE.DoubleSide
  surface.toneMapped = false
  surface.depthTest = true
  surface.depthWrite = true

  // ---------- Ground disc ----------
  const ground = new THREE.MeshBasicNodeMaterial()
  const gPos = varying(positionGeometry)
  const gV = normalize(cameraPosition.sub(gPos))
  const gColor = fluidShading(u, gV, vec3(0, 1, 0), gPos)
  const gEdge = float(1).sub(smoothstep(0.6, 1, dot(gPos.xz, gPos.xz)))
  ground.colorNode = vec4(toLinear(mix(vec3(0.05), gColor, gEdge)), 1)
  ground.toneMapped = false
  ground.depthTest = false
  ground.depthWrite = false

  return {
    pos,
    vel,
    pokes,
    u,
    init,
    density,
    forces,
    integrate,
    heightMap,
    heightTex,
    surface,
    ground,
  }
}

interface Brush {
  x: number
  y: number
  angle: number
  phase: number
}

class Ferrofluid implements SceneInstance {
  private readonly renderer: THREE.WebGPURenderer
  private readonly canvas: HTMLCanvasElement
  private readonly scene = new THREE.Scene()
  private readonly camera = new THREE.PerspectiveCamera(45, 1, 0.1, 5)
  private readonly built: ReturnType<typeof build>
  private readonly planeGeometry: THREE.PlaneGeometry
  private readonly groundGeometry = new THREE.CircleGeometry(1.3, 64)
  private readonly prevClear = new THREE.Color() as THREE.Color & { a: number }
  private readonly bg = new THREE.Color()

  private width: number
  private height: number
  private frames = 0
  private zoom = 0.5
  private zoomOffset = 0
  private zoomTarget = 0
  private zoomMomentum = 0
  private prevOnset = 0
  private prevNoteChange = 0
  private brushes: Brush[] = []
  private latest: ParamValues

  private readonly touch = { down: false, id: -1, x: 0, y: 0, lx: 0, ly: 0, dx: 0, dy: 0 }
  private readonly bursts: { x: number; y: number; vx: number; vy: number }[] = []
  private readonly pokeData = new Float32Array(SLOTS * 4)
  private readonly brushPokes = new Float32Array(MAX_BRUSHES * 4)
  private readonly ray = new THREE.Vector3()

  constructor(ctx: SceneContext) {
    this.renderer = ctx.renderer
    this.canvas = ctx.canvas
    this.width = ctx.width
    this.height = ctx.height
    this.latest = ctx.params
    const count = Math.round(num(Number(ctx.params.particleCount), 1024))
    const heightRes = Math.round(num(Number(ctx.params.heightResolution), 256))
    const planeRes = Math.round(num(Number(ctx.params.planeResolution), 128))
    this.built = build(count, heightRes)

    this.planeGeometry = new THREE.PlaneGeometry(1, 1, planeRes, planeRes)
    this.planeGeometry.rotateX(-Math.PI / 2)
    this.groundGeometry.rotateX(-Math.PI / 2)

    const ground = new THREE.Mesh(this.groundGeometry, this.built.ground)
    ground.frustumCulled = false
    ground.renderOrder = 0
    const surface = new THREE.Mesh(this.planeGeometry, this.built.surface)
    surface.frustumCulled = false
    surface.renderOrder = 1
    this.scene.add(ground, surface)

    this.camera.position.set(0, 0.5, 1)
    this.camera.lookAt(0, 0, 0)
    this.updateCamera()
    this.zoom = THREE.MathUtils.clamp(num(ctx.params.zoom, 0.5), 0, 1)
  }

  async init() {
    this.built.u.seed.value = Math.floor(Math.random() * 1e6)
    await this.renderer.computeAsync(this.built.init)
    // Run a frame so every pipeline exists before the first visible one.
    this.step(this.latest, 1 / 60, true)
    await this.renderer.compileAsync(this.scene, this.camera)
    // Run the original's intro off-screen: the pressure burst from the random
    // start, then the zoom sweep whose nervous wiggle re-mixes the pool. The
    // first visible frame is then the state the original reaches after it.
    await this.renderer.computeAsync(this.built.init)
    this.syncUniforms(this.latest)
    const u = this.built.u
    u.dt.value = 0.016
    this.pokeData.fill(0)
    this.uploadPokes()
    for (let f = 0; f < INTRO_FRAMES; f++) {
      u.zoom.value = introZoom(f)
      u.frames.value = f
      this.renderer.compute(this.built.density)
      this.renderer.compute(this.built.forces)
      this.renderer.compute(this.built.integrate)
    }
    this.frames = INTRO_FRAMES
    u.zoom.value = this.zoom
  }

  private uploadPokes() {
    const attr = this.built.pokes.value as THREE.BufferAttribute
    ;(attr.array as Float32Array).set(this.pokeData)
    attr.needsUpdate = true
  }

  private updateCamera() {
    const aspect = this.width / Math.max(1, this.height)
    const h = 0.4
    const d = 1
    const fov = aspect > 1 ? 2 * Math.atan(h / d) : 2 * Math.atan(h / aspect / d)
    this.camera.aspect = aspect
    this.camera.fov = THREE.MathUtils.radToDeg(fov)
    this.camera.updateProjectionMatrix()
  }

  resize(width: number, height: number) {
    this.width = width
    this.height = height
    this.updateCamera()
  }

  action(key: string) {
    if (key === 'scatter') {
      this.built.u.seed.value = Math.floor(Math.random() * 1e6)
      this.renderer.compute(this.built.init)
    } else if (key === 'pokeNow') {
      this.poke(Math.max(3, Math.round(num(this.latest.onsetPokes, 3))), 1)
    }
  }

  /** Canvas pixels -> the simulation's [-1, 1] plane. */
  private toSim(clientX: number, clientY: number): [number, number] {
    const w = Math.max(1, this.canvas.clientWidth)
    const h = Math.max(1, this.canvas.clientHeight)
    this.camera.updateMatrixWorld()
    this.ray.set((clientX / w) * 2 - 1, 1 - (clientY / h) * 2, 0.5).unproject(this.camera)
    this.ray.sub(this.camera.position).normalize()
    const t = -this.camera.position.y / this.ray.y
    const hx = this.camera.position.x + this.ray.x * t
    const hz = this.camera.position.z + this.ray.z * t
    // The original divides by zoom + scale (not the height map's scale alone).
    const k = this.zoom + scaleForZoom(this.zoom)
    return [hx / k, hz / k]
  }

  pointer(e: ScenePointerEvent) {
    const t = this.touch
    if (e.type === 'down') {
      if (t.down) return
      const [x, y] = this.toSim(e.x, e.y)
      t.down = true
      t.id = e.id
      t.x = t.lx = x
      t.y = t.ly = y
      t.dx = t.dy = 0
    } else if (t.down && e.id === t.id) {
      if (e.type === 'move') {
        ;[t.x, t.y] = this.toSim(e.x, e.y)
      } else {
        t.down = false
        t.id = -1
      }
    }
  }

  /** Shoves from random places, as hard as `strength`. */
  private poke(count: number, strength: number) {
    const reach = 0.45 / scaleForZoom(this.zoom)
    for (let i = 0; i < Math.min(count, BURST_SLOTS); i++) {
      const a = Math.random() * Math.PI * 2
      const speed = 0.05 * strength
      this.bursts.push({
        x: (Math.random() * 2 - 1) * reach,
        y: (Math.random() * 2 - 1) * reach,
        vx: Math.cos(a) * speed,
        vy: Math.sin(a) * speed,
      })
    }
  }

  private runAudio(frame: SceneFrame, frames: number) {
    const p = frame.params
    const n = Math.round(num(p.onsetPokes, 3))
    const onset = frame.audio.onset
    if (newAttack(onset, this.prevOnset) > 0 && n > 0) this.poke(n, 0.5 + frame.audio.volume)
    this.prevOnset = onset
    const change = frame.audio.noteChange
    if (change > 0.5 && this.prevNoteChange <= 0.5 && n > 0) {
      this.poke(Math.max(1, Math.round(n / 2)), 0.4 + frame.audio.volume * 0.6)
    }
    this.prevNoteChange = change

    // Audio brushes: virtual fingers that sweep while there is signal.
    const count = Math.max(0, Math.min(MAX_BRUSHES, Math.round(num(p.brushCount, 1))))
    while (this.brushes.length > count) this.brushes.pop()
    while (this.brushes.length < count) {
      this.brushes.push({
        x: 0,
        y: 0,
        angle: Math.random() * Math.PI * 2,
        phase: Math.random() * 100,
      })
    }
    const reach = 0.4 / scaleForZoom(this.zoom)
    const level = Math.min(1, Math.max(frame.audio.volume, frame.audio.sustain * 0.8))
    const dt = frames / 60
    for (let i = 0; i < MAX_BRUSHES; i++) {
      const b = this.brushes[i]
      if (!b || level < 0.02) {
        this.brushPokes.fill(0, i * 4, i * 4 + 4)
        continue
      }
      const gain = num(p.brushIntensity, 1) * (0.25 + 1.75 * level)
      const speed = num(p.brushSpeed, 0.5) * 2 * (0.3 + level) * dt * reach
      const wander = num(p.brushWander, 0.5)
      b.phase += dt
      b.angle += (Math.sin(b.phase * 1.3) + Math.sin(b.phase * 0.7 + 2)) * wander * 2.5 * dt
      let dx = Math.cos(b.angle) * speed
      let dy = Math.sin(b.angle) * speed
      let nx = b.x + dx
      let ny = b.y + dy
      if (Math.abs(nx) > reach) {
        b.angle = Math.PI - b.angle
        nx = Math.max(-reach, Math.min(reach, nx))
        dx = -dx
      }
      if (Math.abs(ny) > reach) {
        b.angle = -b.angle
        ny = Math.max(-reach, Math.min(reach, ny))
        dy = -dy
      }
      b.x = nx
      b.y = ny
      this.brushPokes.set([b.x, b.y, dx * gain, dy * gain], i * 4)
    }
  }

  /**
   * Spike density, as the original drives it: the pitch value (-1..1, 0 when
   * no note sounds) is eased, then a spring moves the offset toward it, and
   * zoom = rest - offset / 2. The rest value is the (modulatable) zoom param.
   */
  private updateZoom(frame: SceneFrame, frames: number) {
    const p = frame.params
    const a = frame.audio
    const response = THREE.MathUtils.clamp(num(p.pitchResponse, 1), 0, 1)
    const pitch = a.note >= 0 ? THREE.MathUtils.clamp(a.register * 2 - 1, -1, 1) * response : 0
    this.zoomTarget += ((pitch - this.zoomTarget) / 10) * frames
    const delta = this.zoomOffset - this.zoomTarget
    this.zoomMomentum -= (delta / 50) * frames
    this.zoomMomentum *= Math.pow(0.92, frames)
    this.zoomOffset += this.zoomMomentum * frames
    const wobble = THREE.MathUtils.clamp(num(p.wobble, 1), 0, 1)
    const offset = THREE.MathUtils.lerp(this.zoomTarget, this.zoomOffset, wobble)
    const rest = THREE.MathUtils.clamp(num(p.zoom, 0.5), 0, 1)
    this.zoom = THREE.MathUtils.clamp(rest - offset / 2, 0, 1)
  }

  private syncUniforms(p: Readonly<ParamValues>) {
    const u = this.built.u
    const z = this.zoom
    u.zoom.value = z
    u.mass.value = num(p.particleMass, 1)
    u.restDensity.value = num(p.restDensity, 1.8)
    u.gas.value = num(p.gasConstant, 40)
    u.visc.value = num(p.viscosity, 5.5)
    u.pointerRadius.value = Math.max(0.01, num(p.pointerRadius, 1.1))
    u.pointerStrength.value = num(p.pointerStrength, 15)
    u.wiggle.value = num(p.wiggle, 1)
    u.hScale.value = scaleForZoom(z)
    u.hSmooth.value = Math.max(0.005, smoothForZoom(z))
    u.hSpike.value = spikeForZoom(z)
    u.hHeight.value = heightForZoom(z) * num(p.heightScale, 1)
    u.hue.value = num(p.hueShift, 0)
    u.iridescence.value = num(p.iridescence, 1)
    u.specular.value = num(p.specular, 1)
    u.fresnel.value = num(p.fresnel, 1)
    u.envLight.value = num(p.envLight, 1)
    this.bg.set(String(p.backgroundColor ?? '#0d0d0d'))
  }

  /**
   * Frames this step covers, as the original counts them (1 = 60 fps), never
   * more than one: a slow frame slows the fluid instead of destabilising it.
   */
  private frameUnits(p: Readonly<ParamValues>, dt: number) {
    return p.paused === true ? 0 : Math.min(1, dt * 60)
  }

  /** Simulate and render one frame. */
  private step(p: Readonly<ParamValues>, dt: number, force = false) {
    const r = this.renderer
    const u = this.built.u
    const frames = force ? 1 : this.frameUnits(p, dt)

    this.syncUniforms(p)

    if (frames > 0) {
      // Time scale splits into steps no longer than the original's 16 ms.
      const scale = Math.max(0, num(p.timeScale, 1))
      const scaleSteps = Math.max(1, Math.ceil(scale))
      u.dt.value = (0.016 * frames * scale) / scaleSteps

      // Pointer: eased toward the finger every frame; its per-frame movement
      // is the push, which keeps easing out after release, as in the original.
      const ptr = this.touch
      const plx = ptr.lx
      const ply = ptr.ly
      ptr.lx += (ptr.x - ptr.lx) / 5
      ptr.ly += (ptr.y - ptr.ly) / 5
      ptr.dx = ptr.lx - plx
      ptr.dy = ptr.ly - ply

      const steps = scaleSteps * (1 + Math.max(0, Math.round(num(p.subSteps, 0))))
      for (let s = 0; s < steps; s++) {
        this.frames += (frames * scale) / scaleSteps
        u.frames.value = this.frames
        // Pushes land on the first step only, like the original's pointer.
        const d = this.pokeData
        d.fill(0)
        d.set([ptr.lx, ptr.ly, s === 0 ? ptr.dx : 0, s === 0 ? ptr.dy : 0], 0)
        if (s === 0) {
          d.set(this.brushPokes, 4)
          this.bursts.slice(0, BURST_SLOTS).forEach((b, k) => {
            d.set([b.x, b.y, b.vx, b.vy], (1 + MAX_BRUSHES + k) * 4)
          })
        }
        this.uploadPokes()
        r.compute(this.built.density)
        r.compute(this.built.forces)
        r.compute(this.built.integrate)
      }
      this.bursts.length = 0
    }

    r.compute(this.built.heightMap)

    r.getClearColor(this.prevClear)
    const prevAlpha = r.getClearAlpha()
    r.setClearColor(this.bg, 1)
    r.render(this.scene, this.camera)
    r.setClearColor(this.prevClear, prevAlpha)
  }

  update(frame: SceneFrame) {
    const p = frame.params
    this.latest = p
    const frames = this.frameUnits(p, frame.dt)
    if (frames > 0) {
      this.updateZoom(frame, frames)
      this.runAudio(frame, frames)
    }
    this.step(p, frame.dt)
  }

  dispose() {
    this.planeGeometry.dispose()
    this.groundGeometry.dispose()
    this.built.surface.dispose()
    this.built.ground.dispose()
    this.built.heightTex.dispose()
    for (const k of ['init', 'density', 'forces', 'integrate', 'heightMap'] as const) {
      this.built[k].dispose()
    }
  }
}

export async function createScene(ctx: SceneContext): Promise<SceneInstance> {
  const scene = new Ferrofluid(ctx)
  await scene.init()
  return scene
}
