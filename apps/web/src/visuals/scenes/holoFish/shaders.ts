/**
 * GLSL for the Holo Fish scene, by Sabo Sugi (see ./definition.ts for credit).
 * Run as written by the pen, on a GlslStage.
 * One change: the big fins' ripple clock (uFlowBig) is integrated on the CPU, so
 * modulating Tail frequency never makes them whip.
 */

const DEFS_GLSL = /* glsl */ `
#define PI 3.141592653589793
#define TAU 6.283185307179586
`

const DEFORM_GLSL = /* glsl */ `
uniform float uSwimPhase;
uniform float uSwimAmp;
uniform float uTurn;
uniform float uPitch;
uniform float uFinTurn;   // spring-lagged copy of uTurn for the fins
uniform float uFinPitch;
uniform float uFinDrag;

const float TAIL_X = -0.52;
const float SNOUT_X = 0.50;

// returns (center y, half height, half width) of the body cross-section at x
// dorsal line rises to a peak behind the gills, then the forehead slopes down to the snout;
// the belly is deepest mid-body and the throat rises to the chin
vec3 bodyProfile(float x) {
  float t = clamp((x - TAIL_X) / (SNOUT_X - TAIL_X), 0.0, 1.0);
  float hd = clamp((t - 0.64) / 0.36, 0.0, 1.0);
  float top = mix(0.062, 0.178, smoothstep(0.0, 0.64, t)) - 0.133 * pow(hd, 3.0);
  float bd = clamp((t - 0.55) / 0.45, 0.0, 1.0);
  float bot = -mix(0.058, 0.182, smoothstep(0.0, 0.5, t)) + 0.170 * pow(bd, 2.4);
  float w = mix(0.024, 0.078, smoothstep(0.0, 0.7, t));
  w *= 1.0 - 0.5 * pow(clamp((t - 0.78) / 0.22, 0.0, 1.0), 1.6);
  // tail end: the peduncle flares a little and flattens into a vertical edge
  // that continues straight into the caudal fin root (no rounded cap)
  float flare = 1.0 + 0.18 * (1.0 - smoothstep(0.0, 0.15, t));
  // long lateral taper: the peduncle thins into a blade around the caudal fin root
  w *= smoothstep(-0.02, 0.32, t);
  w = max(w, 0.003) * sqrt(smoothstep(0.0, 0.015, t));
  return vec3(0.5 * (top + bot), 0.5 * (top - bot) * flare, w);
}

float spineZ(float x) {
  float s = clamp((SNOUT_X - x) / (SNOUT_X - TAIL_X), 0.0, 1.0);
  float env = 0.12 + 0.88 * pow(s, 1.5);
  float dx = x - 0.12;
  return uSwimAmp * env * sin(uSwimPhase - s * 3.4) + 0.5 * uTurn * dx * dx;
}

float spineY(float x) {
  float dx = x - 0.12;
  return 0.5 * uPitch * dx * dx;
}

// Bends fish-space point p along the swimming spine. Points behind the tail
// (fins) follow the tail tangent plus a lagging wave and the turn arc.
vec3 deformFish(vec3 p, out mat3 frame) {
  float xc = clamp(p.x, TAIL_X, SNOUT_X);
  const float e = 0.004;
  float z0 = spineZ(xc);
  float y0 = spineY(xc);
  float dz = (spineZ(xc + e) - spineZ(xc - e)) / (2.0 * e);
  float dy = (spineY(xc + e) - spineY(xc - e)) / (2.0 * e);
  vec3 T = normalize(vec3(1.0, dy, dz));
  vec3 B = normalize(vec3(0.0, 1.0, 0.0) - T * T.y);
  vec3 Z = cross(T, B);
  frame = mat3(T, B, Z);
  float ext = p.x - xc;
  // fins behind the tail point along a tangent built from the lagged curvature, so they swing softly
  vec3 Tf = normalize(vec3(1.0, dy + (uFinPitch - uPitch) * (xc - 0.12), dz + (uFinTurn - uTurn) * (xc - 0.12)));
  vec3 q = vec3(xc, y0, z0) + Tf * ext + B * p.y + Z * p.z;
  float e2 = ext * ext;
  q.z += uFinDrag * (0.5 * uFinTurn * e2 + 1.1 * uSwimAmp * e2 * sin(uSwimPhase - 3.4 + 3.2 * ext));
  q.y += uFinDrag * 0.5 * uFinPitch * e2;
  return q;
}
`

