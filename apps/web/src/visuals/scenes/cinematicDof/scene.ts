/**
 * Cinematic DoF — Three.js TSL / WebGPU port of kajukabla/three-cinematic-dof
 * (MIT), featuring both the "Tidal" braided bokeh streams and "Afterglow"
 * bioluminescent filament field behind a custom TSL polygonal/anamorphic
 * thin-lens bokeh depth-of-field + Bloom + ACES post-processing pipeline.
 */
import * as THREE from 'three/webgpu'
import {
  Fn,
  If,
  Loop,
  abs,
  acesFilmicToneMapping,
  attribute,
  cameraFar,
  cameraNear,
  clamp,
  cos,
  dot,
  exp,
  float,
  floor,
  max,
  min,
  mix,
  pass,
  perspectiveDepthToViewZ,
  positionGeometry,
  sRGBTransferOETF,
  select,
  sin,
  smoothstep,
  sqrt,
  uniform,
  uv,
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

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any

const TAU = Math.PI * 2
const DEG = Math.PI / 180
const GOLDEN_ANGLE = 2.399963229728653

const num = (v: unknown, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback

const easeCos = (x: number) => 0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, Math.min(1, x)))

function rotateColorHue(src: THREE.Color, turns: number, out: THREE.Color): THREE.Color {
  if (turns === 0) return out.copy(src)
  const hsl = { h: 0, s: 0, l: 0 }
  src.getHSL(hsl)
  out.setHSL((((hsl.h + turns) % 1) + 1) % 1, hsl.s, hsl.l)
  return out
}

type Rgb = readonly [number, number, number]
interface Palette {
  /** Tidal's three streams: each bead row lies between two colours. */
  readonly streams: readonly [readonly [Rgb, Rgb], readonly [Rgb, Rgb], readonly [Rgb, Rgb]]
  /** Afterglow: filament tips in the dark, their two crest colours and the strands. */
  readonly deep: Rgb
  readonly tip: Rgb
  readonly crest: Rgb
  readonly crestHot: Rgb
  readonly strand: Rgb
}

const PALETTES: Record<string, Palette> = {
  original: {
    streams: [
      [
        [1, 0.13, 0.032],
        [1, 0.67, 0.032],
      ],
      [
        [0.012, 0.36, 1],
        [0.012, 0.94, 1],
      ],
      [
        [0.66, 0.22, 0.95],
        [0.66, 0.22, 0.95],
      ],
    ],
    deep: [0.057, 0.09, 0.7],
    tip: [0.012, 0.67, 0.89],
    crest: [1, 0.185, 0.016],
    crestHot: [1, 0.68, 0.29],
    strand: [0.047, 0.63, 1],
  },
  ocean: {
    streams: [
      [
        [0.02, 0.75, 0.6],
        [0.25, 1, 0.75],
      ],
      [
        [0.01, 0.12, 0.9],
        [0.02, 0.45, 1],
      ],
      [
        [0.4, 0.8, 1],
        [0.75, 0.95, 1],
      ],
    ],
    deep: [0.01, 0.05, 0.5],
    tip: [0.01, 0.35, 0.9],
    crest: [0.02, 0.8, 0.55],
    crestHot: [0.5, 1, 0.85],
    strand: [0.02, 0.4, 1],
  },
  rose: {
    streams: [
      [
        [1, 0.05, 0.25],
        [1, 0.35, 0.45],
      ],
      [
        [0.45, 0.04, 0.9],
        [0.85, 0.12, 1],
      ],
      [
        [1, 0.62, 0.35],
        [1, 0.8, 0.55],
      ],
    ],
    deep: [0.2, 0.02, 0.45],
    tip: [0.7, 0.05, 0.75],
    crest: [1, 0.08, 0.22],
    crestHot: [1, 0.6, 0.5],
    strand: [0.75, 0.1, 0.9],
  },
  forest: {
    streams: [
      [
        [0.3, 0.9, 0.03],
        [0.85, 1, 0.08],
      ],
      [
        [0.01, 0.45, 0.12],
        [0.02, 0.9, 0.4],
      ],
      [
        [1, 0.55, 0.06],
        [1, 0.75, 0.2],
      ],
    ],
    deep: [0.01, 0.16, 0.08],
    tip: [0.03, 0.7, 0.25],
    crest: [0.6, 0.85, 0.03],
    crestHot: [1, 0.95, 0.4],
    strand: [0.05, 0.7, 0.3],
  },
  mono: {
    streams: [
      [
        [0.9, 0.86, 0.8],
        [1, 0.97, 0.92],
      ],
      [
        [0.45, 0.55, 0.7],
        [0.75, 0.85, 1],
      ],
      [
        [0.6, 0.6, 0.6],
        [0.6, 0.6, 0.6],
      ],
    ],
    deep: [0.12, 0.14, 0.18],
    tip: [0.45, 0.52, 0.6],
    crest: [0.85, 0.8, 0.72],
    crestHot: [1, 0.97, 0.9],
    strand: [0.5, 0.58, 0.7],
  },
}

