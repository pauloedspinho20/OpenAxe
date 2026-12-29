/**
 * Koch Bloom - a snowflake drawn as a distance field, one pixel at a time.
 *
 * The Koch curve replaces a segment by four shorter ones: flat, up at the fold
 * angle, down again, flat. For the ends to meet, each must be
 * s = 1 / (2 + 2 cos(fold)) long (1/3 at 60 degrees). Drawing it runs that
 * backwards: mirror the segment about its middle, mirror the rising piece onto
 * the flat one, magnify by 1/s, repeat. Because `s` follows the angle, the
 * curve stays joined while it folds, and a level can grow in from flat.
 */
import * as THREE from 'three/webgpu'
import {
  Fn,
  abs,
  atan,
  clamp,
  cos,
  dot,
  exp,
  float,
  fract,
  length,
  max,
  mix,
  mx_fractal_noise_float,
  mx_noise_float,
  pass,
  positionGeometry,
  round,
  sRGBTransferOETF,
  sin,
  smoothstep,
  uniform,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import { bloom } from 'three/addons/tsl/display/BloomNode.js'

import { DragOffset } from '../../engine/dragOffset'
import { ParamReader } from '../../sceneParams'
import type { SceneContext, SceneFrame, SceneInstance, ScenePointerEvent } from '../../types'
import { kochBloom } from './definition'

/* eslint-disable @typescript-eslint/no-explicit-any */
// TSL node types are too dynamic for useful static typing here.
type N = any

const { degToRad, clamp: clampNumber } = THREE.MathUtils

const MAX_LEVELS = 7
/** The fill is drawn in the space left after this many folds, so it repeats in the larger spikes. */
const FILL_LEVELS = 2
const MIN_FOLD = -80
const MAX_FOLD = 85

function createUniforms() {
  return {
    /** Columns of the screen-to-shape matrix: rotation, aspect ratio and zoom. */
    axisX: uniform(new THREE.Vector2(1, 0)),
    axisY: uniform(new THREE.Vector2(0, 1)),
    /** Size of a pixel, in shape units. */
    pixel: uniform(0.002),
    /** Angle covered by one side, and the side's distance from the centre. */
    sector: uniform(1),
    apothem: uniform(0.3),
    fold: uniform(1),
    detail: uniform(5),
    lineWidth: uniform(1.6),
    lineGlow: uniform(0.7),
    flash: uniform(0),
    echoes: uniform(0.4),
    echoSpacing: uniform(0.1),
    echoPhase: uniform(0),
    fillAmount: uniform(0.8),
    fillScale: uniform(3.6),
    veins: uniform(0.7),
    flow: uniform(0),
    line: uniform(new THREE.Color()),
    deep: uniform(new THREE.Color()),
    mid: uniform(new THREE.Color()),
    bright: uniform(new THREE.Color()),
  }
}

type Uniforms = ReturnType<typeof createUniforms>

/** Flowing colour, mirrored by the same folds as the outline. */
function fillColor(u: Uniforms, at: N): N {
  const p = vec3(at.mul(u.fillScale), u.flow)
  const warp = mx_noise_float(p.add(vec3(5.2, 1.3, 0)))
  const field = mx_fractal_noise_float(p.add(vec3(warp, warp.negate(), 0)), 3).toVar()
  const color = mix(u.deep, u.mid, smoothstep(-0.35, 0.45, field))
  const vein = exp(abs(field.sub(0.08)).mul(-22))
  return color.add(u.bright.mul(vein).mul(u.veins))
}

function buildMaterial() {
  const u = createUniforms()
  const ndc = varying(positionGeometry.xy)

  const draw = Fn(() => {
    const flat = u.axisX.mul(ndc.x).add(u.axisY.mul(ndc.y)).toVar()

    // Every side of the polygon is the same: turn this pixel's side to the top.
    const angle = atan(flat.x, flat.y)
    const local = angle.sub(u.sector.mul(round(angle.div(u.sector))))
    const radius = length(flat).toVar()
    // The side now runs from (0, 0) to (1, 0), with the outside above it.
    const p = vec2(sin(local).mul(radius).add(0.5), cos(local).mul(radius).sub(u.apothem)).toVar()
    const scale = float(1).toVar()
    const fillAt = vec2(0).toVar()

    for (let level = 0; level < MAX_LEVELS; level++) {
      if (level === FILL_LEVELS) fillAt.assign(p.mul(scale))
      const bend = u.fold.mul(clamp(u.detail.sub(level), 0, 1)).toVar()
      const piece = float(0.5).div(cos(bend).add(1)).toVar()
      p.x.assign(float(0.5).sub(abs(p.x.sub(0.5))))
      // The mirror stands where the pieces join, halfway between their directions.
      const across = vec2(cos(bend.mul(0.5)), sin(bend.mul(0.5))).toVar()
      const beyond = max(dot(p.sub(vec2(piece, 0)), across), 0)
      p.assign(p.sub(across.mul(beyond.mul(2))).div(piece))
      scale.mulAssign(piece)
    }

    const away = length(p.sub(vec2(clamp(p.x, 0, 1), 0)))
      .mul(scale)
      .toVar()
    const inside = smoothstep(u.pixel.negate(), u.pixel, away.mul(p.y.sign())).oneMinus().toVar()

    const color = fillColor(u, fillAt).mul(u.fillAmount).mul(inside).toVar()

    const half = u.lineWidth.mul(0.0016)
    const core = smoothstep(half, half.add(u.pixel.mul(1.5)), away).oneMinus()
    const halo = exp(away.mul(-26)).mul(0.45).mul(u.lineGlow)
    const boost = u.flash.add(1)
    color.addAssign(u.line.mul(core.mul(1.1)).mul(boost))
    color.addAssign(mix(u.mid, u.line, 0.25).mul(halo).mul(boost))

    // Outlines at growing distances, fading as they leave.
    const phase = fract(away.div(u.echoSpacing).sub(u.echoPhase))
    const fromRing = abs(phase.sub(0.5)).mul(u.echoSpacing)
    const ring = smoothstep(half.mul(0.5), half.mul(0.5).add(u.pixel.mul(2)), fromRing).oneMinus()
    const fade = exp(away.mul(-4.5)).mul(smoothstep(0, u.echoSpacing.mul(0.5), away))
    const ringColor = mix(u.mid, u.bright, inside)
    color.addAssign(ringColor.mul(ring).mul(fade).mul(u.echoes))

    // A dim backdrop, so the shape doesn't float on pure black.
    color.addAssign(
      u.deep
        .mul(exp(radius.mul(-2.4)))
        .mul(0.16)
        .mul(inside.oneMinus()),
    )
    return vec4(color, 1)
  })

  const material = new THREE.MeshBasicNodeMaterial()
  material.vertexNode = vec4(positionGeometry.xy, 0, 1)
  material.fragmentNode = draw()
  material.depthTest = false
  material.depthWrite = false
  material.toneMapped = false
  return { material, u }
}

class KochBloom implements SceneInstance {
  private readonly p: ParamReader
  private readonly drag: DragOffset
  private readonly scene = new THREE.Scene()
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  private readonly geometry = new THREE.PlaneGeometry(2, 2)
  private readonly material: THREE.MeshBasicNodeMaterial
  private readonly u: Uniforms
  private readonly post: THREE.PostProcessing
  private readonly scenePass: N
  private readonly bloomNode: N
  private readonly exposure = uniform(1)
  private width: number
  private height: number
  private spin = 0
  private flash = 0

  constructor(ctx: SceneContext) {
    this.p = new ParamReader(kochBloom.params, ctx.params)
    this.drag = new DragOffset(ctx.canvas)
    this.width = Math.max(1, ctx.width)
    this.height = Math.max(1, ctx.height)

    const { material, u } = buildMaterial()
    this.material = material
    this.u = u
    const quad = new THREE.Mesh(this.geometry, material)
    quad.frustumCulled = false
    this.scene.add(quad)

    this.post = new THREE.PostProcessing(ctx.renderer)
    this.post.outputColorTransform = false
    this.scenePass = pass(this.scene, this.camera)
    const image: N = this.scenePass.getTextureNode('output').rgb
    this.bloomNode = bloom(vec4(image, 1), 0.3, 0.45, 0.8)
    // Bright lines saturate towards white instead of clipping.
    const lit = vec3(1).sub(exp(image.add(this.bloomNode.rgb).mul(this.exposure).negate()))
    this.post.outputNode = vec4(sRGBTransferOETF(lit), 1)
  }

  /** Dragging sideways folds, dragging up zooms in. */
  private frameShape(dt: number) {
    const { p, u, drag } = this
    drag.update(dt, { sensitivity: p.num('dragSensitivity'), limitX: 1.5, limitY: 1 })
    const fold = degToRad(clampNumber(p.num('fold') + drag.x * 110, MIN_FOLD, MAX_FOLD))
    const sides = Number(p.str('sides')) || 3
    const apothem = 0.5 / Math.tan(Math.PI / sides)
    u.sector.value = (Math.PI * 2) / sides
    u.apothem.value = apothem
    u.fold.value = fold
    u.detail.value = p.num('detail')

    // Tips move out as the shape folds; dividing by their reach keeps it framed.
    const grown = Math.min(1, p.num('detail'))
    const tip = (Math.sin(fold * grown) * 0.5) / (1 + Math.cos(fold * grown))
    const reach = Math.max(0.5 / Math.sin(Math.PI / sides), apothem + tip)
    const unit = reach / (p.num('size') * 2 ** (drag.y * 2))
    // Measured along the shorter side, so it also fits a tall window.
    const short = Math.min(this.width, this.height)
    const x = (unit * this.width) / short
    const y = (unit * this.height) / short
    const c = Math.cos(this.spin)
    const s = Math.sin(this.spin)
    u.axisX.value.set(c * x, s * x)
    u.axisY.value.set(-s * y, c * y)
    u.pixel.value = (2 * unit) / short
  }

  update(frame: SceneFrame) {
    const { p, u } = this
    const { dt } = frame
    p.set(frame.params)
    this.flash = Math.max(this.flash * Math.exp(-dt / 0.25), p.num('flash'))
    if (!p.bool('paused')) {
      this.spin = (this.spin + dt * p.num('spinSpeed')) % (Math.PI * 2)
      u.flow.value += dt * p.num('flowSpeed')
      u.echoPhase.value = (u.echoPhase.value + dt * p.num('echoSpeed')) % 1
    }
    this.frameShape(dt)

    u.flash.value = this.flash
    u.lineWidth.value = p.num('lineWidth')
    u.lineGlow.value = p.num('lineGlow')
    u.echoes.value = p.num('echoes')
    u.echoSpacing.value = p.num('echoSpacing')
    u.fillAmount.value = p.num('fillAmount')
    u.fillScale.value = p.num('fillScale')
    u.veins.value = p.num('veins')
    const hue = p.num('hueShift')
    u.line.value.set(p.str('lineColor')).offsetHSL(hue, 0, 0)
    u.deep.value.set(p.str('deepColor')).offsetHSL(hue, 0, 0)
    u.mid.value.set(p.str('midColor')).offsetHSL(hue, 0, 0)
    u.bright.value.set(p.str('brightColor')).offsetHSL(hue, 0, 0)
    this.bloomNode.strength.value = p.num('bloomStrength')
    this.bloomNode.radius.value = p.num('bloomRadius')
    this.exposure.value = p.num('exposure')
    this.post.render()
  }

  resize(width: number, height: number) {
    this.width = Math.max(1, width)
    this.height = Math.max(1, height)
  }

  action(key: string) {
    if (key === 'resetView') this.drag.reset()
  }

  pointer(event: ScenePointerEvent) {
    this.drag.pointer(event)
  }

  dispose() {
    this.scenePass.dispose()
    this.bloomNode.dispose()
    this.post.dispose()
    this.geometry.dispose()
    this.material.dispose()
  }
}

export function createScene(ctx: SceneContext): SceneInstance {
  return new KochBloom(ctx)
}