const LIGHT_GLSL = /* glsl */ `
uniform vec3 uKeyDir;
uniform float uKeyInt;
uniform float uEnvInt;
uniform float uRimInt;
uniform vec3 uSkyColor;
uniform vec3 uGroundColor;
uniform float uSpec;
uniform float uIrid;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

vec3 envLight(vec3 R) {
  vec3 c = mix(uGroundColor, uSkyColor, smoothstep(-0.55, 0.85, R.y));
  float k1 = smoothstep(0.80, 0.975, dot(R, uKeyDir));
  float k2 = smoothstep(0.86, 0.985, dot(R, vec3(-0.80, 0.30, 0.52)));
  float k3 = smoothstep(0.82, 0.98, R.y);
  float k4 = smoothstep(0.72, 0.96, dot(R, vec3(0.15, 0.20, -0.968)));
  c += vec3(1.0, 0.985, 0.97) * k1 * 2.6 * uKeyInt;
  c += vec3(0.93, 0.96, 1.0) * k2 * 1.1;
  c += vec3(1.0) * k3 * 1.2;
  c += vec3(1.0, 0.96, 0.93) * k4 * 1.2 * uRimInt;
  return c * uEnvInt;
}

vec3 thinFilm(float cosT, float shift) {
  return 0.5 + 0.5 * cos(TAU * (cosT * 1.25 + shift + vec3(0.0, 0.33, 0.67)));
}
`

export const BODY_VERT =
  DEFS_GLSL +
  DEFORM_GLSL +
  /* glsl */ `
varying vec2 vBody;   // x: body t (0 tail .. 1 snout), y: angle around the body (0..1)
varying vec3 vMouth;  // x: signed distance to the mouth line, y: mouth region weight, z: 1 mid-mouth .. 0 corners
uniform float uMouthOpen;
varying vec3 vWPos;
varying vec3 vWNrm;

const float CAP_LEN = 0.024;
const float LIP_SWELL = 0.12;
const float KEEL_H = 0.022;

// uv.x is remapped so the head and mouth get a denser grid; the last 7% is a rounded snout cap
vec3 bodyRest(vec2 st, out float tBody, out vec3 mouth) {
  float t;
  float capS = 0.0;
  if (st.x < 0.80) {
    t = st.x / 0.80 * 0.85;
  } else if (st.x < 0.93) {
    t = 0.85 + (st.x - 0.80) / 0.13 * 0.15;
  } else {
    t = 1.0;
    capS = min((st.x - 0.93) / 0.07, 1.0);
  }
  float x = mix(TAIL_X, SNOUT_X, t);
  vec3 pr = bodyProfile(x);
  float swell = 1.0 + LIP_SWELL * pow(smoothstep(0.93, 1.0, t), 2.0);
  float k = 1.0;
  if (capS > 0.0) {
    float a = capS * PI * 0.5;
    x = SNOUT_X + CAP_LEN * sin(a);
    k = cos(a);
  }
  float th = st.y * TAU;
  float sTh = sin(th);
  float cTh = cos(th);
  vec3 p = vec3(x, pr.x + pr.y * swell * k * sTh, pr.z * swell * k * cTh);

  // back: along the dorsal fin base the back only narrows toward the midline (no hump, silhouette unchanged);
  // belly: a low keel along the anal fin base
  float midline = exp(-cTh * cTh / 0.09);
  float dorsalZone = smoothstep(-0.54, -0.44, x) * (1.0 - smoothstep(-0.02, 0.06, x));
  p.z *= 1.0 - 0.5 * dorsalZone * midline * smoothstep(0.0, 0.3, sTh);
  float keelBot = KEEL_H * smoothstep(-0.54, -0.44, x) * (1.0 - smoothstep(0.09, 0.17, x));
  p.y -= midline * keelBot * smoothstep(0.0, 0.3, -sTh);

  // mouth: a frown-shaped slit between thick lips, measured in front-view coordinates of the snout
  vec3 ps = bodyProfile(SNOUT_X);
  float ry = (p.y - ps.x) / (ps.y * (1.0 + LIP_SWELL));
  float rz = p.z / (ps.z * (1.0 + LIP_SWELL));
  float fm = smoothstep(SNOUT_X - 0.065, SNOUT_X - 0.008, x);
  float d = ry - (0.12 - 0.55 * min(rz * rz, 1.5));
  // opening: an oval "O" that is widest mid-mouth and closes toward the corners
  float centre = 1.0 - min(rz * rz, 1.0);
  float open = uMouthOpen * centre;
  float groove = exp(-d * d / (0.03 + 0.12 * open)) * fm;
  float shrink = 1.0 - (0.15 + 0.3 * open) * groove;
  p.y = pr.x + (p.y - pr.x) * shrink;
  p.z *= shrink;
  p.x -= (0.006 + 0.03 * open) * groove * smoothstep(SNOUT_X - 0.01, SNOUT_X + 0.02, x);
  // lips part: the lower jaw drops, the upper lip lifts a little (smooth sign keeps the mesh continuous)
  float sd = d / sqrt(d * d + 0.004);
  float lipZone = exp(-d * d / 0.3) * fm;
  p.y += open * lipZone * mix(-0.014, 0.005, sd * 0.5 + 0.5);

  tBody = t;
  mouth = vec3(d, fm, centre);
  return p;
}

void main() {
  mat3 fr;
  float tb;
  float tmpT;
  vec3 mo;
  vec3 tmpM;
  vec3 p0 = deformFish(bodyRest(uv, tb, mo), fr);
  vec3 pu = deformFish(bodyRest(uv + vec2(0.0015, 0.0), tmpT, tmpM), fr);
  vec3 pv = deformFish(bodyRest(uv + vec2(0.0, 0.0015), tmpT, tmpM), fr);
  vec3 n = cross(pu - p0, pv - p0);
  float nl = length(n);
  if (nl < 1e-11) {
    deformFish(bodyRest(uv, tmpT, tmpM), fr);
    n = fr * vec3(uv.x > 0.5 ? 1.0 : -1.0, 0.0, 0.0);
  } else {
    n /= nl;
  }
  vec4 wp = modelMatrix * vec4(p0, 1.0);
  vWPos = wp.xyz;
  vWNrm = normalize(mat3(modelMatrix) * n);
  vBody = vec2(tb, uv.y);
  vMouth = mo;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`

