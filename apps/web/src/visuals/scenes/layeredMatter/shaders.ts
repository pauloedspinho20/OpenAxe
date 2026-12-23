/**
 * GLSL for the Layered Matter scene, by Sabo Sugi (see ./definition.ts for credit).
 * Run as written by the pen, on a GlslStage.
 */
import { SHAPES, type Shape } from './shapes'

export const FULLSCREEN_VERT = /* glsl */ `
in vec3 position;
void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`

export const bodyGlsl = (from: Shape, to: Shape) => /* glsl */ `
#define MORPH ${from === to ? 0 : 1}
#define CUBE_A ${from === SHAPES.Cube ? 1 : 0}
#define CUBE_B ${to === SHAPES.Cube ? 1 : 0}
uniform float uMorph;                  // 0..1 between the two
uniform float uEdge;

float smin(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / k;
  return min(a, b) - h * h * k * 0.25;
}

float smax(float a, float b, float k) { return -smin(-a, -b, k); }

vec3 softAbs(vec3 p) { return sqrt(p * p + uEdge * uEdge); }       // mirror planes with rounded edges
vec2 turn(vec2 p, float a) { float c = cos(a), s = sin(a); return vec2(c * p.x - s * p.y, s * p.x + c * p.y); }

// Closed bodies, before any cut
float sdFrom(vec3 p) {${from.sdf}
}
${
  from === to
    ? ''
    : `float sdTo(vec3 p) {${to.sdf}
}`
}

float sdBody(vec3 p) {
#if MORPH == 1
  return mix(sdFrom(p), sdTo(p), uMorph);
#else
  return sdFrom(p);
#endif
}
`

/** Cells per axis of the baked volume. */
export const FIELD_SIZE = 64
/** The volume's slices are laid out as 8 x 8 tiles. */
export const FIELD_TILES = 8

export const FIELD_FRAG = /* glsl */ `
precision highp float;
layout(location = 0) out vec4 outCut;   // xyz = gradient, w = distance to the cavities
layout(location = 1) out vec4 outFlow;  // xyz = gradient, w = liquid field

uniform vec4  uCavity[CAVITIES];       // xyz = centre, w = radius
uniform float uBlend;                  // softness of merging cavities
uniform vec3  uVolume;
uniform float uFlowScale;
uniform float uFlowTime;

// Liquid field: repeated sine folding gives long silky currents
float flowField(vec3 p) {
  vec3 q = p * 1.35 * uFlowScale + vec3(0.3, 1.9, 4.2);
  float a = 0.90;
  for (int i = 0; i < 3; i++) {
    q += a * sin(q.yzx * 1.15 + vec3(0.0, 1.7, 3.9) + uFlowTime * vec3(0.21, -0.17, 0.13));
    q = vec3(0.80 * q.x + 0.60 * q.z, q.y, 0.80 * q.z - 0.60 * q.x) * 1.12;
    a *= 0.72;
  }
  return 0.5 * (sin(q.x) + sin(q.y + 0.6 * q.z));
}

void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  ivec2 tile = px / FIELD_SIZE;
  vec3 cell = vec3(px - tile * FIELD_SIZE, tile.y * FIELD_TILES + tile.x);
  vec3 p = (cell / float(FIELD_SIZE - 1) * 2.0 - 1.0) * uVolume;

  float cav = 10.0;
  vec3 g = vec3(0.0);
  for (int i = 0; i < CAVITIES; i++) {
    vec3 v = p - uCavity[i].xyz;
    float len = length(v);
    float d = len - uCavity[i].w;
    float h = max(uBlend - abs(cav - d), 0.0) / uBlend;
    float w = d < cav ? 1.0 - 0.5 * h : 0.5 * h;     // weight of the new node
    g = mix(g, v / max(len, 1e-5), w);
    cav = min(cav, d) - h * h * uBlend * 0.25;
  }
  outCut = vec4(g, cav);

  const float e = 0.01;
  float f = flowField(p);
  outFlow = vec4(vec3(flowField(p + vec3(e, 0, 0)), flowField(p + vec3(0, e, 0)), flowField(p + vec3(0, 0, e))) / e - f / e, f);
}`

