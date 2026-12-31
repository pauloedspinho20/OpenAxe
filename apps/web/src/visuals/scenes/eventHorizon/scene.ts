/**
 * Event Horizon - a black hole drawn by following light backwards from the
 * camera. Lengths are in horizon radii (the Schwarzschild radius is 1).
 *
 * A photon's path obeys x'' = -1.5 h² x / r⁵, where h = |x × x'| stays constant
 * along it. That one equation gives the shadow (2.6 radii wide, not 1), the
 * photon ring and the far side of the disk folded over the top; none of them is
 * drawn separately. The disk is a flat sheet of gas at y = 0, shaded wherever a
 * path crosses it, with the orbital speed, Doppler and gravity shifts of gas on
 * a circular orbit.
 */
import * as THREE from 'three/webgpu'
import {
  Break,
  Fn,
  If,
  Loop,
  atan,
  cos,
  cross,
  dot,
  exp,
  float,
  fract,
  length,
  max,
  mix,
  mx_fractal_noise_float,
  mx_noise_float,
  mx_worley_noise_float,
  normalize,
  pass,
  positionGeometry,
  pow,
  sRGBTransferOETF,
  sin,
  smoothstep,
  sqrt,
  uniform,
  varying,
  vec3,
  vec4,
} from 'three/tsl'
import { bloom } from 'three/addons/tsl/display/BloomNode.js'

import { DragOffset } from '../../engine/dragOffset'
import { ParamReader } from '../../sceneParams'
import type { SceneContext, SceneFrame, SceneInstance, ScenePointerEvent } from '../../types'
import { eventHorizon } from './definition'

/* eslint-disable @typescript-eslint/no-explicit-any */
// TSL node types are too dynamic for useful static typing here.
type N = any

const { degToRad, clamp } = THREE.MathUtils

/** Spin units before the gas pattern is replaced, so shear never winds it up. */
const PATTERN_LIFE = 14

function createUniforms() {
  return {
    eye: uniform(new THREE.Vector3(0, 0, 19)),
    /** Camera axes, scaled so that `right * ndc.x + up * ndc.y + ahead` is a ray. */
    right: uniform(new THREE.Vector3(1, 0, 0)),
    up: uniform(new THREE.Vector3(0, 1, 0)),
    ahead: uniform(new THREE.Vector3(0, 0, -1)),
    innerEdge: uniform(2.6),
    outerEdge: uniform(9.5),
    density: uniform(1),
    streaks: uniform(0.75),
    beaming: uniform(0.55),
    lensing: uniform(1),
    spin: uniform(0),
    glow: uniform(1.5),
    hot: uniform(new THREE.Color()),
    warm: uniform(new THREE.Color()),
    cool: uniform(new THREE.Color()),
    stars: uniform(1),
    dust: uniform(0.8),
  }
}

type Uniforms = ReturnType<typeof createUniforms>

/** Stars and a dusty band, by direction only. */
function skyColor(u: Uniforms, dir: N): N {
  const field = (scale: number, size: number) => {
    const point = smoothstep(size, 0, mx_worley_noise_float(dir.mul(scale)))
    // Most cells stay dark; a slow noise decides which ones light up.
    const chosen = smoothstep(0.22, 0.6, mx_noise_float(dir.mul(scale * 0.71).add(9.2)))
    return point.mul(point).mul(chosen)
  }
  const warmth = mx_noise_float(dir.mul(17)).mul(0.5).add(0.5)
  const tint = mix(vec3(1, 0.8, 0.62), vec3(0.68, 0.82, 1), warmth)
  const starlight = tint.mul(field(30, 0.075).mul(1.6).add(field(64, 0.09).mul(0.6)))

  const height = dot(dir, normalize(vec3(0.35, 0.86, -0.37)))
  const band = exp(height.mul(height).mul(-9))
  const cloud = mx_fractal_noise_float(dir.mul(2.6).add(4.1), 4).mul(0.5).add(0.5)
  const haze = mix(vec3(0.012, 0.018, 0.045), vec3(0.06, 0.03, 0.05), cloud)
  return starlight.mul(u.stars).add(haze.mul(band.mul(cloud)).mul(u.dust))
}

