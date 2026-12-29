/**
 * GLSL3 passes of Ink Collision, unchanged from the original pen except for the
 * pointer stirring in the velocity pass (see ./definition.ts for credit).
 */

/** Seconds between two full resamplings of the ink volume. */
export const BAKE_PERIOD = 0.13
/** Ray marching steps. */
const MAX_STEPS = 190

export const VERTEX = /* glsl */ `
in vec3 position;
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`

const HEADER = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler3D;
in vec2 vUv;
`

// The flow grid lives in a 2D atlas: one tile per depth slice
const ATLAS = /* glsl */ `
uniform ivec3 uGrid;
uniform int uCols;
uniform vec3 uBox;

ivec2 cellToTexel(ivec3 c) {
  return ivec2(c.x + (c.z % uCols) * uGrid.x, c.y + (c.z / uCols) * uGrid.y);
}
ivec3 texelToCell(ivec2 p) {
  ivec2 tile = p / uGrid.xy;
  return ivec3(p - tile * uGrid.xy, tile.x + tile.y * uCols);
}
vec4 sampleAtlas(sampler2D atlas, vec3 uvw) {
  vec3 c = clamp(uvw * vec3(uGrid) - 0.5, vec3(0.0), vec3(uGrid) - 1.0);
  float z0 = floor(c.z);
  float z1 = min(z0 + 1.0, float(uGrid.z) - 1.0);
  float cols = float(uCols);
  vec2 size = vec2(textureSize(atlas, 0));
  vec2 t0 = vec2(mod(z0, cols), floor(z0 / cols)) * vec2(uGrid.xy);
  vec2 t1 = vec2(mod(z1, cols), floor(z1 / cols)) * vec2(uGrid.xy);
  return mix(texture(atlas, (t0 + c.xy + 0.5) / size), texture(atlas, (t1 + c.xy + 0.5) / size), c.z - z0);
}`

const NOZZLE = /* glsl */ `
uniform sampler3D uNoise;
uniform vec3 uNozzlePos[2];
uniform vec3 uNozzleDir[2];
uniform vec4 uNozzle[2]; // radius, speed, travelled distance, previous travelled distance

// Ink leaving nozzle i. The pattern travels with the jet, so the stream has no seams.
float nozzleInk(vec3 p, int i, float travel) {
  float radius = uNozzle[i].x;
  if (radius < 0.002) return 0.0;
  vec3 q = p - uNozzlePos[i];
  vec3 dir = uNozzleDir[i];
  float along = dot(q, dir);
  // The poured column is just long enough to feed the jet until the next resampling
  float reach = max(0.05, uNozzle[i].y * ${BAKE_PERIOD} * 1.45);
  if (along > 0.02 || along < -reach) return 0.0;
  radius *= sqrt(min(1.0, (along + reach) / (0.22 * reach)));
  vec3 r = q - along * dir;
  float dist = length(r);
  if (dist > radius * 2.6 + 0.01) return 0.0;

  vec3 n = p - dir * travel;
  float big = texture(uNoise, n * 1.7).w;
  float mid = texture(uNoise, n * 4.3 + 0.31).w;
  float edge = radius * (1.0 + 0.75 * big + 0.4 * mid);
  float core = smoothstep(edge, edge * 0.72, dist);
  core *= smoothstep(-0.62, -0.38, mid + 0.35 * big);

  // Thin threads around the core become the trailing filaments
  vec3 side = vec3(-dir.y, dir.x, 0.0);
  float threads = 0.0;
  for (int k = 0; k < 6; k++) {
    float f = float(k);
    float a = f * 1.05 + (travel - along) * (2.0 + 0.7 * f) + f * f;
    float rr = radius * (1.15 + 0.45 * sin((travel - along) * 5.0 + f * 2.3));
    vec3 c = (side * cos(a) + vec3(0.0, 0.0, 1.0) * sin(a)) * rr;
    threads = max(threads, smoothstep(0.0105, 0.005, length(r - c)));
  }
  return max(core, threads * 0.9) * smoothstep(0.02, 0.0, along);
}`

// Tileable gradient noise baked once: xyz = curl noise, w = scalar noise
const NOISE_FRAGMENT =
  HEADER +
  /* glsl */ `
