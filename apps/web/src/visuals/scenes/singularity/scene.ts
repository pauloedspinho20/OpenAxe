/**
 * Singularity - TSL WebGPU port of MisterPrada's ray-marched black hole (see
 * ./definition.ts for credit).
 *
 *   fullscreen triangle -> analytical unit-sphere entry -> geodesic raymarch
 *   with gravitational ray bending, rotating procedural deep-noise disk,
 *   Catmull-Rom B-spline emission ramp & event horizon shadow -> lensed
 *   procedural 3D starfield & nebula backdrop -> Bloom + ACES Filmic + sRGB
 *
 * Porting notes:
 * - Renders on a single fullscreen triangle rather than a DoubleSide sphere so
 *   pixels outside the lensing sphere skip the march loop completely and no
 *   fragment is shaded twice.
 * - `noise_deep.png` is replaced by `createDeepNoiseTexture()` with matched
 *   per-channel mean/std, sampled at `level(0)` inside the non-uniform loop
 *   so WGSL compiles cleanly.
 * - `nebula.png` is replaced by a seamless 3D direction-based procedural
 *   starfield + nebula (`spaceBackdrop`) with no polar pinch or large assets.
 */
import * as THREE from 'three/webgpu'
import {
  Break,
  Fn,
  If,
  Loop,
  abs,
  acesFilmicToneMapping,
  clamp,
  cos,
  dot,
  exp,
  float,
  floor,
  fract,
  length,
  max,
  min,
  mix,
  mx_fractal_noise_vec3,
  mx_noise_float,
  normalize,
  pass,
  positionGeometry,
  pow,
  sRGBTransferOETF,
  screenCoordinate,
  select,
  sin,
  smoothstep,
  sqrt,
  step,
  texture,
  uniform,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import { bloom } from 'three/addons/tsl/display/BloomNode.js'

import type {
  ParamValues,
  SceneContext,
  SceneFrame,
  SceneInstance,
  ScenePointerEvent,
} from '../../types'
import { createDeepNoiseTexture } from './noise'

/* eslint-disable @typescript-eslint/no-explicit-any */
// TSL node types are too dynamic for useful static typing here.
type N = any

const DEG = Math.PI / 180
const DEFAULT_YAW = Math.atan2(1, 3)

const num = (v: unknown, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback

function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return [0, 0, 0]
  const v = parseInt(m[1]!, 16)
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255]
}

/** Rotates a display-space RGB colour's hue by `turns` (0..1) in HSL. */
function rotateHue([r, g, b]: [number, number, number], turns: number): [number, number, number] {
  if (turns === 0) return [r, g, b]
  const c = new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace)
  const hsl = { h: 0, s: 0, l: 0 }
  c.getHSL(hsl, THREE.SRGBColorSpace)
  c.setHSL((((hsl.h + turns) % 1) + 1) % 1, hsl.s, hsl.l, THREE.SRGBColorSpace)
  c.getRGB(c, THREE.SRGBColorSpace)
  return [c.r, c.g, c.b]
}

function srgbToLinear(rgb: N): N {
  const c = max(rgb, vec3(0.0))
  return mix(c.div(12.92), pow(c.add(0.055).div(1.055), vec3(2.4)), step(0.04045, c))
}

function linearToSrgb(lin: N): N {
  const c = max(lin, vec3(0.0))
  const low = c.mul(12.92)
  const high = pow(c, vec3(1.0 / 2.4))
    .mul(1.055)
    .sub(0.055)
  return mix(low, high, step(0.0031308, c))
}

function smoothRange(value: N, inMin: N, inMax: N, outMin: N, outMax: N): N {
  const denom = inMax.sub(inMin)
  const safeDenom = select(abs(denom).lessThan(1e-5), float(1e-5), denom)
  const t = clamp(value.sub(inMin).div(safeDenom), 0.0, 1.0)
  const smoothT = t.mul(t).mul(float(3.0).sub(t.mul(2.0)))
  return mix(outMin, outMax, smoothT)
}

