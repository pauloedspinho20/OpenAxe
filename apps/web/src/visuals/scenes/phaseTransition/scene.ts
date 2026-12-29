/**
 * Phase Transition — Three.js TSL / WebGPU port of Robert Leitl's
 * phase-transition (MIT).
 *
 *   1) One-shot GPU bake of a 1024x512 equirectangular Voronoi + fBM ice map
 *      (R = fine cracks, G = frost, B = deep facets, A = displacement height).
 *   2) High-res icosphere with vertex displacement + liquid wobble, 15-layer
 *      equirectangular parallax depth, finite-difference crack normals,
 *      Blinn-Phong specular, Fresnel rim and analytical studio environment.
 *   3) up to 2400 instanced crystalline triangular ice shards that shatter outward
 *      on freeze-cracking transitions, audio attacks, or manual trigger.
 *   4) Screen-blended Bloom + exposure post-processing.
 */
import * as THREE from 'three/webgpu'
import {
  Fn,
  If,
  Loop,
  abs,
  asin,
  atan,
  clamp,
  cos,
  cross,
  dot,
  exp,
  float,
  floor,
  fract,
  length,
  max,
  min,
  mix,
  modelWorldMatrix,
  mx_fractal_noise_float,
  normalize,
  pass,
  positionGeometry,
  pow,
  reflect,
  sin,
  smoothstep,
  sqrt,
  texture,
  uniform,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import { bloom } from 'three/addons/tsl/display/BloomNode.js'

import { newAttack } from '../../audio/attack'
import type {
  ParamValues,
  SceneContext,
  SceneFrame,
  SceneInstance,
  ScenePointerEvent,
} from '../../types'

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any

/** Shard burst level below which nothing shatters. */
const SHARD_THRESHOLD = 0.25
const PI = Math.PI
const TWO_PI = Math.PI * 2
/** Room for the most shards the Shards setting allows. */
const MAX_SHARDS = 2400

const num = (v: unknown, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback

const easeInOutCubic = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2)
const easeInOutExpo = (x: number) =>
  x <= 0
    ? 0
    : x >= 1
      ? 1
      : x < 0.5
        ? Math.pow(2, 20 * x - 10) / 2
        : (2 - Math.pow(2, -20 * x + 10)) / 2
const easeOutExpo = (x: number) => (x >= 1 ? 1 : 1 - Math.pow(2, -10 * x))

function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return [0.4, 0.8, 1.0]
  const v = parseInt(m[1]!, 16)
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255]
}

function rotateHue([r, g, b]: [number, number, number], turns: number): [number, number, number] {
  if (turns === 0) return [r, g, b]
  const c = new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace)
  const hsl = { h: 0, s: 0, l: 0 }
  c.getHSL(hsl, THREE.SRGBColorSpace)
  c.setHSL((((hsl.h + turns) % 1) + 1) % 1, hsl.s, hsl.l, THREE.SRGBColorSpace)
  c.getRGB(c, THREE.SRGBColorSpace)
  return [c.r, c.g, c.b]
}

// 3D hash matching texture.frag.glsl's random3
function hash33(p: N): N {
  const q = fract(p.mul(vec3(0.1031, 0.103, 0.0973))).toVar()
  q.addAssign(dot(q, q.yxz.add(19.19)))
  return fract(q.xxy.add(q.yzz).mul(q.zyx))
}