uniform float uLayer;
out vec4 outColor;
const float PERIOD = 8.0;
vec3 hash(vec3 p, float seed) {
  p = mod(p, PERIOD) + seed;
  uvec3 q = uvec3(ivec3(p)) * uvec3(1597334673U, 3812015801U, 2798796415U);
  uint n = (q.x ^ q.y ^ q.z);
  uvec3 h = n * uvec3(1597334673U, 3812015801U, 2798796415U);
  h ^= h >> 15U;
  h *= 2246822519U;
  h ^= h >> 13U;
  return normalize(vec3(h & 0xffffU) / 32767.5 - 1.0 + 1e-4);
}
float gnoise(vec3 p, float s) {
  vec3 i = floor(p), f = p - i;
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  #define G(o) dot(hash(i + o, s), f - o)
  return mix(mix(mix(G(vec3(0,0,0)), G(vec3(1,0,0)), u.x), mix(G(vec3(0,1,0)), G(vec3(1,1,0)), u.x), u.y),
             mix(mix(G(vec3(0,0,1)), G(vec3(1,0,1)), u.x), mix(G(vec3(0,1,1)), G(vec3(1,1,1)), u.x), u.y), u.z);
}
vec3 potential(vec3 p) { return vec3(gnoise(p, 11.0), gnoise(p, 57.0), gnoise(p, 113.0)); }
void main() {
  vec3 p = vec3(vUv, uLayer) * PERIOD;
  const float e = 0.06;
  vec3 dx = (potential(p + vec3(e,0,0)) - potential(p - vec3(e,0,0))) / (2.0 * e);
  vec3 dy = (potential(p + vec3(0,e,0)) - potential(p - vec3(0,e,0))) / (2.0 * e);
  vec3 dz = (potential(p + vec3(0,0,e)) - potential(p - vec3(0,0,e))) / (2.0 * e);
  outColor = vec4(dy.z - dz.y, dz.x - dx.z, dx.y - dy.x, gnoise(p, 211.0) * 1.7);
}`

// Velocity: advection, ink drift, vorticity confinement, jets
const VELOCITY_FRAGMENT =
  HEADER +
  ATLAS +
  /* glsl */ `
uniform sampler2D uVelocity;
uniform sampler2D uCurl;
uniform sampler3D uLight;
uniform sampler3D uNoise;
uniform vec3 uNozzlePos[2];
uniform vec3 uNozzleDir[2];
uniform vec4 uNozzle[2];
uniform float uDt;
uniform float uTime;
uniform float uDrift;
uniform float uSwirl;
uniform float uStir;
uniform float uBillow;
uniform float uViscosity;
uniform float uJetRadius;
uniform vec4 uStirPath;      // where the pointer moved this frame, from xy to zw
uniform vec2 uStirVelocity;
uniform float uStirPush;
out vec4 outVelocity;

