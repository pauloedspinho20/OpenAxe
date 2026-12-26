/**
 * GLSL for the Liquid Blobs scene, by Sabo Sugi (see ./definition.ts for credit).
 * Run as written by the pen, on a GlslStage.
 */

export const NUM_BLOBS = 5
export const NUM_MID = 3
export const NUM_INNER = 6

export const VERT = /* glsl */ `
in vec3 position;
void main() {
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`

export const FRAG = /* glsl */ `
precision highp float;
precision highp int;

#define NUM_BLOBS ${NUM_BLOBS}
#define NUM_MID   ${NUM_MID}
#define NUM_INNER ${NUM_INNER}
#define AO_STEPS  4
#if EDGE_AA
#define AA_COUNT 4
#else
#define AA_COUNT 1
#endif

const float BOUND_R      = 2.0;    // bounding sphere of the whole scene
const float CORE_R       = 0.75;   // outer core radius; nested blobs always stay inside it
const float MID_SMOOTH   = 0.43;
const float INNER_SMOOTH = 0.13;
const float STEP_K       = 0.8;    // conservative step: ripple makes the SDF inexact
const float SHELL_PUSH   = 0.012;  // offset after crossing a glass surface
const float TAU          = 6.2831853;

uniform vec2  uResolution;
uniform float uTime;               // scene time, already scaled by the animation speed
uniform float uGrainTime;          // real time, drives the film grain
uniform mat3  uRot;                // world -> blob space (mouse rotation + animated spin)
uniform vec4  uBlobs[NUM_BLOBS];   // xyz = center, w = radius
uniform vec4  uMid[NUM_MID];
uniform vec4  uIn[NUM_INNER];
uniform mat3  uKeyFrame, uTopFrame, uRimFrame, uFillFrame, uStripA, uStripB;   // studio light frames

uniform float uCamDist, uCamFocal;
uniform float uBlobSmooth, uRippleAmp, uRippleFreq;
uniform float uFilmThickness, uFilmVariation, uFilmLevelShift, uFilmStrength;
uniform float uGlassIor, uGlassFilm, uGlassDispersion, uInnerReflect, uMirrorStrength, uShellMirror;
uniform vec3  uGlassAbsorb, uGlassGlow, uMidTint;
uniform float uEnvIntensity, uLightGlow, uLightSoftness, uWashIntensity;
uniform vec3  uWashA, uWashB;
uniform vec3  uLightsA;            // key, top, rim
uniform vec3  uLightsB;            // fill, right strip, left strip
uniform float uExposure, uVignette, uGrain;
uniform vec3  uBgColor;

out vec4 outColor;

// per-pixel copies of the hot uniforms (keeps the march loop as fast as the original constants)
vec4 gBlobs[NUM_BLOBS];
vec4 gMid[NUM_MID];
vec4 gIn[NUM_INNER];
mat3 gRot;
mat3 gKeyFrame;
mat3 gTopFrame;
mat3 gRimFrame;
mat3 gFillFrame;
mat3 gStripA;
mat3 gStripB;
float gBlobSmooth;
float gRippleAmp;
float gRippleFreq;
float gTime;
float gLightSoftness;
float gLightGlow;
float gWashIntensity;
float gEnvIntensity;
vec3 gWashA;
vec3 gWashB;
vec3 gLightsA;
vec3 gLightsB;

vec3 gBgLin;                       // background color in linear HDR space

// ===================== Math =====================
float smin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec3 acesTonemap(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

// inverse of acesTonemap: linear value that maps to a given display value
vec3 acesInverse(vec3 y) {
  y = clamp(y, 0.0, 0.99);
  vec3 a = 2.51 - 2.43 * y;
  vec3 b = 0.03 - 0.59 * y;
  return (-b + sqrt(b * b + 0.56 * y * a)) / (2.0 * a);
}

vec3 toLocal(vec3 p) {
  return gRot * p;
}

// ===================== SDF =====================
float sdOuter(vec3 p) {
  float d = length(p) - CORE_R;
  for (int i = 0; i < NUM_BLOBS; i++) {
    d = smin(d, length(p - gBlobs[i].xyz) - gBlobs[i].w, gBlobSmooth);
  }
  d += gRippleAmp * sin(p.x * gRippleFreq + gTime * 2.0)
                  * sin(p.y * gRippleFreq - gTime * 1.7)
                  * sin(p.z * gRippleFreq + gTime * 1.3);
  return d;
}

float sdMiddle(vec3 p) {
  float d = length(p - gMid[0].xyz) - gMid[0].w;
  for (int i = 1; i < NUM_MID; i++) {
    d = smin(d, length(p - gMid[i].xyz) - gMid[i].w, MID_SMOOTH);
  }
  return d;
}

float sdInner(vec3 p) {
  float d = length(p - gIn[0].xyz) - gIn[0].w;
  for (int i = 1; i < NUM_INNER; i++) {
    d = smin(d, length(p - gIn[i].xyz) - gIn[i].w, INNER_SMOOTH);
  }
  return d;
}

// level: 0 = outer glass, 1 = middle glass, 2 = inner chrome
float sdLevel(vec3 pl, float level) {
  if (level < 0.5) return sdOuter(pl);
  if (level < 1.5) return sdMiddle(pl);
  return sdInner(pl);
}

// x = distance to the nearest interface, y = level id
// glass levels are treated as interfaces (abs), the inner chrome is solid
vec2 mapScene(vec3 p) {
  vec3 pl = toLocal(p);
  vec2 res = vec2(abs(sdOuter(pl)), 0.0);
  float r = length(pl);
  if (r > CORE_R) {
    res.x = min(res.x, r - CORE_R + 0.03);   // cheap bound for the nested blobs
  } else {
    float sm = sdMiddle(pl);
    if (abs(sm) < res.x) res = vec2(abs(sm), 1.0);
    // chrome cores live inside the middle blobs: outside them they can never be closer
    if (sm < 0.0) {
      float d2 = sdInner(pl);
      if (d2 < res.x) res = vec2(d2, 2.0);
    }
  }
  return res;
}

vec3 levelNormal(vec3 p, float level) {
  const float h = 0.0015;
  const vec2 k = vec2(1.0, -1.0);
  return normalize(k.xyy * sdLevel(toLocal(p + k.xyy * h), level) +
                   k.yyx * sdLevel(toLocal(p + k.yyx * h), level) +
                   k.yxy * sdLevel(toLocal(p + k.yxy * h), level) +
                   k.xxx * sdLevel(toLocal(p + k.xxx * h), level));
}

float innerAO(vec3 p, vec3 n) {
  float occ = 0.0;
  float w = 1.0;
  for (int i = 1; i <= AO_STEPS; i++) {
    float h = 0.01 + 0.03 * float(i);
    occ += (h - sdInner(toLocal(p + n * h))) * w;
    w *= 0.65;
  }
  return clamp(1.0 - 3.0 * occ, 0.0, 1.0);
}

vec2 sphereIntersect(vec3 ro, vec3 rd, float r) {
  float b = dot(ro, rd);
  float c = dot(ro, ro) - r * r;
  float h = b * b - c;
  if (h < 0.0) return vec2(-1.0);
  h = sqrt(h);
  return vec2(-b - h, -b + h);
}

// ===================== Studio environment =====================
// signed distance to a regular octagon with inradius r
float sdOctagon(vec2 p, float r) {
  const vec3 k = vec3(-0.9238795325, 0.3826834323, 0.4142135623);
  p = abs(p);
  p -= 2.0 * min(dot(vec2( k.x, k.y), p), 0.0) * vec2( k.x, k.y);
  p -= 2.0 * min(dot(vec2(-k.x, k.y), p), 0.0) * vec2(-k.x, k.y);
  p -= vec2(clamp(p.x, -k.z * r, k.z * r), r);
  return length(p) * sign(p.y);
}

// emitter profile: x = diffusion panel with hot center and blurred edge, y = spill around it
vec2 emitter(float d, float rr) {
  float core = (1.0 - smoothstep(-gLightSoftness, gLightSoftness, d)) * mix(0.6, 1.0, 1.0 - min(rr * rr, 1.0));
  return vec2(core, exp(-6.0 * max(d, 0.0)));
}

// rectangular softbox / strip box
vec2 rectLight(vec3 rd, mat3 frame, vec2 halfSize, float radius) {
  vec3 l = rd * frame;                     // direction in light space
  if (l.z < 0.05) return vec2(0.0);
  vec2 q = l.xy / l.z;                     // projection onto the light plane
  vec2 a = abs(q) - halfSize + radius;
  float d = length(max(a, 0.0)) + min(max(a.x, a.y), 0.0) - radius;
  return emitter(d, length(q / halfSize));
}

// octagonal softbox (octabox)
vec2 octaLight(vec3 rd, mat3 frame, float r) {
  vec3 l = rd * frame;
  if (l.z < 0.05) return vec2(0.0);
  vec2 q = l.xy / l.z;
  return emitter(sdOctagon(q, r), length(q) / r);
}

// broad soft color lobe on the studio walls
float wash(vec3 rd, vec3 dir, float sharpness) {
  return exp(sharpness * (dot(rd, normalize(dir)) - 1.0));
}

vec3 envMap(vec3 rd) {
  // dim charcoal studio room: darker floor, lit walls, dark ceiling, soft floor seam
  vec3 room = mix(vec3(0.010, 0.010, 0.012), vec3(0.032, 0.031, 0.036), smoothstep(-0.20, 0.05, rd.y));
  room = mix(room, vec3(0.006, 0.006, 0.008), smoothstep(0.25, 0.90, rd.y));
  room += vec3(0.018, 0.018, 0.020) * exp(-80.0 * rd.y * rd.y);

  // seamless backdrop behind the blob takes the background color
  float backdrop = smoothstep(0.45, 0.80, -rd.z) * (1.0 - smoothstep(0.30, 0.60, rd.y));
  vec3 col = mix(room, gBgLin, backdrop);

  // colored gels behind the blob -> accents only on grazing rims
  col += gWashIntensity * (gWashA * wash(rd, vec3(-0.75, 0.05, -0.65), 14.0)
                         + gWashB * wash(rd, vec3( 0.75, 0.10, -0.65), 14.0));

  // HDR light rig: key softbox, overhead octabox, rim strips, top strip, bounce card
  vec2 key  = rectLight(rd, gKeyFrame,  vec2(0.30, 0.42), 0.04);
  vec2 top  = octaLight(rd, gTopFrame,  0.50);
  vec2 rim  = rectLight(rd, gRimFrame,  vec2(0.80, 0.06), 0.03);
  vec2 fill = rectLight(rd, gFillFrame, vec2(0.60, 0.70), 0.02);
  vec2 sA   = rectLight(rd, gStripA,    vec2(0.07, 0.80), 0.03);
  vec2 sB   = rectLight(rd, gStripB,    vec2(0.07, 0.80), 0.03);
  float g = 0.1 * gLightGlow;
  col += vec3(1.00, 0.97, 0.93) * gLightsA.x * (key.x + g * key.y);
  col += vec3(1.00, 0.98, 0.95) * gLightsA.y * (top.x + g * top.y);
  col += vec3(0.92, 0.95, 1.00) * gLightsA.z * (rim.x + g * rim.y);
  col += vec3(0.95, 0.95, 0.95) * gLightsB.x * fill.x;
  col += vec3(0.90, 0.94, 1.00) * gLightsB.y * (sA.x  + g * sA.y);
  col += vec3(0.90, 0.94, 1.00) * gLightsB.z * (sB.x  + g * sB.y);

  return col * gEnvIntensity;
}

// ===================== Materials =====================
// thin-film interference for R, G, B wavelengths
vec3 thinFilm(float cosT, float thicknessNm) {
  const float ior = 1.33;
  float sinR2 = (1.0 - cosT * cosT) / (ior * ior);
  float cosR  = sqrt(max(1.0 - sinR2, 0.0));
  float opd   = 2.0 * ior * thicknessNm * cosR;
  return 0.5 + 0.5 * cos(TAU * opd / vec3(650.0, 532.0, 450.0));
}

vec3 filmColor(vec3 p, float cosT, float level) {
  vec3 pl = toLocal(p);
  float flow = 0.6 * sin(dot(pl, vec3(1.7, 2.3, 1.1)) + gTime * 1.2)
             + 0.4 * sin(length(pl) * 5.0 - gTime * 1.5);
  float thick = uFilmThickness + uFilmVariation * flow + uFilmLevelShift * level;
  return thinFilm(cosT, max(thick, 0.0));
}

vec3 glassFresnel(float cosT, vec3 film) {
  vec3 f0 = vec3(0.04) + uGlassFilm * uFilmStrength * film;
  return f0 + (1.0 - f0) * pow(1.0 - cosT, 5.0);
}

// secondary reflection ray: refracts through the glass layers, sees the chrome cores
// and the other lobes of the blob, then the studio (self-reflections)
vec3 traceReflection(vec3 ro, vec3 rd, float depth) {
  vec3 thr = vec3(1.0);
  float t = SHELL_PUSH;
  for (int i = 0; i < REFL_STEPS; i++) {
    vec3 p = ro + rd * t;
    vec2 h = mapScene(p);
    if (h.x < 0.002) {
      thr *= exp(-uGlassAbsorb * t * depth);
      vec3 n = levelNormal(p, h.y);
      bool entering = dot(rd, n) < 0.0;
      vec3 nf = entering ? n : -n;
      if (h.y > 1.5) {   // chrome core seen in the reflection: plain mirror
        float cosT = clamp(dot(nf, -rd), 0.0, 1.0);
        return thr * envMap(reflect(rd, nf)) * (0.9 + 0.1 * pow(1.0 - cosT, 5.0));
      }
      vec3 nr = refract(rd, nf, entering ? 1.0 / uGlassIor : uGlassIor);
      if (dot(nr, nr) < 1e-6) {
        nr = reflect(rd, nf);                 // total internal reflection
      } else {
        thr *= 0.96;                          // average Fresnel transmission
        if (entering && h.y > 0.5) thr *= uMidTint;
        depth = max(depth + (entering ? 1.0 : -1.0), 0.0);
      }
      ro = p;
      rd = nr;
      t = SHELL_PUSH;
      continue;
    }
    t += h.x * STEP_K;
    vec3 q = ro + rd * t;
    if (dot(q, q) > BOUND_R * BOUND_R && dot(q, rd) > 0.0) break;
  }
  return thr * envMap(rd);
}

vec3 shadeChrome(vec3 p, vec3 n, vec3 rd, float cosT, vec3 film) {
  vec3 f0 = mix(vec3(0.9), 0.1 + 0.9 * film, uFilmStrength);
  vec3 F  = f0 + (1.0 - f0) * pow(1.0 - cosT, 5.0);
  vec3 col = envMap(reflect(rd, n)) * F + film * envMap(n) * 0.015;
  return col * mix(0.3, 1.0, innerAO(p, n));
}

// ===================== Layered glass rendering =====================
// rgb = linear color of the blob, a = coverage (0 = background only)
// edge = 1 when the ray grazed a surface (pixel needs antialiasing)
vec4 render(vec3 ro, vec3 rd, float pixAngle, out float edge) {
  edge = 0.0;
  vec2 bound = sphereIntersect(ro, rd, BOUND_R);
  if (bound.y < 0.0) return vec4(gBgLin, 0.0);

  float hitK  = 0.3 * pixAngle;
  vec3  ro0 = ro, rd0 = rd;
  vec3  acc = vec3(0.0);
  vec3  thr = vec3(1.0);     // front-to-back transmittance
  float depth = 0.0;         // number of glass media around the ray
  float path  = 0.0;         // distance travelled before the current segment
  float t = max(bound.x, 1e-3);
  float bestRatio = 1e9, bestT = t;
  vec3  disp = vec3(0.0);    // drift of the red ray from the green one (dispersion)
  // the most visible reflection of the path is traced for real after the loop,
  // all the others use the studio lookup
  vec3  bestW = vec3(0.0), bestEnv = vec3(0.0), bestO = vec3(0.0), bestD = vec3(0.0, 0.0, 1.0);
  float bestMax = 0.0, bestDepth = 0.0;
  bool  anyHit = false, opaque = false;

  for (int i = 0; i < MAX_STEPS; i++) {
    vec3 p = ro + rd * t;
    vec2 h = mapScene(p);
    float eps = max(hitK * (path + t), 2e-4);

    if (!anyHit && h.x / t < bestRatio) { bestRatio = h.x / t; bestT = t; }

    if (h.x < eps) {
      anyHit = true;

      // absorption and glow of the glass volume along the last segment
      acc += thr * uGlassGlow * t * depth;
      thr *= exp(-uGlassAbsorb * t * depth);

      vec3 n = levelNormal(p, h.y);
      bool entering = dot(rd, n) < 0.0;
      vec3 nf = entering ? n : -n;
      float cosT = clamp(dot(nf, -rd), 0.0, 1.0);
      vec3 film = filmColor(p, cosT, h.y);
      if (cosT < 0.3) edge = 1.0;

      if (h.y > 1.5) {   // inner liquid chrome: opaque
        acc += thr * shadeChrome(p, nf, rd, cosT, film);
        opaque = true;
        break;
      }

      vec3 nr = refract(rd, nf, entering ? 1.0 / uGlassIor : uGlassIor);
      bool tir = dot(nr, nr) < 1e-6;           // total internal reflection

      // Fresnel uses the angle on the optically thinner side,
      // so it reaches 1 exactly at the critical angle (no hard TIR edge)
      float cosF = entering ? cosT : (tir ? 0.0 : clamp(dot(nr, -nf), 0.0, 1.0));
      vec3 F = glassFresnel(cosF, film);
      bool middle = h.y > 0.5;

      // semi-transparent iridescent mirror coating: middle blobs on both sides,
      // the outer glass only on its inner side
      float mirror = middle ? uMirrorStrength : (entering ? 0.0 : uShellMirror);
      vec3  coat   = mix(vec3(1.0), 0.55 + 0.45 * film, uFilmStrength);
      float kF     = (entering || middle) ? 1.0 : uInnerReflect;

      // true mirror reflections: they reflect the scene itself (inner blobs, chrome cores, other lobes)
      vec3 rdR = reflect(rd, nf);
      vec3 wR  = thr * mix(F * kF, coat, mirror);   // visible weight of this reflection
      F = mix(F, coat, mirror);                      // total reflectance (energy for transmission)
      vec3  envR = envMap(rdR);
      float wm   = max(wR.r, max(wR.g, wR.b));
      if (wm > bestMax) {
        acc += bestW * bestEnv;                    // previous best falls back to the studio
        bestW = wR; bestEnv = envR; bestO = p; bestD = rdR; bestDepth = depth; bestMax = wm;
      } else {
        acc += wR * envR;
      }
      if (tir) { opaque = true; break; }

      thr *= 1.0 - F;
      if (entering && h.y > 0.5) thr *= uMidTint;
      depth = max(depth + (entering ? 1.0 : -1.0), 0.0);

      // chromatic dispersion: red refracts less than green, blue mirrors it
      float iorR = uGlassIor * (1.0 - uGlassDispersion);
      vec3 nrR = refract(rd, nf, entering ? 1.0 / iorR : iorR);
      if (dot(nrR, nrR) > 1e-6) disp += nrR - nr;

      path += t;
      ro = p;
      rd = nr;
      t = SHELL_PUSH;
      if (max(thr.r, max(thr.g, thr.b)) < 0.01) { opaque = true; break; }
      continue;
    }

    t += h.x * STEP_K;
    vec3 q = ro + rd * t;
    if (dot(q, q) > BOUND_R * BOUND_R && dot(q, rd) > 0.0) break;
  }

  if (!anyHit) {
    // analytic silhouette antialiasing from the closest approach
    float cover = 1.0 - smoothstep(hitK, hitK + 1.5 * pixAngle, bestRatio);
    if (cover <= 0.0) return vec4(gBgLin, 0.0);
    edge = 1.0;
    vec3 p = ro0 + rd0 * bestT;
    vec3 n = levelNormal(p, 0.0);
    float cosT = clamp(dot(n, -rd0), 0.0, 1.0);
    vec3 F = glassFresnel(cosT, filmColor(p, cosT, 0.0));
    return vec4(envMap(reflect(rd0, n)) * F + (1.0 - F) * gBgLin, cover);
  }

  // true mirror reflection for the most visible reflection of the path
  if (bestMax > 0.02) acc += bestW * traceReflection(bestO, bestD, bestDepth);
  else                acc += bestW * bestEnv;

  // refracted view of the studio with RGB dispersion
  if (!opaque) {
    acc += thr * vec3(envMap(normalize(rd + disp)).r,
                      envMap(rd).g,
                      envMap(normalize(rd - disp)).b);
  }
  return vec4(acc, 1.0);
}

// ===================== Post-processing =====================
// one camera sample: rgb = final display color over the background, a = blob coverage
vec4 displaySample(vec2 fragPos, vec3 ro, vec3 fw, vec3 rt, vec3 up, float pixAngle, out float edge) {
  vec2 uv = (fragPos - 0.5 * uResolution) / uResolution.y;
  vec3 rd = normalize(uv.x * rt + uv.y * up + uCamFocal * fw);
  vec4 res = render(ro, rd, pixAngle, edge);

  // vignette in linear space, then tone mapping and gamma once
  vec3 col = res.rgb * max(1.0 - uVignette * dot(uv, uv), 0.0);
  col = pow(acesTonemap(col * uExposure), vec3(1.0 / 2.2));

  // static background, composited in display space so it shows exactly the background color
  return vec4(mix(uBgColor, col, res.a), res.a);
}

// ===================== Main =====================
void main() {
  // load hot uniforms once per pixel
  for (int i = 0; i < NUM_BLOBS; i++) gBlobs[i] = uBlobs[i];
  for (int i = 0; i < NUM_MID; i++) gMid[i] = uMid[i];
  for (int i = 0; i < NUM_INNER; i++) gIn[i] = uIn[i];
  gRot = uRot;
  gKeyFrame = uKeyFrame;
  gTopFrame = uTopFrame;
  gRimFrame = uRimFrame;
  gFillFrame = uFillFrame;
  gStripA = uStripA;
  gStripB = uStripB;
  gBlobSmooth = uBlobSmooth;
  gRippleAmp = uRippleAmp;
  gRippleFreq = uRippleFreq;
  gTime = uTime;
  gLightSoftness = uLightSoftness;
  gLightGlow = uLightGlow;
  gWashIntensity = uWashIntensity;
  gEnvIntensity = uEnvIntensity;
  gWashA = uWashA;
  gWashB = uWashB;
  gLightsA = uLightsA;
  gLightsB = uLightsB;
  vec2 fragCoord = gl_FragCoord.xy;
  gBgLin = acesInverse(pow(uBgColor, vec3(2.2))) / uExposure;

  // static camera
  vec3 ro = vec3(0.0, 0.0, uCamDist);
  vec3 fw = normalize(-ro);
  vec3 rt = normalize(cross(fw, vec3(0.0, 1.0, 0.0)));
  vec3 up = cross(rt, fw);
  float pixAngle = 1.0 / (uResolution.y * uCamFocal);

  // first sample at the pixel center; extra rotated-grid samples only where a ray grazed a surface
  vec3  col = vec3(0.0);
  float cover = 0.0, count = 0.0, edge = 0.0;
  for (int s = 0; s < AA_COUNT; s++) {
    vec2 o = s == 0 ? vec2(0.0) : s == 1 ? vec2(0.375, 0.125) : s == 2 ? vec2(-0.125, 0.375) : vec2(-0.375, -0.375);
    float e;
    vec4 smp = displaySample(fragCoord + o, ro, fw, rt, up, pixAngle, e);
    col += smp.rgb;
    cover += smp.a;
    count += 1.0;
    if (s == 0) edge = e;
    if (edge < 0.5) break;
  }
  col /= count;
  cover /= count;

  // subtle animated film grain (blob only)
  col += (hash12(fragCoord + fract(uGrainTime * 0.731) * 937.0) - 0.5) * uGrain * cover;
  outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`