// 3D Voronoi returning vec4(edgeDist, cellDist, cellId, 0) in equirectangular space.
function voronoi3D(x: N) {
  const n = floor(x)
  const f = fract(x)
  const md = float(8.0).toVar()
  const md2 = float(8.0).toVar()
  const mr = vec3(0).toVar()
  const cellId = float(0).toVar()

  // Single 3x3x3 pass tracking F1 and F2 (edge distance approx = (sqrt(F2)-sqrt(F1)))
  Loop({ start: -1, end: 2, name: 'vj' }, ({ vj }: N) => {
    Loop({ start: -1, end: 2, name: 'vi' }, ({ vi }: N) => {
      Loop({ start: -1, end: 2, name: 'vk' }, ({ vk }: N) => {
        const g = vec3(float(vi), float(vj), float(vk))
        const o = hash33(n.add(g))
        const r = g.add(o).sub(f)
        const d = dot(r, r)
        If(d.lessThan(md), () => {
          md2.assign(md)
          md.assign(d)
          mr.assign(r)
          cellId.assign(smoothstep(0, 1, length(o).mul(0.55)))
        }).ElseIf(d.lessThan(md2), () => {
          md2.assign(d)
        })
      })
    })
  })

  const f1 = sqrt(max(md, float(1e-6)))
  const f2 = sqrt(max(md2, float(1e-6)))
  const edge = clamp(f2.sub(f1), 0, 1)
  return { edge, dist: f1, id: cellId }
}

function dir2equirect(dir: N): N {
  const d = normalize(dir)
  return vec2(atan(d.z, d.x), asin(clamp(d.y, -1, 1)))
    .mul(vec2(0.15915494, 0.31830988))
    .add(0.5)
}

function cart2equirect(st: N): N {
  const phi = float(PI).sub(st.y.mul(PI))
  const theta = st.x.mul(TWO_PI)
  const sinPhi = sqrt(max(float(1).sub(cos(phi).mul(cos(phi))), float(0)))
  return vec3(cos(theta).mul(sinPhi), cos(phi), sin(theta).mul(sinPhi))
}

/** Builds the one-shot equirectangular Voronoi ice texture bake material. */
function buildBakeMaterial(density: number): THREE.NodeMaterial {
  const frag = Fn(() => {
    const st = uv()
    const dir = normalize(cart2equirect(st))

    const n0 = mx_fractal_noise_float(dir.mul(1.8), 5, 2.0, 0.65)
    const n1 = mx_fractal_noise_float(dir.mul(2.3).add(vec3(3.1, -1.7, 2.4)), 5, 2.0, 0.58)

    const v0 = voronoi3D(dir.mul(2.3 * density).mul(float(1).sub(n0.mul(0.14))))
    const v1 = voronoi3D(dir.mul(2.1 * density).mul(float(1).sub(n1.mul(0.22))))
    const v2 = voronoi3D(dir.mul(1.55 * density).mul(float(1).sub(n1.mul(0.28))))
    const v3 = voronoi3D(dir.mul(3.4 * density).mul(float(1).sub(n1.mul(0.32))))

    const disp = clamp(v1.dist.mul(0.35).add(v1.id.mul(0.65)), 0, 1)

    const dirt1 = mx_fractal_noise_float(dir.mul(42.0), 4, 2.0, 0.65).mul(0.5).add(0.5)
    const dirt2 = mx_fractal_noise_float(dir.mul(9.5), 4, 2.0, 0.65).mul(0.4).add(0.6)
    const dirt3 = mx_fractal_noise_float(dir.mul(3.2), 4, 2.0, 0.65).mul(0.4).add(0.6)

    // Fine fracture network (ice1 -> R)
    const c0 = float(1)
      .sub(smoothstep(0.0, 0.022, v0.edge))
      .mul(1.15)
      .mul(dirt3)
    const c1 = float(1)
      .sub(smoothstep(0.0, 0.065, v1.edge))
      .mul(0.85)
      .mul(dirt3)
    const c2 = float(1)
      .sub(smoothstep(0.0, 0.018, v0.edge))
      .mul(0.5)
      .mul(dirt2)
    const c3 = float(1)
      .sub(smoothstep(0.0, 0.14, v0.edge))
      .mul(0.16)
    const ice1 = clamp(c0.add(c1).add(c2).add(c3).sub(dirt1.mul(0.05)), 0, 1)

    // Surface frost & crystalline grain (ice2 -> G)
    const f0 = smoothstep(0.25, 0.95, v1.dist).mul(0.4)
    const f1 = smoothstep(0.1, 0.95, v1.dist).mul(0.3).mul(dirt3)
    const f2 = smoothstep(0.45, 0.95, v3.dist).mul(0.22)
    const f3 = float(1)
      .sub(smoothstep(0.0, 0.15, v2.edge))
      .mul(0.14)
    const f4 = float(1)
      .sub(smoothstep(0.0, 0.75, v2.edge))
      .mul(0.42)
      .mul(dirt1)
    const ice2 = clamp(f0.add(f1).add(f2).add(f3).add(f4), 0, 1)

    // Deep crystalline facets (ice3 -> B)
    const ice3 = clamp(pow(clamp(v3.dist, 0, 1), float(3.2)).sub(dirt1.mul(0.08)), 0, 1)

    return vec4(ice1, ice2, ice3, disp)
  })

  const mat = new THREE.NodeMaterial()
  mat.fragmentNode = frag()
  mat.depthTest = false
  mat.depthWrite = false
  return mat
}