interface TidalRow {
  branch: number
  /** 0..1 between the stream's two colours. */
  tone: number
  color: THREE.Color
}

interface TidalBead {
  branch: number
  width: number
  u: number
  phase: number
  gain: number
  color: THREE.Color
  r: number
}

interface AfterglowSpark {
  x: number
  y: number
  z: number
  rate: number
  phase: number
  radius: number
  color: THREE.Color
}

/**
 * Custom TSL cinematic bokeh depth-of-field post-processing node.
 * Computes physical thin-lens circle-of-confusion from view-space Z, shapes
 * each sample with a polygonal curved-blade anamorphic aperture, and boosts
 * out-of-focus HDR highlights so luminous beads bloom into crisp bokeh discs.
 */
function createCinematicDofNode(
  colorTexNode: N,
  depthTexNode: N,
  samples: number,
  u: {
    focusDistance: N
    fStop: N
    focalLength: N
    bladeCount: N
    bladeCurvature: N
    bladeRotation: N
    anamorphicSqueeze: N
    bokehGain: N
    maxBlur: N
    aspect: N
  },
) {
  const depthAt = (sampleUv: N): N =>
    abs(perspectiveDepthToViewZ(depthTexNode.sample(sampleUv).r, cameraNear, cameraFar))
  // Concentric golden-angle spiral warped to a curved-blade regular polygon.
  const polygonRadius = (angle: N): N => {
    const n = u.bladeCount
    const sector = float(TAU).div(max(n, float(3)))
    const local = angle.add(u.bladeRotation)
    const wrapped = local.sub(floor(local.div(sector).add(0.5)).mul(sector))
    const polyR = cos(sector.mul(0.5)).div(max(cos(wrapped), float(0.25)))
    const curved = mix(polyR, float(1.0), clamp(u.bladeCurvature, 0, 1))
    return select(n.greaterThanEqual(2.5), curved, float(1.0))
  }

  // Signed thin-lens Circle of Confusion (in screen-height fractions).
  const cocAt = (depth: N): N => {
    const f = u.focalLength.mul(0.001) // mm -> m
    const focus = max(u.focusDistance, f.mul(1.05))
    const d = max(depth, float(0.05))
    const aperture = f.div(max(u.fStop, float(0.5)))
    // Thin-lens formula scaled to 24mm sensor height.
    const raw = aperture
      .mul(f)
      .mul(d.sub(focus))
      .div(d.mul(max(focus.sub(f), float(0.05))).mul(0.024))
    return clamp(raw, u.maxBlur.negate(), u.maxBlur)
  }

  return Fn(() => {
    const baseUv = uv()
    const centerColor = colorTexNode.sample(baseUv).rgb
    const centerDepth = depthAt(baseUv)
    const centerCoc = cocAt(centerDepth)
    const centerAbs = abs(centerCoc)

    // Accumulate weighted bokeh taps.
    const accum = vec3(0).toVar()
    const totalW = float(0).toVar()

    // Always include center tap so sharp focus stays crisp.
    const centerSharpW = mix(float(1.0), float(0.08), smoothstep(0.001, 0.012, centerAbs))
    accum.addAssign(centerColor.mul(centerSharpW))
    totalW.addAssign(centerSharpW)

    // Gather radius: expand slightly even on sharp pixels so foreground out-of-focus
    // bokeh discs can bleed softly over in-focus backgrounds.
    const gatherR = max(centerAbs, u.maxBlur.mul(0.55))

    Loop(samples, ({ i }) => {
      const fi = float(i).add(0.5)
      const normR = sqrt(fi.div(float(samples)))
      const angle = fi.mul(GOLDEN_ANGLE)
      const poly = polygonRadius(angle)
      const r = normR.mul(poly).mul(gatherR)

      // Anamorphic squeeze compresses bokeh horizontally into tall cinema ovals.
      const offset = vec2(
        cos(angle)
          .mul(r)
          .div(max(u.aspect.mul(u.anamorphicSqueeze), float(0.25))),
        sin(angle).mul(r),
      )
      const sampleUv = clamp(baseUv.add(offset), vec2(0.001), vec2(0.999))
      const sampleCol = colorTexNode.sample(sampleUv).rgb
      const sampleDepth = depthAt(sampleUv)
      const sampleCoc = cocAt(sampleDepth)
      const sampleAbs = abs(sampleCoc)

      // Scatter-as-gather overlap test: does the sample's bokeh disc cover our pixel?
      const dist = normR.mul(gatherR)
      const discCover = smoothstep(sampleAbs.add(0.0025), sampleAbs.sub(0.0015), dist)
      const isForeground = smoothstep(0.02, -0.02, sampleDepth.sub(centerDepth))
      // Background pixels only contribute if our center pixel is also defocused.
      const bgAllow = smoothstep(0.0015, 0.006, centerAbs)
      const overlap = max(discCover.mul(isForeground), discCover.mul(bgAllow))

      If(overlap.greaterThan(0.001), () => {
        // Normalize disc energy by area and gently boost HDR specular bokeh highlights.
        const luma = dot(sampleCol, vec3(0.2126, 0.7152, 0.0722))
        const hdrBoost = float(1.0).add(min(luma, float(3.0)).mul(0.28).mul(u.bokehGain))
        const areaNorm = float(1.0).div(max(sampleAbs.mul(sampleAbs).mul(420), float(0.6)))
        const w = overlap.mul(areaNorm).mul(hdrBoost)
        accum.addAssign(sampleCol.mul(w))
        totalW.addAssign(w)
      })
    })

    const blurred = accum.div(max(totalW, float(1e-4)))
    return vec4(blurred, 1.0)
  })()
}

