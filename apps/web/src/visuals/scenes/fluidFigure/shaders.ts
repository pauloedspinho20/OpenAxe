/**
 * GLSL for the Fluid Figure scene, by Sabo Sugi (see ./definition.ts for credit).
 * Run as written by the pen, on a GlslStage: only the film pass was moved to
 * GLSL3 syntax.
 */
import {
  ARM_CELLS,
  CELL_COUNT,
  EAR_MAX,
  EAR_MIN,
  FLUID_MAX,
  FLUID_MIN,
  FLUID_RES,
  FLUID_TILES,
  HEAD_CELLS,
  PANELS,
  PROFILE_MAX,
  PROFILE_MIN,
  PROFILE_SIZE,
  type Triple,
} from './figure'

const PANEL_COUNT = PANELS.length

const floats = (values: readonly number[]) => values.map((v) => v.toFixed(3)).join(', ')
const extent = (min: Triple, max: Triple) => max.map((v, i) => v - min[i]!)

export const VERT = /* glsl */ `
precision highp float;
in vec3 position;
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`

export const FIGURE_BAKE_FRAGMENT = /* glsl */ `
precision highp float;
precision highp sampler2D;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uProfile;
uniform vec3 uVolumeMin, uVolumeMax;
uniform float uSlice, uNormalStep;

const float PROFILE_MIN = ${PROFILE_MIN.toFixed(3)};
const float PROFILE_MAX = ${PROFILE_MAX.toFixed(3)};
const float PROFILE_SIZE = ${PROFILE_SIZE.toFixed(1)};

vec4 profile(float y, int row) {
  float x = clamp((y - PROFILE_MIN) / (PROFILE_MAX - PROFILE_MIN), 0.0, 1.0) * (PROFILE_SIZE - 1.0);
  float i = min(floor(x), PROFILE_SIZE - 2.0);
  return mix(texelFetch(uProfile, ivec2(int(i), row), 0), texelFetch(uProfile, ivec2(int(i) + 1, row), 0), x - i);
}
float smin(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / k;
  return min(a, b) - h * h * k * 0.25;
}
float ellipsoid(vec3 p, vec3 r) {
  float k0 = length(p / r), k1 = length(p / (r * r));
  return k0 * (k0 - 1.0) / max(k1, 1e-4);
}
// Implicit loft: x^2 + (ratio * z)^2 - width^2(y)
float headLoft(vec3 p) {
  vec4 s = profile(p.y, 0);
  float z = p.z - s.y;
  float r = z > 0.0 ? s.z : s.w;
  return p.x * p.x + z * z * r * r - s.x;
}
float bodyLoft(vec3 p) {
  vec4 s = profile(p.y, 1);
  float z = p.z - s.y;
  // Rounded shoulders: the depth ratio follows the width of the slice
  float r2 = max(s.x, 0.02) / (s.z * s.z);
  return p.x * p.x + z * z * r2 - s.x;
}
// Exact for a sphere, first-order correct for the rest
float toDistance(float f, float gradient) {
  float g = 0.5 * gradient;
  return f / (g + sqrt(max(g * g - f, 0.0)) + 1e-4);
}
float headDistance(vec3 p) {
  const vec2 e = vec2(0.004, 0.0);
  vec3 g = vec3(headLoft(p + e.xyy) - headLoft(p - e.xyy), headLoft(p + e.yxy) - headLoft(p - e.yxy), headLoft(p + e.yyx) - headLoft(p - e.yyx)) / (2.0 * e.x);
  return toDistance(headLoft(p), length(g));
}
float bodyDistance(vec3 p) {
  const vec2 e = vec2(0.004, 0.0);
  vec3 g = vec3(bodyLoft(p + e.xyy) - bodyLoft(p - e.xyy), bodyLoft(p + e.yxy) - bodyLoft(p - e.yxy), bodyLoft(p + e.yyx) - bodyLoft(p - e.yyx)) / (2.0 * e.x);
  return toDistance(bodyLoft(p), length(g));
}
float bump(vec3 p, vec3 c, vec3 r) {
  vec3 q = (p - c) / r;
  return exp(-dot(q, q));
}
float smax(float a, float b, float k) { return -smin(-a, -b, k); }

// Flat egg: small circle (lobe) at the origin, large circle at (0, h)
float egg(vec2 p, float r1, float r2, float h) {
  p.x = abs(p.x);
  float b = (r1 - r2) / h, a = sqrt(1.0 - b * b);
  float k = dot(p, vec2(-b, a));
  if (k < 0.0) return length(p) - r1;
  if (k > a * h) return length(p - vec2(0.0, h)) - r2;
  return dot(p, vec2(a, b)) - r1;
}
// Right ear. q.x runs from the face to the back, q.y up, w away from the head.
const float EAR_SCALE = 1.08;
float ear(vec3 m) {
  vec3 p = (m - vec3(0.319, 0.402, -0.030)) / EAR_SCALE;
  float far = length(p - vec3(0.03, 0.0, -0.05));
  if (far > 0.26) return (far - 0.16) * EAR_SCALE;
  p.x -= 0.17 * p.y;                                       // follows the slope of the head
  const float FLARE_COS = 0.927, FLARE_SIN = 0.375;        // the back edge stands off by 22 degrees
  const float LEAN_COS = 0.970, LEAN_SIN = 0.242;          // the top leans back by 14 degrees
  float u = p.x * FLARE_SIN - p.z * FLARE_COS;
  float w = p.x * FLARE_COS + p.z * FLARE_SIN;
  vec2 q = vec2(u * LEAN_COS - p.y * LEAN_SIN - 0.048, p.y * LEAN_COS + u * LEAN_SIN);
  q.x += 0.016 * smoothstep(0.02, -0.10, q.y);             // the lobe sits closer to the face

  float e = egg(q - vec2(0.0, -0.080), 0.032, 0.065, 0.122);
  float front = smoothstep(0.012, -0.030, q.x);
  float low = smoothstep(0.015, -0.035, q.y);

  // Thin plate that sinks into the bowl
  float bowl = smoothstep(-0.014, -0.044, e);
  float level = -0.004 - 0.021 * bowl * (1.0 - smoothstep(-0.055, -0.085, -q.y - 0.12));
  float d = smax(e + 0.004, abs(w - level) - 0.0055, 0.006);
  // Helix: rolled rim, thick at the top, fades towards the lobe and the cheek
  float rim = mix(0.0118, 0.0070, smoothstep(0.0, -0.085, q.y)) * (1.0 - 0.65 * front * low);
  d = smin(d, length(vec2(e + 0.011, w - 0.003)) - rim, 0.006);
  // Antihelix: inner ridge along the back
  float ridge = 0.0085 * smoothstep(-0.030, 0.012, q.x + 0.25 * q.y) * smoothstep(-0.085, -0.045, q.y) * smoothstep(0.075, 0.030, q.y);
  d = smin(d, length(vec2(e + 0.036, w + 0.006)) - ridge, 0.010);
  // Root of the helix, tragus, antitragus and lobe
  vec2 root = q - vec2(-0.050, 0.018), dir = vec2(0.045, -0.014);
  float along = clamp(dot(root, dir) / dot(dir, dir), 0.0, 1.0);
  d = smin(d, length(vec3(root - dir * along, w + 0.004 + 0.012 * along)) - mix(0.0085, 0.0045, along), 0.010);
  d = smin(d, ellipsoid(vec3(q - vec2(-0.046, -0.022), w - 0.003), vec3(0.013, 0.019, 0.010)), 0.010);
  d = smin(d, ellipsoid(vec3(q - vec2(-0.014, -0.056), w + 0.001), vec3(0.014, 0.010, 0.009)), 0.010);
  d = smin(d, ellipsoid(vec3(q - vec2(-0.014, -0.084), w + 0.002), vec3(0.025, 0.026, 0.0095)), 0.010);
  // The bowl grows out of the head
  d = smin(d, ellipsoid(vec3(q - vec2(-0.028, 0.0), w + 0.046), vec3(0.036, 0.056, 0.030)), 0.018);
  return d * EAR_SCALE;
}

float figure(vec3 p) {
  vec3 m = vec3(abs(p.x), p.yz);
  float head = headDistance(p);
  // Soft mannequin face: eye sockets, cheeks, nose, lips
  head += 0.020 * bump(m, vec3(0.125, 0.430, 0.300), vec3(0.075, 0.055, 0.12));
  head -= 0.010 * bump(m, vec3(0.170, 0.300, 0.260), vec3(0.080, 0.070, 0.12));
  head -= 0.010 * bump(m, vec3(0.000, 0.500, 0.340), vec3(0.200, 0.040, 0.10));
  head = smin(head, ellipsoid(p - vec3(0.0, 0.300, 0.345), vec3(0.050, 0.100, 0.045)), 0.10);
  head = smin(head, ellipsoid(p - vec3(0.0, 0.140, 0.350), vec3(0.075, 0.030, 0.030)), 0.04);
  head += 0.008 * bump(p, vec3(0.0, 0.137, 0.375), vec3(0.090, 0.010, 0.05));
  head = smin(head, ear(m), 0.016);

  float body = bodyDistance(p);
  // Collar bones and the notch between them
  vec3 boneStart = vec3(0.07, -0.365, 0.115), boneEnd = vec3(0.46, -0.395, 0.075);
  float along = clamp(dot(m - boneStart, boneEnd - boneStart) / dot(boneEnd - boneStart, boneEnd - boneStart), 0.0, 1.0);
  float bone = length(m - mix(boneStart, boneEnd, along)) - mix(0.026, 0.016, along);
  body = smin(body, bone, 0.08);
  body += 0.016 * bump(p, vec3(0.0, -0.325, 0.140), vec3(0.055, 0.045, 0.08));
  return smin(head, body, 0.045);
}
void main() {
  vec3 p = mix(uVolumeMin, uVolumeMax, vec3(vUv, uSlice));
  float e = uNormalStep;
  vec3 g = vec3(
    figure(p + vec3(e, 0, 0)) - figure(p - vec3(e, 0, 0)),
    figure(p + vec3(0, e, 0)) - figure(p - vec3(0, e, 0)),
    figure(p + vec3(0, 0, e)) - figure(p - vec3(0, 0, e))) / (2.0 * e);
  outColor = vec4(g / max(length(g), 1e-4), figure(p));
}`