/** Analytical icy studio environment reflection (replaces cubemap images). */
function sampleStudioEnv(dir: N): N {
  const d = normalize(dir)
  // Soft cool sky-to-deep-navy studio gradient
  const skyGrad = mix(vec3(0.03, 0.06, 0.11), vec3(0.24, 0.42, 0.62), smoothstep(-0.25, 0.85, d.y))
  // Crisp studio softbox key & rim highlights
  const key = pow(max(dot(d, normalize(vec3(0.55, 0.72, 0.42))), float(0)), float(18)).mul(
    vec3(1.1, 1.25, 1.45),
  )
  const rim = pow(max(dot(d, normalize(vec3(-0.75, 0.35, -0.55))), float(0)), float(12)).mul(
    vec3(0.55, 0.88, 1.2),
  )
  const band = exp(pow(d.y.sub(0.12), float(2)).mul(-28)).mul(vec3(0.18, 0.34, 0.48))
  return skyGrad.add(key).add(rim).add(band)
}

function buildSphereMaterial(iceTex: THREE.Texture) {
  const u = {
    time: uniform(0),
    wobbleStrength: uniform(0.08),
    scale: uniform(1.0),
    displacement: uniform(1.0),
    parallaxDepth: uniform(0.2),
    progress2: uniform(0.95),
    progress3: uniform(0.85),
    cameraPos: uniform(new THREE.Vector3(0, 0, 3)),
    invRotX: uniform(new THREE.Vector3(1, 0, 0)),
    invRotY: uniform(new THREE.Vector3(0, 1, 0)),
    invRotZ: uniform(new THREE.Vector3(0, 0, 1)),
    iceColor: uniform(new THREE.Vector3(0.4, 0.8, 1.0)),
    waterColor: uniform(new THREE.Vector3(0.1, 0.7, 0.8)),
    envIntensity: uniform(1.1),
    contrast: uniform(1.85),
  }

  // Raw unit-sphere direction before displacement (known-issues.md: use positionGeometry!).
  const rawPos = positionGeometry
  const rawDir = normalize(rawPos)
  const vertEq = dir2equirect(rawDir)
  const vertIce = texture(iceTex, vertEq, 0)
  const h = vertIce.a.sub(0.2).mul(0.11).mul(u.displacement)
  const dispScale = u.scale.add(h.mul(u.progress3))

  const wobble = cos(u.time.mul(1.5).add(rawPos.y.mul(4.0)))
    .mul(0.04)
    .add(sin(u.time.mul(2.5).add(rawPos.x.mul(4.0))).mul(0.04))
    .add(1.0)
  const dX = cos(rawPos.x.mul(4.0).add(u.time.mul(2.5))).mul(0.08)
  const dY = sin(rawPos.y.mul(4.0).add(u.time.mul(1.5))).mul(-0.08)
  const wN = normalize(vec3(dX, dY, 0).add(rawDir))

  const finalScale = mix(dispScale, wobble, clamp(u.wobbleStrength, 0, 1))
  const displacedLocal = rawPos.mul(finalScale)
  const blendedLocalN = normalize(mix(rawDir, wN, clamp(u.wobbleStrength, 0, 1)))

  const vRawDir = varying(rawDir)
  const vWorldPos = varying(modelWorldMatrix.mul(vec4(displacedLocal, 1.0)).xyz)
  const vWorldN = varying(normalize(modelWorldMatrix.mul(vec4(blendedLocalN, 0.0)).xyz))

  const powFast = (a: N, b: N): N => a.div(float(1).sub(b).mul(a).add(b))
  const blendScreen = (base: N, blend: N): N =>
    float(1).sub(float(1).sub(base).mul(float(1).sub(blend)))
  const waterRamp = (x: N): N =>
    pow(max(u.waterColor, vec3(0.01)), vec3(clamp(float(1).sub(x), 0, 1).mul(4.0)))

  const worldToLocalDir = (wDir: N): N =>
    vec3(dot(u.invRotX, wDir), dot(u.invRotY, wDir), dot(u.invRotZ, wDir))

  const parallaxOffset = (ratio: N, V: N): N => {
    const pOff = V.mul(ratio)
    const pDir = worldToLocalDir(normalize(vWorldPos.add(pOff)))
    return fract(dir2equirect(pDir))
  }

  const fragment = Fn(() => {
    const P = normalize(vRawDir)
    const V = normalize(u.cameraPos.sub(vWorldPos))
    const equirect = dir2equirect(P)

    const iceLayer1 = texture(iceTex, equirect, 0)
    const iceLayer2 = texture(iceTex, parallaxOffset(u.parallaxDepth.negate(), V), 0)

    const parallax = float(0).toVar()
    Loop(15, ({ i }) => {
      const ratio = float(i).div(15.0)
      const val = texture(iceTex, parallaxOffset(ratio.mul(u.parallaxDepth.negate()), V), 0).r.mul(
        float(1).sub(smoothstep(0.5, 1.0, ratio)),
      )
      parallax.assign(blendScreen(parallax, val.div(10.0)))
    })

    const iceValue = parallax.mul(2.0).add(iceLayer1.r).add(iceLayer2.b.mul(0.5))
    const gradColor1 = vec3(1.0)
    const gradColor2 = u.iceColor
    const gradColor3 = vec3(0.0, 0.05, 0.1)

    const iceCol0 = mix(gradColor2, gradColor1, clamp(iceValue, 0, 1))
    const iceCol1 = mix(gradColor3, iceCol0, clamp(iceValue.mul(0.3).add(0.1), 0, 1))
    const iceCol2 = mix(iceCol1, waterRamp(iceValue), min(iceValue, float(0.3)))
    const iceCol3 = iceCol2.add(vec3(smoothstep(0.1, 1.0, iceLayer1.r).mul(0.85)))

    const Nbase = normalize(vWorldN)
    const liquidCol = waterRamp(length(vec3(0, 0, 1).sub(Nbase)).mul(0.08)).mul(0.42)
    const iceCol4 = mix(liquidCol, iceCol3, u.progress3)
    const finalIceColor = iceCol4.add(
      vec3(smoothstep(0.1, 1.0, iceLayer1.g).mul(0.28)).mul(u.progress2),
    )

    // Perturb world normal using equirectangular crack/height finite differences.
    const eps = float(0.0022)
    const hR = texture(iceTex, fract(equirect.add(vec2(eps, 0))), 0)
    const hL = texture(iceTex, fract(equirect.sub(vec2(eps, 0))), 0)
    const hU = texture(iceTex, clamp(equirect.add(vec2(0, eps)), vec2(0, 0.002), vec2(1, 0.998)), 0)
    const hD = texture(iceTex, clamp(equirect.sub(vec2(0, eps)), vec2(0, 0.002), vec2(1, 0.998)), 0)
    const dU = hR.r
      .mul(1.2)
      .add(hR.a.mul(0.6))
      .sub(hL.r.mul(1.2).add(hL.a.mul(0.6)))
    const dV = hU.r
      .mul(1.2)
      .add(hU.a.mul(0.6))
      .sub(hD.r.mul(1.2).add(hD.a.mul(0.6)))

    const upRef = abs(Nbase.y).lessThan(0.95)
    const refVec = upRef.select(vec3(0, 1, 0), vec3(1, 0, 0))
    const T = normalize(cross(refVec, Nbase))
    const B = normalize(cross(Nbase, T))
    const N = normalize(
      Nbase.add(T.mul(dU.mul(-2.4).mul(u.progress3))).add(B.mul(dV.mul(-2.4).mul(u.progress3))),
    )

    // Lighting: Blinn-Phong specular + diffuse + Fresnel + studio reflection
    const L = normalize(vec3(1.0, 2.0, 2.0))
    const H = normalize(L.add(V))
    const shininess = mix(float(400.0), float(260.0), u.progress2)
    const specVal = powFast(max(float(0), dot(N, H)), shininess)
    const specular = vec3(1.0, 0.92, 0.85)
      .mul(specVal)
      .mul(float(0.75).sub(u.progress2.mul(0.18)))
    const diffuse = max(float(0), dot(N, L)).mul(0.12)
    const fres = clamp(float(1).sub(max(dot(N, V), float(0))), 0, 1)
    const fres3 = fres.mul(fres).mul(fres)
    const fresnel = vec3(0.75, 0.92, 1.0).mul(fres3.mul(0.24))

    const R = reflect(V.negate(), N)
    const env = sampleStudioEnv(R)
      .mul(fres3)
      .mul(float(1).sub(u.progress2).mul(0.75).add(0.25))
      .mul(u.envIntensity)

    const raw = finalIceColor.add(specular).add(diffuse).add(fresnel).add(env)
    const contrasted = max(raw.sub(0.5).mul(u.contrast).add(0.58), vec3(0))
    return vec4(contrasted, 1.0)
  })

  const material = new THREE.NodeMaterial()
  material.positionNode = displacedLocal
  material.fragmentNode = fragment()
  return { material, u }
}