float curlSize(ivec3 c) {
  return texelFetch(uCurl, cellToTexel(clamp(c, ivec3(0), uGrid - 1)), 0).w;
}
void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  ivec3 cell = texelToCell(px);
  if (cell.z >= uGrid.z) { outVelocity = vec4(0.0); return; }
  vec3 uvw = (vec3(cell) + 0.5) / vec3(uGrid);
  vec3 p = (uvw - 0.5) * uBox;

  vec3 v0 = texelFetch(uVelocity, px, 0).xyz;
  vec3 vm = sampleAtlas(uVelocity, uvw - 0.5 * uDt * v0 / uBox).xyz;
  vec3 from = uvw - uDt * vm / uBox;
  vec3 v = sampleAtlas(uVelocity, from).xyz;

  float cellSize = uBox.x / float(uGrid.x);
  // Viscosity: water damps the smallest eddies, so the folds stay silky.
  // It is an average around the traced point, which can never amplify the flow.
  vec3 h = 1.0 / vec3(uGrid);
  vec3 calm = 0.25 * (sampleAtlas(uVelocity, from + h * vec3(1, 1, 1)).xyz + sampleAtlas(uVelocity, from + h * vec3(-1, -1, 1)).xyz
                    + sampleAtlas(uVelocity, from + h * vec3(-1, 1, -1)).xyz + sampleAtlas(uVelocity, from + h * vec3(1, -1, -1)).xyz);
  v = mix(v, calm, min(2.0 * uViscosity * uDt / (cellSize * cellSize), 0.6));

  vec2 ink = texture(uLight, uvw).zw;
  float amount = min(ink.x + ink.y, 1.0);

  // Each ink keeps drifting along its own entry direction and slowly sinks
  vec3 force = (ink.x * uNozzleDir[0] + ink.y * uNozzleDir[1]) * uDrift;
  force.y -= 0.16 * amount * uDrift;
  force.z -= p.z * abs(p.z) * 9.0 * amount;

  // Vorticity confinement keeps small rolls alive
  vec4 spin = texelFetch(uCurl, px, 0);
  vec3 w = spin.xyz * min(1.0, 14.0 / max(spin.w, 1e-3));
  vec3 eta = vec3(
    curlSize(cell + ivec3(1,0,0)) - curlSize(cell - ivec3(1,0,0)),
    curlSize(cell + ivec3(0,1,0)) - curlSize(cell - ivec3(0,1,0)),
    curlSize(cell + ivec3(0,0,1)) - curlSize(cell - ivec3(0,0,1)));
  eta /= length(eta) + 1e-3;
  force += uSwirl * cellSize * 6.0 * cross(eta, w);

  // Uneven push along the ink surface folds it into round lumps
  vec3 e = 1.4 * vec3(0.02) / uBox;
  vec3 slope = vec3(
    dot(texture(uLight, uvw + vec3(e.x, 0.0, 0.0)).zw - texture(uLight, uvw - vec3(e.x, 0.0, 0.0)).zw, vec2(1.0)),
    dot(texture(uLight, uvw + vec3(0.0, e.y, 0.0)).zw - texture(uLight, uvw - vec3(0.0, e.y, 0.0)).zw, vec2(1.0)),
    dot(texture(uLight, uvw + vec3(0.0, 0.0, e.z)).zw - texture(uLight, uvw - vec3(0.0, 0.0, e.z)).zw, vec2(1.0)));
  float lumps = texture(uNoise, p * 1.25 + vec3(0.3, uTime * 0.03, 0.0)).w + 0.8 * texture(uNoise, p * 2.3 - vec3(uTime * 0.05, 0.2, 0.0)).w;
  force -= slope / (length(slope) + 0.25) * lumps * uBillow;

  // Slow large currents stir the ink after the pour
  vec3 stir = texture(uNoise, p * 0.16 + vec3(0.0, 0.0, uTime * 0.012)).xyz
            + 0.6 * texture(uNoise, p * 0.31 + vec3(0.4, uTime * 0.02, 0.1)).xyz;
  force += stir * uStir * (0.25 + amount);

  v += force * uDt;
  v *= exp(-uDt * 0.22);

  // The pointer drags the water along its path
  if (uStirPush > 0.0) {
    vec2 path = uStirPath.zw - uStirPath.xy;
    vec2 q = p.xy - uStirPath.xy;
    float along = clamp(dot(q, path) / max(dot(path, path), 1e-8), 0.0, 1.0);
    vec2 away = q - along * path;
    float mask = exp(-dot(away, away) * 160.0 - p.z * p.z * 14.0);
    v.xy = mix(v.xy, uStirVelocity, mask * uStirPush);
  }

  // Jets
  for (int i = 0; i < 2; i++) {
    float radius = uJetRadius;
    if (uNozzle[i].y < 0.001) continue;
    vec3 q = p - uNozzlePos[i];
    float along = dot(q, uNozzleDir[i]);
    float dist = length(q - along * uNozzleDir[i]);
    float mask = smoothstep(radius * 1.7, radius * 0.8, dist) * smoothstep(0.03, -0.01, along);
    vec3 n = p - uNozzleDir[i] * uNozzle[i].z;
    vec3 jitter = texture(uNoise, n * 0.9 + float(i) * 0.37).xyz * 0.16 + texture(uNoise, n * 2.1).xyz * 0.13;
    v = mix(v, (uNozzleDir[i] + jitter) * uNozzle[i].y, mask);
  }
  outVelocity = vec4(v, 0.0);
}`

// Shared access to velocity cells with open sides and closed front / back walls
const VELOCITY_CELLS = /* glsl */ `
uniform sampler2D uVelocity;
vec3 cellVelocity(ivec3 c) {
  vec3 v = texelFetch(uVelocity, cellToTexel(clamp(c, ivec3(0), uGrid - 1)), 0).xyz;
  if (c.z < 0 || c.z >= uGrid.z) v.z = -v.z;
  return v;
}`

const DIVERGENCE_FRAGMENT =
  HEADER +
  ATLAS +
  VELOCITY_CELLS +
  /* glsl */ `
