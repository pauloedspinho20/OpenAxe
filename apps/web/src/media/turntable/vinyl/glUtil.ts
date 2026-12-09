/**
 * Adapted from rauchg/vinyl (https://github.com/rauchg/vinyl)
 * Copyright (c) 2026 Guillermo Rauch, MIT License
 *
 * Minimal WebGL2 helpers: matrices (column-major), meshes (interleaved position + normal), programs.
 */

export type Vec2 = [number, number]
export type Vec3 = [number, number, number]
export type Mat4 = Float32Array

export interface GlMesh {
  vao: WebGLVertexArrayObject
  buf: WebGLBuffer
  count: number
}

export interface GlProgram {
  p: WebGLProgram
  u: Record<string, WebGLUniformLocation | null>
}

export const mul = (a: Mat4, b: Mat4): Mat4 => {
  const o = new Float32Array(16)
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      o[c * 4 + r] =
        (a[r] ?? 0) * (b[c * 4] ?? 0) +
        (a[4 + r] ?? 0) * (b[c * 4 + 1] ?? 0) +
        (a[8 + r] ?? 0) * (b[c * 4 + 2] ?? 0) +
        (a[12 + r] ?? 0) * (b[c * 4 + 3] ?? 0)
    }
  }
  return o
}

export const chain = (...m: Mat4[]): Mat4 => m.reduce(mul)

export const ident = (): Mat4 => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])

export const T = (x: number, y: number, z: number): Mat4 => {
  const m = ident()
  m[12] = x
  m[13] = y
  m[14] = z
  return m
}

export const Rz = (a: number): Mat4 => {
  const m = ident()
  const c = Math.cos(a)
  const s = Math.sin(a)
  m[0] = c
  m[1] = s
  m[4] = -s
  m[5] = c
  return m
}

export const Ry = (a: number): Mat4 => {
  const m = ident()
  const c = Math.cos(a)
  const s = Math.sin(a)
  m[0] = c
  m[2] = -s
  m[8] = s
  m[10] = c
  return m
}

export function perspective(fovy: number, aspect: number, near: number, far: number): Mat4 {
  const f = 1 / Math.tan(fovy / 2)
  const m = new Float32Array(16)
  m[0] = f / aspect
  m[5] = f
  m[10] = (far + near) / (near - far)
  m[11] = -1
  m[14] = (2 * far * near) / (near - far)
  return m
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]

const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]

export const norm = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1
  return [a[0] / l, a[1] / l, a[2] / l]
}

export interface LookAtResult {
  m: Mat4
  right: Vec3
  up: Vec3
  fwd: Vec3
}

/** Returns { m, right, up, fwd } so the same basis can be used for picking rays. */
export function lookAt(eye: Vec3, at: Vec3, upHint: Vec3 = [0, 0, 1]): LookAtResult {
  const f = norm(sub(at, eye))
  const r = norm(cross(f, upHint))
  const u = cross(r, f)
  const m = new Float32Array([
    r[0],
    u[0],
    -f[0],
    0,
    r[1],
    u[1],
    -f[1],
    0,
    r[2],
    u[2],
    -f[2],
    0,
    -(r[0] * eye[0] + r[1] * eye[1] + r[2] * eye[2]),
    -(u[0] * eye[0] + u[1] * eye[1] + u[2] * eye[2]),
    f[0] * eye[0] + f[1] * eye[1] + f[2] * eye[2],
    1,
  ])
  return { m, right: r, up: u, fwd: f }
}

type Vertex6 = [number, number, number, number, number, number]

const tri = (v: number[], a: Vertex6, b: Vertex6, c: Vertex6): void => {
  v.push(...a, ...b, ...c)
}

