/**
 * GLSL for the two glass fractal scene, by Sabo Sugi (see ./definition.ts for credit).
 * Run as written by the pen, on a GlslStage. Both pens share this renderer and
 * differ only in the distance function.
 */

/** Size of the per-level thickness array: the most fractal iterations. */
export const MAX_LEVELS = 8

export const VERT = /* glsl */ `
in vec3 position;
void main() {
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`

/** Cube with its corners removed, level after level. */
export const CROSS_CUBE_SDF = /* glsl */ `
#define MAX_LEVELS ${MAX_LEVELS}
uniform float uThick[MAX_LEVELS];   // slab half-thickness per level (relative to cell)
uniform float uObjSize;

// Cube with recursively removed corner sub-cubes:
// cell intersected with the union of three orthogonal slabs
float map(vec3 p, out float trap) {
  p = (uObjRot * p) / uObjSize;
  float d = sdBox(p, vec3(1.0));
  float h = 1.0;                                    // cell half-size
  trap = 1e9;

  for (int i = 0; i < FRACTAL_ITERS; i++) {
    vec3 a = abs(mod(p + h, 2.0 * h) - h);          // local cell coords
    float slabs = min(min(a.x, a.y), a.z) - h * uThick[i];
    d = max(d, slabs);
    trap = min(trap, dot(a, a) / (h * h));
    h /= uFractalScale;
  }
  return d * uObjSize;
}
`