out vec4 outDivergence;
void main() {
  ivec3 c = texelToCell(ivec2(gl_FragCoord.xy));
  if (c.z >= uGrid.z) { outDivergence = vec4(0.0); return; }
  outDivergence = vec4(0.5 * (
    cellVelocity(c + ivec3(1,0,0)).x - cellVelocity(c - ivec3(1,0,0)).x +
    cellVelocity(c + ivec3(0,1,0)).y - cellVelocity(c - ivec3(0,1,0)).y +
    cellVelocity(c + ivec3(0,0,1)).z - cellVelocity(c - ivec3(0,0,1)).z), 0.0, 0.0, 1.0);
}`

const PRESSURE_CELLS = /* glsl */ `
uniform sampler2D uPressure;
float cellPressure(ivec3 c) {
  if (c.x < 0 || c.y < 0 || c.x >= uGrid.x || c.y >= uGrid.y) return 0.0;
  c.z = clamp(c.z, 0, uGrid.z - 1);
  return texelFetch(uPressure, cellToTexel(c), 0).x;
}
float neighbourPressure(ivec3 c) {
  return cellPressure(c + ivec3(1,0,0)) + cellPressure(c - ivec3(1,0,0))
       + cellPressure(c + ivec3(0,1,0)) + cellPressure(c - ivec3(0,1,0))
       + cellPressure(c + ivec3(0,0,1)) + cellPressure(c - ivec3(0,0,1));
}`

// Jacobi iteration with Chebyshev acceleration
const PRESSURE_FRAGMENT =
  HEADER +
  ATLAS +
  PRESSURE_CELLS +
  /* glsl */ `
uniform sampler2D uPressureOld;
uniform sampler2D uDivergence;
uniform float uOmega;
out vec4 outPressure;
void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  ivec3 c = texelToCell(px);
  if (c.z >= uGrid.z) { outPressure = vec4(0.0); return; }
  float jacobi = (neighbourPressure(c) - texelFetch(uDivergence, px, 0).x) / 6.0;
  float now = texelFetch(uPressure, px, 0).x;
  jacobi = mix(now, jacobi, 0.92);
  float old = texelFetch(uPressureOld, px, 0).x;
  outPressure = vec4(uOmega * (jacobi - old) + old, 0.0, 0.0, 1.0);
}`

const PROJECT_FRAGMENT =
  HEADER +
  ATLAS +
  VELOCITY_CELLS +
  PRESSURE_CELLS +
  /* glsl */ `
out vec4 outVelocity;
void main() {
  ivec3 c = texelToCell(ivec2(gl_FragCoord.xy));
  if (c.z >= uGrid.z) { outVelocity = vec4(0.0); return; }
  vec3 gradient = 0.5 * vec3(
    cellPressure(c + ivec3(1,0,0)) - cellPressure(c - ivec3(1,0,0)),
    cellPressure(c + ivec3(0,1,0)) - cellPressure(c - ivec3(0,1,0)),
    cellPressure(c + ivec3(0,0,1)) - cellPressure(c - ivec3(0,0,1)));
  vec3 v = cellVelocity(c) - gradient;
  if (c.z == 0 || c.z == uGrid.z - 1) v.z = 0.0;
  outVelocity = vec4(v * min(1.0, 2.5 / max(length(v), 1e-4)), 0.0);
}`

const CURL_FRAGMENT =
  HEADER +
  ATLAS +
  VELOCITY_CELLS +
  /* glsl */ `
out vec4 outCurl;
void main() {
  ivec3 c = texelToCell(ivec2(gl_FragCoord.xy));
  if (c.z >= uGrid.z) { outCurl = vec4(0.0); return; }
  vec3 dx = cellVelocity(c + ivec3(1,0,0)) - cellVelocity(c - ivec3(1,0,0));
  vec3 dy = cellVelocity(c + ivec3(0,1,0)) - cellVelocity(c - ivec3(0,1,0));
  vec3 dz = cellVelocity(c + ivec3(0,0,1)) - cellVelocity(c - ivec3(0,0,1));
  vec3 w = vec3(dy.z - dz.y, dz.x - dx.z, dx.y - dy.x) * 0.5 * float(uGrid.x) / uBox.x;
  outCurl = vec4(w, length(w));
}`

// Backward flow map: how far each cell has moved since the last ink resampling
const MAP_FRAGMENT =
  HEADER +
  ATLAS +
  /* glsl */ `
