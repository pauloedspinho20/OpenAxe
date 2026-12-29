/**
 * GLSL3 shaders for Liquid Ink (see ./definition.ts for credit).
 * Run as written by the pen, on a GlslStage.
 */

export const WAVES = 12
export const MAX_POURS = 6
export const MAX_LACES = 4
export const GLITTER_SIDE = 240

export const VERTEX = /* glsl */ `
in vec3 position;
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`

const HEAD = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
in vec2 vUv;
uniform vec2 uDomain;
`

// Gradient noise, about -1..1
const NOISE = /* glsl */ `
vec3 hash3(vec3 p) {
  uvec3 q = uvec3(ivec3(p)) * uvec3(1597334673u, 3812015801u, 2798796415u);
  uint n = q.x ^ q.y ^ q.z;
  uvec3 r = n * uvec3(1597334673u, 3812015801u, 2798796415u);
  r ^= r >> 15u;
  return vec3(r) * (2.0 / 4294967295.0) - 1.0;
}
float noise3(vec3 p) {
  vec3 i = floor(p), f = p - i;
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  const vec2 o = vec2(0.0, 1.0);
  float a = mix(mix(mix(dot(hash3(i + o.xxx), f - o.xxx), dot(hash3(i + o.yxx), f - o.yxx), u.x),
                    mix(dot(hash3(i + o.xyx), f - o.xyx), dot(hash3(i + o.yyx), f - o.yyx), u.x), u.y),
                mix(mix(dot(hash3(i + o.xxy), f - o.xxy), dot(hash3(i + o.yxy), f - o.yxy), u.x),
                    mix(dot(hash3(i + o.xyy), f - o.xyy), dot(hash3(i + o.yyy), f - o.yyy), u.x), u.y), u.z);
  return a * 1.25;
}
// Fades an octave that is too fine for the pixel
float octave(float frequency, float footprint) { return 1.0 - smoothstep(0.12, 0.5, frequency * footprint); }`

// Divergence-free currents: a sum of plane waves of the stream function
const FLOW = /* glsl */ `
uniform vec4 uWaves[${WAVES}];   // kx, ky, phase, amplitude
uniform float uWaveSpeed[${WAVES}];
vec2 currents(vec2 p, float t) {
  vec2 u = vec2(0.0);
  for (int i = 0; i < ${WAVES}; i++) {
    vec4 w = uWaves[i];
    u += w.w * cos(dot(w.xy, p) + w.z + uWaveSpeed[i] * t) * normalize(vec2(w.y, -w.x));
  }
  return u;
}`

// Paint channels: x = position in the palette, y = dark..light, z = accent,
// w = growth: positive in opening cells, -1 inside a pool that is being poured
const PATTERN = /* glsl */ `
uniform float uSeed;
vec3 paintPattern(vec2 p, float z, float footprint) {
  vec3 s = vec3(uSeed * 3.17, uSeed * 1.73, z);
  p += 0.32 * vec2(noise3(vec3(p * 1.15, 0.0) + s), noise3(vec3(p * 1.15 + 19.4, 0.0) + s));
  float c = 0.38 + 0.80 * noise3(vec3(p * 1.25 + 5.3, 1.7) + s)
                 + 0.26 * octave(3.4, footprint) * noise3(vec3(p * 3.4 + 2.1, 4.1) + s)
                 + 0.17 * octave(11.0, footprint) * noise3(vec3(p * 11.0, 7.9) + s)
                 + 0.10 * octave(31.0, footprint) * noise3(vec3(p * 31.0, 2.9) + s);
  float v = 1.10 * noise3(vec3(p * 1.6 + 31.0, 3.3) + s)
          + 0.55 * octave(5.2, footprint) * noise3(vec3(p * 5.2 + 12.0, 6.1) + s)
          + 0.38 * octave(17.0, footprint) * noise3(vec3(p * 17.0 + 7.0, 1.1) + s);
  float a = smoothstep(0.24, 0.62, noise3(vec3(p * 1.5 + 47.0, 9.2) + s) + 0.12 * noise3(vec3(p * 9.0, 5.5) + s));
  return vec3(c, v, a);
}`

const SAMPLING = /* glsl */ `
uniform sampler2D tVelocity;
uniform vec2 uFlowSize;

// Bicubic B-spline: smooth velocity without grid creases
vec2 velocityAt(vec2 uv) {
  vec2 st = uv * uFlowSize - 0.5;
  vec2 i = floor(st), f = st - i, g = 1.0 - f;
  vec2 w0 = g * g * g, w1 = 4.0 - 3.0 * f * f * (2.0 - f), w3 = f * f * f;
  vec2 w2 = 6.0 - w0 - w1 - w3;
  vec2 a = w0 + w1, b = w2 + w3;
  vec2 ta = (i - 0.5 + w1 / a) / uFlowSize;
  vec2 tb = (i + 1.5 + w3 / b) / uFlowSize;
  a /= 6.0; b /= 6.0;
  return a.y * (a.x * texture(tVelocity, ta).xy + b.x * texture(tVelocity, vec2(tb.x, ta.y)).xy)
       + b.y * (a.x * texture(tVelocity, vec2(ta.x, tb.y)).xy + b.x * texture(tVelocity, tb).xy);
}

