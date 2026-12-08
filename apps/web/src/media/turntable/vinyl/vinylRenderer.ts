/**
 * Adapted from rauchg/vinyl (https://github.com/rauchg/vinyl)
 * Copyright (c) 2026 Guillermo Rauch, MIT License
 *
 * WebGL2 scene: a dark direct-drive style deck, the disc (drawn from groove metadata),
 * and the Baerwald-aligned J-shaped tonearm. World = physics world: origin at the spindle,
 * +x right, +y away from the viewer, +z up, metres.
 */

import * as G from './glUtil'
import type { GlMesh, GlProgram, Mat4, Vec2, Vec3 } from './glUtil'
import { drawLabel } from './vinylLabel'
import { STD_VS, STD_FS, REC_VS, REC_FS, DEPTH_FS, KEY } from './vinylShaders'
import {
  ARM_LE,
  ARM_BETA,
  PIVOT_X,
  PIVOT_Y,
  ALPHA_REST,
  R_DISC,
  R_LOCK,
  R_LEADIN,
  GROOVE_W,
  TAU,
  thetaForRadius,
  stylusXY,
  type VinylGrooveVis,
  type VinylRecordMetadata,
} from './vinylGeometry'

const PIVOT_H = 0.03
const DECK_Z = -0.022
const FLOOR_Z = -0.08
const FOV = (30 * Math.PI) / 180
const SHADOW = 2048
const CB = Math.cos(ARM_BETA)
const SB = Math.sin(ARM_BETA)
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))

// Arm tube: a J-shaped bend from the pivot to the headshell collar, in the arm frame (+x = pivot -> stylus)
const P3: Vec3 = [ARM_LE - 0.04 * CB, 0.04 * SB, -0.0125]
const TUBE = G.bezier(
  [0, 0, 0],
  [0.075 * Math.cos(0.28), 0.075 * Math.sin(0.28), -0.003],
  [P3[0] - 0.075 * CB, P3[1] + 0.075 * SB, -0.0085],
  P3,
  32,
)
const REST_PT = TUBE[20]!
const STROBE: Vec2 = [-0.158, -0.16]
const LAMP: Vec3 = [STROBE[0] + 0.7026 * 0.024, STROBE[1] + 0.7115 * 0.024, -0.013]
const BLACK: Vec3 = [0.012, 0.012, 0.013]
const CHROME: Vec3 = [0.62, 0.63, 0.66]
const AMBER: Vec3 = [1.0, 0.55, 0.12]

export interface VinylRenderState {
  thp: number
  al: number
  zt: number
  zoom: number
  az: number
  el: number
  motor: boolean
  rpm: number
  speed?: number
  loopOuter?: number
  loopInner?: number
  loopEnabled?: boolean
  bare?: boolean
  at?: Vec3
  dist?: number
}

interface RecordRenderInfo {
  rLo: number
  rHi: number
  rows: number
  revEnd: number
  warp: Float32Array
  scr: Float32Array
  nScr: number
  dust: number
  ecc: Vec2
}

interface CameraBasis {
  eye: Vec3
  asp: number
  m: Mat4
  right: Vec3
  up: Vec3
  fwd: Vec3
  vp: Mat4
}