export const BODY_FRAG =
  DEFS_GLSL +
  LIGHT_GLSL +
  /* glsl */ `
uniform vec3 uPearl;
uniform vec3 uPeachColor;
uniform vec3 uBackBlue;
uniform float uScaleRelief;
uniform float uFishScale;
varying vec2 vBody;
varying vec3 vMouth;
varying vec3 vWPos;
varying vec3 vWNrm;
uniform float uMouthOpen;

// overlapping scales: the most anterior covering scale wins.
// returns height; grad is the analytic height gradient in pattern space
float scaleField(vec2 p, out float edge, out float cellRnd, out vec2 grad) {
  vec2 cell = floor(p);
  float best = -1e9;
  float hgt = 0.0;
  edge = 1.0;
  cellRnd = 0.0;
  grad = vec2(0.0);
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 c = cell + vec2(float(i), float(j));
      float off = 0.5 * mod(c.y, 2.0);
      vec2 center = vec2(c.x + off + 0.5, c.y + 0.5);
      vec2 d = (p - center) * vec2(1.0, 0.9);
      float r = length(d) / 0.8;
      if (r < 1.0 && center.x > best) {
        best = center.x;
        hgt = 1.0 - r * r;
        edge = r;
        cellRnd = hash21(c);
        grad = -vec2(2.0 * d.x, 1.62 * d.y) / 0.64;
      }
    }
  }
  return hgt;
}

// surface gradient of a smooth scalar field (screen-space derivatives of varyings only)
vec3 surfGrad(vec3 r1, vec3 r2, float invDet, float f) {
  return (r1 * dFdx(f) + r2 * dFdy(f)) * invDet;
}

void main() {
  float t = vBody.x;
  float up = sin(vBody.y * TAU);
  vec3 N = normalize(vWNrm);
  vec3 V = normalize(cameraPosition - vWPos);

  // scales: body scales, finer and flatter scales on the head / gill cover, smooth snout
  const vec2 BODY_SCALES = vec2(32.0, 26.0);
  const vec2 HEAD_SCALES = vec2(52.0, 42.0);
  float headZone = smoothstep(0.74, 0.80, t);
  float edge = 1.0;
  float crnd = 0.0;
  float hgt = 0.0;
  vec2 dh = vec2(0.0);   // d(height)/d(t, angle)
  float fw = 0.0;
  if (headZone < 1.0) {
    vec2 g;
    vec2 sp = vec2(t, vBody.y) * BODY_SCALES;
    hgt = scaleField(sp, edge, crnd, g);
    dh = g * BODY_SCALES;
    fw = max(fwidth(sp.x), fwidth(sp.y));
  }
  if (headZone > 0.0) {
    float e2;
    float c2;
    vec2 g2;
    vec2 sp2 = vec2(t, vBody.y) * HEAD_SCALES;
    float h2 = scaleField(sp2, e2, c2, g2) * 0.55;
    hgt = mix(hgt, h2, headZone);
    edge = mix(edge, e2, headZone);
    crnd = mix(crnd, c2, headZone);
    dh = mix(dh, g2 * HEAD_SCALES * 0.55, headZone);
    fw = mix(fw, max(fwidth(sp2.x), fwidth(sp2.y)), headZone);
  }
  float aa = 1.0 - smoothstep(0.35, 0.9, fw);
  float scaleMask = (1.0 - smoothstep(0.92, 0.965, t)) * smoothstep(0.03, 0.14, t) * aa;

  // gill cover: a plate behind the eye whose rear edge arcs back toward mid-height
  float tEdge = 0.765 + 0.045 * up * up;
  float opV = 1.0 - smoothstep(0.6, 0.85, abs(up));
  float plate = smoothstep(tEdge - 0.002, tEdge + 0.006, t) * opV * (1.0 - smoothstep(0.9, 0.95, t));
  float edgeShadow = exp(-pow((t - tEdge + 0.005) / 0.0045, 2.0)) * opV;

  // mouth line and lips
  float md = abs(vMouth.x);
  float mw = vMouth.y;
  float gap = 0.34 * uMouthOpen * vMouth.z;   // the dark opening widens as the mouth opens
  float mouthLine = (1.0 - smoothstep(0.03 + gap, 0.09 + gap, md)) * mw;
  float lip = smoothstep(0.05 + gap, 0.14 + gap, md) * (1.0 - smoothstep(0.32 + gap, 0.6 + gap, md)) * mw;

  vec3 dp1 = dFdx(vWPos);
  vec3 dp2 = dFdy(vWPos);
  vec3 r1 = cross(dp2, N);
  vec3 r2 = cross(N, dp1);
  float det = dot(dp1, r1);
  float invDet = abs(det) > 1e-14 ? 1.0 / det : 0.0;
  vec3 gT = surfGrad(r1, r2, invDet, t);
  vec3 gV = surfGrad(r1, r2, invDet, vBody.y);
  float scaleAmp = 0.0016 * uScaleRelief * scaleMask * uFishScale;
  float smoothH = (plate * 0.002 + lip * 0.0012 - mouthLine * 0.0015) * uFishScale;
  vec3 grad = (gT * dh.x + gV * dh.y) * scaleAmp + surfGrad(r1, r2, invDet, smoothH);
  N = normalize(N - grad);

  float dorsal = smoothstep(0.2, 0.95, up);
  float belly = smoothstep(-0.15, -0.85, up);
  float head = smoothstep(0.8, 0.95, t);
  float tail = 1.0 - smoothstep(0.0, 0.25, t);
  vec3 warm = mix(uPearl, uPeachColor, 0.6);
  vec3 base = uPearl;
  base = mix(base, uBackBlue, dorsal * 0.55 * (1.0 - head));
  base = mix(base, warm, head * 0.3);
  base = mix(base, warm, tail * 0.55);
  base = mix(base, mix(uPearl, uPeachColor, 0.3), belly * 0.6);
  base = mix(base, mix(uPearl, uPeachColor, 0.5), plate * 0.45);
  base = mix(base, base * vec3(0.78, 0.66, 0.62), edgeShadow * 0.6);
  base *= 1.0 - (0.05 * smoothstep(0.7, 1.0, edge) - 0.06 * (crnd - 0.5)) * scaleMask;
  base = mix(base, mix(uPeachColor, uPearl, 0.3), lip * 0.6);
  // mouth interior: darker and deeper toward the middle of the opening
  float inner = (1.0 - smoothstep(0.0, 0.03 + gap, md)) * mw * smoothstep(0.02, 0.15, gap);
  base = mix(base, uPeachColor * vec3(0.32, 0.2, 0.18), mouthLine * 0.85);
  base = mix(base, uPeachColor * vec3(0.07, 0.03, 0.03), inner * 0.9);
  // peduncle end: same colour and shading model as the caudal fin root, so the two meet seamlessly
  float tailBlend = 1.0 - smoothstep(0.0, 0.12, t);
  base = mix(base, mix(uPearl, uPeachColor, 0.33), tailBlend);

  float metal = (0.3 + 0.45 * dorsal * (1.0 - head)) * (1.0 - 0.6 * lip) * mix(0.55, 1.0, smoothstep(0.0, 0.12, t));
  float NdV = clamp(dot(N, V), 0.0, 1.0);
  float fres = pow(1.0 - NdV, 5.0);
  vec3 R = reflect(-V, N);
  vec3 env = envLight(R);
  float iridShift = mix(crnd * 0.35 * scaleMask + t * 0.5, 0.15, tailBlend);
  float iridAmt = mix(clamp(uIrid * (0.6 + 0.6 * dorsal), 0.0, 1.0), uIrid, tailBlend);
  vec3 irid = mix(vec3(1.0), thinFilm(NdV, iridShift), iridAmt);
  vec3 L = uKeyDir;
  vec3 amb = mix(uGroundColor, uSkyColor, N.y * 0.5 + 0.5);
  vec3 H = normalize(L + V);
  // body shading
  float wrap = clamp((dot(N, L) + 0.45) / 1.45, 0.0, 1.0);
  vec3 diffuse = base * (amb * 0.8 * uEnvInt + wrap * 0.55 * uKeyInt) * (1.0 - 0.6 * metal);
  vec3 F0 = mix(vec3(0.06), base, metal);
  vec3 F = F0 + (1.0 - F0) * fres;
  vec3 spec = env * F * irid * uSpec;
  spec += pow(max(dot(N, H), 0.0), 120.0) * 1.2 * uKeyInt * uSpec * irid;
  // fin-root shading (mirrors FIN_FRAG at rootMask = 1)
  float wrapF = clamp((dot(N, L) + 0.6) / 1.6, 0.0, 1.0);
  vec3 diffuseF = base * (amb * 0.55 * uEnvInt + wrapF * 0.6 * uKeyInt) + base * 0.12 * uKeyInt;
  vec3 specF = env * (0.28 + 0.72 * fres) * uSpec * irid * mix(vec3(1.0), base, 0.5);
  specF += pow(max(dot(N, H), 0.0), 90.0) * 1.6 * uKeyInt * uSpec * irid;
  diffuse = mix(diffuse, diffuseF, tailBlend);
  spec = mix(spec, specF, tailBlend);
  spec *= 1.0 - 0.8 * mouthLine;
  diffuse *= 1.0 - 0.5 * inner;
  gl_FragColor = vec4(diffuse + spec, 1.0);
}
`