uniform sampler2D uVelocity;
uniform sampler2D uCurl;
uniform sampler2D uMap;
uniform sampler3D uNoise;
uniform float uDt;
uniform float uTime;
uniform float uTurbulence;
out vec4 outMap;

vec3 flow(vec3 uvw) {
  vec3 v = sampleAtlas(uVelocity, uvw).xyz;
  // Eddies finer than the flow grid, driven by the local shear
  float shear = sampleAtlas(uCurl, uvw).w;
  float energy = uTurbulence * 0.011 * min(shear, 7.0);
  vec3 p = (uvw - 0.5) * uBox;
  vec3 n = texture(uNoise, p * 2.3 + vec3(0.0, uTime * 0.07, uTime * 0.05)).xyz
         + 0.55 * texture(uNoise, p * 4.9 + vec3(uTime * 0.11, 0.0, 0.5 - uTime * 0.09)).xyz;
  return v + n * energy;
}
void main() {
  ivec3 cell = texelToCell(ivec2(gl_FragCoord.xy));
  if (cell.z >= uGrid.z) { outMap = vec4(0.0); return; }
  vec3 uvw = (vec3(cell) + 0.5) / vec3(uGrid);
  vec3 mid = uvw - 0.5 * uDt * flow(uvw) / uBox;
  vec3 shift = -uDt * flow(mid) / uBox;
  outMap = vec4(sampleAtlas(uMap, uvw + shift).xyz + shift, 0.0);
}`

// Resamples the ink volume through the flow map, one depth slice per draw
const INK_FRAGMENT =
  HEADER +
  ATLAS +
  NOZZLE +
  /* glsl */ `
uniform sampler3D uInk;
uniform sampler2D uMap;
uniform float uLayer;
uniform float uKeep;
uniform float uDiffusion;
uniform float uCrisp;
out vec4 outInk;

vec2 cubicInk(vec3 uvw) {
  vec3 size = vec3(textureSize(uInk, 0));
  vec3 pos = uvw * size - 0.5;
  vec3 f = fract(pos);
  vec3 c = floor(pos) + 0.5;
  vec3 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  vec3 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec3 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  vec3 w3 = f * f * (-0.5 + 0.5 * f);
  vec3 w12 = w1 + w2;
  vec3 a = (c - 1.0) / size, b = (c + w2 / w12) / size, d = (c + 2.0) / size;
  vec2 s0 = texture(uInk, b).rg;
  vec2 s1 = texture(uInk, vec3(a.x, b.yz)).rg, s2 = texture(uInk, vec3(d.x, b.yz)).rg;
  vec2 s3 = texture(uInk, vec3(b.x, a.y, b.z)).rg, s4 = texture(uInk, vec3(b.x, d.y, b.z)).rg;
  vec2 s5 = texture(uInk, vec3(b.xy, a.z)).rg, s6 = texture(uInk, vec3(b.xy, d.z)).rg;
  float k0 = w12.x * w12.y * w12.z;
  float k1 = w0.x * w12.y * w12.z, k2 = w3.x * w12.y * w12.z;
  float k3 = w12.x * w0.y * w12.z, k4 = w12.x * w3.y * w12.z;
  float k5 = w12.x * w12.y * w0.z, k6 = w12.x * w12.y * w3.z;
  vec2 sum = s0 * k0 + s1 * k1 + s2 * k2 + s3 * k3 + s4 * k4 + s5 * k5 + s6 * k6;
  sum /= k0 + k1 + k2 + k3 + k4 + k5 + k6;
  vec2 lo = min(min(min(s0, s1), min(s2, s3)), min(min(s4, s5), s6));
  vec2 hi = max(max(max(s0, s1), max(s2, s3)), max(max(s4, s5), s6));
  sum = clamp(sum, lo, hi);

  // Diffusion is stronger where the flow squeezes a border below the voxel size, so no grid shows through
  float squeezed = smoothstep(0.55, 1.0, max(hi.x - lo.x, hi.y - lo.y));
  vec3 h = 0.8 / size;
  vec2 blur = 0.25 * (texture(uInk, uvw + h * vec3(1, 1, 1)).rg + texture(uInk, uvw + h * vec3(-1, -1, 1)).rg
                    + texture(uInk, uvw + h * vec3(-1, 1, -1)).rg + texture(uInk, uvw + h * vec3(1, -1, -1)).rg);
  return mix(sum, blur, min(uDiffusion + 0.55 * squeezed, 0.8));
}
void main() {
  vec3 uvw = vec3(vUv, uLayer);
  vec3 from = uvw + sampleAtlas(uMap, uvw).xyz;
  vec3 inside = clamp(from, 0.0, 1.0);
  vec2 ink = cubicInk(inside);
  // Water that flows in from outside: the ink thins out unevenly there instead of ending in a flat cut
  if (inside != from) ink *= mix(0.3, 0.96, smoothstep(-0.35, 0.45, texture(uNoise, (uvw - 0.5) * uBox * 2.6).w));
  // Ink and water separate again a little, which keeps the borders crisp
  float total = ink.x + ink.y;
  float crisp = total * (1.0 - min(total, 1.0)) * (total - 0.16) * uCrisp;
  ink *= max(total + crisp, 0.0) / max(total, 1e-4);
  ink = max(ink * uKeep - 0.0006, 0.0);

  vec3 p = (uvw - 0.5) * uBox, q = (from - 0.5) * uBox;
  float a = max(nozzleInk(p, 0, uNozzle[0].z), nozzleInk(q, 0, uNozzle[0].w));
  float b = max(nozzleInk(p, 1, uNozzle[1].z), nozzleInk(q, 1, uNozzle[1].w));
  ink = max(ink, vec2(a, b));

  // Soft fade at the front and back walls, so the volume never shows a cut
  ink *= smoothstep(0.0, 0.05, uvw.z) * smoothstep(1.0, 0.95, uvw.z);
  outInk = vec4(ink, 0.0, 1.0);
}`

// Total warp for this frame (xyz) and a conservative ink amount for empty space skipping (w)
const WARP_FRAGMENT =
  HEADER +
  ATLAS +
  /* glsl */ `