export const FLOOR_FRAG = /* glsl */ `
precision highp float;
out vec4 outColor;
uniform mat3 uObjToWorld;
uniform mat3 uLightRot;
//BODY
void main() {
  vec3 pw = vec3(0.0, -1.95, 0.0);
  pw.xz = (gl_FragCoord.xy / 96.0 * 2.0 - 1.0) * 5.0;
  vec3 ro = pw * uObjToWorld;                          // transpose = inverse
  vec3 rd = normalize(vec3(-0.12, 1.0, 0.2)) * uLightRot * uObjToWorld;
  float res = 1.0, t = 0.2;
  for (int i = 0; i < 24; i++) {
    float d = sdBody(ro + rd * t);
    res = min(res, 0.5 + 0.5 * 2.2 * d / t);
    if (res < 0.0) break;
    t += clamp(d * 0.6, 0.06, 0.3);
    if (t > 5.0) break;
  }
  res = max(res, 0.0);
  outColor = vec4(res * res * (3.0 - 2.0 * res));
}`

export const SCENE_FRAG = /* glsl */ `
precision highp float;
precision highp sampler2D;

out vec4 outColor;

uniform vec2  uResolution;
uniform vec3  uCamPos;                 // object space
uniform mat3  uCamMat;                 // camera to object space
uniform mat3  uObjToWorld;
uniform float uTanFov;

uniform vec2  uJitter;                 // sub-pixel offset of this frame
uniform float uDetail;                 // texture footprint relative to a rendered pixel
uniform sampler2D uFieldCut;
uniform sampler2D uFieldFlow;
uniform sampler2D uFloor;
uniform vec3  uVolume;

uniform float uRim;
uniform vec2  uInner;                  // inscribed radii of both shapes
uniform float uScale;                  // blended inscribed radius, scales the relief
uniform vec3  uBound;
uniform float uAbstract;               // how far the coats drift from the shells of the body
uniform float uFold;                   // height of the carved folds
uniform float uSheets;                 // number of silk sheets from the skin to the heart

uniform sampler2D uLayers;             // rgb = colour, a = metal mask
uniform float uCoat;
uniform float uMetalRough;
uniform float uRelief;
uniform float uGlow;
uniform float uSheen;
uniform vec3  uBackdrop;

uniform float uKey;
uniform float uRimLight;
uniform float uFill;
uniform float uShadow;
uniform mat3  uLightRot;

const float FLOOR_Y = -1.95;
const float LAYER_TEX = 2048.0;

float gPixel;

//BODY

// ------------------------------------------------------------
//  Studio: large soft boxes around the object (world space)
// ------------------------------------------------------------
float softBox(vec3 d, vec3 L, vec3 R, vec2 size, float blur) {
  float z = dot(d, L);
  if (z < 0.02) return 0.0;
  vec3 U = cross(L, R);
  vec2 q = abs(vec2(dot(d, R), dot(d, U)) / z) - size;
  vec2 m = 1.0 - smoothstep(vec2(-blur), vec2(blur), q);
  return m.x * m.y;
}

vec3 studio(vec3 d, float rough) {
  d = uLightRot * d;
  float b = 0.05 + rough * 1.6;
  float norm = 1.0 / (1.0 + rough * 2.2);
  // Room: warm floor bounce, darker ceiling
  vec3 col = uBackdrop * mix(0.34, 0.10, smoothstep(-0.7, 0.8, d.y)) * uFill;
  // Overhead key with a gentle gradient across its surface
  vec3 kl = normalize(vec3(-0.25, 1.0, 0.42));
  float key = softBox(d, kl, normalize(cross(vec3(0, 0, 1), kl)), vec2(0.95, 0.55), b);
  col += vec3(1.0, 0.965, 0.92) * key * (3.2 + 2.2 * d.x) * uKey * norm;
  // Curtain of tall panels: gives the black lacquer its piano gloss
  float az = atan(d.x, d.z);
  float window = smoothstep(-0.95, -0.35, d.y) * (1.0 - smoothstep(0.35, 0.8, d.y));
  float wide = pow(0.5 + 0.5 * cos(az * 5.0 + 0.7 + d.y * 0.8), 3.0) * (0.75 + 0.45 * sin(az * 2.0 + 1.0)) * 2.7;
  wide *= mix(0.22, 1.0, smoothstep(-0.7, 0.25, d.z));      // dim behind the object, where Fresnel is strong
  col += mix(vec3(0.70, 0.80, 1.0), vec3(1.0, 0.90, 0.82), 0.5 - 0.5 * sin(az)) * wide * window * uRimLight;
  vec3 sl = normalize(vec3(-1.0, 0.0, 0.62));
  col += vec3(1.0, 0.94, 0.86) * softBox(d, sl, normalize(cross(vec3(0, 1, 0), sl)), vec2(0.10, 1.5), b * 0.7) * 6.5 * uRimLight * norm;
  // Low back light, tilted so that the top face carries a soft gradient
  vec3 bl = normalize(vec3(0.45, 0.42, -1.0));
  vec3 br = normalize(cross(normalize(vec3(0.35, 1.0, 0.0)), bl));
  col += vec3(1.0, 0.93, 0.85) * softBox(d, bl, br, vec2(0.22, 0.42), 0.30 + b) * 2.6 * uRimLight * norm;
  return col;
}

// Diffuse light from the same set-up
vec3 irradiance(vec3 nw, float shadow, float ao) {
  vec3 n = uLightRot * nw;
  vec3 kl = normalize(vec3(-0.25, 1.0, 0.42));
  vec3 e = vec3(1.0, 0.965, 0.92) * 2.1 * uKey * shadow * max(0.0, (dot(n, kl) + 0.15) / 1.15);
  e += vec3(1.0, 0.93, 0.84) * 0.75 * uRimLight * ao * max(0.0, (dot(n, normalize(vec3(-1.0, 0.12, 0.55))) + 0.2) / 1.2);
  e += vec3(0.72, 0.84, 1.0) * 0.45 * uRimLight * ao * max(0.0, (dot(n, normalize(vec3(1.0, 0.28, 0.35))) + 0.3) / 1.3);
  e += uBackdrop * mix(0.55, 0.30, n.y * 0.5 + 0.5) * uFill * ao;
  return e;
}

// ------------------------------------------------------------
//  Geometry
// ------------------------------------------------------------
// ------------------------------------------------------------
//  Baked volume, read with manual interpolation between slices
// ------------------------------------------------------------
vec3 fieldCell(vec3 p) {
  return clamp(p / uVolume * 0.5 + 0.5, 0.0, 1.0) * float(FIELD_SIZE - 1);
}

vec4 readField(sampler2D field, vec3 g) {
  const float n = float(FIELD_SIZE), tiles = float(FIELD_TILES);
  float z = min(floor(g.z), n - 2.0);
  vec2 a = vec2(mod(z, tiles), floor(z / tiles));
  vec2 b = vec2(mod(z + 1.0, tiles), floor((z + 1.0) / tiles));
  vec2 c = g.xy + 0.5;
  const float texel = 1.0 / (n * tiles);
  return mix(textureLod(field, (a * n + c) * texel, 0.0), textureLod(field, (b * n + c) * texel, 0.0), g.z - z);
}

// Smooth union of body and cavities, w = weight of the cavity side
float carve(float body, float cav, out float w) {
  float k = uRim * 2.0;
  float a = -body;
  float h = max(k - abs(a - cav), 0.0) / k;
  w = cav < a ? 1.0 - 0.5 * h : 0.5 * h;
  return h * h * k * 0.25 - min(a, cav);
}

float mapSolid(vec3 p) {
  float body = sdBody(p);
  if (body > 0.6) return body;
  float w;
  return carve(body, readField(uFieldCut, fieldCell(p)).w, w);
}

vec3 bodyGradient(vec3 p) {
  const vec2 e = vec2(1.0, -1.0) * 0.0015;
  return normalize(e.xyy * sdBody(p + e.xyy) + e.yyx * sdBody(p + e.yyx)
                 + e.yxy * sdBody(p + e.yxy) + e.xxx * sdBody(p + e.xxx));
}

// Cube: exact shells near the skin, softer shells further in
float cubeDepth(vec3 p) {
  vec3 a = abs(p);
  const float k = 0.16;
  float m = max(a.x, a.y);
  float h = max(k - abs(a.x - a.y), 0.0) / k;
  m += h * h * k * 0.25;
  h = max(k - abs(m - a.z), 0.0) / k;
  m = max(m, a.z) + h * h * k * 0.25;
  m = min(m, 1.0);
  vec3 p2 = p * p;
  float soft = sqrt(sqrt(dot(p2, p2)));
  return 1.0 - mix(m, soft, 1.0 - smoothstep(0.62, 0.95, m));
}

// Depth below the skin of any shape: 0 on the surface, 1 in the heart
float shellDepth(vec3 p) {
#if CUBE_A == 1
  float d = cubeDepth(p);
#else
  float d = -sdFrom(p) / uInner.x;
#endif
#if MORPH == 1
#if CUBE_B == 1
  float e = cubeDepth(p);
#else
  float e = -sdTo(p) / uInner.y;
#endif
  // Blend real distances, so the skin stays black while the body melts
  d = min(mix(d * uInner.x, e * uInner.y, uMorph), -sdBody(p)) / uScale;
#endif
  return d;
}

// Coat coordinate after the currents have dragged the sheets around
float coatFrom(float depth, float flow) {
  float m = smoothstep(0.075, 0.34, depth) * min(uAbstract, 1.0);
  float c = depth + (flow * 0.36 + 0.05) * uAbstract * m;
  // Never fall back to the black skin: keep a gentle slope into the block
  float low = 0.088 + (depth - 0.088) * 0.30;
  if (depth < 0.088) return c;
  float k = 0.002 + 0.07 * m;
  float h = max(k - abs(c - low), 0.0) / k;
  return max(c, low) + h * h * k * 0.25;
}

// Every sheet swells towards its lip and then drops onto the next one
float sheetHeight(float c) {
  float x = fract(c * uSheets);
  const float w = 0.20;
  float rise = min(x / (1.0 - w), 1.0);
  float fall = 0.5 + 0.5 * cos(3.14159265 * clamp((x - 1.0 + w) / w, 0.0, 1.0));
  return rise * rise * (1.6 - 0.6 * rise) * fall;
}

// Safe step towards the carved relief: positive outside, below zero inside
float mapRelief(vec3 p, float amp) {
  float body = sdBody(p);
  if (body > 0.6) return (body - amp * 0.55) * 0.95;
  vec3 cell = fieldCell(p);
  vec4 cutter = readField(uFieldCut, cell);
  float w;
  float d = carve(body, cutter.w, w);
  if (d > 0.012 + amp * 0.55) return (d - amp * 0.55) * 0.95;    // cheap far away
  if (w <= 0.0) return d * 0.95;                                 // plain skin has no relief
  vec3 g = -cutter.xyz;
  if (w < 1.0) g = -mix(-bodyGradient(p), cutter.xyz, w);
  float len = length(g);
  vec3 wall = p - g * (d / max(len, 1e-5));
  float depth = shellDepth(wall);
  float m = smoothstep(0.06, 0.20, depth) * smoothstep(0.62, 0.96, len);   // folds calm down on the crests
  if (m <= 0.0) return d * 0.95;
  float c = coatFrom(depth, readField(uFieldFlow, fieldCell(wall)).w);
  return (d - (sheetHeight(c) - 0.45) * amp * m) * 0.6;
}

// Everything the shading needs to know about a wall point, evaluated once
struct Wall { vec3 n; float shell; float coat; vec3 grad; float relief; };

Wall wallAt(vec3 p) {
  Wall o;
  vec4 cutter = readField(uFieldCut, fieldCell(p));
  float w;
  float d = carve(sdBody(p), cutter.w, w);
  vec3 g = -cutter.xyz;
  if (w < 1.0) g = -mix(-bodyGradient(p), cutter.xyz, w);
  float len = length(g);
  o.n = g / max(len, 1e-5);
  vec3 wall = p - o.n * d;
  o.shell = shellDepth(wall);
  o.relief = smoothstep(0.06, 0.20, o.shell) * smoothstep(0.62, 0.96, len);
  vec4 flow = readField(uFieldFlow, fieldCell(wall));
  o.coat = coatFrom(o.shell, flow.w);
  const float h = 0.004;
  o.grad = vec3(coatFrom(shellDepth(wall + vec3(h, 0, 0)), flow.w + flow.x * h),
                coatFrom(shellDepth(wall + vec3(0, h, 0)), flow.w + flow.y * h),
                coatFrom(shellDepth(wall + vec3(0, 0, h)), flow.w + flow.z * h)) - o.coat;
  o.grad /= h;
  o.grad -= o.n * dot(o.grad, o.n);
  return o;
}

vec2 boxSpan(vec3 ro, vec3 rd, vec3 h) {
  vec3 m = 1.0 / rd;
  vec3 a = -m * ro, b = abs(m) * h;
  vec3 t0 = a - b, t1 = a + b;
  return vec2(max(max(t0.x, t0.y), t0.z), min(min(t1.x, t1.y), t1.z));
}

// Distance along the camera ray, negative = miss
float marchRelief(vec3 ro, vec3 rd) {
  vec2 span = boxSpan(ro, rd, uBound);
  if (span.y <= max(span.x, 0.0)) return -1.0;
  float amp = 0.055 * uFold * uScale;
  float t = max(span.x, 0.0), tPrev = t, last = 1.0;
  float eps = max(0.0006, t * gPixel * 0.2);
  for (int i = 0; i < RAY_STEPS; i++) {
    float d = mapRelief(ro + rd * t, amp);
    if (d < eps) {
      if (d < -eps) {
        // Stepped through a thin lip: bisect back to its front side
        float lo = tPrev, hi = t;
        for (int j = 0; j < 5; j++) {
          float mid = 0.5 * (lo + hi);
          if (mapRelief(ro + rd * mid, amp) < 0.0) hi = mid; else lo = mid;
        }
        t = hi;
      }
      return t;
    }
    tPrev = t;
    last = d;
    t += d;
    if (t > span.y) return -1.0;
  }
  return last < 0.02 ? t : -1.0;      // grazing rays that ran out of steps still belong to the wall
}

// Reflected ray against the smooth solid
float marchSolid(vec3 ro, vec3 rd) {
  float end = boxSpan(ro, rd, uBound).y;
  float t = 0.01, last = 1.0;
  for (int i = 0; i < REFLECT_STEPS; i++) {
    if (t > end) return -1.0;
    last = mapSolid(ro + rd * t);
    if (last < 0.0015) return t;
    t += last * 0.95;
  }
  return last < 0.02 ? t : -1.0;
}

// Coarse visibility of the studio along a reflected ray
float openness(vec3 ro, vec3 rd) {
  float end = boxSpan(ro, rd, uBound).y;
  float res = 1.0, t = 0.06;
  for (int i = 0; i < 9; i++) {
    if (t > end) break;
    float d = mapSolid(ro + rd * t);
    res = min(res, 9.0 * d / t);
    if (res < 0.02) return 0.0;
    t += clamp(d, 0.06, 0.45);
  }
  return res;
}

float softShadow(vec3 ro, vec3 rd, float k) {
  float end = boxSpan(ro, rd, uBound).y;               // nothing can cast a shadow outside the box
  float res = 1.0, t = 0.03;
  for (int i = 0; i < 18; i++) {
    if (t > end) break;
    float d = mapSolid(ro + rd * t);
    res = min(res, 0.5 + 0.5 * k * d / t);
    if (res < 0.0) break;
    t += clamp(d, 0.03, 0.35);
  }
  res = max(res, 0.0);
  return res * res * (3.0 - 2.0 * res);
}

float ambientOcclusion(vec3 p, vec3 n) {
  float o = 0.0, w = 1.0;
  for (int i = 1; i <= 4; i++) {
    float h = 0.0385 * float(i) * float(i);
    o += (h - mapSolid(p + n * h)) * w;
    w *= 0.62;
  }
  return clamp(1.0 - 1.15 * o, 0.0, 1.0);
}

// ------------------------------------------------------------
//  Lacquer sheets
// ------------------------------------------------------------
struct Surface { vec3 color; float metal; vec3 n; float depth; vec3 along; float fold; };

Surface lacquer(Wall wall, vec3 n, vec3 rd, float foot) {
  Surface s;
  vec3 g = wall.grad;
  float shell = wall.shell, depth = wall.coat;
  vec3 gt = g - n * dot(g, n);                       // gradient along the surface
  float rate = length(gt);
  float ndv = max(-dot(n, rd), 0.12);
  // Exact pixel footprint across the layers
  vec3 along = gt / max(rate, 1e-4);
  float stretch = 1.0 / sqrt(max(1.0 - pow(dot(along, rd), 2.0), ndv * ndv));
  float fw = rate * foot * stretch;
  float x = clamp(depth, 0.0, 1.0);
  float lod = max(log2(fw * LAYER_TEX), 0.0);
  vec4 c = textureLod(uLayers, vec2(x, 0.5), lod);
  s.color = c.rgb;
  s.metal = c.a;
  s.depth = max(depth, 0.0);
  s.along = along;
  float sx = fract(depth * uSheets);
  float shade = mix(0.30, 1.0, smoothstep(0.0, 0.5, sx));
  s.fold = mix(1.0, mix(shade, 0.8, clamp(fw * uSheets * 1.5, 0.0, 1.0)), smoothstep(0.05, 0.2, shell) * min(uFold, 1.0));
  // Metal inlays sit slightly proud of the lacquer
  float e = max(fw, 0.0022);
  float bump = textureLod(uLayers, vec2(x + e, 0.5), lod).a - textureLod(uLayers, vec2(x - e, 0.5), lod).a;
  s.n = normalize(n - along * bump * uRelief * 0.32 * smoothstep(0.02, 0.25, rate) / (1.0 + fw * 500.0));
  return s;
}

// ------------------------------------------------------------
//  Shading
// ------------------------------------------------------------
vec3 toWorld(vec3 d) { return uObjToWorld * d; }

vec3 shadeBase(vec3 p, vec3 rd, Surface s, float shadow, float ao) {
  // Multi-bounce occlusion keeps cavities rich instead of grey
  vec3 aoc = pow(vec3(max(ao, 0.02)), 1.0 - 0.55 * s.color);
  vec3 light = irradiance(toWorld(s.n), shadow, ao);
  vec3 diff = s.color * light * aoc * (1.0 - s.metal) * 0.62;
  vec3 spec = vec3(0.0);
  if (s.metal > 0.004) {
    float ndv = max(-dot(s.n, rd), 0.0);
    vec3 f = s.color + (1.0 - s.color) * pow(1.0 - ndv, 5.0);
    spec = f * studio(toWorld(reflect(rd, s.n)), uMetalRough) * mix(ao, 1.0, 0.25) * mix(0.45, 1.0, shadow);
    spec += s.color * light * aoc * 0.22;
  }
  // Silk: a soft anisotropic highlight running across the currents
  vec3 L = normalize(vec3(-0.25, 1.0, 0.42)) * uLightRot * uObjToWorld;
  float th = dot(s.along, normalize(L - rd));
  float silk = pow(max(1.0 - th * th, 0.0), 10.0) * max(dot(s.n, L) * 0.5 + 0.5, 0.0);
  vec3 sheen = mix(s.color, vec3(1.0), 0.18) * silk * smoothstep(0.05, 0.3, s.depth) * uSheen * ao * 0.55 * (0.35 + 0.65 * shadow);
  diff += sheen * (1.0 - 0.5 * s.metal);
  // Light soaking through the coats from the heart of the block
  vec3 glow = s.color * s.color * smoothstep(0.08, 0.75, s.depth) * uGlow * (1.0 - 0.6 * s.metal);
  return diff + spec * s.metal + glow;
}

// Colour seen by a reflected ray
vec3 traceReflection(vec3 ro, vec3 rd, float dist) {
  float t = marchSolid(ro, rd);
  if (t < 0.0) return studio(toWorld(rd), 0.0);
  vec3 p = ro + rd * t;
  Wall wall = wallAt(p);
  vec3 n = wall.n;
  Surface s = lacquer(wall, n, rd, (dist + t) * gPixel * 2.0);
  float ao = clamp(0.35 + 0.65 * mapSolid(p + n * 0.25) / 0.25, 0.0, 1.0);
  vec3 col = shadeBase(p, rd, s, 0.75 * ao, ao);
  float fr = 0.04 + 0.96 * pow(1.0 - max(-dot(s.n, rd), 0.0), 5.0);
  return col + studio(toWorld(reflect(rd, s.n)), 0.0) * fr * uCoat * ao;
}

vec3 backdrop(vec3 roW, vec3 rdW, vec2 uv) {
  // Seamless paper sweep: no horizon line, only light falling off
  float g = exp(-dot(uv * vec2(0.62, 0.8) - vec2(-0.12, 0.16), uv * vec2(0.62, 0.8) - vec2(-0.12, 0.16)) * 0.9);
  vec3 col = uBackdrop * mix(0.12, 0.72, g);
  if (rdW.y < -0.01) {
    float t = (FLOOR_Y - roW.y) / rdW.y;
    vec3 p = roW + rdW * t;
    float r = length(p.xz);
    if (r < 5.0) {
      float sh = textureLod(uFloor, p.xz * 0.1 + 0.5, 0.0).r;
      float contact = exp(-r * r * 0.42);
      float fade = 1.0 - smoothstep(2.6, 5.0, r);
      col *= 1.0 - uShadow * fade * (0.78 * (1.0 - sh) + 0.22 * contact);
    }
  }
  return col;
}

// rgb = light, a = distance along the ray (negative = backdrop)
vec4 render(vec2 frag) {
  vec2 uv = (2.0 * frag - uResolution) / uResolution.y;
  vec3 rd = uCamMat * normalize(vec3(uv * uTanFov, -1.0));
  vec3 ro = uCamPos;
  float t = marchRelief(ro, rd);
  if (t < 0.0) return vec4(backdrop(toWorld(ro), toWorld(rd), uv), -1.0);

  vec3 p = ro + rd * t;
  float foot = t * gPixel * uDetail;
  vec3 lightDir = normalize(vec3(-0.25, 1.0, 0.42)) * uLightRot * uObjToWorld;

  // Relief normal from the slope of the sheets
  Wall wall = wallAt(p);
  vec3 n = wall.n;
  float amp = 0.055 * uFold * uScale * wall.relief;
  if (amp > 0.0) {
    float e = clamp(length(wall.grad) * foot * 0.7, 0.0008, 0.02);
    float slope = (sheetHeight(wall.coat + e) - sheetHeight(wall.coat - e)) / (2.0 * e);
    n = normalize(n - wall.grad * slope * amp);
  }

  Surface s = lacquer(wall, n, rd, foot);
  float ao = ambientOcclusion(p, n) * s.fold;
  float ndl = dot(n, lightDir);
  float shadow = ndl > -0.15 ? softShadow(p + n * 0.045, lightDir, 5.0) : 0.0;
  vec3 col = shadeBase(p, rd, s, shadow, ao);

  // Polished clear coat over everything
  float ndv = max(-dot(s.n, rd), 0.0);
  float F = min((0.06 + 0.94 * pow(1.0 - ndv, 5.0)) * uCoat, 1.0);
  F *= mix(1.0, 0.55 * s.fold, smoothstep(0.08, 0.25, s.depth));      // satin inside, piano gloss outside
  vec3 r = reflect(rd, s.n);
  if (dot(r, n) < 0.0) r = reflect(r, n);

  // Weak satin reflections see only the lights, strong ones trace the scene
  float traced = smoothstep(0.034, 0.05, F);
  vec3 refl = vec3(0.0);
  if (traced < 1.0) {
    float open = openness(p + n * 0.02, r);
    refl = mix(s.color * 0.35, studio(toWorld(r), 0.0), open);
  }
  if (traced > 0.0) refl = mix(refl, traceReflection(p + n * 0.006, r, t), traced);
  return vec4(col * (1.0 - F * 0.8) + refl * F, t);
}

void main() {
  gPixel = 2.0 * uTanFov / uResolution.y;
  vec4 c = render(gl_FragCoord.xy + uJitter);
  if (any(isnan(c)) || any(isinf(c))) c = vec4(0.0, 0.0, 0.0, -1.0);
  outColor = vec4(min(c.rgb, vec3(20.0)), c.a);
}`