// Catmull-Rom: keeps thin threads of paint sharp
vec4 sampleSharp(sampler2D map, vec2 uv) {
  vec2 size = vec2(textureSize(map, 0));
  vec2 st = uv * size - 0.5;
  vec2 i = floor(st), f = st - i;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  vec2 w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2;
  vec2 t0 = (i - 0.5) / size, t1 = (i + 0.5 + w2 / w12) / size, t3 = (i + 2.5) / size;
  vec4 center = texture(map, t1);
  vec4 sum = center * w12.x * w12.y
    + texture(map, vec2(t1.x, t0.y)) * w12.x * w0.y
    + texture(map, vec2(t0.x, t1.y)) * w0.x * w12.y
    + texture(map, vec2(t3.x, t1.y)) * w3.x * w12.y
    + texture(map, vec2(t1.x, t3.y)) * w12.x * w3.y;
  float weight = w12.x * w12.y + w12.x * w0.y + w0.x * w12.y + w3.x * w12.y + w12.x * w3.y;
  return sum / weight;
}`

// Average of the paint inside one velocity cell
const COUPLING = /* glsl */ `
uniform sampler2D tPaint;
uniform float uPaintAge;
vec4 paintInCell(vec2 uv, vec2 u) {
  vec2 c = uv - uPaintAge * u / uDomain;
  vec2 o = 0.25 / vec2(textureSize(tVelocity, 0));
  return 0.25 * (texture(tPaint, c + o) + texture(tPaint, c - o)
               + texture(tPaint, c + vec2(o.x, -o.y)) + texture(tPaint, c + vec2(-o.x, o.y)));
}`

const POURS = /* glsl */ `
uniform vec4 uPourPlace[${MAX_POURS}];   // x, y, radius of the pool, swelling per second
uniform vec4 uPourState[${MAX_POURS}];   // age, seed, coloring per second, band amount
uniform vec4 uPourInk[${MAX_POURS}];     // palette position, dark..light, accent, rim

// The pool that owns the point p, or -1. clearness is 0 halfway between two pools
int poolAt(vec2 p, out float clearness) {
  int near = -1;
  float first = 2.0, second = 9.0;
  for (int i = 0; i < ${MAX_POURS}; i++) {
    if (uPourPlace[i].w <= 0.0) continue;
    float d = length(p - uPourPlace[i].xy) / uPourPlace[i].z;
    if (d < first) { second = first; first = d; near = i; }
    else second = min(second, d);
  }
  clearness = smoothstep(0.0, 0.3, second - first);
  return near;
}

uniform vec4 uLacePlace[${MAX_LACES}];   // x, y, radius, age
uniform vec4 uLaceInk[${MAX_LACES}];     // seed, cell size, palette position, dark..light

// The group of cells around the point p, or -1. q is the place inside the group (its radius is 1)
int laceAt(vec2 p, out vec2 q) {
  int near = -1;
  float nearest = 3.0;
  q = vec2(0.0);
  for (int i = 0; i < ${MAX_LACES}; i++) {
    if (uLacePlace[i].z <= 0.0) continue;
    vec2 d = (p - uLacePlace[i].xy) / uLacePlace[i].z;
    if (length(d) < nearest) { nearest = length(d); near = i; q = d; }
  }
  return near;
}

// The group opens like a flower: from the middle outwards, every place has its own slow clock
float laceClock(int i, vec2 q) {
  return uLacePlace[i].w - 2.2 * min(length(q), 1.5) - 1.1 * noise3(vec3(q * 2.3, uLaceInk[i].x));
}
`

// Paint at uv, tau seconds after the last bake. Used by the bake and by the display, so the bake is invisible.
const PAINT = /* glsl */ `
uniform sampler2D tPaint, tGrain;
uniform float uTau, uTime, uStreaks, uFibers;