class CinematicDofScene implements SceneInstance {
  private readonly renderer: THREE.WebGPURenderer
  private readonly canvas: HTMLCanvasElement
  private readonly scene = new THREE.Scene()
  private readonly camera: THREE.PerspectiveCamera
  private readonly subject: 'tidal' | 'afterglow'

  private readonly post: THREE.PostProcessing
  private readonly scenePass: N
  private readonly bloomNode: N
  private readonly exposureU = uniform(1.0)

  private readonly dofU = {
    focusDistance: uniform(3.1),
    fStop: uniform(1.2),
    focalLength: uniform(85),
    bladeCount: uniform(9),
    bladeCurvature: uniform(0.72),
    bladeRotation: uniform(0),
    anamorphicSqueeze: uniform(1.22),
    bokehGain: uniform(1.15),
    maxBlur: uniform(0.065),
    aspect: uniform(16 / 9),
  }

  // Tidal state
  private beads: TidalBead[] = []
  private readonly rows: TidalRow[] = []
  private tidalMesh: THREE.InstancedMesh | null = null
  private tidalGeo: THREE.BufferGeometry | null = null
  private tidalMat: THREE.Material | null = null

  // Afterglow state
  private sparks: AfterglowSpark[] = []
  private hairGeo: THREE.InstancedBufferGeometry | null = null
  private hairMat: THREE.MeshBasicNodeMaterial | null = null
  private dustMesh: THREE.InstancedMesh | null = null
  private dustGeo: THREE.BufferGeometry | null = null
  private dustMat: THREE.Material | null = null
  private readonly agTimeU = uniform(0)
  private readonly agWaveU = uniform(1)
  private readonly agPulseU = uniform(1)
  private readonly agHueU = uniform(0)
  private readonly agDeepU = uniform(new THREE.Color())
  private readonly agTipU = uniform(new THREE.Color())
  private readonly agCrestU = uniform(new THREE.Color())
  private readonly agCrestHotU = uniform(new THREE.Color())
  private readonly agStrandU = uniform(new THREE.Color())
  private readonly dustWarm = new THREE.Color()
  private readonly dustCool = new THREE.Color()
  private palette: Palette | null = null