export const EYE_VERT =
  DEFS_GLSL +
  DEFORM_GLSL +
  /* glsl */ `
attribute float aSide;
varying vec3 vLocal;
varying float vSide;
varying vec3 vWPos;
varying vec3 vWNrm;
const float EYE_X = 0.428;
const float EYE_R = 0.037;
uniform float uBlink;
// eyelid coverage on the unit eye sphere (0 = open eye, 1 = lid skin) and distance to the nearest lid edge
float eyeLid(vec3 d, float side, out float edgeDist) {
  vec3 o = normalize(vec3(0.22, 0.08, side));
  vec3 up = normalize(vec3(0.0, 1.0, 0.0) - o * o.y);
  vec3 rt = cross(up, o);
  float lx = dot(d, rt);
  float ly = dot(d, up);
  float b = uBlink;
  float arch = 4.0 * b * (1.0 - b) * (1.0 - lx * lx);    // lid margins are arched mid-blink, flat when shut
  float edgeU = mix(1.2, -0.05, b) + 0.14 * arch;
  float edgeL = mix(-1.2, -0.02, b) - 0.06 * arch;
  float covU = smoothstep(edgeU - 0.025, edgeU + 0.025, ly);
  float covL = 1.0 - smoothstep(edgeL - 0.025, edgeL + 0.025, ly);
  edgeDist = min(abs(ly - edgeU), abs(ly - edgeL));
  return max(covU, covL);
}

void main() {
  vec3 pr = bodyProfile(EYE_X);
  float yo = 0.3 * pr.y;
  float zo = pr.z * sqrt(1.0 - 0.3 * 0.3) * 0.86;
  vec3 center = vec3(EYE_X, pr.x + yo, aSide * zo);
  float lidEdge;
  float lid = eyeLid(normalize(position), aSide, lidEdge);
  vec3 lp = position * EYE_R * (1.0 + 0.07 * lid);   // the lid sits slightly over the eyeball
  lp.z *= 0.75;
  mat3 fr;
  vec3 p = deformFish(center + lp, fr);
  vec3 n = normal;
  n.z /= 0.75;
  vec4 wp = modelMatrix * vec4(p, 1.0);
  vWPos = wp.xyz;
  vWNrm = normalize(mat3(modelMatrix) * (fr * normalize(n)));
  vLocal = position;
  vSide = aSide;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`