// Marbled paint of a pool. q is the place inside the pool (its radius is 1), so the pattern swells
// together with the pool, and finer marbling fades in as soon as there is room for it.
vec3 poolPaint(vec2 q, float radius, vec4 state, vec4 ink) {
  float age = state.x, z = state.y + age * 0.14;
  vec2 m = q * 1.05;
  m += 0.60 * vec2(noise3(vec3(m * 1.1, z)), noise3(vec3(m * 1.1 + 7.3, z)));
  m += 0.34 * vec2(noise3(vec3(m * 2.3 + 3.1, z + 5.0)), noise3(vec3(m * 2.3 + 11.9, z + 5.0)));
  float wide = noise3(vec3(m * 1.5, z + 20.0)), tone = noise3(vec3(m * 1.9 + 13.0, z + 30.0));
  float mid  = noise3(vec3(m * 4.2 + 5.0, z + 40.0)) * smoothstep(0.008, 0.030, radius / 4.2);
  float fine = noise3(vec3(m * 10.0 + 9.0, z + 50.0)) * smoothstep(0.008, 0.030, radius / 10.0);
  float hair = noise3(vec3(m * 23.0 + 2.0, z + 60.0)) * smoothstep(0.008, 0.030, radius / 23.0);
  float band = noise3(vec3(state.y, age * 0.30 + wide, 3.1)), band2 = noise3(vec3(state.y, age * 0.38 + tone, 9.7));
  float rim = ink.w * smoothstep(0.55, 1.10, length(q) + 0.35 * wide);
  float streaks = uStreaks * mix(0.25, 1.0, smoothstep(0.015, 0.085, radius));   // a young pool is calm

  vec3 paint = ink.xyz;
  paint.x += state.w * 0.40 * band + streaks * (0.50 * wide + 0.32 * mid + 0.13 * fine + 0.07 * hair) + 0.18 * rim;
  paint.y += state.w * 0.60 * band2 + streaks * (0.95 * tone + 0.50 * mid + 0.24 * fine + 0.12 * hair);
  paint.z += streaks * (0.45 * noise3(vec3(m * 1.3 + 21.0, z + 70.0)) + 0.2 * mid) - 0.1;
  paint.y = mix(paint.y, 0.6, 0.8 * rim);
  return vec3(paint.x, clamp(paint.y, -1.1, 1.0), clamp(paint.z, 0.0, 1.0));
}