function catmullRom(t: N, p0: N, p1: N, p2: N, p3: N): N {
  const t2 = t.mul(t)
  const t3 = t2.mul(t)
  return p1
    .mul(2.0)
    .add(p2.sub(p0).mul(t))
    .add(p0.mul(2.0).sub(p1.mul(5.0)).add(p2.mul(4.0)).sub(p3).mul(t2))
    .add(p0.negate().add(p1.mul(3.0)).sub(p2.mul(3.0)).add(p3).mul(t3))
    .mul(0.5)
}

function colorRamp3BSpline(t: N, a: N, b: N, c: N): N {
  const ab = max(b.w.sub(a.w), 1e-4)
  const bc = max(c.w.sub(b.w), 1e-4)
  const iAB = clamp(t.sub(a.w).div(ab), 0.0, 1.0)
  const iBC = clamp(t.sub(b.w).div(bc), 0.0, 1.0)
  const px = float(1.0).sub(iAB)
  const py = iAB.sub(iBC)
  const cA = catmullRom(px, a.xyz, a.xyz, b.xyz, c.xyz)
  const cB = catmullRom(py, a.xyz, b.xyz, c.xyz, c.xyz)
  return select(t.lessThan(b.w), cA, select(t.lessThan(c.w), cB, c.xyz))
}

function hash12(p: N): N {
  const p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031)).toVar()
  p3.addAssign(dot(p3, p3.yzx.add(33.33)))
  return fract(p3.x.add(p3.y).mul(p3.z))
}

function hash33(p: N): N {
  const q = fract(p.mul(vec3(0.1031, 0.103, 0.0973))).toVar()
  q.addAssign(dot(q, q.yxz.add(33.33)))
  return fract(q.xxy.add(q.yxx).mul(q.zyx))
}

function starLayer(dir: N, scale: number, threshold: number, sharpness: number): N {
  const p = dir.mul(scale)
  const cell = floor(p)
  const local = fract(p).sub(0.5)
  const rnd = hash33(cell)
  const offset = rnd.sub(0.5).mul(0.65)
  const d = length(local.sub(offset))
  const seed = fract(rnd.x.mul(13.7).add(rnd.y.mul(7.3)).add(rnd.z.mul(19.1)))
  const present = step(threshold, seed)
  const mag = pow(clamp(seed.sub(threshold).div(1.0 - threshold), 0.0, 1.0), 3.0)
  const core = exp(d.mul(d).mul(-sharpness)).mul(smoothstep(0.45, 0.05, d))
  // Warm amber to blue-white stellar tints
  const tint = mix(vec3(1.0, 0.72, 0.48), vec3(0.72, 0.86, 1.0), rnd.y)
  return tint.mul(core.mul(present).mul(mag.mul(2.4).add(0.15)))
}