/** Threads of gas around the disk: noise stretched along the orbit. */
function gasPattern(u: Uniforms, angle: N, radius: N, omega: N): N {
  const layer = (offset: number) => {
    const age = fract(u.spin.div(PATTERN_LIFE).add(offset))
    // Each layer shears for one life around its middle and is invisible at both ends.
    const a = angle.sub(omega.mul(age.sub(0.5)).mul(PATTERN_LIFE)).sub(u.spin.mul(0.1))
    const at = vec3(cos(a).mul(1.7), sin(a).mul(1.7), radius.mul(2.3).add(offset * 31))
    const broad = mx_noise_float(at)
    const fine = mx_noise_float(at.mul(vec3(2.6, 2.6, 3.7)).add(7.7))
    const weight = float(1).sub(age.mul(2).sub(1).abs())
    return broad.mul(0.65).add(fine.mul(0.45)).mul(weight)
  }
  return layer(0).add(layer(0.5))
}

/** Light and opacity where a path crosses the disk at `at`, going along `dir`. */
function diskSample(u: Uniforms, at: N, dir: N): N {
  const r = length(at)
  const edge = smoothstep(u.innerEdge, u.innerEdge.add(0.7), r).mul(
    smoothstep(u.outerEdge, u.outerEdge.mul(0.55), r),
  )
  const omega = pow(r, -1.5).mul(2.4)
  const gas = gasPattern(u, atan(at.z, at.x), r, omega)
  const body = max(float(1).add(gas.mul(u.streaks).mul(2.6)), 0.03)

  // Speed of a circular orbit seen by someone hovering there, as a fraction of light's.
  const speed = sqrt(float(0.5).div(max(r.sub(1), 0.55)))
  const heading = vec3(at.z.negate(), 0, at.x).div(r)
  // The path runs from the eye outwards, so the light itself travels along -dir.
  const doppler = sqrt(float(1).sub(speed.mul(speed))).div(
    float(1).add(speed.mul(dot(heading, dir))),
  )
  const shift = mix(float(1), doppler.mul(sqrt(float(1).sub(float(1).div(r)))).mul(1.25), u.beaming)

  // A thin disk cools outwards as r^-3/4; the shift moves what we see up or down.
  const heat = pow(u.innerEdge.div(r), 0.75).mul(shift)
  const color = mix(u.cool, u.warm, smoothstep(0.25, 0.62, heat)).toVar()
  color.assign(mix(color, u.hot, smoothstep(0.6, 1.15, heat)))

  const light = color.mul(heat.mul(heat)).mul(pow(shift, 2)).mul(body).mul(u.glow)
  const cover = float(1).sub(exp(edge.mul(body).mul(u.density).mul(-1.6)))
  return vec4(light, cover)
}

function buildMaterial(steps: number) {
  const u = createUniforms()
  const ndc = varying(positionGeometry.xy)

  const trace = Fn(() => {
    const pos = vec3(u.eye).toVar()
    const vel = normalize(u.right.mul(ndc.x).add(u.up.mul(ndc.y)).add(u.ahead)).toVar()
    const spinVec = cross(pos, vel)
    const pull = dot(spinVec, spinVec).mul(-1.5).mul(u.lensing)
    const farAway = max(length(u.eye), u.outerEdge).add(2).toVar()

    const color = vec3(0).toVar()
    const clear = float(1).toVar()
    const swallowed = float(0).toVar()

    Loop(steps, () => {
      const r = length(pos).toVar()
      If(r.lessThan(1), () => {
        swallowed.assign(1)
        Break()
      })
      If(r.greaterThan(farAway).and(dot(pos, vel).greaterThan(0)), () => {
        Break()
      })

      // Steps shrink towards the hole, where paths curve most (velocity Verlet).
      const dt = max(r.sub(0.7), 0.12).mul(14 / steps)
      const half = vel.add(pos.mul(pull.div(pow(r, 5))).mul(dt.mul(0.5))).toVar()
      const next = pos.add(half.mul(dt)).toVar()
      const rNext = max(length(next), 0.5)

      If(pos.y.mul(next.y).lessThan(0), () => {
        const at = mix(pos, next, pos.y.div(pos.y.sub(next.y))).toVar()
        const radius = length(at)
        If(radius.greaterThan(u.innerEdge).and(radius.lessThan(u.outerEdge)), () => {
          const gas = diskSample(u, at, normalize(half)).toVar()
          color.addAssign(gas.rgb.mul(gas.a).mul(clear))
          clear.mulAssign(gas.a.oneMinus())
        })
      })

      vel.assign(half.add(next.mul(pull.div(pow(rNext, 5))).mul(dt.mul(0.5))))
      pos.assign(next)
      If(clear.lessThan(0.01), () => {
        Break()
      })
    })

    const sky = skyColor(u, normalize(vel)).mul(swallowed.oneMinus())
    return vec4(color.add(sky.mul(clear)), 1)
  })

  const material = new THREE.MeshBasicNodeMaterial()
  material.vertexNode = vec4(positionGeometry.xy, 0, 1)
  material.fragmentNode = trace()
  material.depthTest = false
  material.depthWrite = false
  material.toneMapped = false
  return { material, u }
}