export const TEMPORAL_FRAG = /* glsl */ `
precision highp float;
precision highp sampler2D;
out vec4 outColor;

uniform sampler2D tScene;
uniform sampler2D tHistory;
uniform vec2  uResolution;             // rendered size
uniform vec2  uOutput;                 // output size
uniform vec2  uJitter;
uniform vec3  uCamPos;
uniform mat3  uCamMat;
uniform float uTanFov;
uniform vec3  uPrevCamPos;
uniform mat3  uPrevCamMat;
uniform float uPrevTanFov;
uniform float uKeep;                   // 0 = ignore the history

vec3 squeeze(vec3 c) { return c / (1.0 + max(c.r, max(c.g, c.b))); }
vec3 expand(vec3 c) { return c / max(1.0 - max(c.r, max(c.g, c.b)), 0.02); }
vec3 toYCoCg(vec3 c) { return vec3(dot(c, vec3(0.25, 0.5, 0.25)), dot(c, vec3(0.5, 0.0, -0.5)), dot(c, vec3(-0.25, 0.5, -0.25))); }
vec3 toRGB(vec3 c) { return vec3(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z); }

// Catmull-Rom in five taps keeps the history sharp
vec3 readHistory(vec2 uv) {
  vec2 pos = uv * uOutput, c = floor(pos - 0.5) + 0.5, f = pos - c;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  vec2 w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2;
  vec2 t0 = (c - 1.0) / uOutput, t3 = (c + 2.0) / uOutput, t12 = (c + w2 / w12) / uOutput;
  vec4 sum = vec4(squeeze(textureLod(tHistory, vec2(t12.x, t0.y), 0.0).rgb), 1.0) * w12.x * w0.y
           + vec4(squeeze(textureLod(tHistory, vec2(t0.x, t12.y), 0.0).rgb), 1.0) * w0.x * w12.y
           + vec4(squeeze(textureLod(tHistory, t12, 0.0).rgb), 1.0) * w12.x * w12.y
           + vec4(squeeze(textureLod(tHistory, vec2(t3.x, t12.y), 0.0).rgb), 1.0) * w3.x * w12.y
           + vec4(squeeze(textureLod(tHistory, vec2(t12.x, t3.y), 0.0).rgb), 1.0) * w12.x * w3.y;
  return max(sum.rgb / sum.w, 0.0);
}

void main() {
  vec2 uv = gl_FragCoord.xy / uOutput;
  vec2 pos = uv * uResolution - uJitter;
  ivec2 base = ivec2(floor(pos)), top = ivec2(uResolution) - 1;

  vec3 mean = vec3(0.0), square = vec3(0.0), now = vec3(0.0);
  float weight = 0.0, nearest = 1e5;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    ivec2 q = base + ivec2(x, y);
    vec4 s = texelFetch(tScene, clamp(q, ivec2(0), top), 0);
    vec3 c = toYCoCg(squeeze(s.rgb));
    vec2 d = vec2(q) + 0.5 - pos;
    float w = exp(-3.2 * dot(d, d));
    now += c * w; weight += w;
    mean += c; square += c * c;
    if (s.a > 0.0) nearest = min(nearest, s.a);
  }
  now /= weight; mean /= 9.0;
  vec3 spread = sqrt(max(square / 9.0 - mean * mean, 0.0)) * 1.25 + 0.0015;

  // Follow the surface of the rotating object into the previous frame
  vec2 back = uv;
  float aspect = uOutput.x / uOutput.y;
  if (nearest < 1e4) {
    vec3 rd = uCamMat * normalize(vec3((uv * 2.0 - 1.0) * vec2(aspect, 1.0) * uTanFov, -1.0));
    vec3 q = (uCamPos + rd * nearest - uPrevCamPos) * uPrevCamMat;
    back = q.xy / (-q.z * uPrevTanFov * vec2(aspect, 1.0)) * 0.5 + 0.5;
  }
  vec2 miss = (fract(pos) - 0.5) * uOutput / uResolution;      // distance to this frame's sample
  float blend = mix(0.045, 0.13, exp(-2.5 * dot(miss, miss)));
  if (uKeep < 0.5 || any(lessThan(back, vec2(0.0))) || any(greaterThan(back, vec2(1.0)))) blend = 1.0;

  vec3 result = now;
  if (blend < 1.0) {
    vec3 past = toYCoCg(readHistory(back));
    vec3 away = past - mean;
    vec3 unit = abs(away / spread);
    past = mean + away / max(1.0, max(unit.x, max(unit.y, unit.z)));     // reject stale colours
    result = mix(past, now, blend);
  }
  outColor = vec4(expand(max(toRGB(result), 0.0)), 1.0);
}`