interface ShardData {
  pos: THREE.Vector3
  scale: THREE.Vector3
  rotX: number
  rotY: number
  spinX: number
  spinY: number
}

class PhaseTransitionScene implements SceneInstance {
  private readonly renderer: THREE.WebGPURenderer
  private readonly canvas: HTMLCanvasElement
  private readonly scene = new THREE.Scene()
  private readonly camera: THREE.PerspectiveCamera
  private readonly iceTarget: THREE.RenderTarget
  private readonly sphereGeo: THREE.BufferGeometry
  private readonly sphereMat: THREE.NodeMaterial
  private readonly sphereMesh: THREE.Mesh
  private readonly u: ReturnType<typeof buildSphereMaterial>['u']

  private readonly shardGeo: THREE.BufferGeometry
  private readonly shardMat: THREE.MeshBasicMaterial
  private readonly shardMesh: THREE.InstancedMesh
  private readonly shards: ShardData[] = []

  private readonly post: THREE.PostProcessing
  private readonly scenePass: N
  private readonly bloomNode: N
  private readonly exposureU = uniform(1.0)

  private readonly tmpMat = new THREE.Matrix4()
  private readonly tmpPos = new THREE.Vector3()
  private readonly tmpEuler = new THREE.Euler()
  private readonly tmpQuat = new THREE.Quaternion()
  private readonly tmpScale = new THREE.Vector3()
  private readonly invQuat = new THREE.Quaternion()
  private readonly rotMat = new THREE.Matrix4()