  private readonly tmpMat = new THREE.Matrix4()
  private readonly tmpCol = new THREE.Color()
  private readonly tmpShifted = new THREE.Color()
  private readonly white = new THREE.Color(1, 1, 1)

  private phase = 0.25
  private width: number
  private height: number
  private dragYaw = 0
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

  constructor(ctx: SceneContext) {
    this.renderer = ctx.renderer
    this.canvas = ctx.canvas
    this.width = Math.max(ctx.width, 1)
    this.height = Math.max(ctx.height, 1)
    this.subject = ctx.params.subject === 'afterglow' ? 'afterglow' : 'tidal'

    if (this.subject === 'tidal') {
      this.scene.background = new THREE.Color(0.001, 0.0025, 0.008)
      this.camera = new THREE.PerspectiveCamera(30, this.width / this.height, 0.08, 40)
      this.camera.setFocalLength(85)
      this.camera.position.set(0, 0, 0)
      this.buildTidal()
    } else {
      this.scene.background = new THREE.Color(0.00045, 0.0014, 0.004)
      this.camera = new THREE.PerspectiveCamera(30, this.width / this.height, 0.05, 12)
      this.camera.setFocalLength(79)
      const pose = 0.266
      this.camera.position.set(
        -0.19 + 0.37 * pose,
        1.04 + 0.09 * Math.cos(TAU * pose),
        2.93 - 0.24 * pose,
      )
      this.camera.lookAt(0, 0.46, -0.07)
      this.buildAfterglow()
    }

    const samples = Math.max(24, Math.min(64, Math.round(num(ctx.params.samples, 40))))
    this.post = new THREE.PostProcessing(this.renderer)
    this.post.outputColorTransform = false
    this.scenePass = pass(this.scene, this.camera)
    const dofNode = createCinematicDofNode(
      this.scenePass.getTextureNode('output'),
      this.scenePass.getTextureNode('depth'),
      samples,
      this.dofU,
    )
    this.bloomNode = bloom(dofNode, 0.16, 0.36, 1.35)
    const hdr = dofNode.rgb.add(this.bloomNode.rgb)
    const mapped = acesFilmicToneMapping(hdr, this.exposureU)
    this.post.outputNode = vec4(sRGBTransferOETF(mapped), 1.0)
  }

  private buildTidal() {
    let seed = 1399
    const rand = () => {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
      return seed / 4294967296
    }
    const beads: TidalBead[] = []
    for (let branch = 0; branch < 3; branch++) {
      const rows = [21, 15, 8][branch]!
      const branchGain = [1, 0.74, 0.38][branch]!
      for (let row = 0; row < rows; row++) {
        const width = row / (rows - 1) - 0.5
        const offset = rand()
        const color = new THREE.Color()
        this.rows.push({ branch, tone: branch < 2 ? rand() : 0, color })
        for (let j = 0; j < 110; j++) {
          const star = rand() > 0.972
          const gain = (star ? 26 : 0.45 + rand() ** 6 * 8) * branchGain
          beads.push({
            branch,
            width,
            u: (j + offset) / 110,
            phase: rand() * TAU,
            gain,
            color,
            r: star ? 0.0044 : 0.0016 + rand() * 0.0015,
          })
        }
      }
    }
    this.beads = beads
    this.tidalGeo = new THREE.CircleGeometry(1, 8)
    this.tidalMat = new THREE.MeshBasicMaterial()
    this.tidalMesh = new THREE.InstancedMesh(this.tidalGeo, this.tidalMat, beads.length)
    this.tidalMesh.frustumCulled = false
    this.scene.add(this.tidalMesh)
  }