function buildMaterial(iterations: number, noiseTex: THREE.DataTexture) {
  const u = {
    camPos: uniform(new THREE.Vector3(1, 0.5, 3)),
    camForward: uniform(new THREE.Vector3(0, 0, -1)),
    camRight: uniform(new THREE.Vector3(1, 0, 0)),
    camUp: uniform(new THREE.Vector3(0, 1, 0)),
    aspect: uniform(1),
    tanHalfFov: uniform(Math.tan(25 * DEG)),
    tiltCS: uniform(new THREE.Vector2(1, 0)),

    stepSize: uniform(0.0071),
    jitter: uniform(0.01),
    gravity: uniform(0.3),
    horizonRadius: uniform(0.13),
    diskThickness: uniform(0.03),
    diskDensity: uniform(1.0),
    diskScale: uniform(2.0),
    twist: uniform(4.27),
    ridgeContrast: uniform(19.75),
    diskTime: uniform(0),

    rampCol1: uniform(new THREE.Vector3(0.95, 0.71, 0.44)),
    rampPos1: uniform(0.05),
    rampCol2: uniform(new THREE.Vector3(0.14, 0.05, 0.03)),
    rampPos2: uniform(0.425),
    rampCol3: uniform(new THREE.Vector3(0, 0, 0)),
    rampPos3: uniform(1.0),
    emission: uniform(2.0),
    ambientGlow: uniform(new THREE.Vector3(0.14, 0.129, 0.09)),

    starBrightness: uniform(1.6),
    nebulaIntensity: uniform(1.0),
  }

  // World -> hole coordinates (tilt around world Z, then flip Z and swizzle xzy).
  const toHole = (v: N): N => {
    const rx = v.x.mul(u.tiltCS.x).sub(v.y.mul(u.tiltCS.y))
    const ry = v.x.mul(u.tiltCS.y).add(v.y.mul(u.tiltCS.x))
    return vec3(rx, v.z.negate(), ry)
  }

  // Hole -> world coordinates (inverse of toHole).
  const fromHole = (h: N): N => {
    const wx = h.x.mul(u.tiltCS.x).add(h.z.mul(u.tiltCS.y))
    const wy = h.z.mul(u.tiltCS.x).sub(h.x.mul(u.tiltCS.y))
    return vec3(wx, wy, h.y.negate())
  }

  // Linear-space procedural 3D starfield & deep-space nebula.
  const spaceBackdrop = (dir: N): N => {
    const band = exp(pow(dir.y.mul(0.85).add(dir.x.mul(0.25)), 2.0).mul(-7.0))
    const nVec = mx_fractal_noise_vec3(dir.mul(2.1).add(vec3(1.7, -0.8, 3.2)))
    const wisp = clamp(nVec.x.mul(0.55).add(0.35), 0.0, 1.0)
    const detail = clamp(
      mx_noise_float(dir.mul(5.2).add(nVec.yzx.mul(0.8)))
        .mul(0.5)
        .add(0.5),
      0.0,
      1.0,
    )
    const dust = smoothstep(0.38, 0.85, detail)
    const nebula = vec3(0.004, 0.006, 0.014)
      .add(vec3(0.014, 0.022, 0.055).mul(wisp.mul(band.mul(0.8).add(0.35))))
      .add(vec3(0.028, 0.014, 0.045).mul(dust.mul(band).mul(0.6)))
      .mul(u.nebulaIntensity)

    const starsHero = starLayer(dir, 82, 0.965, 95)
    const starsDense = starLayer(dir.add(vec3(0.37, 0.19, 0.53)), 195, 0.94, 130).mul(0.55)
    return vec3(0.0015, 0.0018, 0.003)
      .add(nebula)
      .add(starsHero.add(starsDense).mul(u.starBrightness))
  }

  const vNdc = varying(positionGeometry.xy)

  const fragment = Fn(() => {
    const worldDir = normalize(
      u.camForward
        .add(u.camRight.mul(vNdc.x.mul(u.aspect).mul(u.tanHalfFov)))
        .add(u.camUp.mul(vNdc.y.mul(u.tanHalfFov))),
    )

    const ro = toHole(u.camPos)
    const rd = normalize(toHole(worldDir))

    const b = dot(ro, rd)
    const c = dot(ro, ro).sub(1.0)
    const disc = b.mul(b).sub(c)

    const colorAcc = vec3(0.0).toVar()
    const alphaAcc = float(0.0).toVar()
    const rayDir = vec3(rd).toVar()

    If(disc.greaterThan(0.0), () => {
      const tStart = max(0.0, b.negate().sub(sqrt(disc)))
      const startCoords = ro.add(rd.mul(tStart))
      const jitter = rayDir.mul(hash12(screenCoordinate.xy).mul(u.jitter))
      const rayPos = startCoords.sub(jitter).toVar()

      const bw = max(u.diskThickness, 1e-4)
      const rampA = vec4(u.rampCol1, u.rampPos1)
      const rampB = vec4(u.rampCol2, u.rampPos2)
      const rampC = vec4(u.rampCol3, u.rampPos3)

      Loop(iterations, () => {
        const rLen = max(length(rayPos), 1e-4)
        const rNorm = rayPos.div(rLen)
        const steerMag = u.stepSize.mul(u.gravity).div(rLen.mul(rLen))
        const steerFade = clamp(float(1.0).sub(rLen).mul(2.0), 0.0, 1.0)
        const steeredDir = normalize(rayDir.sub(rNorm.mul(steerMag.mul(steerFade))))

        const advance = rayDir.mul(u.stepSize)
        rayPos.addAssign(advance)

        const xyLen = length(rayPos.xy)
        const rotPhase = xyLen.mul(u.twist).sub(u.diskTime)
        const cs = cos(rotPhase)
        const sn = sin(rotPhase)
        const diskUv = vec2(
          rayPos.x.mul(cs).sub(rayPos.y.mul(sn)),
          rayPos.x.mul(sn).add(rayPos.y.mul(cs)),
        ).mul(u.diskScale)

        const bandEnds = vec3(bw.negate(), 0.0, bw)
        const dz = bandEnds.sub(vec3(rayPos.z))
        const zBand = max(bw.sub(dz.mul(dz).div(bw)).div(bw), 0.0)

        const noiseAmpLen = length(texture(noiseTex, diskUv).level(float(0)).rgb.mul(zBand))
        const noiseNormalLen = length(
          texture(noiseTex, diskUv.mul(1.002)).level(float(0)).rgb.mul(zBand),
        )

        const rampInput = xyLen
          .add(noiseAmpLen.sub(0.78).mul(1.5))
          .add(noiseAmpLen.sub(noiseNormalLen).mul(u.ridgeContrast))

        const baseCol = colorRamp3BSpline(rampInput, rampA, rampB, rampC)
        const emissiveCol = baseCol.mul(u.emission).add(u.ambientGlow)

        const rLenNow = length(rayPos)
        const insideCore = rLenNow.lessThan(u.horizonRadius)
        const shadedCol = select(insideCore, vec3(0.0), emissiveCol)

        const aNoise = noiseAmpLen.sub(0.75).mul(-0.6)
        const aPre = abs(rayPos.z).add(aNoise)
        const aRadial = smoothRange(xyLen, float(1.0), float(0.0), float(0.0), float(1.0))
        const aBand = clamp(
          smoothRange(aPre, bw, float(0.0), float(0.0), aRadial).mul(u.diskDensity),
          0.0,
          1.0,
        )
        const alphaLocal = select(insideCore, float(1.0), aBand)

        const weight = float(1.0).sub(alphaAcc).mul(alphaLocal)
        colorAcc.assign(mix(colorAcc, shadedCol, weight))
        alphaAcc.assign(mix(alphaAcc, 1.0, alphaLocal))

        rayPos.addAssign(advance)
        rayDir.assign(steeredDir)

        If(alphaAcc.greaterThan(0.995), () => {
          Break()
        })
      })
    })

    const envDir = select(disc.greaterThan(0.0), normalize(fromHole(rayDir)), worldDir)
    const env = linearToSrgb(spaceBackdrop(envDir))
    const finalRGB = mix(colorAcc, env, float(1.0).sub(alphaAcc))
    return vec4(min(srgbToLinear(finalRGB), vec3(64.0)), 1.0)
  })

  const material = new THREE.MeshBasicNodeMaterial()
  material.vertexNode = vec4(positionGeometry.xy, 0, 1)
  material.fragmentNode = fragment()
  material.depthTest = false
  material.depthWrite = false
  material.toneMapped = false
  return { material, u }
}