vec4 agedPaint(vec2 uv, out vec2 source) {
  vec2 middle = uv - 0.5 * uTau * velocityAt(uv) / uDomain;
  source = uv - uTau * velocityAt(middle) / uDomain;
  vec4 paint = sampleSharp(tPaint, source);

  // A trace of diffusion: threads thinner than a pixel melt away instead of flickering
  vec2 o = 0.75 / vec2(textureSize(tPaint, 0));
  vec4 soft = 0.25 * (texture(tPaint, source + o) + texture(tPaint, source - o)
    + texture(tPaint, source + vec2(o.x, -o.y)) + texture(tPaint, source + vec2(-o.x, o.y)));
  paint = mix(paint, soft, 0.75 * uTau);

  // Fine grain that the flow combs into silky fibers
  vec2 p = (uv - 0.5) * uDomain, back = (source - uv) * uDomain, fiber = vec2(0.0);
  for (int i = 0; i < 3; i++) {
    vec2 q = p + back * (float(i) + 0.5) / 3.0;
    fiber += texture(tGrain, q * 2.7 + uTime * vec2(0.013, 0.009)).xy
           + texture(tGrain, q.yx * 1.1 - uTime * vec2(0.007, 0.011)).zw;
  }
  paint.xy += uTau * uFibers * vec2(0.029, 0.075) * fiber;

  // A pool takes its color gradually, over its whole area
  float body = smoothstep(0.30, 0.75, -paint.w);
  if (body > 0.0) {
    float clearness;
    int i = poolAt(p, clearness);
    if (i >= 0) {
      vec2 q = (p - uPourPlace[i].xy) / uPourPlace[i].z;
      float rate = uPourState[i].z * clearness * body * (1.0 - smoothstep(1.1, 1.9, length(q)));
      if (rate > 0.0) paint.xyz = mix(paint.xyz, poolPaint(q, uPourPlace[i].z, uPourState[i], uPourInk[i]), 1.0 - exp(-rate * uTau));
    }
  }

  // A cell grows unseen first: small spots never get a color, so there are no dark dots.
  // Then the color shows through slowly, deeper towards the middle
  if (paint.w > 0.02) {
    vec2 q;
    int i = laceAt(p, q);
    float clock = i < 0 ? 0.0 : laceClock(i, q);
    float tint = smoothstep(0.9, 5.0, clock) * (1.0 - smoothstep(9.0, 11.5, clock));
    if (tint > 0.0) {
      vec2 a = vec2(0.0090) / uDomain, b = vec2(0.0210) / uDomain;
      float around = 0.0;
      for (int k = 0; k < 4; k++) {
        vec2 side = vec2(k == 0 ? 1 : k == 1 ? -1 : 0, k == 2 ? 1 : k == 3 ? -1 : 0);
        around += 0.125 * (max(texture(tPaint, source + side * a).w, 0.0) + max(texture(tPaint, source + side.yx * b).w, 0.0));
      }
      vec4 ink = uLaceInk[i];
      float depth = smoothstep(0.30, 1.0, around), inside = smoothstep(0.25, 0.85, paint.w) * smoothstep(0.10, 0.42, around);
      vec3 cell = vec3(ink.z + 0.26 * (1.0 - depth) + 0.24 * noise3(vec3(p * 8.0, ink.x)),
                       mix(0.25, ink.w, depth) + 0.3 * noise3(vec3(p * 19.0 + 4.0, ink.x)), 0.0);
      paint.xyz = mix(paint.xyz, cell, 1.0 - exp(-0.9 * tint * inside * uTau));
    }
  }
  return paint;
}
`

// Glitter: xy = way travelled from the birthplace, z = age, w = generation
const GLITTER = /* glsl */ `
uniform sampler2D tGlitter;
vec3 flakeHash(float id, float salt) { return hash3(vec3(mod(id, 240.0) + 3.0, floor(id / 240.0) + 3.0, salt + 5.0)) * 0.5 + 0.5; }
vec2 flakeHome(float id, float generation) { return (flakeHash(id, generation).xy - 0.5) * uDomain; }
float flakeLife(float id) { return 13.0 + 15.0 * flakeHash(id, 700.0).x; }
`

export const GLITTER_VERTEX =
  /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
uniform vec2 uDomain, uView;
uniform float uTime, uLead, uTwinkle, uPixels, uSize, uBrightness;
uniform vec3 uColor;
flat out vec4 vShape;       // direction, narrowing, radius in pixels
flat out vec3 vColor;
flat out float vPoint, vAlpha, vGlow;
` +
  NOISE +
  SAMPLING +
  GLITTER +
  /* glsl */ `
void main() {
  float id = float(gl_VertexID);
  vec4 g = texelFetch(tGlitter, ivec2(gl_VertexID % ${GLITTER_SIDE}, gl_VertexID / ${GLITTER_SIDE}), 0);
  vec3 a = flakeHash(id, 710.0), b = flakeHash(id, 720.0);
  float life = flakeLife(id);
  vec2 home = flakeHome(id, g.w), p = home + g.xy;
  // Flakes are born in drifts, later the flow pulls every drift into a ribbon
  float drift = smoothstep(-0.20, 0.32, noise3(vec3(home * 2.6, (uTime - g.z) * 0.05 + 7.0)) + 0.45 * noise3(vec3(home * 7.0, (uTime - g.z) * 0.05)));
  vec2 u = velocityAt(0.5 + p / uDomain);
  p += u * uLead;
  gl_Position = vec4(2.0 * p / uDomain / uView, 0.0, 1.0);

  // A flake flashes when it turns its face to the light. The current tilts it as well,
  // and a slow sheen wanders over the paint, so neighbours light up together
  vec2 sheen = vec2(noise3(vec3(p * 2.4, uTwinkle * 0.10)), noise3(vec3(p * 2.4 + 9.0, uTwinkle * 0.10)));
  vec2 tilt = vec2(sin(6.2832 * a.x + uTwinkle * (0.5 + 1.3 * a.y)), sin(6.2832 * a.z + uTwinkle * (0.4 + 1.1 * b.x))) * 0.85 + 5.0 * u + 1.3 * sheen;
  vec2 miss = tilt - vec2(-0.25, 0.35);
  float flash = exp(-4.5 * dot(miss, miss));
  float depth = b.y;                              // deep flakes are dim and soft
  float fade = smoothstep(0.0, 2.5, g.z) * (1.0 - smoothstep(life - 2.5, life, g.z)) * mix(0.10, 1.0, drift);

  float diameter = uSize * uPixels * mix(0.0015, 0.0054, b.z * b.z * b.z);
  float drawn = max(diameter, 1.4);
  vShape = vec4(cos(6.2832 * b.x), sin(6.2832 * b.x), mix(1.0, 0.45, min(length(tilt - 1.3 * sheen), 1.0)), 0.5 * drawn);
  vPoint = 2.6 * drawn + 4.0;
  gl_PointSize = vPoint;

  // Every flake has a slightly different metal, a flash is almost white
  vec3 rainbow = 0.55 + 0.45 * cos(6.2832 * (a.y + 0.3 * tilt.x + vec3(0.0, 0.33, 0.67)));
  vec3 metal = mix(uColor, rainbow, 0.22);
  float strength = min(uBrightness, 1.0) * fade * mix(1.0, 0.60, depth) * min(diameter * diameter / (drawn * drawn), 1.0);
  vColor = min(metal * mix(0.92, 1.10, flash) + 0.22 * flash * flash * flash * uBrightness, 1.0);
  vAlpha = strength * mix(0.32, 1.0, flash);
  vGlow = strength * flash * flash * 0.34 * uBrightness;
  if (fade * uBrightness <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`

export const GLITTER_FRAGMENT = /* glsl */ `
precision highp float;
flat in vec4 vShape;
flat in vec3 vColor;
flat in float vPoint, vAlpha, vGlow;
out vec4 outColor;
void main() {
  vec2 p = (gl_PointCoord - 0.5) * vPoint;
  float glow = vGlow * max(1.0 - 2.0 * length(p) / vPoint, 0.0);
  vec2 q = abs(vec2(dot(p, vShape.xy) / vShape.z, dot(p, vec2(-vShape.y, vShape.x))));
  float hexagon = max(q.x * 0.866 + q.y * 0.5, q.y);
  float alpha = vAlpha * smoothstep(0.55, -0.55, hexagon - vShape.w);
  outColor = vec4(vColor * (alpha + glow), alpha);
}`

