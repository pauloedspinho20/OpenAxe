/** The solids Layered Matter can cut, from the original pen. */
export interface Shape {
  /** Depth of the heart below the skin. */
  readonly inner: number
  /** Half extents. */
  readonly bound: readonly [number, number, number]
  /** Cavity scale. */
  readonly cut: number
  /** Resting pose, degrees. */
  readonly tilt: readonly [number, number, number]
  /** GLSL body: distance to the closed shape at `p`. */
  readonly sdf: string
}

export const SHAPES = {
  Cube: {
    inner: 1.0,
    bound: [1.0, 1.0, 1.0],
    cut: 1.0,
    tilt: [0, 0, 0],
    sdf: `
    vec3 q = abs(p) - 1.0 + uEdge;
    return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - uEdge;`,
  },
  Sphere: {
    inner: 1.2,
    bound: [1.2, 1.2, 1.2],
    cut: 1.0,
    tilt: [0, 0, 0],
    sdf: `
    return length(p) - 1.20;`,
  },
  Octahedron: {
    inner: 0.85,
    bound: [1.48, 1.48, 1.48],
    cut: 0.76,
    tilt: [0, 0, 0],
    sdf: `
    vec3 a = softAbs(p);
    return (a.x + a.y + a.z - 1.48) * 0.57735;`,
  },
  Dodecahedron: {
    inner: 1.08,
    bound: [1.4, 1.4, 1.4],
    cut: 0.9,
    tilt: [0, 0, 18],
    sdf: `
    vec3 a = softAbs(p);
    float k = uEdge * 3.0;
    float d = smax(dot(a, vec3(0.0, 0.52573, 0.85065)), dot(a, vec3(0.52573, 0.85065, 0.0)), k);
    return smax(d, dot(a, vec3(0.85065, 0.0, 0.52573)), k) - 1.08;`,
  },
  Pyramid: {
    inner: 0.7,
    bound: [1.2, 1.28, 1.2],
    cut: 0.84,
    tilt: [0, 0, 0],
    sdf: `
    vec3 a = softAbs(p);
    float k = uEdge * 3.0, y = p.y + 0.30;
    float d = smax(a.x, a.z, k * 1.2) * 0.89 + y * 0.456;
    return smax(d, -y, k) - 0.70;`,
  },
  'Hex Prism': {
    inner: 0.92,
    bound: [1.12, 0.94, 1.0],
    cut: 0.86,
    tilt: [0, 0, 0],
    sdf: `
    vec3 a = softAbs(p);
    float k = uEdge * 3.0;
    return smax(smax(a.x * 0.86603 + a.z * 0.5, a.z, k) - 0.95, abs(p.y) - 0.92, k);`,
  },
  Cylinder: {
    inner: 0.88,
    bound: [1.06, 0.92, 1.06],
    cut: 0.88,
    tilt: [0, 0, 0],
    sdf: `
    return smax(length(p.xz) - 1.05, abs(p.y) - 0.90, uEdge * 3.9);`,
  },
  Capsule: {
    inner: 0.74,
    bound: [0.74, 1.36, 0.74],
    cut: 0.7,
    tilt: [0, 0, 32],
    sdf: `
    p.y -= clamp(p.y, -0.62, 0.62);
    return length(p) - 0.74;`,
  },
  Torus: {
    inner: 0.46,
    bound: [1.4, 0.46, 1.4],
    cut: 0.74,
    tilt: [58, 0, 14],
    sdf: `
    return length(vec2(length(p.xz) - 0.93, p.y)) - 0.46;`,
  },
  'Twisted Column': {
    inner: 0.52,
    bound: [1.02, 1.3, 1.02],
    cut: 0.64,
    tilt: [0, 0, 0],
    sdf: `
    float k = uEdge * 3.0;
    vec2 q = abs(turn(p.xz, p.y * 0.95));
    return smax(smax(q.x, q.y, k) - 0.72, abs(p.y) - 1.28, k) * 0.72;`,
  },

  // Sculptural forms
  'Trefoil Knot': {
    inner: 0.2,
    bound: [1.47, 0.62, 1.47],
    cut: 0.62,
    tilt: [62, 0, 12],
    sdf: `
    vec2 q = turn(vec2(length(p.xz) - 0.85, p.y), atan(p.z, p.x) * 1.5);
    return (length(vec2(abs(q.x) - 0.335, q.y)) - 0.27) * 0.74;`,
  },
  'Mobius Ring': {
    inner: 0.3,
    bound: [1.47, 0.53, 1.47],
    cut: 0.62,
    tilt: [56, 0, 14],
    sdf: `
    vec2 q = abs(turn(vec2(length(p.xz) - 0.94, p.y), atan(p.z, p.x) * 0.75));
    return (smax(q.x, q.y, uEdge * 3.0) - 0.37) * 0.80;`,
  },
  'Linked Rings': {
    inner: 0.27,
    bound: [1.42, 1.02, 1.02],
    cut: 0.6,
    tilt: [24, 0, 20],
    sdf: `
    vec3 a = p + vec3(0.40, 0.0, 0.0), b = p - vec3(0.40, 0.0, 0.0);
    return min(length(vec2(length(a.xz) - 0.74, a.y)), length(vec2(length(b.xy) - 0.74, b.z))) - 0.27;`,
  },
  'Double Helix': {
    inner: 0.19,
    bound: [0.8, 1.34, 0.8],
    cut: 0.54,
    tilt: [0, 0, 24],
    sdf: `
    vec2 q = turn(p.xz, p.y * 2.3);
    float d = (length(vec2(abs(q.x) - 0.46, q.y)) - 0.31) * 0.66;
    return smax(d, abs(p.y) - 1.32, uEdge * 4.0);`,
  },
  'Star Tetrahedron': {
    inner: 0.5,
    bound: [0.94, 0.94, 0.94],
    cut: 0.7,
    tilt: [0, 0, 0],
    sdf: `
    float k = uEdge * 3.0, u = abs(p.x + p.y), w = abs(p.x - p.y);
    return (min(smax(u - p.z, w + p.z, k), smax(u + p.z, w - p.z, k)) - 0.92) * 0.57735;`,
  },
  'Menger Cube': {
    inner: 0.36,
    bound: [1.04, 1.04, 1.04],
    cut: 0.72,
    tilt: [0, 0, 0],
    sdf: `
    vec3 a = abs(p);
    float k = uEdge * 2.0;
    float box = smax(smax(a.x, a.y, k), a.z, k) - 1.04;
    float hole = min(max(a.x, a.y), min(max(a.y, a.z), max(a.z, a.x))) - 0.36;
    return smax(box, -hole, k);`,
  },
  'Gyroid Sphere': {
    inner: 0.22,
    bound: [1.3, 1.3, 1.3],
    cut: 0.66,
    tilt: [18, 0, 12],
    sdf: `
    vec3 q = p * 3.6;
    float d = (dot(sin(q), cos(q.yzx)) - 0.12) / 6.0;
    return smax(d, length(p) - 1.30, uEdge * 2.5);`,
  },
  Heart: {
    inner: 0.33,
    bound: [1.2, 1.26, 0.66],
    cut: 0.66,
    tilt: [0, 0, 0],
    sdf: `
    vec3 q = p * 13.0;
    q.x = sqrt(q.x * q.x + 0.35);
    q.y = 4.0 + 1.2 * q.y - q.x * sqrt(max((20.0 - q.x) / 15.0, 0.0));
    q.z *= 2.0 - q.y / 15.0;
    return (length(q) - 15.0) * 0.042;`,
  },
  'Swirl Blossom': {
    inner: 0.6,
    bound: [1.3, 1.1, 1.3],
    cut: 0.86,
    tilt: [16, 0, 12],
    sdf: `
    float r = max(length(p), 1e-3), s = length(p.xz) / r;
    float petals = cos(atan(p.z, p.x) * 6.0 + p.y * 3.4);
    return (r - 1.06 - 0.22 * s * s * s * petals) * 0.60;`,
  },
  Molecule: {
    inner: 0.6,
    bound: [1.36, 1.3, 1.36],
    cut: 0.55,
    tilt: [0, 0, 10],
    sdf: `
    float d = length(p) - 0.60;
    d = smin(d, length(p - vec3(0.52, 0.62, 0.40)) - 0.40, 0.30);
    d = smin(d, length(p - vec3(-0.78, 0.26, 0.34)) - 0.44, 0.30);
    d = smin(d, length(p - vec3(0.12, -0.48, 0.74)) - 0.38, 0.30);
    d = smin(d, length(p - vec3(0.72, -0.38, -0.44)) - 0.46, 0.30);
    return smin(d, length(p - vec3(-0.34, -0.14, -0.86)) - 0.42, 0.30);`,
  },
} satisfies Record<string, Shape>