const LIGHT_CHUNK = /* glsl */ `
uniform vec4 uPanelDir[${PANEL_COUNT}];
uniform vec4 uPanelU[${PANEL_COUNT}];
uniform vec4 uPanelV[${PANEL_COUNT}];
uniform vec3 uPanelColor[${PANEL_COUNT}];

// Studio around the figure: black, with colored soft boxes
vec3 studio(vec3 d) {
  vec3 color = vec3(0.012, 0.007, 0.006) * (1.0 - 0.6 * d.y);
  for (int i = 0; i < ${PANEL_COUNT}; i++) {
    float c = dot(d, uPanelDir[i].xyz);
    if (c > 0.05) {
      vec2 uv = vec2(dot(d, uPanelU[i].xyz), dot(d, uPanelV[i].xyz)) / c;
      vec2 size = vec2(uPanelU[i].w, uPanelV[i].w);
      // Rounded, slightly wavy shapes read as liquid light instead of square lamps
      uv += 0.16 * size.yx * sin(uv.yx / size.yx * 2.6 + float(i) * 1.9);
      vec2 q = uv / size;
      q *= q;
      float s = (sqrt(sqrt(dot(q, q))) - 1.0) * min(size.x, size.y);
      float soft = uPanelDir[i].w;
      float m = smoothstep(soft, -soft, s);
      vec3 light = uPanelColor[i] * m * (0.86 + 0.22 * uv.y / size.y);
      // Large soft lamps run from deep blue at the rim to a pale core
      if (soft > 0.15) light = light * (0.25 + 0.95 * m) + dot(uPanelColor[i], vec3(0.55)) * vec3(0.55, 1.0, 1.05) * pow(m, 7.0);
      color += light;
    }
  }
  return color;
}`