export const COPY_FRAG = /* glsl */ `
precision highp float;
uniform highp sampler2D tScene;
out vec4 outColor;
void main() { outColor = texelFetch(tScene, ivec2(gl_FragCoord.xy), 0); }`

export const FINAL_FRAG = /* glsl */ `
precision highp float;
out vec4 outColor;
uniform highp sampler2D tDiffuse;
uniform float uSharpen;                // gives back the crispness lost in the reconstruction
uniform float uSeed;
#include <tonemapping_pars_fragment>
#include <colorspace_pars_fragment>
float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
void main() {
  ivec2 px = ivec2(gl_FragCoord.xy), top = textureSize(tDiffuse, 0) - 1;
  vec3 c = texelFetch(tDiffuse, px, 0).rgb;
  if (uSharpen > 0.0) {
    vec3 a = texelFetch(tDiffuse, min(px + ivec2(1, 0), top), 0).rgb, b = texelFetch(tDiffuse, max(px - ivec2(1, 0), 0), 0).rgb;
    vec3 d = texelFetch(tDiffuse, min(px + ivec2(0, 1), top), 0).rgb, e = texelFetch(tDiffuse, max(px - ivec2(0, 1), 0), 0).rgb;
    vec3 low = min(c, min(min(a, b), min(d, e))), high = max(c, max(max(a, b), max(d, e)));
    c = clamp(c + (c * 4.0 - a - b - d - e) * uSharpen, low * 0.9, high * 1.1);
  }
  c = ACESFilmicToneMapping(c);
  c = sRGBTransferOETF(vec4(c, 1.0)).rgb;
  c += (hash(gl_FragCoord.xy + uSeed) - 0.5) / 255.0 * 1.8;     // dithering against banding
  outColor = vec4(c, 1.0);
}`