export const SHADERS = {
  // Initial currents
  startVelocity:
    HEAD +
    FLOW +
    /* glsl */ `
uniform float uFlow;
out vec4 outColor;
void main() {
  outColor = vec4(uFlow * currents((vUv - 0.5) * uDomain, 0.0), 0.0, 1.0);
}`,

  // Initial paint: a noise pattern carried through changing currents for a while
  startPaint:
    HEAD +
    NOISE +
    FLOW +
    PATTERN +
    /* glsl */ `
out vec4 outColor;
void main() {
  vec2 p = (vUv - 0.5) * uDomain;
  const int N = 64;
  for (int i = 0; i < N; i++) {
    float t = -0.34 * float(i);
    vec2 k = currents(p, t);
    p -= 0.021 * currents(p - 0.0105 * k, t - 0.17);
  }
  outColor = vec4(paintPattern(p, 0.0, max(length(dFdx(p)), length(dFdy(p)))), 0.0);
}`,

  // Seamless noise tile, four independent channels
  grain:
    HEAD +
    NOISE +
    /* glsl */ `
out vec4 outColor;
float tile(vec2 p, float layer) {
  vec2 i = floor(p), f = p - i, u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float n[4];
  for (int k = 0; k < 4; k++) {
    vec2 o = vec2(k & 1, k >> 1);
    n[k] = dot(hash3(vec3(mod(i + o, 32.0) + 40.0, layer)).xy, f - o);
  }
  return 1.7 * mix(mix(n[0], n[1], u.x), mix(n[2], n[3], u.x), u.y);
}
void main() {
  vec2 p = vUv * 32.0;
  outColor = vec4(tile(p, 11.0), tile(p, 23.0), tile(p, 37.0), tile(p, 51.0));
}`,

  // Old paint in a window of a new size, fresh paint around it
  resize:
    HEAD +
    /* glsl */ `
uniform sampler2D tMap, tAround;
uniform vec2 uScale;
out vec4 outColor;
void main() {
  vec2 uv = 0.5 + (vUv - 0.5) * uScale, edge = min(uv, 1.0 - uv);
  vec2 m = mix(vec2(1.0), smoothstep(0.0, 0.12, edge), step(1.0001, uScale));
  outColor = mix(texture(tAround, vUv), texture(tMap, uv), m.x * m.y);
}`,

  // Advection, currents, plumes, stirring
  velocity:
    HEAD +
    /* glsl */ `
uniform sampler2D tVelocity;
` +
    FLOW +
    COUPLING +
    /* glsl */ `
uniform float uStep, uFlow, uDrag, uPlumes, uViscosity, uStir;
uniform vec2 uGravity;
uniform vec4 uStirPath;      // from, to
uniform vec2 uStirVelocity;
out vec4 outColor;
void main() {
  vec2 texel = 1.0 / vec2(textureSize(tVelocity, 0));
  vec2 b = vUv - uStep * texture(tVelocity, vUv).xy / uDomain;
  vec2 u = texture(tVelocity, b).xy;
  vec2 around = 0.25 * (texture(tVelocity, b + vec2(texel.x, 0.0)).xy + texture(tVelocity, b - vec2(texel.x, 0.0)).xy
                      + texture(tVelocity, b + vec2(0.0, texel.y)).xy + texture(tVelocity, b - vec2(0.0, texel.y)).xy);
  u = mix(u, around, uViscosity);

  vec2 p = (vUv - 0.5) * uDomain;
  u += (uFlow * currents(p, 0.0) - u) * (1.0 - exp(-uDrag * uStep));

  vec4 paint = paintInCell(vUv, u);
  u += uStep * uPlumes * uGravity * clamp(paint.y, -1.0, 1.0);

  vec2 ab = uStirPath.zw - uStirPath.xy, ap = p - uStirPath.xy;
  float along = clamp(dot(ap, ab) / max(dot(ab, ab), 1e-8), 0.0, 1.0);
  vec2 d = ap - ab * along;
  u += (uStirVelocity - u) * uStir * exp(-dot(d, d) / 0.0052);
  outColor = vec4(u, 0.0, 1.0);
}`,

  // How much the flow has to be corrected: divergence minus the inflow of fresh paint
  divergence:
    HEAD +
    NOISE +
    /* glsl */ `
uniform sampler2D tVelocity;
` +
    COUPLING +
    POURS +
    /* glsl */ `
uniform vec2 uCell;
uniform float uCellGrowth;
out vec4 outColor;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy), top = textureSize(tVelocity, 0) - 1;
  vec2 l = texelFetch(tVelocity, max(c - ivec2(1, 0), ivec2(0)), 0).xy;
  vec2 r = texelFetch(tVelocity, min(c + ivec2(1, 0), top), 0).xy;
  vec2 d = texelFetch(tVelocity, max(c - ivec2(0, 1), ivec2(0)), 0).xy;
  vec2 u = texelFetch(tVelocity, min(c + ivec2(0, 1), top), 0).xy;
  float div = 0.5 * ((r.x - l.x) / uCell.x + (u.y - d.y) / uCell.y);

  vec2 p = (vUv - 0.5) * uDomain;
  float growth = paintInCell(vUv, texelFetch(tVelocity, c, 0).xy).w, inflow = 0.0;
  if (growth > 0.02) {
    vec2 q;
    int i = laceAt(p, q);
    if (i >= 0) {
      float clock = laceClock(i, q);
      inflow = uCellGrowth * smoothstep(0.0, 3.0, clock) * (1.0 - smoothstep(5.0, 9.5, clock))
             * smoothstep(0.05, 0.55, growth) * max(1.0 + 1.3 * noise3(vec3(q * 5.0, uLaceInk[i].x + 9.0)), 0.15);
    }
  }
  if (growth < 0.0) {
    float clearness;
    int i = poolAt(p, clearness);
    if (i >= 0) {
      // Uneven swelling keeps the paint inside the pool folding and moving
      vec2 q = (p - uPourPlace[i].xy) / uPourPlace[i].z;
      float uneven = 1.0 + 2.3 * noise3(vec3(q * 2.1, uPourState[i].y + uPourState[i].x * 0.30))
                         + 1.1 * noise3(vec3(q * 5.0 + 3.0, uPourState[i].y + uPourState[i].x * 0.45));
      inflow = uPourPlace[i].w * smoothstep(0.15, 0.65, -growth) * max(uneven, 0.0);
    }
  }
  outColor = vec4(div - inflow, 0.0, 0.0, 1.0);
}`,

  // Multigrid pressure solver
  smooth:
    HEAD +
    /* glsl */ `
uniform sampler2D tPressure, tSource;
uniform vec2 uInvCell2;
uniform float uFromZero;
out vec4 outColor;
// Zero pressure on the outer faces: paint can leave the picture freely
float at(ivec2 c, ivec2 size) {
  ivec2 k = clamp(c, ivec2(0), size - 1);
  float p = texelFetch(tPressure, k, 0).r;
  return k == c ? p : -p;
}
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy), size = textureSize(tSource, 0);
  float b = texelFetch(tSource, c, 0).r, diagonal = 2.0 * (uInvCell2.x + uInvCell2.y);
  if (uFromZero > 0.5) { outColor = vec4(-0.8 * b / diagonal, 0.0, 0.0, 1.0); return; }
  float sum = uInvCell2.x * (at(c + ivec2(1, 0), size) + at(c - ivec2(1, 0), size))
            + uInvCell2.y * (at(c + ivec2(0, 1), size) + at(c - ivec2(0, 1), size));
  outColor = vec4(mix(at(c, size), (sum - b) / diagonal, 0.8), 0.0, 0.0, 1.0);
}`,

  restrict:
    HEAD +
    /* glsl */ `
uniform sampler2D tPressure, tSource;
uniform vec2 uInvCell2;
out vec4 outColor;
float at(ivec2 c, ivec2 size) {
  ivec2 k = clamp(c, ivec2(0), size - 1);
  float p = texelFetch(tPressure, k, 0).r;
  return k == c ? p : -p;
}
float residual(ivec2 c, ivec2 size) {
  float p = at(c, size);
  float lap = uInvCell2.x * (at(c + ivec2(1, 0), size) + at(c - ivec2(1, 0), size) - 2.0 * p)
            + uInvCell2.y * (at(c + ivec2(0, 1), size) + at(c - ivec2(0, 1), size) - 2.0 * p);
  return texelFetch(tSource, c, 0).r - lap;
}
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy) * 2, size = textureSize(tSource, 0);
  outColor = vec4(0.25 * (residual(c, size) + residual(c + ivec2(1, 0), size)
                        + residual(c + ivec2(0, 1), size) + residual(c + ivec2(1, 1), size)), 0.0, 0.0, 1.0);
}`,

  prolong:
    HEAD +
    /* glsl */ `
uniform sampler2D tPressure, tCoarse;
out vec4 outColor;
float at(ivec2 c, ivec2 size) {
  ivec2 k = clamp(c, ivec2(0), size - 1);
  float p = texelFetch(tCoarse, k, 0).r;
  return k == c ? p : -p;
}
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy), k = c / 2, s = (c % 2) * 2 - 1, size = textureSize(tCoarse, 0);
  float e = 0.5625 * at(k, size) + 0.1875 * (at(k + ivec2(s.x, 0), size) + at(k + ivec2(0, s.y), size))
          + 0.0625 * at(k + s, size);
  outColor = vec4(texelFetch(tPressure, c, 0).r + e, 0.0, 0.0, 1.0);
}`,

  project:
    HEAD +
    /* glsl */ `
uniform sampler2D tVelocity, tPressure;
uniform vec2 uCell;
out vec4 outColor;
float at(ivec2 c, ivec2 size) {
  ivec2 k = clamp(c, ivec2(0), size - 1);
  float p = texelFetch(tPressure, k, 0).r;
  return k == c ? p : -p;
}
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy), size = textureSize(tPressure, 0);
  vec2 g = 0.5 * vec2(at(c + ivec2(1, 0), size) - at(c - ivec2(1, 0), size),
                      at(c + ivec2(0, 1), size) - at(c - ivec2(0, 1), size)) / uCell;
  outColor = vec4(texelFetch(tVelocity, c, 0).xy - g, 0.0, 1.0);
}`,

  // Moves the paint and adds the fresh one
  bake:
    HEAD +
    NOISE +
    PATTERN +
    SAMPLING +
    POURS +
    PAINT +
    /* glsl */ `
out vec4 outColor;

void main() {
  vec2 source;
  vec4 paint = agedPaint(vUv, source);
  paint = clamp(paint, vec4(-0.5, -1.3, 0.0, -1.0), vec4(1.5, 1.2, 1.0, 1.0));
  vec2 p = (vUv - 0.5) * uDomain;

  // Growing pools and cells keep a crisp outline, finished ones dissolve in the paint
  float clearness, body = abs(paint.w);
  vec2 inLace;
  bool growing = paint.w > 0.0 ? laceAt(p, inLace) >= 0 : poolAt(p, clearness) >= 0;
  body = growing ? mix(body, smoothstep(0.22, 0.78, body), 1.0 - exp(-2.6 * uTau)) : body * exp(-1.4 * uTau);
  paint.w = sign(paint.w) * body;

  // Seeds only mark where the paint starts to grow, they are not visible by themselves
  for (int i = 0; i < ${MAX_POURS}; i++) {
    vec4 place = uPourPlace[i], state = uPourState[i];
    if (place.w <= 0.0 || state.x > uTau + 0.008) continue;
    vec2 q = (p - place.xy) / place.z;
    if (length(q) < 2.5) paint.w = mix(paint.w, -1.0, smoothstep(1.4, 0.6, length(q) * (1.0 + 0.9 * noise3(vec3(q * 0.9, state.y)))));
  }

  for (int i = 0; i < ${MAX_LACES}; i++) {
    vec4 place = uLacePlace[i], ink = uLaceInk[i];
    vec2 q = p - place.xy;
    if (place.z <= 0.0 || place.w > uTau + 0.008 || length(q) > place.z * 1.3) continue;
    float region = length(q) / place.z + 0.55 * noise3(vec3(q * 7.0, ink.x));
    vec2 g = q / ink.y;
    vec2 cell = floor(g);
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec2 k = cell + vec2(x, y);
      vec3 h = hash3(vec3(k + 500.0, ink.x)) * 0.5 + 0.5;
      if (region > 0.75 + 0.3 * h.z) continue;
      float radius = 0.14 + 0.19 * h.z * h.z;
      paint.w = mix(paint.w, 1.0, smoothstep(1.25, 0.6, length(g - k - 0.22 - 0.56 * h.xy) / radius));
    }
  }

  // Fresh pattern enters through the hidden border, but only where the flow runs inwards
  vec2 edge = min(vUv, 1.0 - vUv) * uDomain + 0.02 * noise3(vec3(p * 9.0, uTime * 0.3));
  vec2 inward = sign(0.5 - vUv) * (vUv - source) * uDomain / uTau;
  vec2 gate = (1.0 - smoothstep(0.015, 0.05, edge)) * smoothstep(0.0, 0.02, inward);
  float border = max(gate.x, gate.y);
  if (border > 0.0) {
    vec3 inflow = paintPattern(p * 1.7, uTime * 0.30, 0.0);
    paint = mix(paint, vec4(inflow, 0.0), border * (1.0 - exp(-12.0 * uTau * smoothstep(0.0, 6.0, uTime))));
  }
  outColor = paint;
}`,

  glitterStart:
    HEAD +
    NOISE +
    GLITTER +
    /* glsl */ `
out vec4 outColor;
void main() {
  float id = floor(gl_FragCoord.y) * ${GLITTER_SIDE}.0 + floor(gl_FragCoord.x);
  vec3 h = flakeHash(id, 730.0);
  outColor = vec4(0.0, 0.0, h.x * flakeLife(id), floor(h.y * 500.0));
}`,

  glitterMove:
    HEAD +
    NOISE +
    SAMPLING +
    GLITTER +
    /* glsl */ `
uniform float uStep;
out vec4 outColor;
void main() {
  float id = floor(gl_FragCoord.y) * ${GLITTER_SIDE}.0 + floor(gl_FragCoord.x);
  vec4 g = texelFetch(tGlitter, ivec2(gl_FragCoord.xy), 0);
  vec2 uv = 0.5 + (flakeHome(id, g.w) + g.xy) / uDomain;
  g.xy += uStep * velocityAt(uv + 0.5 * uStep * velocityAt(uv) / uDomain);
  g.z += uStep;
  bool lost = any(greaterThan(abs(uv - 0.5), vec2(0.5)));
  outColor = lost || g.z > flakeLife(id) ? vec4(0.0, 0.0, 0.0, mod(g.w + 1.0, 500.0)) : g;
}`,

  display:
    HEAD +
    NOISE +
    SAMPLING +
    POURS +
    PAINT +
    /* glsl */ `
uniform vec2 uView;
uniform float uColorShift, uSaturation, uContrast, uRelief, uGloss, uEdgeInk;
uniform vec3 uStops[7];     // OKLab
uniform vec3 uAccent, uDeep, uLight;
out vec4 outColor;

vec3 ramp(float x) {
  x = abs(mod(x + 1.0, 2.0) - 1.0) * 6.0;      // mirrored at both ends
  float i = min(floor(x), 5.0), f = x - i;
  int k = int(i);
  vec3 p0 = uStops[max(k - 1, 0)], p1 = uStops[k], p2 = uStops[k + 1], p3 = uStops[min(k + 2, 6)];
  return p1 + 0.5 * f * (p2 - p0 + f * (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3 + f * (3.0 * (p1 - p2) + p3 - p0)));
}

vec3 oklabToLinear(vec3 c) {
  vec3 lms = vec3(c.x + 0.3963377774 * c.y + 0.2158037573 * c.z,
                  c.x - 0.1055613458 * c.y - 0.0638541728 * c.z,
                  c.x - 0.0894841775 * c.y - 1.2914855480 * c.z);
  lms = lms * lms * lms;
  return vec3( 4.0767416621 * lms.x - 3.3077115913 * lms.y + 0.2309699292 * lms.z,
              -1.2684380046 * lms.x + 2.6097574011 * lms.y - 0.3413193965 * lms.z,
              -0.0041960863 * lms.x - 0.7034186147 * lms.y + 1.7076147010 * lms.z);
}

void main() {
  vec2 uv = 0.5 + (vUv - 0.5) * uView;
  vec2 source;
  vec4 paint = agedPaint(uv, source);

  // Slope of the paint surface
  vec2 e = vec2(0.0026) / uDomain;
  vec4 l = texture(tPaint, source - vec2(e.x, 0.0)), r = texture(tPaint, source + vec2(e.x, 0.0));
  vec4 d = texture(tPaint, source - vec2(0.0, e.y)), u = texture(tPaint, source + vec2(0.0, e.y));
  const vec4 HEIGHT = vec4(0.35, 0.55, 0.15, 0.0);
  const float perUnit = 1.0 / 0.0052;
  vec2 slope = vec2(dot(r - l, HEIGHT), dot(u - d, HEIGHT)) * perUnit;
  float edge = length(vec2(r.x - l.x, u.x - d.x)) * perUnit;

  vec2 p = (uv - 0.5) * uDomain;
  float drift = noise3(vec3(p * 0.9, uTime * 0.07)) + 0.5 * noise3(vec3(p * 2.1 + 11.0, uTime * 0.11));
  float c = paint.x + uColorShift * 0.32 * drift;
  float v = (paint.y - uEdgeInk * smoothstep(4.0, 40.0, edge) * 0.8) * uContrast;

  vec3 lab = ramp(c);
  lab = mix(lab, vec3(mix(uAccent.x, lab.x, 0.35), uAccent.yz), smoothstep(0.25, 0.95, paint.z));
  lab = mix(lab, uLight, 0.80 * smoothstep(0.15, 1.10, v));
  lab = mix(lab, uDeep, 0.92 * smoothstep(0.10, 1.05, -v));

  // Soft light from the upper left
  slope *= 0.055;
  slope /= 1.0 + length(slope) * 0.8;
  vec3 n = normalize(vec3(-slope * uRelief * 2.0, 1.0));
  const vec3 LIGHT = normalize(vec3(-0.45, 0.65, 0.9));
  float diffuse = dot(n, LIGHT) / LIGHT.z - 1.0;
  lab.x *= 1.0 + 0.55 * diffuse;
  lab.yz *= uSaturation;

  vec3 color = max(oklabToLinear(lab), 0.0);
  vec3 h = normalize(LIGHT + vec3(0.0, 0.0, 1.0));
  vec3 n2 = normalize(vec3(-slope * 1.4, 1.0));
  color += uGloss * 0.6 * pow(max(dot(n2, h), 0.0), 36.0) * smoothstep(0.02, 0.35, length(slope)) * (0.04 + 0.96 * sqrt(color));

  color = min(color, 1.0);
  color = mix(12.92 * color, 1.055 * pow(max(color, 1e-5), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, color));
  float dither = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
  outColor = vec4(color + dither / 255.0, 1.0);
}`,
} as const