const FLUID_CHUNK = /* glsl */ `
uniform sampler3D uFigure, uEar;
uniform vec3 uVolumeMin, uVolumeSize, uVolumeHalfTexel;
uniform vec4 uCells[${CELL_COUNT}];
uniform float uCellBlend, uGap;
const int HEAD_CELLS = ${HEAD_CELLS};
const int ARM_CELLS = ${ARM_CELLS};
const float PRESS = 0.048;         // rounding where a cell is pressed against the glass
const vec3 EAR_MIN = vec3(${floats(EAR_MIN)});
const vec3 EAR_SIZE = vec3(${floats(extent(EAR_MIN, EAR_MAX))});
const vec3 FLUID_MIN = vec3(${floats(FLUID_MIN)});
const vec3 FLUID_SIZE = vec3(${floats(extent(FLUID_MIN, FLUID_MAX))});
const vec3 FLUID_RES = vec3(${floats(FLUID_RES)});
const vec2 FLUID_TILES = vec2(${floats(FLUID_TILES)});

// xyz = normal, w = distance to the glass
vec4 glass(vec3 q) {
  vec3 u = (q - uVolumeMin) / uVolumeSize;
  vec3 c = clamp(u, uVolumeHalfTexel, 1.0 - uVolumeHalfTexel);
  vec4 s = textureLod(uFigure, c, 0.0);
  s.w += length((u - c) * uVolumeSize);
  // Fine volume around the ears, blended in at the border of its box
  vec3 e = (vec3(abs(q.x), q.yz) - EAR_MIN) / EAR_SIZE;
  vec3 inner = min(e, 1.0 - e);
  float border = min(inner.x, min(inner.y, inner.z));
  if (border > 0.02) {
    vec4 f = textureLod(uEar, e, 0.0);
    if (q.x < 0.0) f.x = -f.x;
    s = mix(s, f, smoothstep(0.02, 0.10, border));
  }
  return s;
}

float smin(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / k;
  return min(a, b) - h * h * k * 0.25;
}
vec4 sminG(vec4 a, vec4 b, float k) {
  float h = max(k - abs(a.w - b.w), 0.0) / k;
  vec4 r = a.w < b.w ? vec4(mix(a.xyz, b.xyz, h * 0.5), a.w) : vec4(mix(b.xyz, a.xyz, h * 0.5), b.w);
  r.w -= h * h * k * 0.25;
  return r;
}
vec4 smaxG(vec4 a, vec4 b, float k) { return -sminG(-a, -b, k); }

float headBound(vec3 p) {
  p.y -= clamp(p.y, -0.20, 0.58);
  return length(p) - 0.50;
}
float armBound(vec3 p) { return length(vec3(abs(p.x) - 0.78, p.y + 1.12, p.z + 0.02)) - 0.58; }

float cells(vec3 p) {
  float d = headBound(p);
  if (d < 0.1) {
    d = 1e3;
    for (int i = 0; i < HEAD_CELLS; i++) d = smin(d, length(p - uCells[i].xyz) - uCells[i].w, uCellBlend);
  }
  float a = armBound(p);
  if (a < 0.1) {
    int first = p.x < 0.0 ? HEAD_CELLS : HEAD_CELLS + ARM_CELLS;
    a = 1e3;
    for (int i = 0; i < ARM_CELLS; i++) a = smin(a, length(p - uCells[first + i].xyz) - uCells[first + i].w, uCellBlend * 2.5);
  }
  return min(d, a);
}
float fluid(vec3 p) {
  float a = glass(p).w + uGap, b = cells(p), k = PRESS;
  float h = max(k - abs(a - b), 0.0) / k;
  return max(a, b) + h * h * k * 0.25;
}
vec4 fluidG(vec3 p) {
  vec4 d = vec4(0.0, 1.0, 0.0, 1e3);
  if (headBound(p) < 0.1) {
    for (int i = 0; i < HEAD_CELLS; i++) {
      vec3 v = p - uCells[i].xyz;
      float l = length(v);
      d = sminG(d, vec4(v / max(l, 1e-4), l - uCells[i].w), uCellBlend);
    }
  }
  if (armBound(p) < 0.1) {
    int first = p.x < 0.0 ? HEAD_CELLS : HEAD_CELLS + ARM_CELLS;
    for (int i = 0; i < ARM_CELLS; i++) {
      vec3 v = p - uCells[first + i].xyz;
      float l = length(v);
      d = sminG(d, vec4(v / max(l, 1e-4), l - uCells[first + i].w), uCellBlend * 2.5);
    }
  }
  vec4 g = glass(p);
  g.w += uGap;
  return smaxG(g, d, PRESS);
}`

