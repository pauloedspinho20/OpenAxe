/**
 * Cloud Lab — Three.js TSL / WebGPU volumetric cloud raymarcher ported from
 * Lovis Odin's Cloud Lab (MIT).
 *
 *   fullscreen triangle -> AABB volume intersection -> airflow advection ->
 *   3D ellipsoid scaffold + tileable 3D lattice/Worley cellular erosion ->
 *   multi-order Henyey-Greenstein scattering & shadow ray taps ->
 *   crepuscular light shafts + sky dome + Lovis film curve + Bloom
 */
import * as THREE from 'three/webgpu'
import {
  Break,
  Continue,
  Fn,
  If,
  Loop,
  abs,
  atan,
  clamp,
  cos,
  dot,
  exp,
  exp2,
  float,
  fract,
  length,
  max,
  min,
  mix,
  normalize,
  pass,
  positionGeometry,
  pow,
  screenCoordinate,
  sin,
  smoothstep,
  sqrt,
  step,
  texture3D,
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
import { buildFormTexture, createCellsTexture } from './forms'
import { type CloudId, getCloudSpec, getLightingSpec } from './library'

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any

const DEG = Math.PI / 180

const num = (v: unknown, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback

function rotateHueRgb(
  rgb: readonly [number, number, number],
  turns: number,
): [number, number, number] {
  if (turns === 0) return [rgb[0], rgb[1], rgb[2]]
  // Rotate hue in linear space by preserving luminance/intensity scale.
  const peak = Math.max(rgb[0], rgb[1], rgb[2], 1e-4)
  const c = new THREE.Color().setRGB(
    rgb[0] / peak,
    rgb[1] / peak,
    rgb[2] / peak,
    THREE.LinearSRGBColorSpace,
  )
  const hsl = { h: 0, s: 0, l: 0 }
  c.getHSL(hsl, THREE.SRGBColorSpace)
  c.setHSL((((hsl.h + turns) % 1) + 1) % 1, hsl.s, hsl.l, THREE.SRGBColorSpace)
  return [c.r * peak, c.g * peak, c.b * peak]
}

function sunDirection(bearingDeg: number, elevationDeg: number): [number, number, number] {
  const yaw = bearingDeg * DEG
  const pitch = elevationDeg * DEG
  return [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)]
}

function buildMaterial(
  kind: number,
  maxSteps: number,
  formTex: THREE.Data3DTexture,
  cellsTex: THREE.Data3DTexture,
) {
  const isBlanket = kind === 5 || kind === 7
  const texStrength = kind === 3 ? 0.132 : kind === 2 ? 0.55 : kind === 4 ? 0.305 : 1.0

  const u = {
    eye: uniform(new THREE.Vector3(0, 2, -9)),
    camForward: uniform(new THREE.Vector3(0, 0, 1)),
    camRight: uniform(new THREE.Vector3(1, 0, 0)),
    camUp: uniform(new THREE.Vector3(0, 1, 0)),
    aspect: uniform(16 / 9),
    tanHalfFov: uniform(Math.tan(20.25 * DEG)),

    span: uniform(new THREE.Vector3(11.6, 7.5, 11.6)),
    origin: uniform(new THREE.Vector3(0, 2, 0)),
    offset: uniform(new THREE.Vector3(0, 0, 0)),
    sun: uniform(new THREE.Vector3(0.8, 0.22, 0.55)),
    extinction: uniform(36),
    erosion: uniform(1.38),
    seconds: uniform(0),
    flow: uniform(new THREE.Vector3(0.36, 0.55, 0.32)),

    zenith: uniform(new THREE.Vector3(0.009, 0.061, 0.185)),
    horizon: uniform(new THREE.Vector3(0.96, 0.69, 0.49)),
    below: uniform(new THREE.Vector3(0.047, 0.121, 0.248)),
    direct: uniform(new THREE.Vector3(4.84, 2.27, 0.89)),
    sky: uniform(new THREE.Vector3(0.24, 0.37, 0.65)),
    bounce: uniform(new THREE.Vector3(0.089, 0.105, 0.152)),
    halo: uniform(0.92),
    scattering: uniform(1.0),
    rays: uniform(1.0),
    haze: uniform(1.04),
    exposure: uniform(0.0),
    frameJitter: uniform(0),
  }

  const noise3 = (p: N): N => texture3D(cellsTex, p.add(u.offset), 0)
  const coord = (p: N): N => p.sub(u.origin).div(u.span).add(0.5)
  const mask = (d: N): N => smoothstep(-0.018, 0.181, d)
  const cell = (a: N): N => dot(a.gba, vec3(0.64, 0.265, 0.095)).sub(0.485)
  const macro = (p: N): N => texture3D(formTex, coord(p), 0).x.sub(0.5).mul(1.68)

  const forwardPhase = (mu: N, g: number): N => {
    const d = float(1 + g * g).sub(mu.mul(2 * g))
    return float(1 - g * g).div(d.mul(sqrt(max(d, 1e-4))))
  }

  const advect = (p: N): N => {
    const h = coord(p).y
    const t = u.seconds.mul(0.018)
    const drift = isBlanket ? t.mul(1.6) : sin(t).mul(0.84)
    const qx0 = p.x.sub(u.flow.x.mul(drift).mul(h.mul(h).add(0.1)))
    const spinBase = u.flow.z
      .mul(kind === 6 ? 0.74 : 0.23)
      .mul(sin(t.mul(0.86)))
      .mul(h.mul(0.7).add(0.4))
    const spin =
      kind === 6 ? spinBase.add(sin(u.seconds.mul(0.007).add(p.y.mul(0.25))).mul(0.074)) : spinBase
    const cs = cos(spin)
    const sn = sin(spin)
    const rx = qx0.mul(cs).sub(p.z.mul(sn))
    const rz = qx0.mul(sn).add(p.z.mul(cs))
    const q1 = vec3(rx, p.y, rz)
    const w = noise3(q1.mul(0.126).add(vec3(-0.0011, -0.00053, 0.00034).mul(u.seconds)))
    const billow = sin(t.mul(1.27).add(rx.mul(0.54)).add(rz.mul(0.75))).sub(
      sin(rx.mul(0.54).add(rz.mul(0.75))),
    )
    const layer = kind === 3 ? 0.33 : kind === 4 ? -0.52 : 1.0
    const dy = float(layer)
      .mul(u.flow.y)
      .mul(sin(t.mul(1.67)).mul(w.r.add(0.5)).mul(0.22).add(billow.mul(0.142)))
      .mul(smoothstep(0.05, 0.52, h))
    const eddyAmt = float(texStrength).mul(
      u.flow.z
        .mul(sin(t.mul(0.68)))
        .mul(0.21)
        .add(0.174),
    )
    const q2 = vec3(
      rx.add(w.r.sub(0.5).mul(eddyAmt)).add(sin(u.seconds.mul(0.017).add(p.y.mul(0.8))).mul(0.09)),
      p.y
        .sub(dy)
        .add(w.g.sub(0.5).mul(eddyAmt))
        .add(
          isBlanket
            ? sin(rx.mul(0.43).add(rz.mul(0.13)).add(u.seconds.mul(0.002))).mul(0.34)
            : float(0),
        ),
      rz.add(w.b.sub(0.5).mul(eddyAmt)),
    )
    const edge = abs(coord(p).sub(0.5))
    const wall = isBlanket ? edge.y : max(max(edge.x, edge.y), edge.z)
    return mix(q2, p, smoothstep(0.396, 0.499, wall))
  }

  // Family-specific cloud structure + cellular erosion (from volume.glsl).
  const structure = (p: N, fine: boolean): N => {
    const m = noise3(p.mul(0.077))
    const a = noise3(p.mul(0.147).add(m.brg.sub(0.5).mul(0.064)))
    const b = noise3(p.mul(0.359).add(a.rab.sub(0.5).mul(0.046)))
    const c = noise3(p.mul(0.782).add(b.rga.sub(0.5).mul(0.041)))

    let d: N
    if (kind === 2) {
      // Cirrus ice streamers
      const curve = sin(p.x.mul(0.75).add(p.z.mul(0.48)).add(u.offset.z.mul(4)))
        .mul(0.24)
        .add(sin(p.z.mul(0.8)).mul(0.27))
      const pos = p.sub(
        vec3(0, curve.add(p.x.mul(0.13)).sub(p.x.mul(p.x).mul(0.019)), p.x.mul(0.21)),
      )
      const tails = noise3(pos.mul(vec3(0.052, 0.61, 0.239)).add(m.rga.sub(0.5).mul(0.069)))
      const fibres = noise3(pos.mul(vec3(0.076, 1.41, 0.61)).add(tails.rgb.sub(0.5).mul(0.041)))
      const lines = tails.r
        .sub(0.5)
        .mul(0.48)
        .add(cell(tails).mul(0.26))
        .add(cell(fibres).mul(0.18))
        .add(fibres.r.sub(0.5).mul(0.16))
      d = macro(pos.add(m.brg.sub(0.5).mul(0.31)))
        .mul(0.44)
        .add(u.erosion.mul(lines))
        .sub(0.131)
    } else if (kind === 3) {
      // Lenticular wave lenses
      const qy = p.y
        .add(p.x.mul(p.x).mul(0.019))
        .add(p.z.mul(p.z).mul(0.01))
        .add(sin(p.x.mul(1.72).add(u.offset.y.mul(6))).mul(0.032))
      const q = vec3(p.x, qy, p.z)
      d = macro(q.add(a.rgb.sub(0.5).mul(0.09))).add(
        u.erosion.mul(m.r.sub(0.5).mul(0.079).add(cell(b).mul(0.049)).add(cell(c).mul(0.033))),
      )
    } else if (kind === 4) {
      // Mammatus pouches
      d = macro(p.add(m.gbr.sub(0.5).mul(0.235)).add(a.rgb.sub(0.5).mul(0.133)))
        .add(m.r.sub(0.5).mul(0.25))
        .add(u.erosion.mul(cell(a).mul(0.106).add(cell(b).mul(0.06)).add(cell(c).mul(0.053))))
    } else {
      const q = p.add(a.rbg.sub(0.5).mul(0.49)).add(m.gbr.sub(0.5).mul(0.28))
      d = macro(q)
      if (kind === 6) {
        // Supercell mesocyclone
        const axis = p.xz.sub(vec2(p.y.mul(0.24).sub(1.04), -0.23)).add(m.gb.sub(0.5).mul(0.44))
        const radius = length(axis.mul(vec2(0.96, 1.14)))
        const spin = atan(axis.y, axis.x).add(u.offset.x.mul(6.283185))
        const band = p.y
          .add(radius.mul(0.17))
          .add(sin(spin.mul(2).add(radius.mul(0.61))).mul(0.39))
          .add(m.r.sub(0.5).mul(0.49))
        const shelf = float(0.32).sub(abs(fract(band.mul(0.81).add(sin(spin).mul(0.13))).sub(0.5)))
        const wall = float(1.67)
          .add(p.y.mul(0.96))
          .add(sin(band.mul(4.9)).mul(0.79))
          .add(sin(spin.mul(3).sub(p.y)).mul(0.63))
          .add(a.g.sub(0.5).mul(0.53))
          .sub(radius)
        const lathe = min(min(wall, shelf.mul(0.65)), min(p.y.sub(1.27), float(6.2).sub(p.y)))
        d = max(d.sub(0.28), lathe.mul(2.32))
          .add(a.r.sub(0.5).mul(0.38))
          .add(
            u.erosion.mul(
              cell(b).mul(0.28).add(cell(c).mul(0.182)).add(b.r.sub(0.5).mul(0.21)).sub(0.018),
            ),
          )
      } else {
        if (kind === 7) {
          const seaLvl = float(1.26).add(m.r.sub(0.5).mul(1.22)).add(cell(a).mul(0.91)).sub(p.y)
          d = max(d, min(seaLvl, p.y.add(0.6)))
        }
        if (kind === 1) {
          const ice = noise3(p.mul(vec3(0.038, 0.58, 0.21)).add(a.grb.sub(0.5).mul(0.044)))
          d = d.add(
            smoothstep(7.0, 8.3, p.y).mul(ice.r.sub(0.5).mul(0.53).add(cell(ice).mul(0.39))),
          )
        }
        d = d
          .add(m.r.sub(0.5).mul(0.58))
          .add(cell(a).mul(0.52))
          .add(a.r.sub(0.5).mul(0.23))
          .add(
            u.erosion.mul(
              cell(b).mul(0.43).add(cell(c).mul(0.275)).add(b.r.sub(0.5).mul(0.24)).sub(0.045),
            ),
          )

        if (kind === 0) {
          // Cumulus entrained air clefts + flat condensation base
          const axX = float(0.48).add(sin(p.z.mul(1.8).add(u.offset.y.mul(5))).mul(0.27))
          const axY = float(1.99)
            .add(sin(p.z.mul(1.47).add(0.3)).mul(0.24))
            .add(p.x.mul(0.15))
          const gap = p.xy
            .sub(vec2(axX, axY))
            .add(m.br.sub(0.5).mul(0.57))
            .add(a.rb.sub(0.5).mul(0.33))
          const ch = length(gap.mul(vec2(0.91, 1.24)))
            .sub(0.54)
            .sub(sin(p.z.mul(2.1).add(u.offset.x.mul(6))).mul(0.18))
          const cleft = length(
            vec2(
              p.y.sub(axY).add(a.g.sub(0.5).mul(0.26)),
              p.z.sub(p.x.mul(0.6)).add(m.r.sub(0.5).mul(0.34)),
            ),
          ).sub(0.48)
          d = min(
            d,
            min(ch, cleft)
              .add(a.r.sub(0.5).mul(0.56))
              .add(cell(b).mul(0.31))
              .add(cell(c).mul(0.17)),
          )
          d = min(d, p.y.add(0.095).add(m.g.sub(0.5).mul(0.18)).add(cell(b).mul(0.11)))
        } else {
          d = min(d, p.y.add(0.08).add(m.g.sub(0.5).mul(0.14)).add(cell(b).mul(0.15)))
        }
      }
    }

    if (fine) {
      const scroll = vec3(-0.0031, -0.0018, 0.00048).mul(u.seconds)
      const bp =
        kind === 2
          ? vec3(
              p.x.mul(0.082),
              p.y
                .sub(
                  sin(p.x.mul(0.75).add(p.z.mul(0.48)).add(u.offset.z.mul(4)))
                    .mul(0.24)
                    .add(p.x.mul(0.13))
                    .sub(p.x.mul(p.x).mul(0.019)),
                )
                .mul(1.73),
              p.z.mul(0.62),
            )
          : p
      const fa = noise3(bp.mul(1.48).add(scroll))
      const fb = noise3(bp.mul(3.84).add(fa.brg.sub(0.5).mul(0.047)).add(scroll.mul(1.72)))
      const ripple = cell(fa).mul(0.207).add(fa.r.sub(0.5).mul(0.101)).add(cell(fb).mul(0.096))
      d = d.add(u.erosion.mul(ripple).mul(texStrength))
    }

    // Soft box wall fade
    const edge = abs(coord(p).sub(0.5))
    const wall = isBlanket ? edge.y : max(max(edge.x, edge.z), edge.y)
    return mix(d, float(-0.5), smoothstep(0.44, 0.498, wall))
  }

  // Cheap coarse density estimator for shadow & sky-visibility taps.
  const cheapDensity = (p: N): N => {
    const base = macro(p)
    const m = noise3(p.mul(0.11))
    const d = base.add(m.r.sub(0.5).mul(0.42)).add(cell(m).mul(0.28).mul(u.erosion))
    const edge = abs(coord(p).sub(0.5))
    const wall = isBlanket ? edge.y : max(max(edge.x, edge.z), edge.y)
    return mask(mix(d, float(-0.5), smoothstep(0.44, 0.498, wall)))
  }

  const skyLight = (ray: N, mu: N) => {
    const y = ray.y.add(0.047)
    const fall = sqrt(y.mul(y).add(0.0009))
    const high = mix(u.zenith, u.horizon, exp(fall.mul(-9.1)))
    const low = mix(u.below, u.horizon, exp(fall.mul(-6.5)))
    const baseSky = mix(low, high, smoothstep(-0.09, 0.06, y))
    const a = max(float(0), float(1).sub(mu))
    const haloColor = u.direct.mul(u.halo)
    const withHalo = baseSky.add(
      haloColor.mul(
        exp(a.mul(-4.9))
          .mul(0.028)
          .add(exp(a.mul(-30)).mul(0.152)),
      ),
    )

    // High-altitude wind-streaked vapour
    const uv = ray
      .mul(vec3(1.16, 5.7, 1.85))
      .add(u.eye.mul(0.011))
      .sub(vec3(u.seconds.mul(0.00027), 0, 0))
    const a0 = noise3(uv.mul(0.51))
    const a1 = noise3(uv.mul(1.45).add(a0.rga.sub(0.5).mul(0.23)))
    const vapour = smoothstep(0.52, 0.81, a0.r.mul(0.62).add(a1.r.mul(0.38)))
    const air = withHalo.add(
      u.direct
        .mul(0.33)
        .add(u.sky)
        .mul(vapour.mul(u.halo.mul(0.018).add(0.028)).mul(exp(abs(y).mul(-9)).mul(0.57).add(0.43))),
    )
    const sunGlow = haloColor.mul(
      exp(a.mul(-170))
        .mul(0.34)
        .add(exp(a.mul(-1470)).mul(1.5))
        .add(exp(a.mul(-14500)).mul(7.0)),
    )
    const isMoon = float(1).sub(smoothstep(0.38, 0.63, u.direct.r))
    const disk = smoothstep(
      float(0.99997).sub(isMoon.mul(0.000076)),
      float(0.999984).sub(isMoon.mul(0.000076)),
      mu,
    )
    const bg = air.add(sunGlow).add(u.direct.mul(disk.mul(42)))
    return { bg, air }
  }

  const intersect = (p: N, rd: N) => {
    const invRd = mix(vec3(-1), vec3(1), step(0, rd)).div(max(abs(rd), vec3(1e-6)))
    const box = isBlanket ? vec3(120, u.span.y, 120) : u.span
    const loA = u.origin.sub(box.mul(0.5)).sub(p).mul(invRd)
    const hiB = u.origin.add(box.mul(0.5)).sub(p).mul(invRd)
    const lo = min(loA, hiB)
    const hi = max(loA, hiB)
    const t0 = max(float(0), max(lo.x, max(lo.y, lo.z)))
    const t1 = min(hi.x, min(hi.y, hi.z))
    return vec2(t0, t1)
  }

  const film = (x: N): N => {
    const scaled = x.mul(exp2(u.exposure))
    const numV = scaled.mul(scaled.mul(1.32).add(0.159))
    const denV = scaled.mul(scaled.mul(1.32).add(0.95)).add(0.224)
    return pow(max(numV.div(denV), vec3(0)), vec3(0.48))
  }

  const vNdc = varying(positionGeometry.xy)

  const fragment = Fn(() => {
    const rd = normalize(
      u.camForward
        .add(u.camRight.mul(vNdc.x.mul(u.aspect).mul(u.tanHalfFov)))
        .add(u.camUp.mul(vNdc.y.mul(u.tanHalfFov))),
    )
    const mu = clamp(dot(rd, u.sun), -1, 1)
    const { bg, air } = skyLight(rd, mu)

    const jitter = fract(
      fract(dot(screenCoordinate.xy, vec2(0.06711056, 0.00583715)))
        .mul(52.982)
        .add(u.frameJitter),
    )

    const bounds = intersect(u.eye, rd)
    const limit = isBlanket
      ? float(40)
      : max(length(u.origin.sub(u.eye)).add(length(u.span).mul(0.54)), float(1))
    const tEnd = isBlanket ? min(bounds.y, limit) : bounds.y

    const phase = float(0.22)
      .add(forwardPhase(mu, 0.64).mul(0.335))
      .add(forwardPhase(mu, 0.89).mul(0.043))
      .add(forwardPhase(mu, -0.28).mul(0.13))

    const T = float(1).toVar()
    const sum = vec3(0).toVar()
    const first = float(0).toVar()
    const t = bounds.x.toVar()
    const marchSpan = max(tEnd.sub(bounds.x), float(0.01))
    const baseStep = max(marchSpan.div(float(maxSteps)), float(0.045))

    If(tEnd.greaterThan(bounds.x), () => {
      Loop(maxSteps, () => {
        If(t.greaterThanEqual(tEnd).or(T.lessThan(0.008)), () => {
          Break()
        })

        const ds = baseStep
          .mul(
            float(0.65)
              .add(smoothstep(0, 1.0, t).mul(0.35))
              .add(t.mul(0.025)),
          )
          .toVar()
        const samplePos = u.eye.add(rd.mul(t.add(jitter.mul(ds))))
        const p = advect(samplePos)
        const coarse = macro(p)

        // Skip empty air cleanly for isolated clouds
        If(
          float(isBlanket ? 0 : 1)
            .greaterThan(0.5)
            .and(coarse.lessThan(-0.62)),
          () => {
            t.addAssign(ds.mul(1.6))
            Continue()
          },
        )

        const d = structure(p, true)
        const k = mask(d)

        If(k.greaterThan(0.0005), () => {
          // 5-tap exponentially spaced sun optical depth + sky cone ambient occlusion
          const s0 = cheapDensity(p.add(u.sun.mul(0.16)))
          const s1 = cheapDensity(p.add(u.sun.mul(0.42)))
          const s2 = cheapDensity(p.add(u.sun.mul(0.95)))
          const s3 = cheapDensity(p.add(u.sun.mul(2.1)))
          const s4 = cheapDensity(p.add(u.sun.mul(4.2)))
          const tau = k
            .mul(0.025)
            .add(s0.mul(0.11))
            .add(s1.mul(0.21))
            .add(s2.mul(0.38))
            .add(s3.mul(0.62))
            .add(s4.mul(0.95))
            .mul(u.extinction)

          const skyCover = cheapDensity(p.add(vec3(0, 0.55, 0)))
            .mul(0.55)
            .add(cheapDensity(p.add(vec3(0, 1.85, 0))).mul(0.45))
          const openSky = exp(skyCover.mul(-3.2))
          const lowerCover = cheapDensity(p.add(vec3(0, -0.65, 0)))
          const openBelow = exp(lowerCover.mul(-3.2))

          const h = clamp(p.y.add(0.22).div(max(u.origin.y.mul(2.2), float(0.5))), 0, 1)
          const beam = phase.mul(exp(tau.negate()))
          const multiple = float(0.406)
            .add(mu.mul(0.103))
            .mul(exp(tau.mul(-0.32)))
            .add(
              float(0.221)
                .add(mu.mul(0.02))
                .mul(exp(tau.mul(-0.094))),
            )
            .add(exp(tau.mul(-0.034)).mul(0.068))

          const baseLight = kind === 4 ? 1.06 : kind === 6 ? 0.73 : 0.24
          const fill = u.sky
            .mul(
              float(0.045)
                .add(h.mul(0.095))
                .add(openSky.mul(float(0.18).add(h.mul(0.36)))),
            )
            .add(u.bounce.mul(float(0.245).add(float(1).sub(h).mul(0.19))))
            .add(
              u.bounce
                .mul(0.76)
                .add(u.direct.mul(0.041))
                .add(u.sky.mul(0.092))
                .mul(openBelow.mul(baseLight)),
            )

          const back = smoothstep(0.03, 0.91, mu.negate())
          const relief = mix(0.42, 1.0, openSky)
          const shoulder = mix(1.0, relief.mul(0.49).add(0.06), back)

          const light = u.direct
            .mul(beam)
            .add(u.direct.mul(multiple).add(fill).mul(u.scattering))
            .mul(shoulder)

          // Near-field eddy fade when flying inside the cloud
          const nearFade = smoothstep(0.16, 1.35, t)
          const localK = k.mul(mix(0.14, 1.0, nearFade))

          const w = T.mul(float(1).sub(exp(localK.mul(u.extinction).mul(ds).negate())))
          first.addAssign(w.mul(t))
          sum.addAssign(light.mul(w))
          T.subAssign(w)
        })

        t.addAssign(ds)
      })
    })

    const finalT = T.mul(smoothstep(0.008, 0.016, T))
    const travel = first.add(finalT.mul(limit))
    const baseFog = float(1).sub(exp(u.haze.mul(travel).mul(-0.0062)))
    const fog = isBlanket
      ? float(1).sub(
          float(1)
            .sub(baseFog)
            .mul(float(1).sub(smoothstep(7, 38, travel))),
        )
      : baseFog
    const rad = mix(sum, air.mul(float(1).sub(finalT)), fog)
      .add(bg.mul(finalT))
      .toVar()

    // Volumetric crepuscular light shafts in unoccupied air
    const shaftLen = min(float(20), travel)
    If(shaftLen.greaterThan(0.05).and(u.rays.greaterThan(0.005)), () => {
      const occluded = float(0).toVar()
      const shaftSteps = 8
      Loop(shaftSteps, ({ i }) => {
        const q = u.eye.add(rd.mul(shaftLen.mul(float(i).add(jitter).div(shaftSteps))))
        const sunHit = intersect(q, u.sun)
        If(sunHit.y.greaterThan(sunHit.x), () => {
          const sp = advect(q.add(u.sun.mul(sunHit.x.add(0.35))))
          const occ = cheapDensity(sp)
          occluded.addAssign(occ.mul(exp(sunHit.x.mul(-0.09))))
        })
      })
      const path = occluded.mul(shaftLen).div(shaftSteps)
      const strength = u.rays.mul(u.haze).mul(path)
      const forward = pow(max(float(0), mu), float(7))
      rad.mulAssign(
        exp(
          min(
            float(1.2),
            strength.mul(float(0.075).add(forward.mul(0.1))).mul(float(0.66).add(finalT.mul(0.34))),
          ).negate(),
        ),
      )
      rad.addAssign(
        u.direct
          .mul(u.rays)
          .mul(u.haze)
          .mul(float(0.0004).add(forward.mul(0.0065)))
          .mul(max(float(0), shaftLen.sub(path)))
          .mul(exp(path.mul(-0.08))),
      )
    })

    // Subtle lens vignette + Lovis's film curve
    const vig = float(1).sub(dot(vNdc.mul(0.5), vNdc.mul(0.5)).mul(0.38))
    const col = film(rad.mul(vig))
    const dither = jitter.sub(0.5).div(255)
    return vec4(col.add(dither), 1.0)
  })

  const material = new THREE.NodeMaterial()
  material.vertexNode = vec4(positionGeometry.xy, 0, 1)
  material.fragmentNode = fragment()
  material.depthTest = false
  material.depthWrite = false

  return { material, u }
}

class CloudLabScene implements SceneInstance {
  private readonly renderer: THREE.WebGPURenderer
  private readonly canvas: HTMLCanvasElement
  private readonly scene = new THREE.Scene()
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  private readonly geometry: THREE.BufferGeometry
  private readonly material: THREE.NodeMaterial
  private readonly u: ReturnType<typeof buildMaterial>['u']
  private readonly formTex: THREE.Data3DTexture
  private readonly cellsTex: THREE.Data3DTexture
  private readonly post: THREE.PostProcessing
  private readonly scenePass: N
  private readonly bloomNode: N

  private readonly cloudId: CloudId
  private currentSeed: number
  private width: number
  private height: number
  private simTime = 0
  private frameIndex = 0

  private yaw = 0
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

  private readonly camForward = new THREE.Vector3()
  private readonly camRight = new THREE.Vector3()
  private readonly camUp = new THREE.Vector3()
  private readonly worldUp = new THREE.Vector3(0, 1, 0)
  private readonly target = new THREE.Vector3()

  constructor(ctx: SceneContext) {
    this.renderer = ctx.renderer
    this.canvas = ctx.canvas
    this.width = Math.max(ctx.width, 1)
    this.height = Math.max(ctx.height, 1)

    const spec = getCloudSpec(ctx.params.cloud)
    this.cloudId = (
      typeof ctx.params.cloud === 'string' &&
      ctx.params.cloud in
        {
          cumulus: 1,
          cumulonimbus: 1,
          cirrus: 1,
          lenticular: 1,
          mammatus: 1,
          stratocumulus: 1,
          supercell: 1,
          sea: 1,
        }
        ? ctx.params.cloud
        : 'cumulus'
    ) as CloudId
    this.currentSeed = Math.round(num(ctx.params.seed, 18))

    const built = buildFormTexture(this.cloudId, this.currentSeed)
    this.formTex = built.texture
    this.cellsTex = createCellsTexture()

    const maxSteps = Math.max(40, Math.min(112, Math.round(num(ctx.params.steps, 72))))
    const { material, u } = buildMaterial(spec.kind, maxSteps, this.formTex, this.cellsTex)
    this.material = material
    this.u = u
    ;(u.offset.value as THREE.Vector3).set(built.offset[0], built.offset[1], built.offset[2])
    ;(u.span.value as THREE.Vector3).set(spec.span[0], spec.span[1], spec.span[2])
    ;(u.origin.value as THREE.Vector3).set(0, spec.center, 0)
    this.target.set(spec.focus[0], spec.focus[1], spec.focus[2])

    this.geometry = new THREE.BufferGeometry()
    this.geometry.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3),
    )
    const mesh = new THREE.Mesh(this.geometry, this.material)
    mesh.frustumCulled = false
    this.scene.add(mesh)

    this.post = new THREE.PostProcessing(this.renderer)
    this.post.outputColorTransform = false
    this.scenePass = pass(this.scene, this.camera)
    const colorNode = this.scenePass.getTextureNode('output')
    this.bloomNode = bloom(colorNode, 0.16, 0.35, 0.65)
    this.post.outputNode = colorNode.add(this.bloomNode.mul(float(1).sub(clamp(colorNode, 0, 1))))
  }

  async init(params: Readonly<ParamValues>) {
    this.sync(params, 0)
    await this.renderer.compileAsync(this.scene, this.camera)
  }

  resize(width: number, height: number) {
    this.width = Math.max(width, 1)
    this.height = Math.max(height, 1)
  }

  action(key: string) {
    if (key === 'resetView') {
      this.resetting = true
      this.drag.velX = 0
      this.drag.velY = 0
    } else if (key === 'randomizeSeed') {
      this.currentSeed = (((this.currentSeed * 1664525 + 1013904223) >>> 0) % 999) + 1
      const rebuilt = buildFormTexture(this.cloudId, this.currentSeed)
      ;(this.formTex.image.data as Uint8Array).set(rebuilt.texture.image.data as Uint8Array)
      this.formTex.needsUpdate = true
      rebuilt.texture.dispose()
      ;(this.u.offset.value as THREE.Vector3).set(
        rebuilt.offset[0],
        rebuilt.offset[1],
        rebuilt.offset[2],
      )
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

  private updateCamera(dt: number, p: Readonly<ParamValues>) {
    const spec = getCloudSpec(this.cloudId)
    const drag = this.drag
    const h = Math.max(this.canvas.clientHeight, 1)
    if (drag.active && dt > 0) {
      const k = (Math.PI * 1.3) / h
      const tx = THREE.MathUtils.clamp((drag.accX * k) / dt, -8, 8)
      const ty = THREE.MathUtils.clamp((drag.accY * k) / dt, -8, 8)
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

    this.yaw -= drag.velX * dt
    this.dragPitch = THREE.MathUtils.clamp(this.dragPitch + drag.velY * dt, -1.25, 1.25)

    if (this.resetting && dt > 0) {
      const f = 1 - Math.exp(-dt * 5)
      this.dragPitch += (0 - this.dragPitch) * f
      const yawDiff = Math.atan2(Math.sin(-this.yaw), Math.cos(-this.yaw))
      this.yaw += yawDiff * f
      if (Math.abs(this.dragPitch) < 1e-3 && Math.abs(yawDiff) < 1e-3) {
        this.dragPitch = 0
        this.yaw = 0
        this.resetting = false
      }
    }

    if (p.paused !== true && dt > 0) {
      this.yaw += dt * num(p.orbitSpeed, 0.035)
    }

    const aspect = this.width / this.height
    const pitch = THREE.MathUtils.clamp(
      spec.pitch + num(p.elevationOffset, 0) * DEG + this.dragPitch,
      -78 * DEG,
      78 * DEG,
    )
    const framedDist = spec.distance * Math.pow(Math.max(1, 1.53 / aspect), 0.68)
    const dist = Math.max(framedDist * num(p.distanceScale, 1), 0.4)

    // Camera orbits around spec.focus, matching Cloud Lab's orbit() convention (+Z forward at yaw=0).
    const fx = Math.sin(this.yaw) * Math.cos(pitch)
    const fy = Math.sin(pitch)
    const fz = Math.cos(this.yaw) * Math.cos(pitch)
    const eye = this.u.eye.value as THREE.Vector3
    eye.set(this.target.x - dist * fx, this.target.y - dist * fy, this.target.z - dist * fz)

    this.camForward.set(fx, fy, fz).normalize()
    this.camRight.crossVectors(this.camForward, this.worldUp).normalize()
    this.camUp.crossVectors(this.camRight, this.camForward).normalize()
    ;(this.u.camForward.value as THREE.Vector3).copy(this.camForward)
    ;(this.u.camRight.value as THREE.Vector3).copy(this.camRight)
    ;(this.u.camUp.value as THREE.Vector3).copy(this.camUp)
    this.u.aspect.value = aspect
    const fov = THREE.MathUtils.clamp(spec.fov * num(p.fovScale, 1), 18, 100)
    this.u.tanHalfFov.value = Math.tan(fov * 0.5 * DEG)
  }

  private sync(p: Readonly<ParamValues>, dt: number) {
    const spec = getCloudSpec(this.cloudId)
    const lamp = getLightingSpec(p.lighting)
    const u = this.u

    if (p.paused !== true && dt > 0) {
      this.simTime += dt * num(p.wind, 1.4)
    }
    u.seconds.value = this.simTime
    ;(u.flow.value as THREE.Vector3).set(num(p.shear, 0.36), num(p.lift, 0.55), num(p.swirl, 0.32))

    u.extinction.value = spec.extinction * num(p.density, 1.0)
    u.erosion.value = num(p.erosion, 1.38)

    const bearing = lamp.bearing + num(p.sunBearingOffset, 0)
    const elevation = THREE.MathUtils.clamp(lamp.elevation + num(p.sunElevationOffset, 0), -25, 88)
    const [sx, sy, sz] = sunDirection(bearing, elevation)
    ;(u.sun.value as THREE.Vector3).set(sx, sy, sz)

    const hue = num(p.hueShift, 0)
    const setRgb = (target: THREE.Vector3, rgb: readonly [number, number, number]) => {
      const [r, g, b] = rotateHueRgb(rgb, hue)
      target.set(r, g, b)
    }
    setRgb(u.zenith.value as THREE.Vector3, lamp.zenith)
    setRgb(u.horizon.value as THREE.Vector3, lamp.horizon)
    setRgb(u.below.value as THREE.Vector3, lamp.below)
    setRgb(u.direct.value as THREE.Vector3, lamp.direct)
    setRgb(u.sky.value as THREE.Vector3, lamp.sky)
    setRgb(u.bounce.value as THREE.Vector3, lamp.bounce)
    u.halo.value = lamp.halo

    u.scattering.value = num(p.scattering, 1.0)
    u.rays.value = num(p.rays, 1.0)
    u.haze.value = num(p.haze, 1.0) * lamp.mist
    u.exposure.value = num(p.exposure, 0.0)
    u.frameJitter.value = (this.frameIndex * 0.61803398875) % 1
    this.frameIndex++

    this.bloomNode.strength.value = num(p.bloomStrength, 0.16)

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
    this.formTex.dispose()
    this.cellsTex.dispose()
  }
}

export async function createScene(ctx: SceneContext): Promise<SceneInstance> {
  const scene = new CloudLabScene(ctx)
  try {
    await scene.init(ctx.params)
  } catch (error) {
    scene.dispose()
    throw error
  }
  return scene
}