uniform sampler3D uInk;
uniform sampler2D uMap;
uniform sampler2D uMapNow;
uniform int uSlice;
out vec4 outWarp;
void main() {
  ivec3 cell = ivec3(ivec2(gl_FragCoord.xy), uSlice);
  vec3 uvw = (vec3(cell) + 0.5) / vec3(uGrid);
  vec3 shift = texelFetch(uMapNow, cellToTexel(cell), 0).xyz;
  shift += sampleAtlas(uMap, uvw + shift).xyz;
  vec3 h = 0.27 / vec3(uGrid);
  vec3 q = uvw + shift;
  float amount = 0.0;
  for (int i = 0; i < 8; i++) {
    vec3 o = vec3((i & 1) * 2 - 1, (i & 2) - 1, ((i & 4) >> 1) - 1) * h;
    vec2 s = texture(uInk, q + o).rg;
    amount = max(amount, s.x + s.y);
  }
  outWarp = vec4(shift, amount);
}`

// Coarse volume: xy = optical depth of each ink towards the light, zw = average ink amount
const LIGHT_FRAGMENT =
  HEADER +
  /* glsl */ `
uniform sampler3D uInk;
uniform sampler3D uWarp;
uniform sampler3D uLightOld;
uniform vec3 uBox;
uniform vec3 uLightDir;
uniform float uLayer;
uniform vec3 uLightCell;
out vec4 outLight;
void main() {
  vec3 uvw = vec3(vUv, uLayer);
  vec2 ink = vec2(0.0);
  for (int i = 0; i < 8; i++) {
    vec3 o = vec3((i & 1) * 2 - 1, (i & 2) - 1, ((i & 4) >> 1) - 1) * 0.25 * uLightCell;
    vec4 warp = texture(uWarp, uvw + o);
    if (warp.w > 1e-4) ink += texture(uInk, uvw + o + warp.xyz).rg;
  }
  ink *= 0.125;

  vec2 depth = vec2(0.0);
  vec3 stride = uLightDir / uBox;
  float t = 0.012, dt = 0.02;
  for (int i = 0; i < 18; i++) {
    vec3 q = uvw + stride * (t + 0.5 * dt);
    if (any(notEqual(clamp(q, 0.0, 1.0), q))) break;
    depth += texture(uLightOld, q).zw * dt;
    t += dt;
    dt *= 1.09;
  }
  outLight = vec4(depth, ink);
}`

const MARCH_FRAGMENT =
  HEADER +
  ATLAS +
  /* glsl */ `
