/**
 * GLSL for the Aura Smoke scene, by Sabo Sugi (see ./definition.ts for credit).
 * Run as written by the pen, on a GlslStage.
 */

const HEADER = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
in vec2 vUv;
`

const EDGE_LIB = /* glsl */ `
uniform vec2 uCanvas;   // canvas size in short-side units
uniform vec2 uDomain;   // simulated area: canvas + hidden padding

// Smooth distance to the nearest canvas edge (xy = inward normal, z = depth)
vec3 edgeField(vec2 p) {
  const float K = 0.075;
  vec2 lo = p + uCanvas * 0.5;
  vec2 hi = uCanvas * 0.5 - p;
  float m = min(min(lo.x, lo.y), min(hi.x, hi.y));
  vec4 w = exp(-(vec4(lo, hi) - m) / K);
  float s = w.x + w.y + w.z + w.w;
  vec2 n = vec2(w.x - w.z, w.y - w.w) / s;
  return vec3(n, m - K * log(s));
}
`

const NOISE_LIB = /* glsl */ `
uvec3 pcg3d(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
vec3 gradient3(ivec3 c) {
  return vec3(pcg3d(uvec3(c + 4096)) >> 8u) * (2.0 / 16777215.0) - 1.0;
}
// Gradient noise, about -1..1
float noise3(vec3 x) {
  vec3 fl = floor(x);
  ivec3 i = ivec3(fl);
  vec3 f = x - fl;
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = mix(mix(mix(dot(gradient3(i), f),
                        dot(gradient3(i + ivec3(1,0,0)), f - vec3(1,0,0)), u.x),
                    mix(dot(gradient3(i + ivec3(0,1,0)), f - vec3(0,1,0)),
                        dot(gradient3(i + ivec3(1,1,0)), f - vec3(1,1,0)), u.x), u.y),
                mix(mix(dot(gradient3(i + ivec3(0,0,1)), f - vec3(0,0,1)),
                        dot(gradient3(i + ivec3(1,0,1)), f - vec3(1,0,1)), u.x),
                    mix(dot(gradient3(i + ivec3(0,1,1)), f - vec3(0,1,1)),
                        dot(gradient3(i + ivec3(1,1,1)), f - vec3(1,1,1)), u.x), u.y), u.z);
  return a * 1.25;
}
`

const COLOR_LIB = /* glsl */ `
uniform sampler2D uPalette;
uniform float uColorPhase;
uniform float uColorSpread;

// Palette position travels around the canvas perimeter
float paletteCoord(vec2 p) {
  vec2 q = p / uCanvas;
  return atan(q.y, q.x) * 0.15915494 * max(1.0, floor(uColorSpread + 0.5)) + uColorPhase;
}
vec3 paletteColor(float t) { return texture(uPalette, vec2(t, 0.5)).rgb; }
`

export const VERTEX = /* glsl */ `
in vec3 position;
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`

export const VELOCITY_FRAGMENT =
  HEADER +
  EDGE_LIB +
  NOISE_LIB +
  /* glsl */ `
uniform float uTime;
uniform float uSwirlScale;
uniform float uTurbulence;
uniform float uInward;
uniform float uOrbit;
uniform float uLength;
uniform float uSmoothness;
uniform sampler2D uWake;
uniform vec2 uPointer;
uniform float uPointerRadius;
uniform float uPointerPush;
out vec4 outColor;

// Analytic xy slope of noise3: one evaluation instead of finite differences
vec2 noiseSlope(vec3 x) {
  vec3 fl = floor(x);
  ivec3 i = ivec3(fl);
  vec3 f = x - fl;
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 du = 30.0 * f.xy * f.xy * (f.xy * (f.xy - 2.0) + 1.0);
  vec3 ga = gradient3(i);
  vec3 gb = gradient3(i + ivec3(1,0,0));
  vec3 gc = gradient3(i + ivec3(0,1,0));
  vec3 gd = gradient3(i + ivec3(1,1,0));
  vec3 ge = gradient3(i + ivec3(0,0,1));
  vec3 gf = gradient3(i + ivec3(1,0,1));
  vec3 gg = gradient3(i + ivec3(0,1,1));
  vec3 gh = gradient3(i + ivec3(1,1,1));
  float va = dot(ga, f);
  float vb = dot(gb, f - vec3(1,0,0));
  float vc = dot(gc, f - vec3(0,1,0));
  float vd = dot(gd, f - vec3(1,1,0));
  float ve = dot(ge, f - vec3(0,0,1));
  float vf = dot(gf, f - vec3(1,0,1));
  float vg = dot(gg, f - vec3(0,1,1));
  float vh = dot(gh, f - vec3(1,1,1));
  vec2 slope = mix(mix(mix(ga.xy, gb.xy, u.x), mix(gc.xy, gd.xy, u.x), u.y),
                   mix(mix(ge.xy, gf.xy, u.x), mix(gg.xy, gh.xy, u.x), u.y), u.z);
  slope.x += du.x * mix(mix(vb - va, vd - vc, u.y), mix(vf - ve, vh - vg, u.y), u.z);
  slope.y += du.y * mix(mix(vc - va, vd - vb, u.x), mix(vg - ve, vh - vf, u.x), u.z);
  return slope * 1.25;
}

vec2 flow(vec2 p, vec3 edge, float seed) {
  vec2 slope = vec2(0.0);
  float f = uSwirlScale;
  float amp = 1.0;
  // Smooth shapes have less energy in small eddies
  float falloff = 0.95 - 0.6 * uSmoothness;
  float rate = 0.3;   // eddies must dissolve before they wind into rings
  const mat2 TURN = mat2(0.8, 0.6, -0.6, 0.8);
  mat2 r = mat2(1.0);
  for (int i = 0; i < 5; ++i) {
    float n = float(i);
    slope += amp * noiseSlope(vec3(r * p * f + n * 17.31 + seed, uTime * rate + n * 5.7 + seed)) * r;
    r = TURN * r;
    f *= 1.93;
    amp *= falloff;
    rate *= 1.5;
  }
  vec2 curl = vec2(slope.y, -slope.x);
  float depth = max(edge.z, 0.0);

  // Plumes: some parts of the perimeter push further in than others
  float plume = noise3(vec3(p * 1.35 + 31.0 + seed, uTime * 0.09)) * 0.9 + 0.55;
  float push = exp(-depth / (uLength * 0.42)) * clamp(plume, 0.05, 1.5);

  vec2 v = curl * uTurbulence * 0.17;
  v += edge.xy * push * uInward * 0.2;
  v += vec2(-edge.y, edge.x) * exp(-depth / (uLength * 0.55)) * uOrbit * 0.12;
  return v;
}

void main() {
  vec2 p = (vUv - 0.5) * uDomain;
  vec3 edge = edgeField(p);
  // xy moves the front smoke, zw moves the deeper sheet
  vec4 v = vec4(flow(p, edge, 0.0), flow(p, edge, 73.0) * 0.8);

  // Air moved by the cursor, plus a gentle parting around it
  vec2 wake = texture(uWake, vUv).xy;
  vec2 r = (p - uPointer) / uPointerRadius;
  vec2 parting = r * exp(-dot(r, r)) * uPointerPush;
  outColor = v + vec4(wake + parting, 0.55 * (wake + parting));
}`

export const WAKE_FRAGMENT =
  HEADER +
  /* glsl */ `
uniform sampler2D uWake;
uniform sampler2D uVelocity;
uniform vec2 uDomain;
uniform float uDt;
uniform vec2 uPointer;
uniform vec2 uPointerPrevious;
uniform vec2 uPointerVelocity;
uniform float uPointerRadius;
uniform float uPointerGrip;
out vec4 outColor;
void main() {
  vec2 p = (vUv - 0.5) * uDomain;
  vec2 carrier = texture(uVelocity, vUv).xy;
  vec2 wake = texture(uWake, vUv - uDt * carrier / uDomain).xy * exp(-uDt * 1.1);

  // Distance to the path of this step, so fast strokes leave no gaps
  vec2 path = uPointer - uPointerPrevious;
  float t = clamp(dot(p - uPointerPrevious, path) / max(dot(path, path), 1e-8), 0.0, 1.0);
  vec2 r = (p - uPointerPrevious - path * t) / (uPointerRadius * 0.6);
  wake = mix(wake, uPointerVelocity, exp(-dot(r, r)) * uPointerGrip);
  outColor = vec4(wake, 0.0, 1.0);
}`

export const WAKE_DIVERGENCE_FRAGMENT =
  HEADER +
  /* glsl */ `
uniform sampler2D uWake;
uniform sampler2D uPressure;
out vec4 outColor;
void main() {
  vec2 e = 1.0 / vec2(textureSize(uWake, 0));
  float divergence = 0.5 * (texture(uWake, vUv + vec2(e.x, 0.0)).x - texture(uWake, vUv - vec2(e.x, 0.0)).x
                          + texture(uWake, vUv + vec2(0.0, e.y)).y - texture(uWake, vUv - vec2(0.0, e.y)).y);
  outColor = vec4(texture(uPressure, vUv).x * 0.8, divergence, 0.0, 1.0);
}`

export const WAKE_PRESSURE_FRAGMENT =
  HEADER +
  /* glsl */ `
uniform sampler2D uPressure;
out vec4 outColor;
void main() {
  vec2 e = 1.0 / vec2(textureSize(uPressure, 0));
  float sum = texture(uPressure, vUv + vec2(e.x, 0.0)).x + texture(uPressure, vUv - vec2(e.x, 0.0)).x
            + texture(uPressure, vUv + vec2(0.0, e.y)).x + texture(uPressure, vUv - vec2(0.0, e.y)).x;
  float divergence = texture(uPressure, vUv).y;
  outColor = vec4((sum - divergence) * 0.25, divergence, 0.0, 1.0);
}`

export const WAKE_PROJECT_FRAGMENT =
  HEADER +
  /* glsl */ `
uniform sampler2D uWake;
uniform sampler2D uPressure;
out vec4 outColor;
void main() {
  vec2 e = 1.0 / vec2(textureSize(uPressure, 0));
  vec2 gradient = 0.5 * vec2(texture(uPressure, vUv + vec2(e.x, 0.0)).x - texture(uPressure, vUv - vec2(e.x, 0.0)).x,
                             texture(uPressure, vUv + vec2(0.0, e.y)).x - texture(uPressure, vUv - vec2(0.0, e.y)).x);
  outColor = vec4(texture(uWake, vUv).xy - gradient, 0.0, 1.0);
}`

export const ADVECT_FRAGMENT =
  HEADER +
  EDGE_LIB +
  NOISE_LIB +
  COLOR_LIB +
  /* glsl */ `
uniform sampler2D uSmoke;
uniform sampler2D uVelocity;
uniform float uTime;
uniform float uDt;
uniform float uLength;
uniform float uSmoothness;
uniform vec2 uPointer;
uniform float uPointerRadius;
uniform float uPointerPush;
uniform float uSwirlScale;
uniform float uSoftness;
uniform float uLayer;        // 0 = front smoke, 1 = deeper sheet
out vec4 outColor;

// Catmull-Rom sampling keeps thin wisps from blurring away
vec4 sampleSharp(vec2 uv) {
  vec2 size = vec2(textureSize(uSmoke, 0));
  vec2 pos = uv * size;
  vec2 c = floor(pos - 0.5) + 0.5;
  vec2 f = pos - c;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  vec2 w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2;
  vec2 t0 = (c - 1.0) / size;
  vec2 t3 = (c + 2.0) / size;
  vec2 t12 = (c + w2 / w12) / size;
  vec4 r = texture(uSmoke, vec2(t12.x, t12.y)) * (w12.x * w12.y);
  r += texture(uSmoke, vec2(t12.x, t0.y)) * (w12.x * w0.y);
  r += texture(uSmoke, vec2(t0.x, t12.y)) * (w0.x * w12.y);
  r += texture(uSmoke, vec2(t3.x, t12.y)) * (w3.x * w12.y);
  r += texture(uSmoke, vec2(t12.x, t3.y)) * (w12.x * w3.y);
  float w = w12.x * w12.y + w12.x * w0.y + w0.x * w12.y + w3.x * w12.y + w12.x * w3.y;
  return max(r / w, 0.0);
}

void main() {
  vec2 p = (vUv - 0.5) * uDomain;
  vec4 v0 = texture(uVelocity, vUv);
  vec4 v1 = texture(uVelocity, vUv - 0.5 * uDt * mix(v0.xy, v0.zw, uLayer) / uDomain);
  vec2 from = vUv - uDt * mix(v1.xy, v1.zw, uLayer) / uDomain;
  const float H = 0.0024;
  vec2 dx = vec2(H / uDomain.x, 0.0);
  vec2 dy = vec2(0.0, H / uDomain.y);
  vec4 blurred = (texture(uSmoke, from + dx) + texture(uSmoke, from - dx)
                + texture(uSmoke, from + dy) + texture(uSmoke, from - dy)) * 0.25;
  float diffusion = uSoftness * 0.4 + 0.55 * max(uSmoothness - 0.25, 0.0);
  vec4 smoke = mix(sampleSharp(from), blurred, min(diffusion, 0.95));

  // The parting flow moves smoke instead of deleting it: thinner at the cursor, denser around it
  vec2 r = ((vUv - 0.5) * uDomain - uPointer) / uPointerRadius;
  float rr = dot(r, r);
  smoke *= exp(-uDt * uPointerPush / uPointerRadius * 2.0 * (1.0 - rr) * exp(-rr) * (1.0 - 0.45 * uLayer));

  float depth = edgeField(p).z;

  // Smoke gets thinner with depth, erosion turns the fade into torn wisps
  float x = depth / uLength;
  float k = 0.12 + 0.5 * smoothstep(0.2, 0.8, x) + 2.0 * smoothstep(0.75, 1.25, x);
  smoke *= exp(-uDt * k);
  float kept = max(smoke.a - uDt * 0.05, 0.0);
  smoke *= kept / max(smoke.a, 1e-4);

  // Fine breakup inside the smoke keeps growing new fibres and hollows
  vec2 e = p + uLayer * 47.0;
  float detail = min((1.0 - uSmoothness) / 0.75, 1.0);
  if (smoke.a > 0.002 && detail > 0.0) {
    float fibres = noise3(vec3(e * uSwirlScale * 4.5 + 61.0, uTime * 0.35))
                 + noise3(vec3(e * uSwirlScale * 11.0 - 23.0, uTime * 0.6)) * 0.9;
    smoke *= exp(uDt * fibres * 3.2 * detail * (1.0 - 0.6 * uSoftness));
  }

  // Emission: uneven puffs just outside and at the canvas edge
  float band = smoothstep(0.03, -0.05, depth);
  if (band > 0.0) {
    float puff = noise3(vec3(e * uSwirlScale * 2.1 + 7.0, uTime * 0.13)) * 0.55
               + noise3(vec3(e * uSwirlScale * 5.3 - 3.0, uTime * 0.22)) * 0.5
               + noise3(vec3(e * uSwirlScale * 13.0 + 19.0, uTime * 0.4)) * 0.5 * detail
               + noise3(vec3(e * uSwirlScale * 31.0 - 41.0, uTime * 0.7)) * 0.35 * detail;
    float amount = pow(smoothstep(-0.55, 0.85, puff), 1.4) * 1.25;
    float tint = uLayer * 0.09 + noise3(vec3(e * 1.7 - 11.0, uTime * 0.07)) * 0.1;
    vec3 color = paletteColor(paletteCoord(p) + tint);
    smoke = mix(smoke, vec4(color, 1.0) * amount, 1.0 - exp(-uDt * 9.0 * band));
  }

  outColor = smoke;
}`

export const DISPLAY_FRAGMENT =
  HEADER +
  EDGE_LIB +
  NOISE_LIB +
  COLOR_LIB +
  /* glsl */ `
uniform sampler2D uSmokeFront;
uniform sampler2D uSmokeBack;
uniform sampler2D uVelocity;
uniform float uTime;
uniform float uLead;          // time since the last simulation step
uniform float uLength;
uniform float uDensity;
uniform float uRelief;
uniform float uAura;
uniform float uAuraWidth;
uniform float uBreathing;
uniform float uSelfShadow;
uniform float uExposure;
uniform float uGrain;
uniform float uSaturation;
uniform float uTransparent;
uniform vec3 uBackground;
uniform float uFrame;
out vec4 outColor;

float hash(vec2 c, float s) {
  return float(pcg3d(uvec3(uvec2(c), uint(s))).x >> 8u) / 16777215.0;
}
vec3 toSRGB(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
vec2 toUv(vec2 p) { return p / uDomain + 0.5; }

// Light left after travelling from the edge through the smoke to q
float lightThrough(sampler2D field, vec2 q, vec2 inward, float depth, float jitter) {
  float reach = min(depth + 0.03, 0.3);
  float sum = 0.0;
  for (int i = 0; i < 8; ++i) {
    sum += texture(field, toUv(q - inward * reach * (float(i) + jitter) / 8.0)).a;
  }
  return exp(-sum * reach / 8.0 * 15.0 * uSelfShadow * uDensity);
}

// Composites one lit sheet of smoke over the color behind it
vec3 smokeLayer(sampler2D field, vec3 behind, vec2 q, vec2 inward, float blur, float lit,
                vec3 thinTone, float glow, float opacity, float erosion) {
  vec4 smoke = texture(field, toUv(q));
  float a = texture(field, toUv(q + vec2(blur, 0.0))).a;
  float b = texture(field, toUv(q - vec2(blur, 0.0))).a;
  float c = texture(field, toUv(q + vec2(0.0, blur))).a;
  float d = texture(field, toUv(q - vec2(0.0, blur))).a;
  float density = max((a + b + c + d + smoke.a * 2.0) / 6.0 - erosion, 0.0);
  vec3 tone = smoke.rgb / max(smoke.a, 1e-3);

  // Relief: slopes facing the edge catch its light
  vec2 slope = vec2(a - b, c - d);
  float facing = dot(slope, inward) / (0.09 + length(slope));

  float cover = (1.0 - exp(-pow(density, 1.4) * 2.2 * uDensity)) * opacity;
  vec3 body = mix(thinTone, tone, smoothstep(0.0, 0.6, density));
  float shade = (0.16 + 0.84 * lit) * (1.0 + uRelief * facing);
  // Thin fronts scatter more light than the dense core
  float scatter = 1.0 + 0.9 * exp(-density * 3.5);
  return behind * (1.0 - cover * 0.72) + body * (glow * shade * scatter + 0.03) * cover;
}

void main() {
  vec2 p = (vUv - 0.5) * uCanvas;
  vec3 edge = edgeField(p);
  float depth = max(edge.z, 0.0);
  vec2 inward = edge.xy;

  // Sub-step lead keeps motion smooth on any refresh rate
  vec4 lead = texture(uVelocity, toUv(p)) * uLead;
  vec2 front = p - lead.xy;
  vec2 back = p - lead.zw;

  // Aura light: surges travel along the frame while its width breathes
  float coord = paletteCoord(p);
  float ca = cos(uTime * 0.12);
  float sa = sin(uTime * 0.12);
  vec2 orbit = mat2(ca, sa, -sa, ca) * (p / uCanvas);
  float wave = noise3(vec3(orbit * 2.6 + 53.0, uTime * 0.17));
  float width = uAuraWidth * (1.0 + 0.9 * wave * uBreathing);
  float power = max(1.0 + uBreathing * (1.7 * wave + 0.2 * sin(uTime * 0.7)), 0.0) * uAura;
  float core = exp(-depth / (width * 0.14));
  float halo = exp(-depth / (width * 0.6));

  // Smoke length: dense plumes get close to the limit, thin smoke tears off earlier
  float limit = uLength * (0.86 + 0.24 * noise3(vec3(p * 3.1 - 17.0, uTime * 0.12)));
  float reached = depth / min(limit, uLength);
  float erosion = 0.55 * smoothstep(0.35, 1.0, reached);
  float centerFade = 1.0 - smoothstep(0.6, 1.0, reached);
  float veilFade = exp(-pow(depth / (uLength * 1.25), 4.0));
  float veil = exp(-depth * depth / (width * width * 2.4)) * veilFade;

  float jitter = hash(gl_FragCoord.xy, 0.0);
  float litBack = lightThrough(uSmokeBack, back, inward, depth, jitter);
  float litFront = lightThrough(uSmokeFront, front, inward, depth, jitter);

  // The smoke cuts the aura into soft shafts
  float shafts = 0.35 + 0.65 * litBack * litFront;
  vec3 color = power * (paletteColor(coord + 0.04 * wave) * (0.75 * core + 0.2 * halo * shafts)
                      + paletteColor(coord + 0.12) * 0.07 * veil * shafts);

  float glow = power * (0.45 * core + 0.95 * halo + 0.75 * veil);
  color = smokeLayer(uSmokeBack, color, back, inward, 0.009, litBack,
                     paletteColor(coord + 0.15), glow * 0.7, 0.8 * centerFade, erosion);
  color = smokeLayer(uSmokeFront, color, front, inward, 0.0022, litFront,
                     paletteColor(coord - 0.05), glow, centerFade, erosion);

  float luma = dot(color, vec3(0.2126, 0.7152, 0.0722));
  color = max(mix(vec3(luma), color, uSaturation), 0.0) * uExposure;

  // Soft shoulder that keeps hue and only lets the hottest parts go pale
  float peak = max(color.r, max(color.g, color.b));
  float mapped = 1.0 - exp(-peak * 1.2);
  mapped *= peak / (peak + 0.006);   // toe: keeps the center clean
  color *= mapped / max(peak, 1e-4);
  color = mix(color, vec3(mapped), 0.24 * pow(mapped, 6.0));

  float alpha = mapped;
  vec3 display = toSRGB(color + uBackground * (1.0 - alpha) * (1.0 - uTransparent));

  // Animated grain, also removes banding in the dark gradients
  float g = hash(gl_FragCoord.xy, 1.0 + uFrame) + hash(gl_FragCoord.xy, 2.0 + uFrame) - 1.0;
  float lumaOut = dot(display, vec3(0.299, 0.587, 0.114));
  display += g * (1.0 / 255.0 + uGrain * 0.09 * sqrt(max(lumaOut, 0.0)) * (1.0 - 0.6 * lumaOut));

  float outAlpha = mix(1.0, max(alpha, max(display.r, max(display.g, display.b))), uTransparent);
  outColor = vec4(clamp(display, 0.0, outAlpha), outAlpha);
}`

export const COPY_FRAGMENT =
  HEADER +
  /* glsl */ `
uniform sampler2D uSmoke;
out vec4 outColor;
void main() { outColor = texture(uSmoke, vUv); }`