  private width: number
  private height: number
  private simTime = 0
  private cyclePhase = 0.92
  private prevPhase = 0.92
  private prevBurst = 0
  private shardLife = 0 // 1 -> 0 countdown after shatter
  private scaleSpring = 1.0
  private scaleVel = 0

  private yaw = 0.4
  private pitch = 0.15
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

  constructor(ctx: SceneContext) {
    this.renderer = ctx.renderer
    this.canvas = ctx.canvas
    this.width = Math.max(ctx.width, 1)
    this.height = Math.max(ctx.height, 1)

    this.scene.background = new THREE.Color(0x000000)
    this.camera = new THREE.PerspectiveCamera(46, this.width / this.height, 0.1, 20)
    this.camera.position.set(0, 0, 3)

    // Equirectangular procedural ice texture target (baked once during init())
    this.iceTarget = new THREE.RenderTarget(1024, 512, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.RepeatWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
      depthBuffer: false,
      stencilBuffer: false,
    })

    // High-res icosphere
    this.sphereGeo = new THREE.IcosahedronGeometry(1, 5)
    const { material, u } = buildSphereMaterial(this.iceTarget.texture)
    this.sphereMat = material
    this.u = u
    this.sphereMesh = new THREE.Mesh(this.sphereGeo, this.sphereMat)
    this.scene.add(this.sphereMesh)