export class VinylRenderer {
  readonly gl: WebGL2RenderingContext
  readonly canvas: HTMLCanvasElement
  private readonly std: GlProgram
  private readonly rec: GlProgram
  private readonly dep: GlProgram
  private readonly m: Record<string, GlMesh>
  private readonly tex: {
    lut: WebGLTexture
    vis: WebGLTexture
    label: WebGLTexture
    shadow: WebGLTexture
  }
  private readonly fbo: WebGLFramebuffer
  private readonly lvp: Mat4
  private info: RecordRenderInfo | null = null
  private cam: CameraBasis | null = null
  private disposed = false

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false })
    if (!gl) throw new Error('WebGL2 is required')
    this.gl = gl
    this.canvas = canvas
    this.std = G.program(gl, STD_VS, STD_FS)
    this.rec = G.program(gl, REC_VS, REC_FS)
    this.dep = G.program(gl, STD_VS, DEPTH_FS)

    const m = (d: Float32Array) => G.mesh(gl, d)
    const L = G.lathe
    const at = (d: Float32Array, x: number, y: number, z = 0): [Float32Array, Vec3] => [
      d,
      [x, y, z],
    ]
    const foot = L(
      [
        [0, FLOOR_Z],
        [0.026, FLOOR_Z],
        [0.028, FLOOR_Z + 0.002],
        [0.028, -0.066],
        [0.024, -0.062],
        [0, -0.062],
      ],
      32,
    )
    const led = L(
      [
        [0.0016, 0],
        [0.0016, 0.0006],
        [0, 0.0006],
      ],
      12,
    )
    const rx = PIVOT_X + REST_PT[0] * Math.cos(ALPHA_REST) - REST_PT[1] * Math.sin(ALPHA_REST)
    const ry = PIVOT_Y + REST_PT[0] * Math.sin(ALPHA_REST) + REST_PT[1] * Math.cos(ALPHA_REST)
    const restZ = PIVOT_H + REST_PT[2] + (0.005 * REST_PT[0]) / ARM_LE - 0.0042

    this.m = {
      floor: m(G.box(-60, -60, FLOOR_Z - 0.02, 60, 60, FLOOR_Z)),
      feet: m(
        G.merge(
          at(foot, -0.15, -0.155),
          at(foot, 0.235, -0.155),
          at(foot, -0.15, 0.155),
          at(foot, 0.235, 0.155),
        ),
      ),
      body: m(G.rbox(-0.185, -0.19, 0.27, 0.19, -0.062, -0.03, 0.014, 0.002)),
      plate: m(G.rbox(-0.183, -0.188, 0.268, 0.188, -0.03, DECK_Z, 0.012, 0.0018)),
      platter: m(
        L(
          [
            [0, -0.0215],
            [0.164, -0.0215],
            [0.1645, -0.0205],
            [0.1645, -0.0072],
            [0.1625, -0.0045],
            [0.1535, -0.0036],
            [0.1535, -0.0025],
            [0, -0.0025],
          ],
          160,
        ),
      ),
      mat: m(
        L(
          [
            [0.1495, -0.0025],
            [0.1495, -0.0013],
            [0, -0.0013],
          ],
          96,
        ),
      ),
      spindle: m(
        L(
          [
            [0.0036, -0.003],
            [0.0036, 0.009],
            [0.003, 0.0108],
            [0.0015, 0.0115],
            [0, 0.0115],
          ],
          24,
        ),
      ),
      edge: m(G.cyl(R_DISC, R_DISC, -0.0013, 0, 128, false)),
      disc: m(G.annulus(0.0036, R_DISC, 56, 192)),
      strobe: m(
        G.merge(
          at(
            L(
              [
                [0.019, DECK_Z],
                [0.019, -0.006],
                [0.0175, -0.0045],
                [0, -0.0045],
              ],
              32,
            ),
            STROBE[0],
            STROBE[1],
          ),
        ),
      ),
      lens: m(G.box(-0.0015, -0.006, -0.018, 0.0015, 0.006, -0.008)),
      buttons: m(
        G.merge(
          G.rbox(-0.139, -0.184, -0.097, -0.158, DECK_Z, DECK_Z + 0.004, 0.003, 0.0008),
          G.rbox(-0.088, -0.186, -0.066, -0.174, DECK_Z, DECK_Z + 0.003, 0.002, 0.0006),
          G.rbox(-0.06, -0.186, -0.038, -0.174, DECK_Z, DECK_Z + 0.003, 0.002, 0.0006),
          G.rbox(-0.125, 0.172, -0.085, 0.1885, DECK_Z, DECK_Z + 0.011, 0.002, 0.001),
          G.rbox(0.13, 0.172, 0.17, 0.1885, DECK_Z, DECK_Z + 0.011, 0.002, 0.001),
        ),
      ),
      pitchKnob: m(G.rbox(0.2335, -0.118, 0.2545, -0.102, DECK_Z, DECK_Z + 0.009, 0.002, 0.001)),
      slot: m(G.rbox(0.2385, -0.17, 0.2495, -0.05, DECK_Z, DECK_Z + 0.0005, 0.002, 0.0002)),
      ledStart: m(G.merge(at(led, -0.132, -0.1635, DECK_Z + 0.004))),
      led33: m(G.merge(at(led, -0.084, -0.18, DECK_Z + 0.003))),
      led45: m(G.merge(at(led, -0.056, -0.18, DECK_Z + 0.003))),
      ledPitch: m(G.merge(at(led, 0.229, -0.11, DECK_Z))),
      tower: m(
        G.merge(
          at(
            L(
              [
                [0.034, DECK_Z],
                [0.034, -0.0195],
                [0.031, -0.018],
                [0.021, -0.018],
                [0.021, 0.008],
                [0.0185, 0.01],
                [0.0185, 0.045],
                [0.017, 0.0465],
                [0, 0.0465],
              ],
              48,
            ),
            PIVOT_X,
            PIVOT_Y,
          ),
          at(
            L(
              [
                [0.0095, DECK_Z],
                [0.0095, -0.012],
                [0.0085, -0.011],
                [0, -0.011],
              ],
              24,
            ),
            PIVOT_X + 0.047,
            PIVOT_Y + 0.012,
          ),
          at(
            L(
              [
                [0.006, DECK_Z],
                [0.006, -0.015],
                [0, -0.015],
              ],
              20,
            ),
            PIVOT_X + 0.042,
            PIVOT_Y - 0.046,
          ),
          at(
            L(
              [
                [0.0035, DECK_Z],
                [0.0035, restZ - 0.003],
                [0.007, restZ - 0.003],
                [0.007, restZ],
                [0, restZ],
              ],
              20,
            ),
            rx,
            ry,
          ),
        ),
      ),
      towerCap: m(
        G.merge(
          at(
            L(
              [
                [0.012, 0.0466],
                [0.012, 0.0476],
                [0, 0.0476],
              ],
              32,
            ),
            PIVOT_X,
            PIVOT_Y,
          ),
          G.tube(
            [
              [PIVOT_X + 0.042, PIVOT_Y - 0.046, -0.016],
              [PIVOT_X + 0.056, PIVOT_Y - 0.058, -0.004],
            ],
            0.0017,
            10,
          ),
        ),
      ),
      tube: m(G.merge(G.tube(TUBE, 0.0042, 20), G.cylX(0.005, -0.054, 0.002))),
      weight: m(
        G.alongX(
          L(
            [
              [0, -0.094],
              [0.016, -0.094],
              [0.0172, -0.0925],
              [0.0172, -0.062],
              [0.016, -0.0605],
              [0, -0.0605],
            ],
            40,
          ),
        ),
      ),
      dial: m(
        G.alongX(
          L(
            [
              [0.0135, -0.0605],
              [0.0135, -0.054],
              [0.0125, -0.053],
              [0, -0.053],
            ],
            40,
          ),
        ),
      ),
      collar: m(
        G.merge(
          at(
            G.alongX(
              L(
                [
                  [0.0042, -0.047],
                  [0.006, -0.047],
                  [0.006, -0.036],
                  [0.0042, -0.036],
                ],
                24,
              ),
            ),
            0,
            0,
            -0.0125,
          ),
          at(G.cyl(0.0014, 0.0014, -0.0122, -0.0116, 10), -0.012, 0.0045),
          at(G.cyl(0.0014, 0.0014, -0.0122, -0.0116, 10), -0.012, -0.0045),
          G.tube(
            [
              [-0.0045, 0, -0.027],
              [0, 0, -0.0297],
            ],
            0.00035,
            8,
          ),
          G.cyl(0.00004, 0.0004, -0.03, -0.0296, 8),
        ),
      ),
      shell: m(
        G.merge(
          G.rbox(-0.037, -0.0095, 0.012, 0.0095, -0.0142, -0.0122, 0.003, 0.0005),
          G.tube(
            [
              [-0.002, 0.009, -0.0132],
              [0.0, 0.022, -0.013],
              [0.002, 0.032, -0.0108],
              [0.003, 0.036, -0.006],
            ],
            0.0013,
            10,
          ),
          G.box(-0.0225, -0.0068, -0.0246, 0.0035, 0.0068, -0.0142),
        ),
      ),
      holder: m(G.box(-0.0075, -0.0052, -0.0272, 0.005, 0.0052, -0.0246)),
    }

    const lutTex = gl.createTexture()
    const visTex = gl.createTexture()
    const labelTex = gl.createTexture()
    const shadowTex = gl.createTexture()
    const fbo = gl.createFramebuffer()
    if (!lutTex || !visTex || !labelTex || !shadowTex || !fbo) {
      throw new Error('Failed to allocate WebGL2 textures/framebuffer')
    }
    this.tex = { lut: lutTex, vis: visTex, label: labelTex, shadow: shadowTex }
    this.fbo = fbo

    gl.bindTexture(gl.TEXTURE_2D, this.tex.shadow)
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.DEPTH_COMPONENT24,
      SHADOW,
      SHADOW,
      0,
      gl.DEPTH_COMPONENT,
      gl.UNSIGNED_INT,
      null,
    )
    for (const [p, v] of [
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
      [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE],
      [gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL],
    ] as const) {
      gl.texParameteri(gl.TEXTURE_2D, p, v)
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.tex.shadow, 0)
    gl.drawBuffers([gl.NONE])
    gl.readBuffer(gl.NONE)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)

    const c: Vec3 = [0.04, 0, -0.02]
    const eye: Vec3 = [c[0] + KEY[0], c[1] + KEY[1], c[2] + KEY[2]]
    this.lvp = G.mul(G.ortho(-0.46, 0.46, -0.46, 0.46, 0.3, 1.7), G.lookAt(eye, c).m)
    this.setLabel('')
    gl.enable(gl.DEPTH_TEST)
  }

  setLabel(title: string, artist?: string): void {
    if (this.disposed) return
    const c = drawLabel(title, artist)
    const gl = this.gl
    gl.bindTexture(gl.TEXTURE_2D, this.tex.label)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    gl.generateMipmap(gl.TEXTURE_2D)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
  }

  setRecord(rec: VinylRecordMetadata, vis: VinylGrooveVis): void {
    if (this.disposed) return
    const gl = this.gl
    const lut = new Float32Array(2048)
    const rLo = R_LOCK - 0.002
    const rHi = R_LEADIN + 0.002
    for (let i = 0; i < 2048; i++) {
      lut[i] = thetaForRadius(rec.rTab, rLo + ((rHi - rLo) * i) / 2047) / TAU
    }
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.bindTexture(gl.TEXTURE_2D, this.tex.lut)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, 2048, 1, 0, gl.RED, gl.FLOAT, lut)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)

    gl.bindTexture(gl.TEXTURE_2D, this.tex.vis)
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.R8,
      vis.cols,
      vis.rows,
      0,
      gl.RED,
      gl.UNSIGNED_BYTE,
      vis.data,
    )
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)

    const warp = new Float32Array(9)
    const scr = new Float32Array(48)
    rec.warp.slice(0, 3).forEach((w, i) => warp.set([w.k, w.amp, w.ph], i * 3))
    rec.scratches.slice(0, 12).forEach((s, i) => scr.set([s.r0, s.r1, s.phi0, s.phi1], i * 4))
    this.info = {
      rLo,
      rHi,
      rows: vis.rows,
      revEnd: rec.thetaEnd / TAU,
      warp,
      scr,
      nScr: Math.min(12, rec.scratches.length),
      dust: rec.condition.dust,
      ecc: rec.ecc,
    }
    const lead = rec.tracks[0]
    this.setLabel(lead?.title ?? 'Untitled', lead?.artist)
  }

  private camera(st: VinylRenderState): CameraBasis {
    const c = this.canvas
    const asp = c.height > 0 ? c.width / c.height : 1
    const z = st.zoom
    const zi = Math.max(0, z)
    const [sx, sy] = stylusXY(st.al)
    const at: Vec3 = st.at ?? [lerp(0.042, sx, zi), lerp(0, sy, zi), lerp(-0.015, 0, zi)]
    const base = Math.max(0.95, (0.95 * 1.5) / asp)
    const dist = st.dist ?? (z >= 0 ? lerp(base, 0.06, z) : base * Math.exp(-0.9 * z))
    const ce = Math.cos(st.el)
    const eye: Vec3 = [
      at[0] + dist * ce * Math.sin(st.az),
      at[1] - dist * ce * Math.cos(st.az),
      at[2] + dist * Math.sin(st.el),
    ]
    const v = G.lookAt(eye, at)
    const basis: CameraBasis = {
      eye,
      asp,
      ...v,
      vp: G.mul(G.perspective(FOV, asp, lerp(0.05, 0.004, zi), 150), v.m),
    }
    this.cam = basis
    return basis
  }

  /** World (x, y) on the horizontal plane at height z under a pointer position. */
  pick(clientX: number, clientY: number, z = 0): Vec2 | null {
    const cam = this.cam
    if (!cam) return null
    const b = this.canvas.getBoundingClientRect()
    if (b.width <= 0 || b.height <= 0) return null
    const t = Math.tan(FOV / 2)
    const nx = (((clientX - b.left) / b.width) * 2 - 1) * t * cam.asp
    const ny = (1 - ((clientY - b.top) / b.height) * 2) * t
    const d: Vec3 = [
      cam.fwd[0] + nx * cam.right[0] + ny * cam.up[0],
      cam.fwd[1] + nx * cam.right[1] + ny * cam.up[1],
      cam.fwd[2] + nx * cam.right[2] + ny * cam.up[2],
    ]
    if (d[2] >= -1e-6) return null
    const k = (z - cam.eye[2]) / d[2]
    return [cam.eye[0] + k * d[0], cam.eye[1] + k * d[1]]
  }

  /** Distance (m) from a point on the arm's plane to the tonearm (tube or headshell), for grabbing it. */
  armDistance(p: Vec2, al: number): number {
    const ca = Math.cos(al)
    const sa = Math.sin(al)
    const [sx, sy] = stylusXY(al)
    let best = Math.hypot(p[0] - sx, p[1] - sy) - 0.02
    for (let i = 8; i < TUBE.length; i++) {
      const pt = TUBE[i]!
      const x = PIVOT_X + pt[0] * ca - pt[1] * sa
      const y = PIVOT_Y + pt[0] * sa + pt[1] * ca
      best = Math.min(best, Math.hypot(p[0] - x, p[1] - y))
    }
    return best
  }

  draw(st: VinylRenderState): void {
    if (this.disposed) return
    const gl = this.gl
    const c = this.canvas
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const w = Math.round(c.clientWidth * dpr)
    const h = Math.round(c.clientHeight * dpr)
    if (w <= 0 || h <= 0) return
    if (c.width !== w || c.height !== h) {
      c.width = w
      c.height = h
    }

    const m = this.m
    const I = G.ident()
    const info = this.info
    const ecc = info ? info.ecc : ([0, 0] as Vec2)
    const cam = this.camera(st)
    const spin = G.Rz(-st.thp)
    const discM = G.chain(spin, G.T(ecc[0], ecc[1], 0))
    const arm = G.chain(
      G.T(PIVOT_X, PIVOT_Y, PIVOT_H),
      G.Rz(st.al),
      G.Ry(-Math.asin(Math.max(-0.2, Math.min(0.2, st.zt / ARM_LE)))),
    )
    const head = G.chain(arm, G.T(ARM_LE, 0, 0), G.Rz(-ARM_BETA))
    const lensM = G.chain(
      G.T(STROBE[0] + 0.7026 * 0.0185, STROBE[1] + 0.7115 * 0.0185, 0),
      G.Rz(0.7917),
    )
    const speed = st.speed ?? 1
    const pitchKnobM = G.T(0, clamp((1 - speed) / 0.5, -1, 1) * 0.048, 0)
    const on = st.motor ? 1 : 0
    const r33 = st.rpm < 40 || st.rpm > 70
    const r45 = st.rpm > 40
    const pitchLocked = Math.abs(speed - 1) < 0.01
    const off: Vec3 = [0, 0, 0]
    const glow = (k: number, col: Vec3 = AMBER): Vec3 => [
      col[0] * 2.2 * k,
      col[1] * 2.2 * k,
      col[2] * 2.2 * k,
    ]

    type DrawItem = [GlMesh, Mat4, Vec3, number, number, number, Vec3]
    const items: DrawItem[] = [
      [m.floor!, I, [0.02, 0.02, 0.022], 0.55, 0, 5, off],
      [m.feet!, I, BLACK, 0.8, 0, 0, off],
      [m.body!, I, BLACK, 0.62, 0, 0, off],
      [m.plate!, I, [0.045, 0.047, 0.052], 0.46, 0.75, 2, off],
      [m.platter!, spin, [0.075, 0.075, 0.08], 0.36, 1, 3, off],
      [m.mat!, spin, [0.01, 0.01, 0.01], 0.9, 0, 0, off],
      [m.spindle!, I, CHROME, 0.14, 1, 1, off],
      [m.strobe!, I, [0.02, 0.02, 0.022], 0.4, 0.5, 0, off],
      [m.lens!, lensM, [0.15, 0.01, 0.01], 0.3, 0, 0, [2.4 * on, 0.16 * on, 0.05 * on]],
      [m.buttons!, I, [0.028, 0.028, 0.03], 0.42, 0.3, 0, off],
      [m.pitchKnob!, pitchKnobM, [0.032, 0.032, 0.035], 0.38, 0.35, 0, off],
      [m.slot!, I, [0.004, 0.004, 0.004], 0.25, 0, 0, off],
      [m.ledStart!, I, [0.05, 0.03, 0.01], 0.3, 0, 0, glow(on)],
      [m.led33!, I, [0.05, 0.03, 0.01], 0.3, 0, 0, glow(r33 ? 1 : 0)],
      [m.led45!, I, [0.05, 0.03, 0.01], 0.3, 0, 0, glow(r45 ? 1 : 0)],
      [
        m.ledPitch!,
        I,
        [0.01, 0.05, 0.02],
        0.3,
        0,
        0,
        glow(pitchLocked ? 1 : 0.18, [0.2, 1.0, 0.35]),
      ],
      [m.tower!, I, [0.02, 0.02, 0.022], 0.38, 0.6, 0, off],
      [m.towerCap!, I, CHROME, 0.16, 1, 0, off],
      [m.tube!, arm, [0.3, 0.3, 0.32], 0.16, 1, 0, off],
      [m.weight!, arm, [0.022, 0.022, 0.024], 0.42, 0.7, 0, off],
      [m.dial!, arm, CHROME, 0.28, 1, 0, off],
      [m.collar!, head, CHROME, 0.2, 1, 0, off],
      [m.shell!, head, [0.014, 0.014, 0.015], 0.4, 0.2, 0, off],
      [m.holder!, head, [0.8, 0.36, 0.05], 0.42, 0, 0, off],
    ]
    if (info) items.push([m.edge!, discM, [0.008, 0.008, 0.008], 0.22, 0, 0, off])

    // 1. Shadow map from the key light
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo)
    gl.viewport(0, 0, SHADOW, SHADOW)
    gl.clear(gl.DEPTH_BUFFER_BIT)
    gl.useProgram(this.dep.p)
    gl.uniformMatrix4fv(this.dep.u.uVP ?? null, false, this.lvp)
    gl.enable(gl.POLYGON_OFFSET_FILL)
    gl.polygonOffset(2, 4)
    for (let i = 1; i < items.length; i++) {
      const item = items[i]!
      gl.uniformMatrix4fv(this.dep.u.uM ?? null, false, item[1])
      gl.bindVertexArray(item[0].vao)
      gl.drawArrays(gl.TRIANGLES, 0, item[0].count)
    }
    gl.disable(gl.POLYGON_OFFSET_FILL)

    // 2. Beauty pass
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, w, h)
    if (st.bare) gl.clearColor(0, 0, 0, 1)
    else gl.clearColor(0.004, 0.004, 0.005, 1)
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
    gl.activeTexture(gl.TEXTURE3)
    gl.bindTexture(gl.TEXTURE_2D, this.tex.shadow)

    const common = (u: Record<string, WebGLUniformLocation | null>) => {
      gl.uniformMatrix4fv(u.uVP ?? null, false, cam.vp)
      gl.uniformMatrix4fv(u.uLVP ?? null, false, this.lvp)
      gl.uniform3fv(u.uEye ?? null, cam.eye)
      gl.uniform1i(u.uShadow ?? null, 3)
      gl.uniform4f(u.uLamp ?? null, LAMP[0], LAMP[1], LAMP[2], on)
    }

    let u = this.std.u
    gl.useProgram(this.std.p)
    common(u)
    gl.uniform2f(u.uPivot ?? null, PIVOT_X, PIVOT_Y)
    const drawItems = st.bare ? items.slice(1) : items
    for (const [meshItem, M, col, rough, metal, mode, emis] of drawItems) {
      gl.uniformMatrix4fv(u.uM ?? null, false, M)
      gl.uniform3fv(u.uCol ?? null, col)
      gl.uniform3fv(u.uEmis ?? null, emis)
      gl.uniform1f(u.uRough ?? null, rough)
      gl.uniform1f(u.uMetal ?? null, metal)
      gl.uniform1i(u.uMode ?? null, mode)
      gl.bindVertexArray(meshItem.vao)
      gl.drawArrays(gl.TRIANGLES, 0, meshItem.count)
    }

    if (!info) return
    u = this.rec.u
    gl.useProgram(this.rec.p)
    common(u)
    gl.uniformMatrix4fv(u.uM ?? null, false, discM)
    gl.uniform3fv(u.uWarp ?? null, info.warp)
    gl.uniform4fv(u.uScr ?? null, info.scr)
    gl.uniform1i(u.uNScr ?? null, info.nScr)
    gl.uniform1f(u.uRLo ?? null, info.rLo)
    gl.uniform1f(u.uRHi ?? null, info.rHi)
    gl.uniform1f(u.uRows ?? null, info.rows)
    gl.uniform1f(u.uRevEnd ?? null, info.revEnd)
    gl.uniform1f(u.uW ?? null, GROOVE_W)
    gl.uniform1f(u.uDust ?? null, info.dust)
    gl.uniform3f(u.uLoop ?? null, st.loopOuter ?? 0, st.loopInner ?? 0, st.loopEnabled ? 1 : 0)

    const textures: [string, WebGLTexture][] = [
      ['uLut', this.tex.lut],
      ['uVis', this.tex.vis],
      ['uLabel', this.tex.label],
    ]
    textures.forEach(([name, tex], i) => {
      gl.activeTexture(gl.TEXTURE0 + i)
      gl.bindTexture(gl.TEXTURE_2D, tex)
      gl.uniform1i(u[name] ?? null, i)
    })
    const discMesh = m.disc!
    gl.bindVertexArray(discMesh.vao)
    gl.drawArrays(gl.TRIANGLES, 0, discMesh.count)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    const gl = this.gl
    for (const meshItem of Object.values(this.m)) {
      gl.deleteVertexArray(meshItem.vao)
      gl.deleteBuffer(meshItem.buf)
    }
    gl.deleteProgram(this.std.p)
    gl.deleteProgram(this.rec.p)
    gl.deleteProgram(this.dep.p)
    gl.deleteTexture(this.tex.lut)
    gl.deleteTexture(this.tex.vis)
    gl.deleteTexture(this.tex.label)
    gl.deleteTexture(this.tex.shadow)
    gl.deleteFramebuffer(this.fbo)
  }
}