/** Frustum/cylinder about +z from z0 (radius r0) to z1 (radius r1), with caps. */
export function cyl(
  r0: number,
  r1: number,
  z0: number,
  z1: number,
  seg = 64,
  caps = true,
): Float32Array {
  const v: number[] = []
  const sl = (r0 - r1) / (z1 - z0)
  for (let i = 0; i < seg; i++) {
    const a0 = (i / seg) * 2 * Math.PI
    const a1 = ((i + 1) / seg) * 2 * Math.PI
    const c0 = Math.cos(a0)
    const s0 = Math.sin(a0)
    const c1 = Math.cos(a1)
    const s1 = Math.sin(a1)
    const n0 = norm([c0, s0, sl])
    const n1 = norm([c1, s1, sl])
    const A: Vertex6 = [r0 * c0, r0 * s0, z0, n0[0], n0[1], n0[2]]
    const B: Vertex6 = [r0 * c1, r0 * s1, z0, n1[0], n1[1], n1[2]]
    const C: Vertex6 = [r1 * c1, r1 * s1, z1, n1[0], n1[1], n1[2]]
    const D: Vertex6 = [r1 * c0, r1 * s0, z1, n0[0], n0[1], n0[2]]
    tri(v, A, B, C)
    tri(v, A, C, D)
    if (caps) {
      tri(v, [0, 0, z1, 0, 0, 1], [r1 * c0, r1 * s0, z1, 0, 0, 1], [r1 * c1, r1 * s1, z1, 0, 0, 1])
      tri(
        v,
        [0, 0, z0, 0, 0, -1],
        [r0 * c1, r0 * s1, z0, 0, 0, -1],
        [r0 * c0, r0 * s0, z0, 0, 0, -1],
      )
    }
  }
  return new Float32Array(v)
}

/** Same, but along +x (for tubes). */
export function cylX(r: number, x0: number, x1: number, seg = 24): Float32Array {
  const v = cyl(r, r, x0, x1, seg)
  for (let i = 0; i < v.length; i += 3) {
    const x = v[i] ?? 0
    const y = v[i + 1] ?? 0
    const z = v[i + 2] ?? 0
    v[i] = z
    v[i + 1] = x
    v[i + 2] = y
  }
  return v
}

export function box(
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
): Float32Array {
  const v: number[] = []
  const q = (a: Vec3, b: Vec3, c: Vec3, d: Vec3, n: Vec3) => {
    tri(v, [...a, ...n], [...b, ...n], [...c, ...n])
    tri(v, [...a, ...n], [...c, ...n], [...d, ...n])
  }
  q([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1])
  q([x0, y1, z0], [x1, y1, z0], [x1, y0, z0], [x0, y0, z0], [0, 0, -1])
  q([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0])
  q([x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [0, 1, 0])
  q([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], [1, 0, 0])
  q([x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [-1, 0, 0])
  return new Float32Array(v)
}

/** Flat annulus in the z=0 plane as a polar grid (so it can be warped in the vertex shader). */
export function annulus(r0: number, r1: number, nr = 48, na = 160): Float32Array {
  const v: number[] = []
  const P = (i: number, j: number): Vertex6 => {
    const r = r0 + ((r1 - r0) * i) / nr
    const a = (j / na) * 2 * Math.PI
    return [r * Math.cos(a), r * Math.sin(a), 0, 0, 0, 1]
  }
  for (let i = 0; i < nr; i++) {
    for (let j = 0; j < na; j++) {
      tri(v, P(i, j), P(i + 1, j), P(i + 1, j + 1))
      tri(v, P(i, j), P(i + 1, j + 1), P(i, j + 1))
    }
  }
  return new Float32Array(v)
}

export function mesh(gl: WebGL2RenderingContext, data: Float32Array): GlMesh {
  const vao = gl.createVertexArray()
  const buf = gl.createBuffer()
  if (!vao || !buf) {
    if (vao) gl.deleteVertexArray(vao)
    if (buf) gl.deleteBuffer(buf)
    throw new Error('Failed to allocate WebGL2 vertex buffer/VAO')
  }
  gl.bindVertexArray(vao)
  gl.bindBuffer(gl.ARRAY_BUFFER, buf)
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0)
  gl.enableVertexAttribArray(1)
  gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12)
  gl.bindVertexArray(null)
  return { vao, buf, count: data.length / 6 }
}