/** The glass renderer around `float map(vec3 p, out float trap)`. */
export const glassFragment = (sdf: string) => /* glsl */ `precision highp float;
precision highp int;

uniform vec2  uResolution;
uniform vec3  uCamPos;
uniform vec3  uCamRight;
uniform vec3  uCamUp;
uniform vec3  uCamForward;
uniform float uFocal;

uniform mat3  uObjRot;

uniform float uMaxDist;
uniform float uSurfEps;
uniform float uStepFactor;
uniform float uFractalScale;
uniform float uBoundRadius;

uniform float uHoloFreq;
uniform float uHoloPhase;    // accumulated time * HOLO_SPEED
uniform float uHoloAmount;
uniform float uSweepY;
uniform float uScanlineAmt;
uniform float uGlowStrength;
uniform float uExposure;

uniform float uGlassIor;
uniform float uDispersion;
uniform vec3  uGlassAbsorb;

uniform vec3  uBgColor;      // display-space (sRGB) background color

out vec4 fragColor;

const float TAU = 6.28318530718;

// ---------- Math ----------
vec2 sphereIntersect(vec3 ro, vec3 rd, float r) {
  float b = dot(ro, rd);
  float c = dot(ro, ro) - r * r;
  float h = b * b - c;
  if (h < 0.0) return vec2(-1.0);
  h = sqrt(h);
  return vec2(-b - h, -b + h);
}

vec3 safeRefract(vec3 I, vec3 N, float eta) {
  vec3 r = refract(I, N, eta);
  return dot(r, r) < 1e-6 ? reflect(I, N) : r;
}

// ---------- Color ----------
vec3 holoPalette(float x) {
  vec3 c = 0.5 + 0.5 * cos(TAU * (x + vec3(0.0, 0.33, 0.67)));
  c = mix(c, c * vec3(0.75, 0.9, 1.15), 0.5);
  return c * c;
}

vec3 thinFilm(float ndv, float thickness) {
  float sinT2 = (1.0 - ndv * ndv) / (1.4 * 1.4);
  float cosT  = sqrt(max(1.0 - sinT2, 0.0));
  float phase = thickness * cosT * uHoloFreq;
  vec3  c = 0.5 + 0.5 * cos(TAU * (phase + vec3(0.0, 0.33, 0.67)));
  c = mix(c, c * vec3(0.8, 0.95, 1.2), 0.4);
  return 2.0 * c * c + 0.15;
}

vec3 acesTonemap(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

// Linear HDR -> display (exposure, ACES, gamma)
vec3 toDisplay(vec3 c) {
  return pow(acesTonemap(max(c * uExposure, 0.0)), vec3(1.0 / 2.2));
}

// ---------- Environment (used for reflections / refractions only) ----------
vec3 envBase(vec3 d) {
  return mix(vec3(0.004, 0.005, 0.012), vec3(0.012, 0.008, 0.03),
             clamp(d.y * 0.5 + 0.5, 0.0, 1.0));
}

vec3 envLit(vec3 d) {
  vec3 c = envBase(d) * 2.0;
  c += vec3(1.0, 0.96, 0.92) * 3.0 *
       smoothstep(0.25, 0.05, abs(d.x)) * smoothstep(0.55, 0.8, d.y);
  c += vec3(0.35, 0.7, 1.3) * 2.0 *
       smoothstep(0.78, 0.96, dot(d, vec3(-0.94, 0.19, 0.28)));
  c += vec3(1.2, 0.45, 0.95) * 1.6 *
       smoothstep(0.80, 0.97, dot(d, vec3(0.93, -0.28, -0.19)));
  c += vec3(0.05, 0.06, 0.1) * smoothstep(0.0, -0.8, d.y);
  return c;
}

// ---------- SDF ----------
float sdBox(vec3 p, vec3 b) {
  vec3 q = abs(p) - b;
  return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0);
}

${sdf}

float mapD(vec3 p) {
  float t;
  return map(p, t);
}

// ---------- Normals & AO ----------
vec3 calcNormal(vec3 p, float h) {
  const vec2 k = vec2(1.0, -1.0);
  vec3 g = k.xyy * mapD(p + k.xyy * h) +
           k.yyx * mapD(p + k.yyx * h) +
           k.yxy * mapD(p + k.yxy * h) +
           k.xxx * mapD(p + k.xxx * h);
  return g * inversesqrt(max(dot(g, g), 1e-12));
}

float calcAO(vec3 p, vec3 n) {
  float occ = 0.0, w = 1.0;
  for (int i = 0; i < AO_SAMPLES; i++) {
    float h = 0.01 + 0.06 * float(i);
    occ += (h - mapD(p + n * h)) * w;
    w *= 0.7;
  }
  return clamp(1.0 - 3.0 * occ, 0.0, 1.0);
}

// ---------- Interior march ----------
float traceInterior(vec3 ro, vec3 rd, out vec3 pExit) {
  float t = 0.0;
  for (int i = 0; i < INTERIOR_STEPS; i++) {
    float d = -mapD(ro + rd * t);
    if (d < 0.001) break;
    t += max(d * uStepFactor, 0.004);
    if (t > 2.0 * uBoundRadius) break;
  }
  pExit = ro + rd * t;
  return t;
}

// ---------- Render one sample ----------
vec3 render(vec2 fragCoord) {
  vec2 uv = (2.0 * fragCoord - uResolution) / uResolution.y;

  vec3 ro = uCamPos;
  vec3 rd = normalize(uv.x * uCamRight + uv.y * uCamUp + uFocal * uCamForward);

  vec3  objCol   = vec3(0.0);
  float coverage = 0.0;     // 1 = object fully visible, 0 = background

  vec2  bnd  = sphereIntersect(ro, rd, uBoundRadius);
  float t    = max(bnd.x, 0.0);
  float tFar = min(bnd.y, t + uMaxDist);
  float glow = 0.0;
  float trap = 0.0;
  bool  hit  = false;

  if (bnd.y > 0.0) {
    for (int i = 0; i < MAX_STEPS; i++) {
      float d = map(ro + rd * t, trap);
      glow += exp(-d * 30.0) * 0.012;
      if (d < uSurfEps * t) { hit = true; break; }
      t += d * uStepFactor;
      if (t > tFar) break;
    }
  }

  if (hit) {
    vec3  p   = ro + rd * t;
    vec3  n   = calcNormal(p, max(uSurfEps * t, 0.0005));
    float ao  = calcAO(p, n);
    float ndv = clamp(dot(n, -rd), 0.0, 1.0);
    float fr  = 1.0 - ndv;
    float fr2 = fr * fr;
    float F   = 0.04 + 0.96 * fr2 * fr2 * fr;

    float filmThick = 1.0 + 0.35 * log(1.0 + trap)
                    + 0.4 * sin(dot(p, vec3(2.1, 1.7, 2.6)))
                    + uHoloPhase / uHoloFreq;
    vec3 film     = thinFilm(ndv, filmThick);
    vec3 reflTint = mix(vec3(1.0), film, uHoloAmount);

    vec3 refl = envLit(reflect(rd, n)) * reflTint;

    vec3 dIn = safeRefract(rd, n, 1.0 / uGlassIor);
    vec3 pExit;
    float thick = traceInterior(p - n * 0.01, dIn, pExit);
    vec3  nExit = -calcNormal(pExit, 0.001);
    vec3  iors  = uGlassIor + vec3(-uDispersion, 0.0, uDispersion);
    vec3 trans;
    trans.r = envLit(safeRefract(dIn, nExit, iors.r)).r;
    trans.g = envLit(safeRefract(dIn, nExit, iors.g)).g;
    trans.b = envLit(safeRefract(dIn, nExit, iors.b)).b;
    trans *= exp(-thick * uGlassAbsorb);

    const vec3 L = vec3(0.5306, 0.7960, -0.2908);
    float dif  = clamp(dot(n, L), 0.0, 1.0);
    vec3  hv   = normalize(L - rd);
    float spec = pow(clamp(dot(n, hv), 0.0, 1.0), 96.0);

    float aoSoft = mix(0.55, 1.0, ao);
    objCol  = mix(trans, refl, F) * aoSoft;
    objCol += film * uHoloAmount * 0.08 * (0.3 + dif) * ao;
    objCol += reflTint * spec * 2.5 * ao;

    float sy = p.y - uSweepY;
    objCol += film * exp(-sy * sy * 60.0) * 0.6;

    // Depth fog -> fades toward the background color
    float depth = max(t - (length(ro) - uBoundRadius), 0.0);
    coverage = exp(-0.08 * depth * depth);
  }

  // Volumetric edge glow (linear HDR)
  vec3 glowLin = holoPalette(0.6 + 0.25 * uv.y + uHoloPhase) * glow * uGlowStrength;

  // Composite in display space so the background color stays exactly as picked
  vec3 bgWithGlow = 1.0 - (1.0 - uBgColor) * (1.0 - toDisplay(glowLin));   // screen blend
  vec3 col = mix(bgWithGlow, toDisplay(objCol + glowLin), coverage);

  // Scanlines
  col *= 1.0 - uScanlineAmt * (0.5 + 0.5 * sin(fragCoord.y * TAU / 3.0));
  return col;
}

void main() {
#if AA > 1
  vec3 col = vec3(0.0);
  for (int j = 0; j < AA; j++) {
    for (int i = 0; i < AA; i++) {
      vec2 o = (vec2(float(i), float(j)) + 0.5) / float(AA) - 0.5;
      col += render(gl_FragCoord.xy + o);
    }
  }
  col /= float(AA * AA);
#else
  vec3 col = render(gl_FragCoord.xy);
#endif
  fragColor = vec4(col, 1.0);
}
`