export const FLUID_MAP_FRAGMENT = /* glsl */ `
precision highp float;
precision highp sampler3D;
in vec2 vUv;
out vec4 outColor;
${FLUID_CHUNK}
void main() {
  vec2 t = vUv * FLUID_TILES;
  vec2 tile = floor(t);
  float slice = tile.x + tile.y * FLUID_TILES.x;
  vec3 u = vec3(t - tile, (slice + 0.5) / FLUID_RES.z);
  outColor = vec4(fluid(FLUID_MIN + u * FLUID_SIZE), 0.0, 0.0, 1.0);
}`

export const FIGURE_FRAGMENT = /* glsl */ `
precision highp float;
precision highp sampler3D;
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uFluidMap;
uniform vec3 uCameraPosition;
uniform mat4 uInverseViewProjection, uBodyInverse;
uniform mat3 uBodyRotation;
uniform float uPixel;
uniform vec3 uNeckRotation, uNeckShift;
uniform float uIor, uDispersion, uReflection, uOutlineWidth, uShellDetail;
uniform vec3 uOutline, uBackground;
${LIGHT_CHUNK}
${FLUID_CHUNK}

const vec3 NECK_PIVOT = vec3(0.0, -0.20, -0.06);
const int SPECTRAL_SAMPLES = 7;
const int INNER_BOUNCES = 3;

// Rotation by a scaled rotation vector (series, exact enough up to 45 degrees)
vec3 turn(vec3 v, vec3 r, float w) {
  float a2 = dot(r, r) * w * w;
  vec3 c = cross(r, v);
  return v + c * w * (1.0 - a2 / 6.0 * (1.0 - a2 / 20.0)) + cross(r, c) * w * w * (0.5 - a2 / 24.0 * (1.0 - a2 / 30.0));
}
// World -> rest pose. The bend grows along the neck, so the head stays rigid.
float neckWeight(vec3 p) {
  vec3 h = turn(p - NECK_PIVOT, uNeckRotation, -1.0) + NECK_PIVOT;
  return smoothstep(-0.30, 0.02, mix(p.y, h.y, 0.6));
}
vec3 toRest(vec3 p, out float w) {
  p = (uBodyInverse * vec4(p, 1.0)).xyz;
  w = neckWeight(p);
  return turn(p - NECK_PIVOT - uNeckShift * w, uNeckRotation, -w) + NECK_PIVOT;
}

// Coarse distance from the atlas, good for marching. The exact field finishes the job at the surface.
float fluidMap(vec3 p) {
  vec3 u = (p - FLUID_MIN) / FLUID_SIZE;
  vec3 c = clamp(u, 0.5 / FLUID_RES, 1.0 - 0.5 / FLUID_RES);
  float z = c.z * FLUID_RES.z - 0.5;
  float z0 = min(floor(z), FLUID_RES.z - 2.0);
  vec2 t0 = vec2(mod(z0, FLUID_TILES.x), floor(z0 / FLUID_TILES.x));
  vec2 t1 = vec2(mod(z0 + 1.0, FLUID_TILES.x), floor((z0 + 1.0) / FLUID_TILES.x));
  float d = mix(textureLod(uFluidMap, (t0 + c.xy) / FLUID_TILES, 0.0).r, textureLod(uFluidMap, (t1 + c.xy) / FLUID_TILES, 0.0).r, z - z0);
  return d + length((u - c) * FLUID_SIZE);
}

vec3 spectrum(float s) {
  // s = 0 red ... 1 violet, sums to white over the samples
  return max(vec3(1.0 - abs(s - 0.10) / 0.42, 1.0 - abs(s - 0.50) / 0.36, 1.0 - abs(s - 0.90) / 0.42), 0.0);
}

// Path through the fluid. Everything is traced in the rest pose, m turns it back to the world.
vec3 shadeFluid(vec3 p, vec3 rd, mat3 m) {
  vec4 g = fluidG(p);
  vec3 n = normalize(g.xyz);
  float c = clamp(-dot(rd, n), 0.0, 1.0);
  float fresnel = 0.035 + 0.965 * pow(1.0 - c, 5.0);
  vec3 color = studio(m * reflect(rd, n)) * min(fresnel * uReflection, 1.0);

  float iorRed = uIor - uDispersion * 0.5, iorBlue = uIor + uDispersion * 0.5;
  vec3 dir = refract(rd, n, 1.0 / uIor);
  vec3 dirRed = refract(rd, n, 1.0 / iorRed);
  vec3 dirBlue = refract(rd, n, 1.0 / iorBlue);
  vec3 pos = p - n * 0.004;
  float travelled = 0.0, s = 0.0;

  for (int bounce = 0; bounce < INNER_BOUNCES; bounce++) {
    // The path starts on the surface, so the first steps ignore the small distance
    s = 0.012;
    for (int j = 0; j < 26; j++) {
      float d = -fluidMap(pos + dir * s);
      if (d < 0.004 && s > 0.035) break;
      s += max(d * 0.95, 0.008);
    }
    vec4 e;
    for (int j = 0; j < 2; j++) {
      e = fluidG(pos + dir * s);
      s = max(s - clamp(e.w / max(dot(e.xyz, dir), 0.2), -0.03, 0.03), 0.002);
    }
    vec3 hit = pos + dir * s;
    e = fluidG(hit);
    vec3 out0 = normalize(e.xyz);
    travelled += s;

    vec3 leave = refract(dir, -out0, uIor);
    if (dot(leave, leave) < 0.5 && bounce < INNER_BOUNCES - 1) {
      dir = reflect(dir, out0);
      dirRed = reflect(dirRed, out0);
      dirBlue = reflect(dirBlue, out0);
      pos = hit - out0 * 0.004;
      continue;
    }
    break;
  }

  // Each color leaves at its own point with its own normal
  vec3 nRed = normalize(fluidG(pos + dirRed * s).xyz);
  vec3 nBlue = normalize(fluidG(pos + dirBlue * s).xyz);
  vec3 sum = vec3(0.0), weight = vec3(0.0);
  for (int k = 0; k < SPECTRAL_SAMPLES; k++) {
    float f = float(k) / float(SPECTRAL_SAMPLES - 1);
    vec3 w = spectrum(f);
    vec3 d = normalize(mix(dirRed, dirBlue, f));
    vec3 nk = normalize(mix(nRed, nBlue, f));
    vec3 o = refract(d, -nk, mix(iorRed, iorBlue, f));
    if (dot(o, o) < 0.5) o = reflect(d, nk);
    sum += w * studio(m * o);
    weight += w;
  }
  return color + (1.0 - fresnel) * min(sum / weight, vec3(1.7)) * exp(-travelled * vec3(0.55, 0.30, 0.12));
}

// The empty part of the glass: thin bent reflections close to the edges
vec3 shadeShell(vec3 q, vec3 rd, vec3 n, mat3 m) {
  const float SHELL_IOR = 1.18;
  vec3 dir = refract(rd, n, 1.0 / SHELL_IOR);
  float s = 0.012;
  for (int j = 0; j < 18; j++) {
    float d = -glass(q + dir * s).w;
    s += max(d * 0.9, 0.004);
    if (d < 0.002) break;
  }
  vec3 e = q + dir * s;
  vec3 back = glass(e).xyz;
  // Small unevenness of the glass breaks the bent light into thin lines
  vec3 k = e * 34.0 + 2.2 * sin(e.zxy * 17.0);
  back = normalize(back + 0.30 * sin(k + 1.8 * sin(k.yzx * 0.8)));
  vec3 o = refract(dir, -back, SHELL_IOR);
  if (dot(o, o) < 0.5) o = reflect(dir, back);
  // Light that goes straight through stays black, only bent rays are visible
  float bend = smoothstep(0.08, 0.40, 1.0 - dot(o, rd));
  float place = mix(1.0, 0.2, smoothstep(-0.15, 0.05, q.y));
  return studio(m * o) * uShellDetail * bend * place;
}

vec2 boxHit(vec3 ro, vec3 rd, vec3 lo, vec3 hi) {
  vec3 a = (lo - ro) / rd, b = (hi - ro) / rd;
  vec3 mn = min(a, b), mx = max(a, b);
  return vec2(max(max(mn.x, mn.y), mn.z), min(min(mx.x, mx.y), mx.z));
}

void main() {
  vec4 far4 = uInverseViewProjection * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
  vec3 ro = uCameraPosition;
  vec3 rd = normalize(far4.xyz / far4.w - ro);

  outColor = vec4(uBackground, 1.0);

  vec2 range = boxHit(ro, rd, vec3(-1.5, -1.72, -0.75), vec3(1.5, 1.15, 0.75));
  if (range.x > range.y) return;

  float t = max(range.x, 0.0), w = 0.0, closest = 1e3;
  bool found = false;
  vec3 q = vec3(0.0);
  vec4 g = vec4(0.0);
  for (int i = 0; i < 80; i++) {
    q = toRest(ro + rd * t, w);
    g = glass(q);
    float pixel = uPixel * t;
    if (g.w < pixel * 0.25) { found = true; break; }
    closest = min(closest, g.w / pixel);
    t += g.w * 0.8;
    if (t > range.y) break;
  }
  if (!found) {
    // Soft outer edge of the outline
    float edge = 1.0 - smoothstep(0.0, 1.4, closest);
    outColor.rgb = mix(uBackground, uOutline, edge);
    return;
  }

  // Rest pose -> world rotation at this point
  mat3 m = uBodyRotation * mat3(turn(vec3(1, 0, 0), uNeckRotation, w), turn(vec3(0, 1, 0), uNeckRotation, w), turn(vec3(0, 0, 1), uNeckRotation, w));
  vec3 rq = normalize(rd * m);
  vec3 n = normalize(g.xyz);
  float facing = clamp(-dot(rq, n), 0.0, 1.0);

  vec3 color = vec3(0.0);
  float s = 0.0;
  bool wet = false;
  for (int i = 0; i < 40; i++) {
    float d = fluidMap(q + rq * s);
    if (d < 0.010) {
      // Close to the surface: exact field
      d = fluid(q + rq * s);
      if (d < 0.0008) { wet = true; break; }
    }
    s += max(d * 0.92, 0.0015);
    if (s > 1.4) break;
  }
  if (wet) color = shadeFluid(q + rq * s, rq, m);
  else color = shadeShell(q, rq, n, m);

  // Glass skin: faint reflection and the bright outline
  float fresnel = pow(1.0 - facing, 4.0);
  color += studio(m * reflect(rq, n)) * fresnel * 0.05 * uReflection;
  float crown = smoothstep(0.35, 0.95, n.y) * smoothstep(0.45, 0.8, q.y);
  float limb = smoothstep(-0.55, -1.0, q.y);
  float jaw = smoothstep(0.1, -0.7, n.y) * smoothstep(-0.12, 0.0, q.y);
  float width = uOutlineWidth * (0.30 - 0.11 * crown - 0.08 * limb + 0.16 * jaw);
  float line = smoothstep(width, width * 0.6, facing);
  // Thin glass (the ears) catches light over its whole relief, otherwise its folds would be invisible
  if (abs(q.x) > EAR_MIN.x && all(lessThan(abs(q.yz - EAR_MIN.yz - 0.5 * EAR_SIZE.yz), 0.5 * EAR_SIZE.yz))) {
    float thin = smoothstep(-0.024, -0.013, glass(q - n * 0.026).w);
    line = max(line, thin * (0.025 + 0.975 * smoothstep(0.78, 0.20, facing)));
    width = mix(width, 0.55 * uOutlineWidth, thin);
  }
  float core = smoothstep(width * 0.75, width * 0.25, facing);
  vec3 rim = mix(uOutline, uOutline * 1.15 + 0.12 * dot(uOutline, vec3(0.333)), core);
  color = mix(color, rim * (1.0 - 0.72 * crown) * (1.0 - 0.6 * limb), line);

  outColor = vec4(min(color, vec3(6.0)), 1.0);
}`