export const EYE_FRAG =
  DEFS_GLSL +
  LIGHT_GLSL +
  /* glsl */ `
uniform vec3 uPearl;
uniform vec3 uPeachColor;
uniform vec3 uEyeRing;
varying vec3 vLocal;
varying float vSide;
varying vec3 vWPos;
varying vec3 vWNrm;
uniform float uBlink;
// eyelid coverage on the unit eye sphere (0 = open eye, 1 = lid skin) and distance to the nearest lid edge
float eyeLid(vec3 d, float side, out float edgeDist) {
  vec3 o = normalize(vec3(0.22, 0.08, side));
  vec3 up = normalize(vec3(0.0, 1.0, 0.0) - o * o.y);
  vec3 rt = cross(up, o);
  float lx = dot(d, rt);
  float ly = dot(d, up);
  float b = uBlink;
  float arch = 4.0 * b * (1.0 - b) * (1.0 - lx * lx);    // lid margins are arched mid-blink, flat when shut
  float edgeU = mix(1.2, -0.05, b) + 0.14 * arch;
  float edgeL = mix(-1.2, -0.02, b) - 0.06 * arch;
  float covU = smoothstep(edgeU - 0.025, edgeU + 0.025, ly);
  float covL = 1.0 - smoothstep(edgeL - 0.025, edgeL + 0.025, ly);
  edgeDist = min(abs(ly - edgeU), abs(ly - edgeL));
  return max(covU, covL);
}

void main() {
  vec3 d = normalize(vLocal);
  vec3 o = normalize(vec3(0.22, 0.08, vSide));
  float c = dot(d, o);
  float pupil = smoothstep(0.74, 0.77, c);
  float iris = smoothstep(0.46, 0.52, c);
  vec3 skin = mix(uPearl, uPeachColor, 0.45);
  vec3 ring = mix(uEyeRing * 0.6, uEyeRing, smoothstep(0.52, 0.68, c));
  ring = mix(ring, vec3(0.07, 0.055, 0.05), smoothstep(0.69, 0.74, c));
  vec3 base = mix(skin, ring, iris);
  base = mix(base, vec3(0.006), pupil);
  // eyelids
  float lidEdge;
  float lid = eyeLid(d, vSide, lidEdge);
  float crease = (1.0 - smoothstep(0.0, 0.06, lidEdge)) * smoothstep(0.02, 0.1, uBlink);
  base = mix(base, skin * 0.97, lid);
  base *= 1.0 - 0.45 * crease;

  vec3 N = normalize(vWNrm);
  vec3 V = normalize(cameraPosition - vWPos);
  float NdV = clamp(dot(N, V), 0.0, 1.0);
  float fres = pow(1.0 - NdV, 5.0);
  vec3 R = reflect(-V, N);
  vec3 L = uKeyDir;
  float wrap = clamp((dot(N, L) + 0.45) / 1.45, 0.0, 1.0);
  vec3 amb = mix(uGroundColor, uSkyColor, N.y * 0.5 + 0.5);
  vec3 diffuse = base * (amb * 0.8 * uEnvInt + wrap * 0.5 * uKeyInt);
  vec3 H = normalize(L + V);
  float gloss = iris * (1.0 - lid);
  vec3 spec = envLight(R) * (0.04 + 0.96 * fres) * mix(0.35, 1.0, gloss) * uSpec;
  spec += vec3(pow(max(dot(N, H), 0.0), 400.0) * 3.0 * gloss * uKeyInt);
  gl_FragColor = vec4(diffuse + spec, 1.0);
}
`