export function program(gl: WebGL2RenderingContext, vs: string, fs: string): GlProgram {
  const p = gl.createProgram()
  if (!p) throw new Error('Failed to create WebGL2 program')
  const shaders: WebGLShader[] = []
  try {
    for (const [type, src] of [
      [gl.VERTEX_SHADER, vs],
      [gl.FRAGMENT_SHADER, fs],
    ] as const) {
      const s = gl.createShader(type)
      if (!s) throw new Error('Failed to create WebGL2 shader')
      shaders.push(s)
      gl.shaderSource(s, src)
      gl.compileShader(s)
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(s) ?? 'Unknown shader compile error'
        throw new Error(log)
      }
      gl.attachShader(p, s)
    }
    gl.bindAttribLocation(p, 0, 'aP')
    gl.bindAttribLocation(p, 1, 'aN')
    gl.linkProgram(p)
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(p) ?? 'Unknown program link error'
      throw new Error(log)
    }
    const u: Record<string, WebGLUniformLocation | null> = {}
    const n = Number(gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) ?? 0)
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(p, i)
      if (!info) continue
      const name = info.name.replace(/\[0\]$/, '')
      u[name] = gl.getUniformLocation(p, name)
    }
    for (const s of shaders) {
      gl.detachShader(p, s)
      gl.deleteShader(s)
    }
    return { p, u }
  } catch (err) {
    for (const s of shaders) gl.deleteShader(s)
    gl.deleteProgram(p)
    throw err
  }
}

export function ortho(l: number, r: number, b: number, t: number, n: number, f: number): Mat4 {
  const m = new Float32Array(16)
  m[0] = 2 / (r - l)
  m[5] = 2 / (t - b)
  m[10] = -2 / (f - n)
  m[12] = -(r + l) / (r - l)
  m[13] = -(t + b) / (t - b)
  m[14] = -(f + n) / (f - n)
  m[15] = 1
  return m
}

/** Surface of revolution about +z. pts = [[r, z], ...] ordered bottom-centre -> out -> up -> in. */
export function lathe(pts: Vec2[], seg = 72): Float32Array {
  const v: number[] = []
  for (let k = 0; k + 1 < pts.length; k++) {
    const p0 = pts[k]!
    const p1 = pts[k + 1]!
    const [r0, z0] = p0
    const [r1, z1] = p1
    const l = Math.hypot(r1 - r0, z1 - z0) || 1
    const nr = (z1 - z0) / l
    const nz = -(r1 - r0) / l
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * 2 * Math.PI
      const a1 = ((i + 1) / seg) * 2 * Math.PI
      const c0 = Math.cos(a0)
      const s0 = Math.sin(a0)
      const c1 = Math.cos(a1)
      const s1 = Math.sin(a1)
      const A: Vertex6 = [r0 * c0, r0 * s0, z0, nr * c0, nr * s0, nz]
      const B: Vertex6 = [r0 * c1, r0 * s1, z0, nr * c1, nr * s1, nz]
      const C: Vertex6 = [r1 * c1, r1 * s1, z1, nr * c1, nr * s1, nz]
      const D: Vertex6 = [r1 * c0, r1 * s0, z1, nr * c0, nr * s0, nz]
      tri(v, A, B, C)
      tri(v, A, C, D)
    }
  }
  return new Float32Array(v)
}

/** Re-axis a z-axis mesh so its axis is +x. */
export function alongX(v: Float32Array): Float32Array {
  for (let i = 0; i < v.length; i += 3) {
    const x = v[i] ?? 0
    const y = v[i + 1] ?? 0
    const z = v[i + 2] ?? 0
    v[i] = z
    v[i + 1] = x
    v[i + 2] = y
  }
  return v
}

/** Round tube swept along a polyline of [x, y, z] points. */
export function tube(path: Vec3[], r: number, seg = 16): Float32Array {
  const v: number[] = []
  const rings: Vertex6[][] = []
  for (let i = 0; i < path.length; i++) {
    const p = path[i]!
    const a = path[Math.max(0, i - 1)]!
    const b = path[Math.min(path.length - 1, i + 1)]!
    const t = norm(sub(b, a))
    const n = norm(cross([0, 0, 1], t))
    const bn = cross(t, n)
    const ring: Vertex6[] = []
    for (let j = 0; j <= seg; j++) {
      const an = (j / seg) * 2 * Math.PI
      const c = Math.cos(an)
      const s = Math.sin(an)
      const d: Vec3 = [n[0] * c + bn[0] * s, n[1] * c + bn[1] * s, n[2] * c + bn[2] * s]
      ring.push([p[0] + r * d[0], p[1] + r * d[1], p[2] + r * d[2], d[0], d[1], d[2]])
    }
    rings.push(ring)
  }
  for (let i = 0; i + 1 < rings.length; i++) {
    const rCurr = rings[i]!
    const rNext = rings[i + 1]!
    for (let j = 0; j < seg; j++) {
      tri(v, rCurr[j]!, rNext[j]!, rNext[j + 1]!)
      tri(v, rCurr[j]!, rNext[j + 1]!, rCurr[j + 1]!)
    }
  }
  return new Float32Array(v)
}