class Singularity implements SceneInstance {
  private readonly renderer: THREE.WebGPURenderer
  private readonly canvas: HTMLCanvasElement
  private readonly scene = new THREE.Scene()
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  private readonly geometry: THREE.BufferGeometry
  private readonly material: THREE.MeshBasicNodeMaterial
  private readonly noiseTex: THREE.DataTexture
  private readonly u: ReturnType<typeof buildMaterial>['u']

  private readonly post: THREE.PostProcessing
  private readonly scenePass: N
  private readonly bloomNode: N
  private readonly exposureU = uniform(1.2)

  private width: number
  private height: number
  private diskTime = 0
  private kickVel = 0
  private yaw = DEFAULT_YAW
  private dragPitch = 0
  private resetting = false

  private readonly drag = {
    active: false,
    id: -1,
    lastX: 0,
    lastY: 0,
    accX: 0,
    accY: 0,
    velX: 0,
    velY: 0,
  }

  private readonly target = new THREE.Vector3(0, 0, 0)
  private readonly worldUp = new THREE.Vector3(0, 1, 0)
  private readonly camForward = new THREE.Vector3()
  private readonly camRight = new THREE.Vector3()
  private readonly camUp = new THREE.Vector3()

  constructor(ctx: SceneContext) {
    this.renderer = ctx.renderer
    this.canvas = ctx.canvas
    this.width = Math.max(1, ctx.width)
    this.height = Math.max(1, ctx.height)

    const iterations = THREE.MathUtils.clamp(Math.round(num(ctx.params.iterations, 128)), 32, 192)
    this.noiseTex = createDeepNoiseTexture(512)
    const built = buildMaterial(iterations, this.noiseTex)
    this.material = built.material
    this.u = built.u

    this.geometry = new THREE.BufferGeometry()
    this.geometry.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3),
    )
    const mesh = new THREE.Mesh(this.geometry, this.material)
    mesh.frustumCulled = false
    this.scene.add(mesh)

    this.post = new THREE.PostProcessing(this.renderer)
    this.post.outputColorTransform = false
    this.scenePass = pass(this.scene, this.camera)
    const hdr: N = this.scenePass.getTextureNode('output').rgb
    this.bloomNode = bloom(vec4(hdr, 1), 0.22, 0.15, 0)
    this.post.outputNode = vec4(
      sRGBTransferOETF(
        clamp(acesFilmicToneMapping(hdr.add(this.bloomNode.rgb), this.exposureU), 0, 1),
      ),
      1,
    )
  }

  async init(p: Readonly<ParamValues>) {
    this.sync(p, 1 / 60)
    this.post.render()
    await Promise.resolve()
  }

  resize(width: number, height: number) {
    this.width = Math.max(1, width)
    this.height = Math.max(1, height)
  }

  action(key: string) {
    if (key === 'resetView') {
      this.drag.velX = 0
      this.drag.velY = 0
      this.resetting = true
    }
  }

  pointer(ev: ScenePointerEvent) {
    const drag = this.drag
    if (ev.type === 'down') {
      if (drag.active) return
      drag.active = true
      drag.id = ev.id
      drag.lastX = ev.x
      drag.lastY = ev.y
      drag.accX = 0
      drag.accY = 0
      this.resetting = false
    } else if (ev.id === drag.id && drag.active) {
      if (ev.type === 'move') {
        drag.accX += ev.x - drag.lastX
        drag.accY += ev.y - drag.lastY
        drag.lastX = ev.x
        drag.lastY = ev.y
      } else {
        drag.active = false
        drag.id = -1
      }
    }
  }

  private updateCamera(dt: number, p: Readonly<ParamValues>) {
    const drag = this.drag
    const h = Math.max(this.canvas.clientHeight, 1)
    if (drag.active) {
      const k = (Math.PI * 1.4 * num(p.dragSensitivity, 1)) / h
      const tx = THREE.MathUtils.clamp((drag.accX * k) / dt, -10, 10)
      const ty = THREE.MathUtils.clamp((drag.accY * k) / dt, -10, 10)
      drag.accX = 0
      drag.accY = 0
      const follow = 1 - Math.exp(-dt / 0.05)
      drag.velX += (tx - drag.velX) * follow
      drag.velY += (ty - drag.velY) * follow
    } else {
      const decay = Math.exp(-dt / Math.max(num(p.inertia, 0.9), 0.05))
      drag.velX *= decay
      drag.velY *= decay
    }

    this.yaw -= drag.velX * dt
    this.dragPitch = THREE.MathUtils.clamp(this.dragPitch + drag.velY * dt, -1.4, 1.4)

    if (this.resetting) {
      const f = 1 - Math.exp(-dt * 5)
      this.dragPitch += (0 - this.dragPitch) * f
      const yawDiff = Math.atan2(Math.sin(DEFAULT_YAW - this.yaw), Math.cos(DEFAULT_YAW - this.yaw))
      this.yaw += yawDiff * f
      if (Math.abs(this.dragPitch) < 1e-3 && Math.abs(yawDiff) < 1e-3) {
        this.dragPitch = 0
        this.yaw = DEFAULT_YAW
        this.resetting = false
      }
    }

    if (p.paused !== true) {
      this.yaw += dt * num(p.orbitSpeed, 0.05)
    }

    const totalPitch = THREE.MathUtils.clamp(
      num(p.elevation, 9) * DEG + this.dragPitch,
      -82 * DEG,
      82 * DEG,
    )
    const dist = Math.max(num(p.camDistance, 3.2), 1.1)
    const cosP = Math.cos(totalPitch)
    const pos = this.u.camPos.value as THREE.Vector3
    pos.set(
      dist * cosP * Math.sin(this.yaw),
      dist * Math.sin(totalPitch),
      dist * cosP * Math.cos(this.yaw),
    )

    this.camForward.subVectors(this.target, pos).normalize()
    this.camRight.crossVectors(this.camForward, this.worldUp).normalize()
    this.camUp.crossVectors(this.camRight, this.camForward).normalize()
    ;(this.u.camForward.value as THREE.Vector3).copy(this.camForward)
    ;(this.u.camRight.value as THREE.Vector3).copy(this.camRight)
    ;(this.u.camUp.value as THREE.Vector3).copy(this.camUp)
    this.u.aspect.value = this.width / this.height
    this.u.tanHalfFov.value = Math.tan(num(p.fov, 50) * 0.5 * DEG)
  }

  private sync(p: Readonly<ParamValues>, dt: number) {
    const u = this.u
    const paused = p.paused === true
    if (!paused) {
      this.kickVel += num(p.swirlKick, 0) * 1.4 * dt
      this.kickVel *= Math.exp(-dt / 0.35)
      this.diskTime += dt * (num(p.swirlSpeed, 0.1) + this.kickVel)
    }
    u.diskTime.value = this.diskTime

    const tilt = num(p.diskTilt, 0) * DEG
    ;(u.tiltCS.value as THREE.Vector2).set(Math.cos(tilt), Math.sin(tilt))

    u.stepSize.value = num(p.stepSize, 0.0071)
    u.jitter.value = num(p.jitter, 0.01)
    u.gravity.value = num(p.gravity, 0.3)
    u.horizonRadius.value = num(p.horizonRadius, 0.13)
    u.diskThickness.value = num(p.diskThickness, 0.03)
    u.diskDensity.value = num(p.diskDensity, 1.0)
    u.diskScale.value = num(p.diskScale, 2.0)
    u.twist.value = num(p.twist, 4.27)
    u.ridgeContrast.value = num(p.ridgeContrast, 19.75)

    const hue = num(p.hueShift, 0)
    const setCol = (target: THREE.Vector3, val: unknown, fallback: string) => {
      const [r, g, b] = rotateHue(hexToRgb(String(val ?? fallback)), hue)
      target.set(r, g, b)
    }
    setCol(u.rampCol1.value as THREE.Vector3, p.innerColor, '#f2b570')
    setCol(u.rampCol2.value as THREE.Vector3, p.midColor, '#240d08')
    setCol(u.rampCol3.value as THREE.Vector3, p.outerColor, '#000000')
    setCol(u.ambientGlow.value as THREE.Vector3, p.ambientGlow, '#242117')

    const stop1 = num(p.rampStop1, 0.05)
    const stop2 = Math.max(stop1 + 0.02, num(p.rampStop2, 0.425))
    u.rampPos1.value = stop1
    u.rampPos2.value = stop2
    u.rampPos3.value = 1.0
    u.emission.value = num(p.emission, 2.0)

    u.starBrightness.value = num(p.starBrightness, 1.6)
    u.nebulaIntensity.value = num(p.nebulaIntensity, 1.0)

    this.bloomNode.strength.value = num(p.bloomStrength, 0.22)
    this.bloomNode.radius.value = num(p.bloomRadius, 0.15)
    this.bloomNode.threshold.value = num(p.bloomThreshold, 0)
    this.exposureU.value = num(p.exposure, 1.2)

    this.updateCamera(dt, p)
  }

  update(frame: SceneFrame) {
    this.sync(frame.params, frame.dt)
    this.post.render()
  }

  dispose() {
    this.scenePass.dispose()
    this.bloomNode.dispose()
    this.post.dispose()
    this.geometry.dispose()
    this.material.dispose()
    this.noiseTex.dispose()
  }
}

export async function createScene(ctx: SceneContext): Promise<SceneInstance> {
  const scene = new Singularity(ctx)
  try {
    await scene.init(ctx.params)
  } catch (error) {
    scene.dispose()
    throw error
  }
  return scene
}