const FIN_UNIFORMS_GLSL = /* glsl */ `
uniform vec4 uAnchor;
uniform vec3 uAxisX;
uniform vec3 uAxisY;
uniform vec4 uBase;
uniform float uFollow;
uniform vec2 uAng;
uniform vec3 uLen;
uniform float uCurl;
uniform float uTaper;
uniform float uFolds;
uniform float uFoldAmp;
uniform float uBillow;
uniform float uFlex;
uniform float uTailFlex;
uniform float uTailFreq;
uniform vec4 uWave;
uniform float uDrag;
uniform float uSeed;
uniform float uPeach;
uniform vec2 uRootMix;   // body tint at the fin root: x = back blue, y = peach
uniform float uRootLen;  // share of the ray length that reads as fleshy fin base
uniform float uFlow;
uniform float uFlowBig;    // same clock for the big fins, integrated at their own rate
uniform float uSpeedN;
uniform float uFinLength;
uniform float uFinSpread;
uniform float uFoldScale;
uniform float uRuffle;
`

export const FIN_VERT =
  DEFS_GLSL +
  DEFORM_GLSL +
  FIN_UNIFORMS_GLSL +
  /* glsl */ `
varying vec2 vUv;
varying float vPleat;
varying vec3 vWPos;
varying vec3 vWNrm;
varying vec3 vWTanU;
varying vec3 vWTanV;

float hash11(float n) { return fract(sin(n * 127.1) * 43758.5453); }
float vnoise1(float x) {
  float i = floor(x);
  float f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(hash11(i), hash11(i + 1.0), f);
}

// fin surface in fish rest space
vec3 finRest(vec2 st, out float pleat) {
  float u = st.x;
  float v = st.y;
  float uu = 0.5 + (u - 0.5) * (1.0 - uTaper * pow(v, 1.2));
  vec2 base = mix(uBase.xy, uBase.zw, uu);
  if (abs(uFollow) > 0.5) {
    vec3 pr = bodyProfile(base.x);
    base.y = pr.x + uFollow * pr.y * 0.86;
  }
  float ph = uFlow * uWave.w + uSeed * TAU;
  float flex = uFlex * uTailFlex;                          // 0 for the side fins
  float amp = uWave.x * (1.0 + uFlex * (1.25 * uTailFlex - 1.0)); // big fins: x1.25 at Tail Flex 1
  // big fins: faster waves with more bends along each ray (side fins keep 1.0)
  float tf = mix(1.0, uTailFreq, uFlex);
  float kMul = 1.0 + uFlex * (1.8 * tf - 1.0);
  float phF = mix(uFlow, uFlowBig, uFlex) * uWave.w + uSeed * TAU;
  float mid = 0.5 * (uAng.x + uAng.y);
  float a = mid + (mix(uAng.x, uAng.y, uu) - mid) * uFinSpread;
  a = mix(a, PI, clamp(uSpeedN * uDrag * (0.35 + 0.65 * v), 0.0, 0.85));
  a += amp * 0.55 * v * sin(ph * 0.8 - v * uWave.y * 0.6 + uu * 2.1 + 1.3);
  // slow whole-fin sweep, stiff at the root
  a += flex * 0.24 * v * v * sin(ph * 0.6 - v * 1.6 + uu * 1.3 + uSeed * 4.0);
  // the fan slowly opens and closes
  a += flex * 0.35 * v * (uu - 0.5) * sin(ph * 0.45 + uSeed * 2.0);
  a += uCurl * v * v / 3.0;
  a += 0.3 * v * v * sin(uu * 4.0 + uSeed * 7.0 + 0.4 * sin(ph * 0.3));
  float len = (mix(uLen.x, uLen.y, uu) + uLen.z * sin(PI * uu)) * uFinLength;
  len *= 1.0 + 0.12 * (vnoise1(uu * 13.0 + uSeed * 37.0) - 0.5);
  float s = v * len;
  vec2 p = base + vec2(cos(a), sin(a)) * s;
  // graceful ripples travelling root -> tip across the fin plane: the rays become soft S-curves
  vec2 perp = vec2(-sin(a), cos(a));
  p += perp * flex * len * pow(v, 1.6) * (
         0.075 * sin(phF * 1.3 - v * 7.0 * tf + uu * 1.6 + uSeed * 3.0)
       + 0.03 * sin(phF * 2.1 - v * 12.0 * tf - uu * 2.4 + uSeed * 9.0));

  float meander = 1.3 * sin(v * 2.2 + uu * 3.0 + uSeed * 5.0 + ph * 0.2);
  pleat = sin(uu * uFolds * TAU + meander);
  float crest = sign(pleat) * pow(abs(pleat), 0.8);
  float sec = sin(uu * uFolds * 2.3 * TAU + 1.7 + meander * 1.3);
  float rootFlat = smoothstep(0.0, uRootLen * 1.8, v);
  float w = uFoldAmp * uFoldScale * len * pow(v, 0.8) * rootFlat * (crest + 0.3 * sec);
  float billowPhase = uu * PI * 1.6 + (0.7 + 1.1 * flex) * sin(ph * 0.5 + uSeed * 3.0) + uSeed * 2.0;
  float billowAmp = uBillow * (1.0 + 0.55 * flex * sin(ph * 0.41 + uSeed * 5.0));
  w += billowAmp * len * pow(v, 1.4) * sin(billowPhase);
  w += amp * len * v * v * sin(phF - v * uWave.y * kMul + uu * uWave.z);
  w += 0.45 * amp * len * v * v * v * sin(phF * 1.63 - v * uWave.y * 1.8 * kMul - uu * uWave.z * 1.7 + 1.9 + uSeed * 4.0);
  w += uRuffle * 0.07 * len * smoothstep(0.6, 1.0, v) * sin(uu * uFolds * 4.0 + ph * 1.4 + v * 8.0);

  vec3 origin = vec3(0.0);
  if (uAnchor.w > 0.5) {
    vec3 pr = bodyProfile(uAnchor.x);
    origin = vec3(uAnchor.x, pr.x + uAnchor.y * pr.y, uAnchor.z * pr.z);
  }
  vec3 nrm = cross(uAxisX, uAxisY);
  return origin + uAxisX * p.x + uAxisY * p.y + nrm * w;
}

void main() {
  float pl;
  float tmp;
  mat3 fr;
  vec3 p0 = deformFish(finRest(uv, pl), fr);
  vec3 pu = deformFish(finRest(uv + vec2(0.0015, 0.0), tmp), fr);
  vec3 pv = deformFish(finRest(uv + vec2(0.0, 0.0015), tmp), fr);
  vec3 tu = pu - p0;
  vec3 tv = pv - p0;
  vec3 n = cross(tu, tv);
  float nl = length(n);
  n = nl > 1e-12 ? n / nl : vec3(0.0, 0.0, 1.0);
  vec4 wp = modelMatrix * vec4(p0, 1.0);
  mat3 m3 = mat3(modelMatrix);
  vWPos = wp.xyz;
  vWNrm = normalize(m3 * n);
  vWTanU = m3 * tu;
  vWTanV = m3 * tv;
  vUv = uv;
  vPleat = pl;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`