  private buildAfterglow() {
    let seed = 1573
    const rand = () => {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
      return seed / 4294967296
    }
    const nx = 104
    const nz = 78
    const n = nx * nz
    const steps = 6
    const roots: number[] = []
    const shape: number[] = []
    const gains: number[] = []
    const tipMix: number[] = []
    const pose = 0.266
    const a = TAU * pose

    for (let i = 0; i < n; i++) {
      const x = (((i % nx) + 0.16 + 0.68 * rand()) / nx - 0.5) * 2.87
      const z = ((Math.floor(i / nx) + 0.15 + 0.7 * rand()) / nz - 0.5) * 3.14 - 0.18
      const star = rand() > 0.966
      const id = rand()
      const lean = rand() - 0.5
      const extra = rand() ** 3 * 0.037 + (star ? 0.043 : 0)
      const glint = rand() ** 5
      const rad = star ? 0.0044 : 0.0016 + 0.0017 * rand()
      const wave = 3.9 * x + 5.2 * z - 1.18 * a + 0.63 * Math.sin(3 * z - 3 * x + 0.57 * a)
      const wind = 0.22 + 0.22 * Math.sin(3 * z - 0.71 * a) + 0.05 * Math.cos(4 * x + z + 0.67 * a)
      const top =
        0.423 +
        0.075 * Math.sin(2 * x - 3.9 * z + 0.72 * a) +
        extra +
        0.04 * Math.cos(2 * z + 4 * x - a)
      roots.push(x, z, wave, top)
      shape.push(wind + 0.028 * lean, 0.078 * Math.sin(wave + 0.5) + 0.017 * lean, rad, id)
      gains.push(star ? 32 : 1.25 + 7.4 * glint, 0.07 + 0.25 * id)
      tipMix.push(0.5 + 0.5 * Math.sin(2.9 * z - 3 * x + 0.86 * a))
    }

    const field = new THREE.InstancedBufferGeometry()
    const xyz: number[] = []
    const indices: number[] = []
    for (let j = 0; j <= steps; j++) {
      const k = j * 2
      xyz.push(-1, j / steps, 0, 1, j / steps, 0)
      if (j < steps) indices.push(k, k + 1, k + 2, k + 1, k + 3, k + 2)
    }
    const k = xyz.length / 3
    xyz.push(-1, -1, 1, 1, -1, 1, -1, 1, 1, 1, 1, 1)
    indices.push(k, k + 1, k + 2, k + 1, k + 3, k + 2)
    field.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3))
    field.setIndex(indices)
    field.instanceCount = n
    field.setAttribute('rootData', new THREE.InstancedBufferAttribute(new Float32Array(roots), 4))
    field.setAttribute('shapeData', new THREE.InstancedBufferAttribute(new Float32Array(shape), 4))
    field.setAttribute('gains', new THREE.InstancedBufferAttribute(new Float32Array(gains), 2))
    field.setAttribute('tipMix', new THREE.InstancedBufferAttribute(new Float32Array(tipMix), 1))
    this.hairGeo = field

    const root = attribute('rootData', 'vec4')
    const form = attribute('shapeData', 'vec4')
    const gain = attribute('gains', 'vec2')
    const time = this.agTimeU
    const lightPhase = time.sub(0.5).mul(2.35).add(a)
    const x = root.x
    const z = root.y
    const gust = x
      .mul(2.95)
      .add(z.mul(1.97))
      .sub(time.mul(4.22))
      .add(sin(z.mul(3.2).sub(time.mul(1.25))).mul(0.32))
    const crest = cos(root.z.add(sin(gust.add(0.75)).mul(0.22).mul(this.agWaveU)))
    const bend = form.x
      .add(sin(gust).mul(0.048).mul(this.agWaveU))
      .add(sin(z.mul(5.3).sub(time.mul(2.7)).add(form.w.mul(0.3))).mul(0.011))
    const drift = form.y.add(cos(gust.sub(0.28)).mul(0.021).mul(this.agWaveU))
    const heat = exp(crest.sub(1).mul(3.3))
    const flash = exp(
      cos(x.mul(5.2).sub(z.mul(3.4)).sub(lightPhase.mul(1.58)))
        .sub(1)
        .mul(5),
    )
    const pulse = cos(form.w.mul(TAU).add(lightPhase.mul(1.7)))
      .mul(0.27)
      .add(0.73)
    const orange = mix(
      vec3(this.agCrestU),
      vec3(this.agCrestHotU),
      heat.mul(flash.mul(0.4).add(0.6)),
    )
    const tipCol = mix(vec3(this.agDeepU), vec3(this.agTipU), attribute('tipMix', 'float'))
    const rawCol = mix(tipCol, orange, smoothstep(0.11, 0.37, heat))
      .mul(gain.x)
      .mul(pulse)
      .mul(heat.mul(0.81).add(flash.mul(0.79).mul(this.agPulseU)).add(0.112))

    // Rodrigues hue rotation around (1,1,1)/sqrt(3)
    const hueAng = this.agHueU.mul(TAU)
    const ch = cos(hueAng)
    const sh = sin(hueAng)
    const rotHue = (c: N): N => {
      const kVec = vec3(0.57735)
      return c
        .mul(ch)
        .add(
          vec3(
            kVec.y.mul(c.z).sub(kVec.z.mul(c.y)),
            kVec.z.mul(c.x).sub(kVec.x.mul(c.z)),
            kVec.x.mul(c.y).sub(kVec.y.mul(c.x)),
          ).mul(sh),
        )
        .add(kVec.mul(dot(kVec, c)).mul(float(1).sub(ch)))
    }
    const col = max(rotHue(rawCol), vec3(0))

    const pos = positionGeometry
    const tip = pos.z
    const s = mix(pos.y, float(1), tip)
    const u = s.mul(s)
    const q = u.mul(u)
    const h = q.mul(0.98).add(0.018).mul(gain.y).mul(flash.mul(0.8).add(0.2))
    const strand = max(rotHue(vec3(this.agStrandU)), vec3(0))
      .mul(h)
      .add(col.mul(q.mul(q).mul(0.064)))

    const mat = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide })
    mat.positionNode = vec3(
      x.add(bend.mul(u)).add(pos.x.mul(mix(s.mul(-0.00032).add(0.0008), form.z, tip))),
      s
        .mul(root.w.add(crest.mul(0.142).mul(this.agWaveU)).add(0.06))
        .sub(0.06)
        .add(pos.y.mul(form.z).mul(tip)),
      z.add(drift.mul(u)),
    )
    mat.colorNode = varying(mix(strand, col, tip))
    this.hairMat = mat

    const hair = new THREE.Mesh(field, mat)
    hair.frustumCulled = false
    this.scene.add(hair)

    this.sparks = Array.from({ length: 132 }, () => ({
      x: 2.12 * (rand() - 0.5),
      y: 0.34 + 0.43 * rand(),
      z: 2.38 * (rand() - 0.5),
      rate: 0.14 + 0.19 * rand(),
      phase: TAU * rand(),
      radius: 0.0012 + 0.0018 * rand(),
      color: rand() < 0.67 ? this.dustWarm : this.dustCool,
    }))
    this.dustGeo = new THREE.CircleGeometry(1, 6)
    this.dustMat = new THREE.MeshBasicMaterial()
    this.dustMesh = new THREE.InstancedMesh(this.dustGeo, this.dustMat, this.sparks.length)
    this.dustMesh.frustumCulled = false
    this.scene.add(this.dustMesh)
  }

  async init(params: Readonly<ParamValues>) {
    this.sync(params, 0)
    await this.renderer.compileAsync(this.scene, this.camera)
  }

  resize(width: number, height: number) {
    this.width = Math.max(width, 1)
    this.height = Math.max(height, 1)
    this.camera.aspect = this.width / this.height
    this.camera.updateProjectionMatrix()
    this.dofU.aspect.value = this.width / this.height
  }

  action(key: string) {
    if (key === 'resetView') {
      this.resetting = true
      this.drag.velX = 0
      this.drag.velY = 0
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

  private applyPalette(p: Readonly<ParamValues>) {
    const next = PALETTES[String(p.palette)] ?? PALETTES.original!
    if (next === this.palette) return
    this.palette = next
    for (const row of this.rows) {
      const [from, to] = next.streams[row.branch]!
      row.color.setRGB(...from).lerp(this.tmpCol.setRGB(...to), row.tone)
    }
    ;(this.agDeepU.value as THREE.Color).setRGB(...next.deep)
    ;(this.agTipU.value as THREE.Color).setRGB(...next.tip)
    ;(this.agCrestU.value as THREE.Color).setRGB(...next.crest)
    ;(this.agCrestHotU.value as THREE.Color).setRGB(...next.crestHot)
    ;(this.agStrandU.value as THREE.Color).setRGB(...next.strand)
    this.dustWarm.setRGB(...next.crestHot)
    this.dustCool.setRGB(...next.tip)
  }

  private sync(p: Readonly<ParamValues>, dt: number) {
    this.applyPalette(p)
    if (p.paused !== true && dt > 0) {
      this.phase += dt * num(p.flowSpeed, 0.45) * 0.18
    }

    // Update pointer drag with smooth inertia
    const drag = this.drag
    const h = Math.max(this.canvas.clientHeight, 1)
    if (drag.active && dt > 0) {
      const k = 1.6 / h
      const tx = THREE.MathUtils.clamp((drag.accX * k) / dt, -5, 5)
      const ty = THREE.MathUtils.clamp((drag.accY * k) / dt, -5, 5)
      drag.accX = 0
      drag.accY = 0
      const follow = 1 - Math.exp(-dt / 0.05)
      drag.velX += (tx - drag.velX) * follow
      drag.velY += (ty - drag.velY) * follow
    } else if (dt > 0) {
      const decay = Math.exp(-dt / 0.85)
      drag.velX *= decay
      drag.velY *= decay
    }
    this.dragYaw = THREE.MathUtils.clamp(this.dragYaw - drag.velX * dt, -0.7, 0.7)
    this.dragPitch = THREE.MathUtils.clamp(this.dragPitch + drag.velY * dt, -0.45, 0.45)
    if (this.resetting && dt > 0) {
      const f = 1 - Math.exp(-dt * 5)
      this.dragYaw *= 1 - f
      this.dragPitch *= 1 - f
      if (Math.abs(this.dragYaw) < 1e-3 && Math.abs(this.dragPitch) < 1e-3) {
        this.dragYaw = 0
        this.dragPitch = 0
        this.resetting = false
      }
    }

    // Smooth ping-pong phase [0..1] for focus rack & subject motion
    const cycle = ((this.phase % 2) + 2) % 2
    const t = 1 - Math.abs(1 - cycle)
    const waveAmp = num(p.waveAmp, 1.0)
    const pulseAmt = num(p.pulseIntensity, 1.0)
    const hueShift = num(p.hueShift, 0)
    const panRad = num(p.orbitOffset, 0) * DEG + this.dragYaw

    if (this.subject === 'tidal' && this.tidalMesh) {
      const a = t * TAU
      const mat = this.tmpMat
      const col = this.tmpCol
      const shifted = this.tmpShifted
      for (let k = 0; k < this.beads.length; k++) {
        const b = this.beads[k]!
        const w = b.width
        const branch = b.branch
        const u = (((((b.u + this.phase * (branch === 1 ? -0.32 : 0.29)) % 1) + 1) % 1) - 0.5) * 2
        const ph = u * 4.7 - a * 0.77 + branch * 2.76
        const twist = ph + 1.2 * u + 0.22 * Math.sin(1.5 * ph)
        const d =
          3.45 +
          1.5 * waveAmp * Math.sin(2.86 * u - a * 0.67 + branch * 2.52) +
          w * 0.85 * Math.sin(twist)
        const x = (u * 0.31 + 0.018 * Math.cos(ph) * w) * d
        const y =
          (0.058 * waveAmp * Math.sin(ph) +
            0.017 * Math.cos(2.5 * u + a + branch) +
            0.042 * u +
            0.062 * w * Math.cos(twist) +
            0.015 * w) *
          d
        const r = b.r * (1 + 0.21 * Math.sin(b.phase + 2 * a))
        const pulse = Math.exp(-10 * (1 - Math.cos(5 * u - a * 1.66 + branch)))
        const v =
          b.gain * (0.24 + 0.7 * (0.5 + 0.5 * Math.cos(b.phase + a * 2)) + 0.75 * pulse * pulseAmt)
        mat.makeScale(r, r, r).setPosition(x, y, -d)
        this.tidalMesh.setMatrixAt(k, mat)
        rotateColorHue(b.color, hueShift, shifted)
        this.tidalMesh.setColorAt(
          k,
          col
            .copy(shifted)
            .lerp(this.white, Math.min(1, pulse * 0.33 * pulseAmt))
            .multiplyScalar(v),
        )
      }
      this.tidalMesh.instanceMatrix.needsUpdate = true
      if (this.tidalMesh.instanceColor) this.tidalMesh.instanceColor.needsUpdate = true

      // Orbit subtly around the center of the Tidal stream (0, 0, -3.45)
      const dist = 3.45
      this.camera.position.set(
        Math.sin(panRad) * dist,
        Math.sin(this.dragPitch) * dist * 0.5,
        -dist + Math.cos(panRad) * dist,
      )
      this.camera.lookAt(0, 0, -dist)

      const autoFocusDist =
        2.3 + 2.38 * easeCos((t - 0.06) / 0.45) - 2.32 * easeCos((t - 0.55) / 0.43)
      this.dofU.focusDistance.value =
        p.autoFocus === true ? autoFocusDist : num(p.focusDistance, 3.1)
    } else if (this.dustMesh) {
      this.agTimeU.value = t
      this.agWaveU.value = waveAmp
      this.agPulseU.value = pulseAmt
      this.agHueU.value = hueShift

      const mat = this.tmpMat
      const col = this.tmpCol
      const shifted = this.tmpShifted
      for (let i = 0; i < this.sparks.length; i++) {
        const d = this.sparks[i]!
        const w = d.phase + 3.4 * t
        mat
          .makeScale(d.radius, d.radius, d.radius)
          .setPosition(
            d.x + 0.15 * (t - 0.5) + 0.023 * Math.sin(w),
            d.y + d.rate * (t - 0.5) + 0.016 * Math.cos(w),
            d.z + 0.045 * Math.sin(w * 0.91),
          )
        this.dustMesh.setMatrixAt(i, mat)
        rotateColorHue(d.color, hueShift, shifted)
        this.dustMesh.setColorAt(
          i,
          col.copy(shifted).multiplyScalar((1.6 + 7 * (0.5 + 0.5 * Math.sin(w)) ** 2) * pulseAmt),
        )
      }
      this.dustMesh.instanceMatrix.needsUpdate = true
      if (this.dustMesh.instanceColor) this.dustMesh.instanceColor.needsUpdate = true

      const pose = 0.266
      const baseR = 2.95
      const baseAz = Math.atan2(-0.19 + 0.37 * pose, 2.93 - 0.24 * pose) + panRad
      const baseY = 1.04 + 0.09 * Math.cos(TAU * pose) + this.dragPitch * 1.1
      this.camera.position.set(Math.sin(baseAz) * baseR, baseY, Math.cos(baseAz) * baseR)
      this.camera.lookAt(0, 0.46, -0.07)

      const autoFocusDist = 2.68 + 0.52 * easeCos(t)
      this.dofU.focusDistance.value =
        p.autoFocus === true ? autoFocusDist : num(p.focusDistance, 3.0)
    }

    // Lens uniforms
    this.dofU.focusDistance.value = Math.max(
      1,
      (this.dofU.focusDistance.value as number) + num(p.focusPull, 0),
    )
    this.dofU.fStop.value = num(p.fStop, 1.2)
    this.dofU.focalLength.value = num(p.focalLength, 85)
    this.dofU.bladeCount.value = Number(p.blades ?? 9) || 0
    this.dofU.bladeCurvature.value = num(p.bladeCurvature, 0.72)
    this.dofU.bladeRotation.value = num(p.bladeRotation, 0) * TAU
    this.dofU.anamorphicSqueeze.value = num(p.anamorphicSqueeze, 1.22)
    this.dofU.bokehGain.value = num(p.bokehGain, 1.15)
    this.dofU.maxBlur.value = num(p.maxBlur, 0.065)
    this.dofU.aspect.value = this.width / this.height

    this.bloomNode.strength.value = num(p.bloomStrength, 0.24)
    this.bloomNode.radius.value = num(p.bloomRadius, 0.42)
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
    this.tidalGeo?.dispose()
    this.tidalMat?.dispose()
    this.hairGeo?.dispose()
    this.hairMat?.dispose()
    this.dustGeo?.dispose()
    this.dustMat?.dispose()
  }
}

export async function createScene(ctx: SceneContext): Promise<SceneInstance> {
  const scene = new CinematicDofScene(ctx)
  try {
    await scene.init(ctx.params)
  } catch (error) {
    scene.dispose()
    throw error
  }
  return scene
}