export const FILM_FRAGMENT = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D tDiffuse;
uniform vec2 uTexel;
uniform float uAspect, uFrame, uAberration, uSharpen, uGrain;

float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
vec3 shoulder(vec3 c) {
  // Straight up to 0.7, then a soft roll-off, keeps the colors saturated
  vec3 h = max(c - 0.7, 0.0);
  return min(c, 0.7) + 0.3 * (1.0 - exp(-h / 0.3));
}
vec3 load(vec2 uv) {
  vec2 d = (uv - 0.5) * uAberration * 0.0024 + vec2(uAberration * 0.0006, 0.0);
  return shoulder(vec3(texture(tDiffuse, uv + d).r, texture(tDiffuse, uv).g, texture(tDiffuse, uv - d).b));
}
void main() {
  vec3 c = load(vUv);
  if (uSharpen > 0.0) {
    vec2 o = uTexel * 1.3;
    vec3 blur = 0.25 * (load(vUv + vec2(o.x, 0.0)) + load(vUv - vec2(o.x, 0.0)) + load(vUv + vec2(0.0, o.y)) + load(vUv - vec2(0.0, o.y)));
    c = max(c + (c - blur) * uSharpen, 0.0);
  }
  c = mix(c * 12.92, 1.055 * pow(max(c, 1e-5), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  // Film grain at 24 fps, only on the lit parts, so a black background stays clean
  vec2 cell = floor(vUv * vec2(1080.0 * uAspect, 1080.0));
  float g = hash(cell + uFrame * 17.13) + hash(cell * 1.37 + uFrame * 5.71 + 40.0) - 1.0;
  float light = dot(c, vec3(0.333));
  c += g * uGrain * 0.045 * (1.0 - 0.5 * light) * smoothstep(0.0, 0.10, light);
  outColor = vec4(c, 1.0);
}`