export const FIN_FRAG =
  DEFS_GLSL +
  LIGHT_GLSL +
  /* glsl */ `
uniform float uFolds;
uniform float uSeed;
uniform float uPeach;
uniform vec2 uRootMix;
uniform float uRootLen;
uniform vec3 uBackBlue;
uniform float uRuffle;
uniform float uFinOpacity;
uniform float uMicro;
uniform vec3 uPearl;
uniform vec3 uPeachColor;
varying vec2 vUv;
varying float vPleat;
varying vec3 vWPos;
varying vec3 vWNrm;
varying vec3 vWTanU;
varying vec3 vWTanV;

void main() {
  float u = vUv.x;
  float v = vUv.y;

  // ragged, frilly outline
  float rag = vnoise2(vec2(u * 9.0, uSeed * 17.0)) * 0.65 + vnoise2(vec2(u * 23.0, uSeed * 5.0 + 3.0)) * 0.35;
  float rayCoord = u * uFolds * 2.5;
  float rays = 0.5 + 0.5 * cos(rayCoord * TAU);
  float edgeV = 1.0 - 0.10 * rag * uRuffle;
  float alphaEdge = 1.0 - smoothstep(edgeV - 0.035, edgeV, v);
  float alphaSide = smoothstep(0.0, 0.02, u) * smoothstep(1.0, 0.98, u);
  float shape = alphaEdge * alphaSide;
  // fleshy fin base: body coloured and opaque at the root, fading smoothly into the membrane
  float rootMask = 1.0 - smoothstep(0.0, uRootLen, v);
  rootMask = rootMask * rootMask * (3.0 - 2.0 * rootMask);
  if (shape < 0.003) discard;

  vec3 V = normalize(cameraPosition - vWPos);
  vec3 N = normalize(vWNrm);
  if (dot(N, V) < 0.0) N = -N;
  vec3 Tv = normalize(vWTanV);
  vec3 Tu = vWTanU - Tv * dot(vWTanU, Tv);
  Tu /= max(length(Tu), 1e-8);
  // fine ridges along the rays (anti-aliased by screen-space frequency)
  float rayAA = 1.0 - smoothstep(0.25, 0.6, fwidth(rayCoord));
  N = normalize(N + Tu * (uMicro * 0.14 * rayAA * (1.0 - rootMask) * cos(rayCoord * TAU)));

  // pearl -> peach colouring, stronger in fold valleys and the outer half
  float valley = 0.5 - 0.5 * vPleat;
  float patchN = vnoise2(vec2(u * 5.0 + uSeed * 9.0, v * 2.2 + uSeed));
  float warmPatch = smoothstep(0.3, 0.75, patchN + 0.2 * v);
  float pm = smoothstep(0.2, 0.8, v) * (0.25 + 0.75 * warmPatch);
  pm *= uPeach * (0.3 + 0.8 * valley) * 1.05;
  pm *= 1.0 - 0.55 * smoothstep(0.86, 1.0, v / edgeV);
  vec3 base = mix(uPearl, uPeachColor, clamp(pm, 0.0, 1.0));
  vec3 rootCol = mix(mix(uPearl, uBackBlue, uRootMix.x), uPeachColor, uRootMix.y);
  base = mix(base, rootCol, rootMask);

  float NdV = clamp(dot(N, V), 0.0, 1.0);
  float fres = pow(1.0 - NdV, 5.0);
  vec3 R = reflect(-V, N);
  vec3 env = envLight(R);
  vec3 irid = mix(vec3(1.0), thinFilm(NdV, mix(u * 0.6 + v * 0.35 + uSeed, 0.15, rootMask)), uIrid);
  vec3 L = uKeyDir;
  float wrap = clamp((dot(N, L) + 0.6) / 1.6, 0.0, 1.0);
  vec3 amb = mix(uGroundColor, uSkyColor, N.y * 0.5 + 0.5);
  float vw = valley * smoothstep(0.05, 0.5, v);
  // fold shadows: cool silver in most valleys, warm where the peach patches are
  vec3 shadeTint = mix(vec3(0.80, 0.85, 0.94), vec3(1.0, 0.80, 0.68), warmPatch * uPeach);
  vec3 occl = mix(vec3(1.0), shadeTint, vw * 0.6);
  vec3 diffuse = base * (amb * 0.55 * uEnvInt + wrap * 0.6 * uKeyInt) * occl;
  // light scattered through the thin membrane
  diffuse += base * 0.12 * uKeyInt;
  float F = mix(0.1 + 0.9 * fres, 0.28 + 0.72 * fres, rootMask);
  vec3 spec = env * F * uSpec * irid * mix(vec3(1.0), base, 0.5 * rootMask);
  vec3 H = normalize(L + V);
  spec += pow(max(dot(N, H), 0.0), 90.0) * 1.6 * uKeyInt * uSpec * irid;

  float rayLine = pow(rays, 8.0);
  float alpha = uFinOpacity * mix(1.0, 0.7, smoothstep(0.3, 1.0, v)) * (0.9 + 0.1 * rayLine);
  alpha = mix(alpha, 1.0, fres * 0.6);
  alpha = mix(alpha, 1.0, rootMask);
  float rim = smoothstep(edgeV - 0.12, edgeV - 0.03, v) * (1.0 - smoothstep(edgeV - 0.03, edgeV, v));
  spec += rim * 0.25 * env;
  alpha *= shape;
  spec *= shape;
  gl_FragColor = vec4(diffuse * alpha + spec, alpha);
}
`

export const BG_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`

export const BG_FRAG = /* glsl */ `
uniform vec3 uBgCenter;
uniform vec3 uBgEdge;
uniform float uVignette;
uniform float uAspect;
varying vec2 vUv;
void main() {
  vec2 p = vUv - vec2(0.45, 0.58);
  p.x *= uAspect;
  float d = length(p);
  vec3 col = mix(uBgCenter, uBgEdge, smoothstep(0.0, 1.1, d));
  col *= 1.0 - uVignette * 0.35 * smoothstep(0.5, 1.4, d);
  float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
  col += (n - 0.5) / 255.0;
  gl_FragColor = vec4(col, 1.0);
}
`