uniform sampler3D uInk;
uniform sampler3D uInkOld;     // ink volume of the previous resampling
uniform sampler2D uMapOld;     // flow map between the old and the new volume
uniform float uBlend;
uniform sampler3D uWarp;
uniform sampler3D uLight;
uniform sampler2D uMixRamp;
uniform vec3 uLightDir;
uniform vec3 uInkCell;       // world size of one ink voxel
uniform vec3 uAbsorbA;
uniform vec3 uAbsorbB;
uniform vec2 uTanHalf;
uniform float uDistance;
uniform float uSkip;
uniform float uDensity;
uniform float uIntensity;
uniform float uAmbient;
uniform float uShadow;
uniform float uDetailShadow;
uniform float uVeilGlow;
uniform float uDepthFade;
uniform float uHollow;
out vec4 outColor;

// Rays move over from the old ink volume to the new one a few at a time, so a resampling is never visible
bool useOld = false;
vec2 readInk(vec3 q) {
  return useOld ? texture(uInkOld, q).rg : texture(uInk, q).rg;
}
// Four taps instead of one: removes the facets of trilinear filtering
vec2 smoothInk(vec3 q) {
  vec3 h = 0.55 * uInkCell / uBox;
  return 0.25 * (readInk(q + h * vec3(1, 1, 1)) + readInk(q + h * vec3(-1, -1, 1))
               + readInk(q + h * vec3(-1, 1, -1)) + readInk(q + h * vec3(1, -1, -1)));
}
float gradientNoise(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }

void main() {
  vec3 ro = vec3(0.0, 0.0, uDistance);
  vec3 rd = normalize(vec3((vUv * 2.0 - 1.0) * uTanHalf, -1.0));
  vec3 half_ = 0.5 * uBox;
  vec3 ta = (-half_ - ro) / rd, tb = (half_ - ro) / rd;
  vec3 tn = min(ta, tb), tf = max(ta, tb);
  float t = max(max(tn.x, tn.y), tn.z);
  float end = min(min(tf.x, tf.y), tf.z);

  float voxel = uInkCell.x;
  float stepSize = voxel;
  float jitter = gradientNoise(gl_FragCoord.xy);
  t += jitter * stepSize;
  useOld = gradientNoise(gl_FragCoord.yx + 37.0) > uBlend;

  vec3 shade = vec3(0.0);        // light collected along the ray
  vec3 pigment = vec3(0.0);      // weight, share of ink B, share of diluted ink
  float transmittance = 1.0;
  float cosine = dot(rd, uLightDir);
  float phase = 0.85 + 0.3 * cosine * cosine;

  for (int i = 0; i < ${MAX_STEPS}; i++) {
    if (t > end || transmittance < 0.012) break;
    vec3 p = ro + rd * t;
    vec3 uvw = p / uBox + 0.5;
    vec4 warp = texture(uWarp, uvw);
    if (warp.w < 0.0025) { t += uSkip; continue; }

    vec3 q = uvw + warp.xyz;
    if (useOld) q += sampleAtlas(uMapOld, q).xyz;
    vec2 ink = smoothInk(q);
    float total = ink.x + ink.y;
    stepSize = voxel;
    if (total > 0.002) {
      stepSize = voxel * mix(1.3, 0.62, transmittance);
      vec4 local = texture(uLight, uvw);
      float crowd = local.z + local.w;
      // Aged ink is washed out from inside, its skin stays as a translucent membrane
      float body = total * (1.0 - uHollow * smoothstep(0.25, 0.85, crowd));
      float weight = transmittance * (1.0 - exp(-body * uDensity * stepSize));
      transmittance -= weight;

      if (weight > 0.003) {
        // Shadow from nearby folds: fine taps in the ink volume, then the coarse light volume
        vec3 l = uLightDir / uBox;
        vec2 near = readInk(q + l * voxel * 1.8) * 2.4
                  + readInk(q + l * voxel * 4.6) * 3.2
                  + readInk(q + l * voxel * 8.5) * 4.4;
        vec4 far = texture(uLight, uvw + l * voxel * 9.0);
        vec2 depth = (near * voxel * uDetailShadow + far.xy) * uDensity * uShadow;
        vec3 tau = uAbsorbA * depth.x + uAbsorbB * depth.y;

        // Ink around the point closes it from the diffuse light of the tank
        float open = exp(-2.2 * crowd);
        // Two scattering orders: direct light and light diffused inside the ink
        vec3 direct = 0.8 * exp(-tau * 0.85) + 0.2 * exp(-tau * 0.12) * (0.35 + 0.65 * open);
        float thin = 1.0 - smoothstep(0.05, 0.75, total);
        vec3 light = uIntensity * phase * direct * (1.0 + uVeilGlow * thin) + uAmbient * (0.15 + open);
        light *= exp(-uDepthFade * max(0.16 - p.z, 0.0));
        shade += weight * light;
        pigment += weight * vec3(1.0, ink.y / total, thin);
      }
    }
    t += stepSize;
  }
  // Layers mix as pigments, not as light: a blue veil over yellow turns green
  pigment.yz /= max(pigment.x, 1e-4);
  vec3 albedo = texture(uMixRamp, vec2(pigment.y * 0.984375 + 0.0078125, mix(0.25, 0.75, pigment.z))).rgb;
  outColor = vec4(albedo * shade, 1.0 - transmittance);
}`

const FINAL_FRAGMENT =
  HEADER +
  /* glsl */ `