    // Shattering triangular crystal shards
    this.shardGeo = new THREE.BufferGeometry()
    this.shardGeo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([0, 0, 0, 0.1, -0.1, 0, 0, 0.055, 0], 3),
    )
    this.shardGeo.computeVertexNormals()
    this.shardMat = new THREE.MeshBasicMaterial({
      color: 0xd8f3ff,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
    this.shardMesh = new THREE.InstancedMesh(this.shardGeo, this.shardMat, MAX_SHARDS)
    this.shardMesh.frustumCulled = false
    this.scene.add(this.shardMesh)

    let seed = 4201
    const rand = () => {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
      return seed / 4294967296
    }
    for (let i = 0; i < MAX_SHARDS; i++) {
      const r = 1.0 + rand() * 0.22
      const polar = Math.acos(2 * rand() - 1)
      const alpha = rand() * TWO_PI
      this.shards.push({
        pos: new THREE.Vector3(
          r * Math.sin(polar) * Math.cos(alpha),
          r * Math.sin(polar) * Math.sin(alpha),
          r * Math.cos(polar),
        ),
        scale: new THREE.Vector3(0.1 + rand() * 0.22, 0.1 + rand() * 0.22, 0.1 + rand() * 0.22),
        rotX: rand() * TWO_PI,
        rotY: rand() * TWO_PI,
        spinX: 0.6 + rand() * 1.4,
        spinY: 0.4 + rand() * 1.1,
      })
    }

    // Screen-blended bloom post-processing (matches composite.frag.glsl)
    this.post = new THREE.PostProcessing(this.renderer)
    this.post.outputColorTransform = false
    this.scenePass = pass(this.scene, this.camera)
    const colorNode = this.scenePass.getTextureNode('output')
    this.bloomNode = bloom(colorNode, 0.35, 0.45, 0.52)
    const base = clamp(colorNode.rgb.mul(this.exposureU), 0, 1)
    const bl = clamp(this.bloomNode.rgb, 0, 1)
    const screened = vec3(1).sub(vec3(1).sub(base).mul(vec3(1).sub(bl)))
    this.post.outputNode = vec4(mix(base, screened, 0.65), 1.0)
  }

  async init(params: Readonly<ParamValues>) {
    // One-shot bake of the equirectangular Voronoi ice map
    const bakeScene = new THREE.Scene()
    const bakeCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
    const quadGeo = new THREE.PlaneGeometry(2, 2)
    const bakeMat = buildBakeMaterial(num(params.crackDensity, 1))
    bakeScene.add(new THREE.Mesh(quadGeo, bakeMat))

    const prevTarget = this.renderer.getRenderTarget()
    try {
      await this.renderer.compileAsync(bakeScene, bakeCam)
      this.renderer.setRenderTarget(this.iceTarget)
      this.renderer.render(bakeScene, bakeCam)
    } finally {
      this.renderer.setRenderTarget(prevTarget)
      quadGeo.dispose()
      bakeMat.dispose()
    }

    this.sync(params, 0)
    await this.renderer.compileAsync(this.scene, this.camera)
  }

  resize(width: number, height: number) {
    this.width = Math.max(width, 1)
    this.height = Math.max(height, 1)
    this.camera.aspect = this.width / this.height
    this.camera.updateProjectionMatrix()
  }

  action(key: string) {
    if (key === 'resetView') {
      this.resetting = true
      this.drag.velX = 0
      this.drag.velY = 0
    } else if (key === 'shatter') {
      this.shardLife = 1.0
      this.scaleVel += 0.045
    }
  }

  pointer(ev: ScenePointerEvent) {
    const drag = this.drag
    if (ev.type === 'down') {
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

  private sync(p: Readonly<ParamValues>, dt: number) {
    const paused = p.paused === true
    if (!paused && dt > 0) {
      this.simTime += dt
    }

    // Arcball-like pointer drag inertia
    const drag = this.drag
    const h = Math.max(this.canvas.clientHeight, 1)
    if (drag.active && dt > 0) {
      const k = (Math.PI * 1.4) / h
      const tx = THREE.MathUtils.clamp((drag.accX * k) / dt, -10, 10)
      const ty = THREE.MathUtils.clamp((drag.accY * k) / dt, -10, 10)
      drag.accX = 0
      drag.accY = 0
      const follow = 1 - Math.exp(-dt / 0.05)
      drag.velX += (tx - drag.velX) * follow
      drag.velY += (ty - drag.velY) * follow
    } else if (dt > 0) {
      const decay = Math.exp(-dt / 0.9)
      drag.velX *= decay
      drag.velY *= decay
    }

    this.yaw += drag.velX * dt
    this.pitch = THREE.MathUtils.clamp(this.pitch + drag.velY * dt, -1.35, 1.35)
    if (!paused && dt > 0) {
      this.yaw += dt * num(p.rotSpeed, 0.18)
    }

    if (this.resetting && dt > 0) {
      const f = 1 - Math.exp(-dt * 5)
      this.pitch += (0.15 - this.pitch) * f
      const yawDiff = Math.atan2(Math.sin(0.4 - this.yaw), Math.cos(0.4 - this.yaw))
      this.yaw += yawDiff * f
      if (Math.abs(this.pitch - 0.15) < 1e-3 && Math.abs(yawDiff) < 1e-3) {
        this.pitch = 0.15
        this.yaw = 0.4
        this.resetting = false
      }
    }

    this.sphereMesh.rotation.set(this.pitch, this.yaw, 0, 'YXZ')
    this.sphereMesh.updateMatrixWorld()

    // Inverse world rotation rows for parallaxOffset
    this.invQuat.copy(this.sphereMesh.quaternion).invert()
    this.rotMat.makeRotationFromQuaternion(this.invQuat)
    const e = this.rotMat.elements
    ;(this.u.invRotX.value as THREE.Vector3).set(e[0]!, e[4]!, e[8]!)
    ;(this.u.invRotY.value as THREE.Vector3).set(e[1]!, e[5]!, e[9]!)
    ;(this.u.invRotZ.value as THREE.Vector3).set(e[2]!, e[6]!, e[10]!)

    // Phase progress (0 = water, 1 = cracked ice)
    let phaseVal = THREE.MathUtils.clamp(num(p.phase, 0.92), 0, 1)
    if (p.autoCycle === true) {
      if (!paused && dt > 0) this.cyclePhase += dt * num(p.cycleSpeed, 0.25)
      phaseVal = 0.5 + 0.5 * Math.sin(this.cyclePhase * PI)
    }

    // Crystal shards burst on crossing the freeze threshold, and on attacks: a
    // soft one starts the burst part-spent, so it throws fainter shards.
    const burst = num(p.shardBurst, 0)
    const hit = burst > SHARD_THRESHOLD ? Math.min(1, newAttack(burst, this.prevBurst) / 0.9) : 0
    const strength = this.prevPhase < 0.85 && phaseVal >= 0.85 ? 1 : hit
    if (strength > 0) {
      this.shardLife = Math.max(this.shardLife, 0.75 + 0.25 * strength)
      this.scaleVel += 0.032 * strength
    }
    this.prevPhase = phaseVal
    this.prevBurst = burst

    // Spring scale response (like Robert Leitl's wobble/freeze scale spring)
    if (dt > 0) {
      const targetScale = 0.96 + phaseVal * 0.08
      const frames = Math.min(dt * 60, 2)
      this.scaleVel -= ((this.scaleSpring - targetScale) / 14) * frames
      this.scaleVel *= Math.pow(0.84, frames)
      this.scaleSpring += this.scaleVel * frames
      this.shardLife = Math.max(0, this.shardLife - dt * 0.55)
    }

    // Update crystal shards
    if (this.shardLife > 0.002) {
      const easeT = easeOutExpo(1 - this.shardLife)
      const offsetScale = easeT * 0.65 * num(p.shardSpread, 1) - 0.04
      const scale = Math.max(0.001, (1 - easeT) * 0.78) * num(p.shardSize, 1)
      this.shardMat.opacity = Math.min(0.85, (1 - easeT) * 0.85)
      this.shardMesh.visible = num(p.shardCount, 900) >= 1
      const count = Math.min(MAX_SHARDS, Math.max(0, Math.round(num(p.shardCount, 900))))
      this.shardMesh.count = count
      for (let i = 0; i < count; i++) {
        const s = this.shards[i]!
        if (!paused && dt > 0) {
          s.rotX += dt * s.spinX
          s.rotY += dt * s.spinY
        }
        this.tmpPos.copy(s.pos).multiplyScalar(1 + offsetScale)
        this.tmpEuler.set(s.rotX, s.rotY, 0)
        this.tmpQuat.setFromEuler(this.tmpEuler)
        this.tmpScale.copy(s.scale).multiplyScalar(scale)
        this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale)
        this.shardMesh.setMatrixAt(i, this.tmpMat)
      }
      this.shardMesh.instanceMatrix.needsUpdate = true
    } else {
      this.shardMesh.visible = false
    }

    // Sphere shader uniforms
    const u = this.u
    u.time.value = this.simTime
    u.wobbleStrength.value = (1 - phaseVal) * num(p.wobble, 1.0)
    u.scale.value = this.scaleSpring
    u.displacement.value = num(p.displacement, 1.0)
    u.parallaxDepth.value = num(p.parallaxDepth, 0.2)
    u.progress2.value = easeInOutCubic(phaseVal)
    u.progress3.value = easeInOutExpo(Math.max(0, (phaseVal - 0.55) / 0.45))

    const hue = num(p.hueShift, 0)
    const [ir, ig, ib] = rotateHue(hexToRgb(String(p.iceColor ?? '#66ccff')), hue)
    const [wr, wg, wb] = rotateHue(hexToRgb(String(p.waterColor ?? '#1ab3cc')), hue)
    ;(u.iceColor.value as THREE.Vector3).set(ir, ig, ib)
    ;(u.waterColor.value as THREE.Vector3).set(wr, wg, wb)
    u.envIntensity.value = num(p.envIntensity, 1.1)
    u.contrast.value = num(p.contrast, 1.85)

    // Camera
    const dist = num(p.camDistance, 3.0)
    this.camera.position.set(0, 0, dist)
    this.camera.lookAt(0, 0, 0)
    const fov = num(p.fov, 46)
    if (this.camera.fov !== fov) {
      this.camera.fov = fov
      this.camera.updateProjectionMatrix()
    }
    ;(u.cameraPos.value as THREE.Vector3).copy(this.camera.position)

    this.bloomNode.strength.value = num(p.bloomStrength, 0.35)
    this.bloomNode.radius.value = num(p.bloomRadius, 0.45)
    this.exposureU.value = num(p.exposure, 1.0)
  }

  update(frame: SceneFrame) {
    this.sync(frame.params, frame.dt)
    this.post.render()
  }

  dispose() {
    this.scenePass.dispose()
    this.bloomNode.dispose()
    this.post.dispose()
    this.iceTarget.dispose()
    this.sphereGeo.dispose()
    this.sphereMat.dispose()
    this.shardGeo.dispose()
    this.shardMat.dispose()
  }
}

export async function createScene(ctx: SceneContext): Promise<SceneInstance> {
  const scene = new PhaseTransitionScene(ctx)
  try {
    await scene.init(ctx.params)
  } catch (error) {
    scene.dispose()
    throw error
  }
  return scene
}