export function bezier(p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3, n = 28): Vec3[] {
  const out: Vec3[] = []
  for (let i = 0; i <= n; i++) {
    const t = i / n
    const u = 1 - t
    const a = u * u * u
    const b = 3 * u * u * t
    const c = 3 * u * t * t
    const d = t * t * t
    out.push([
      a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0],
      a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1],
      a * p0[2] + b * p1[2] + c * p2[2] + d * p3[2],
    ])
  }
  return out
}

/** Rounded-rectangle slab with a chamfered top edge. */
export function rbox(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  z0: number,
  z1: number,
  rad = 0.004,
  ch = 0.001,
  n = 6,
): Float32Array {
  const o: [number, number, number, number][] = []
  const v: number[] = []
  const corners: [number, number, number][] = [
    [x1 - rad, y1 - rad, 0],
    [x0 + rad, y1 - rad, 0.5],
    [x0 + rad, y0 + rad, 1],
    [x1 - rad, y0 + rad, 1.5],
  ]
  for (const [cx, cy, a0] of corners) {
    for (let i = 0; i <= n; i++) {
      const a = (a0 + (0.5 * i) / n) * Math.PI
      const c = Math.cos(a)
      const s = Math.sin(a)
      o.push([cx + rad * c, cy + rad * s, c, s])
    }
  }
  const zc = z1 - ch
  const k = Math.SQRT1_2
  const mx = (x0 + x1) / 2
  const my = (y0 + y1) / 2
  for (let i = 0; i < o.length; i++) {
    const a = o[i]!
    const b = o[(i + 1) % o.length]!
    const ai: Vec2 = [a[0] - a[2] * ch, a[1] - a[3] * ch]
    const bi: Vec2 = [b[0] - b[2] * ch, b[1] - b[3] * ch]
    tri(
      v,
      [a[0], a[1], z0, a[2], a[3], 0],
      [b[0], b[1], z0, b[2], b[3], 0],
      [b[0], b[1], zc, b[2], b[3], 0],
    )
    tri(
      v,
      [a[0], a[1], z0, a[2], a[3], 0],
      [b[0], b[1], zc, b[2], b[3], 0],
      [a[0], a[1], zc, a[2], a[3], 0],
    )
    tri(
      v,
      [a[0], a[1], zc, a[2] * k, a[3] * k, k],
      [b[0], b[1], zc, b[2] * k, b[3] * k, k],
      [bi[0], bi[1], z1, b[2] * k, b[3] * k, k],
    )
    tri(
      v,
      [a[0], a[1], zc, a[2] * k, a[3] * k, k],
      [bi[0], bi[1], z1, b[2] * k, b[3] * k, k],
      [ai[0], ai[1], z1, a[2] * k, a[3] * k, k],
    )
    tri(v, [mx, my, z1, 0, 0, 1], [ai[0], ai[1], z1, 0, 0, 1], [bi[0], bi[1], z1, 0, 0, 1])
  }
  return new Float32Array(v)
}

/** Concatenate meshes, optionally offsetting each: merge([data, [dx, dy, dz]], ...). */
export function merge(...parts: (Float32Array | [Float32Array, Vec3])[]): Float32Array {
  const items: [Float32Array, Vec3][] = parts.map((p) => (Array.isArray(p) ? p : [p, [0, 0, 0]]))
  const out = new Float32Array(items.reduce((a, [d]) => a + d.length, 0))
  let o = 0
  for (const [d, off] of items) {
    for (let i = 0; i < d.length; i += 6) {
      out[o++] = (d[i] ?? 0) + off[0]
      out[o++] = (d[i + 1] ?? 0) + off[1]
      out[o++] = (d[i + 2] ?? 0) + off[2]
      out[o++] = d[i + 3] ?? 0
      out[o++] = d[i + 4] ?? 0
      out[o++] = d[i + 5] ?? 0
    }
  }
  return out
}