uniform sampler2D uImage;
uniform vec3 uBackground;
uniform float uSaturation;
out vec4 outColor;
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec2 px = 1.0 / vec2(textureSize(uImage, 0));
  vec4 c = texture(uImage, vUv);
  vec4 blur = 0.25 * (texture(uImage, vUv + px * vec2(0.5, 1.0)) + texture(uImage, vUv + px * vec2(-1.0, 0.5))
                    + texture(uImage, vUv + px * vec2(1.0, -0.5)) + texture(uImage, vUv + px * vec2(-0.5, -1.0)));
  c = mix(c, blur, 0.7); // smooths the ray jitter
  vec3 color = max(c.rgb, 0.0);
  float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
  color = max(mix(vec3(luma), color, uSaturation), 0.0);
  // Shoulder on the brightest channel keeps the hue
  float peak = max(color.r, max(color.g, color.b));
  float mapped = peak < 0.6 ? peak : 0.6 + 0.4 * (1.0 - exp(-(peak - 0.6) / 0.4));
  color *= mapped / max(peak, 1e-5);
  color += uBackground * (1.0 - clamp(c.a, 0.0, 1.0));
  color = mix(color * 12.92, 1.055 * pow(max(color, 1e-6), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, color));
  color += (hash(gl_FragCoord.xy) - 0.5) / 255.0;
  outColor = vec4(color, 1.0);
}`

// Used after a resize or a quality change to carry the picture over to the new volumes
const MOVE_INK_FRAGMENT =
  HEADER +
  /* glsl */ `
uniform sampler3D uInk;
uniform sampler3D uWarp;
uniform vec3 uBox;
uniform vec3 uOldBox;
uniform float uLayer;
out vec4 outInk;
void main() {
  vec3 q = (vec3(vUv, uLayer) - 0.5) * uBox / uOldBox + 0.5;
  vec2 ink = vec2(0.0);
  if (all(equal(clamp(q, 0.0, 1.0), q))) ink = texture(uInk, q + texture(uWarp, q).xyz).rg;
  outInk = vec4(ink, 0.0, 1.0);
}`

const MOVE_VELOCITY_FRAGMENT =
  HEADER +
  ATLAS +
  /* glsl */ `
uniform sampler2D uVelocity;
uniform ivec3 uNewGrid;
uniform int uNewCols;
uniform vec3 uNewBox;
out vec4 outVelocity;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 tile = p / uNewGrid.xy;
  ivec3 cell = ivec3(p - tile * uNewGrid.xy, tile.x + tile.y * uNewCols);
  if (cell.z >= uNewGrid.z) { outVelocity = vec4(0.0); return; }
  vec3 q = ((vec3(cell) + 0.5) / vec3(uNewGrid) - 0.5) * uNewBox / uBox + 0.5;
  outVelocity = sampleAtlas(uVelocity, q);
}`

/** Every fullscreen pass, by name. */
export const SHADERS = {
  noise: NOISE_FRAGMENT,
  velocity: VELOCITY_FRAGMENT,
  divergence: DIVERGENCE_FRAGMENT,
  pressure: PRESSURE_FRAGMENT,
  project: PROJECT_FRAGMENT,
  curl: CURL_FRAGMENT,
  map: MAP_FRAGMENT,
  ink: INK_FRAGMENT,
  warp: WARP_FRAGMENT,
  light: LIGHT_FRAGMENT,
  march: MARCH_FRAGMENT,
  final: FINAL_FRAGMENT,
  moveInk: MOVE_INK_FRAGMENT,
  moveVelocity: MOVE_VELOCITY_FRAGMENT,
}