class EventHorizon implements SceneInstance {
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
  private aspect: number
  private orbit = 0.6
  private kick = 0

  constructor(ctx: SceneContext) {
    this.p = new ParamReader(eventHorizon.params, ctx.params)
    this.drag = new DragOffset(ctx.canvas)
    this.aspect = ctx.width / Math.max(1, ctx.height)

    const { material, u } = buildMaterial(Number(this.p.str('steps')) || 140)
    this.material = material
    this.u = u
    const quad = new THREE.Mesh(this.geometry, material)
    quad.frustumCulled = false
    this.scene.add(quad)

    this.post = new THREE.PostProcessing(ctx.renderer)
    this.post.outputColorTransform = false
    this.scenePass = pass(this.scene, this.camera)
    const image: N = this.scenePass.getTextureNode('output').rgb
    this.bloomNode = bloom(vec4(image, 1), 0.3, 0.4, 0.9)
    // Film-like shoulder: bright gas saturates towards white and never clips.
    const lit = vec3(1).sub(exp(image.add(this.bloomNode.rgb).mul(this.exposure).negate()))
    this.post.outputNode = vec4(sRGBTransferOETF(lit), 1)
  }

  private aim(dt: number) {
    const { p, u, drag } = this
    drag.update(dt, { sensitivity: p.num('dragSensitivity'), limitY: 1 })
    const yaw = this.orbit - drag.x * 2.5
    const pitch = degToRad(clamp(p.num('elevation') - drag.y * 90, -85, 85))
    const eye = u.eye.value
      .set(Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch), Math.cos(pitch) * Math.cos(yaw))
      .multiplyScalar(p.num('distance'))

    const ahead = u.ahead.value.copy(eye).negate().normalize()
    const zoom = Math.tan(degToRad(p.num('fov')) / 2)
    const roll = degToRad(p.num('roll'))
    const right = u.right.value.set(Math.cos(yaw), 0, -Math.sin(yaw)).applyAxisAngle(ahead, roll)
    u.up.value.crossVectors(right, ahead).multiplyScalar(zoom)
    right.multiplyScalar(zoom * this.aspect)
  }

  private render(dt: number) {
    const { p, u } = this
    if (!p.bool('paused')) {
      this.kick = Math.max(this.kick * Math.exp(-dt / 0.4), p.num('spinKick'))
      u.spin.value += dt * (p.num('spinSpeed') + this.kick)
      this.orbit += dt * p.num('orbitSpeed')
    }
    u.innerEdge.value = p.num('innerEdge')
    u.outerEdge.value = Math.max(p.num('outerEdge'), p.num('innerEdge') + 1)
    u.density.value = p.num('density')
    u.streaks.value = p.num('streaks')
    u.beaming.value = p.num('beaming')
    u.lensing.value = p.num('lensing')
    u.glow.value = p.num('glow')
    u.stars.value = p.num('stars')
    u.dust.value = p.num('dust')
    const hue = p.num('hueShift')
    u.hot.value.set(p.str('hotColor')).offsetHSL(hue, 0, 0)
    u.warm.value.set(p.str('warmColor')).offsetHSL(hue, 0, 0)
    u.cool.value.set(p.str('coolColor')).offsetHSL(hue, 0, 0)
    this.bloomNode.strength.value = p.num('bloomStrength')
    this.bloomNode.radius.value = p.num('bloomRadius')
    this.exposure.value = p.num('exposure')
    this.aim(dt)
    this.post.render()
  }

  update(frame: SceneFrame) {
    this.p.set(frame.params)
    this.render(frame.dt)
  }

  resize(width: number, height: number) {
    this.aspect = width / Math.max(1, height)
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
  return new EventHorizon(ctx)
}
