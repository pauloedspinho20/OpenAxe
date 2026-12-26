/**
 * GLSL for the Armillary scene, by Sabo Sugi (see ./definition.ts for credit).
 * Run as written by the pen, on a GlslStage.
 */

export const RING_RADIUS = 1.45

export const VERT = /* glsl */ `
in vec3 position;
void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }
`

export const FRAG = /* glsl */ `
precision highp float;
precision highp int;

uniform vec2  uResolution;
uniform float uSpin;
uniform float uYaw;
uniform vec2  uTilt;          // cursor tilt: x = pitch, y = yaw

uniform float uRingScale;
uniform float uRingWidth;
uniform float uRingThick;
uniform float uReach;         // ring shell half-thickness (relative to radius)
uniform float uBound;         // bounding sphere radius
uniform float uCoreRadius;

uniform float uFilmOuter;
uniform float uFilmInner;
uniform float uFilmIOR;
uniform float uHaze;
uniform float uHazeWidth;
uniform float uDispersion;

uniform vec3  uCoreColor;
uniform float uCorePower;
uniform float uHalo;
uniform float uEnvGain;

uniform vec3  uCamPos;
uniform float uFocal;
uniform float uExposure;
uniform float uGrain;

uniform sampler2D uBase;      // HDR result of the base pass
uniform float uAAThreshold;

out vec4 fragColor;

const float RING_RADIUS = ${RING_RADIUS.toFixed(4)};
const float TAU         = 6.28318530718;
const vec3  WAVELENGTHS = vec3(650.0, 550.0, 450.0);

mat2  gSpin;
mat3  gTumble;
vec3  gFw, gRt, gUp;
float gMat;      // -1 = core, 0..N-1 = ring index, 100 = axle

// ---------- Scene SDF ----------
float map(vec3 p)
{
    float r = length(p);
    float d = r - uCoreRadius;
    gMat = -1.0;

    p = gTumble * p;
    float R = RING_RADIUS, Rprev = RING_RADIUS;
    for (int i = 0; i < RING_COUNT; i++)
    {
        bool even = (i & 1) == 0;
        if (even) p.yz = gSpin * p.yz; else p.xy = gSpin * p.xy;
        float reach = R * uReach;

        if (abs(r - R) - reach < d)
        {
            vec2  e  = abs(vec2(length(p.xz) - R, p.y)) - R * vec2(uRingThick, uRingWidth) + R * 0.012;
            float dr = length(max(e, 0.0)) + min(max(e.x, e.y), 0.0) - R * 0.012;
            if (dr < d) { d = dr; gMat = float(i); }
        }

        if (i > 0 && r > R - d && r < Rprev + d)
        {
            float a  = even ? p.x : p.z;
            float da = length(vec2(max(abs(abs(a) - 0.5 * (Rprev + R)) - 0.5 * (Rprev - R), 0.0),
                                   sqrt(max(r * r - a * a, 0.0)))) - R * 0.014;
            if (da < d) { d = da; gMat = 100.0; }
        }

        if (R + reach < r - d) break;
        Rprev = R;
        R *= uRingScale;
    }
    return d;
}

vec3 calcNormal(vec3 p)
{
    const vec2 k = vec2(1.0, -1.0) * 0.0007;
    return normalize(k.xyy * map(p + k.xyy) + k.yyx * map(p + k.yyx) +
                     k.yxy * map(p + k.yxy) + k.xxx * map(p + k.xxx));
}

float march(vec3 ro, vec3 rd, int steps)
{
    float b = dot(ro, rd);
    float h = b * b - dot(ro, ro) + uBound * uBound;
    if (h < 0.0) return -1.0;
    h = sqrt(h);
    float t = max(-b - h, 0.0), tEnd = -b + h;
    for (int i = 0; i < steps; i++)
    {
        if (t > tEnd) break;
        float d = map(ro + rd * t);
        if (d < 0.0003 * (1.0 + t)) return t;
        t += d;
    }
    return -1.0;
}

float occlusion(vec3 p, vec3 n)
{
    float occ = 0.0, w = 1.0;
    for (int i = 1; i <= 3; i++)
    {
        float h = 0.06 * float(i);
        occ += (h - map(p + n * h)) * w;
        w *= 0.6;
    }
    return clamp(1.0 - 2.5 * occ, 0.0, 1.0);
}

// ---------- Studio environment (visible only in reflections) ----------
float softRect(vec2 q, vec2 center, vec2 size, float soft)
{
    vec2 m = smoothstep(-soft, soft, size - abs(q - center)) * min(size / soft, 1.0);
    return m.x * m.y;
}

vec3 environment(vec3 d, float blur)
{
    float sky = 0.5 + 0.5 * d.y;
    vec3 col = vec3(0.030, 0.034, 0.046) + vec3(0.050, 0.056, 0.072) * sky * sky;
    vec3 lit = vec3(0.0);
    if (d.y > 0.0) lit += vec3(1.00, 0.97, 0.92) * 2.6 * softRect(d.xz / d.y,  vec2( 0.1, -0.2), vec2(0.85, 0.55), 0.10 + blur);
    if (d.x < 0.0) lit += vec3(0.75, 0.86, 1.00) * 5.0 * softRect(d.zy / -d.x, vec2(-0.3,  0.2), vec2(0.10, 1.30), 0.05 + blur);
    if (d.x > 0.0) lit += vec3(1.00, 0.95, 0.90) * 4.0 * softRect(d.zy / d.x,  vec2(-0.7,  0.0), vec2(0.07, 1.10), 0.05 + blur);
    if (d.z > 0.0) lit += vec3(0.80, 0.86, 1.00) * 0.5 * softRect(d.xy / d.z,  vec2( 0.0,  0.3), vec2(1.20, 0.70), 0.40 + blur);
    if (d.y < 0.0) lit += vec3(1.00, 0.80, 0.62) * 0.3 * softRect(d.xz / -d.y, vec2( 0.0,  0.4), vec2(1.20, 0.80), 0.50 + blur);
    if (d.z < 0.0) lit += vec3(0.85, 0.92, 1.00) * 3.0 * softRect(d.xy / -d.z, vec2( 0.0,  0.9), vec2(1.60, 0.06), 0.04 + blur);
    return col + lit * uEnvGain;
}

vec3 mirrorEnv(vec3 rr, vec3 n, float cosI)
{
    if (uDispersion <= 0.0) return environment(rr, 0.0);
    float s = uDispersion * (1.5 - cosI);
    return vec3(environment(normalize(rr - n * s), 0.0).r,
                environment(rr, 0.0).g,
                environment(normalize(rr + n * s), 0.0).b);
}

// ---------- Materials ----------
vec3 metalTint(float id, float cosI)
{
    vec3 refl = vec3(0.62, 0.64, 0.68);
    if (id < 99.0)
    {
        float opd  = mix(uFilmOuter, uFilmInner, id / max(float(RING_COUNT - 1), 1.0));
        float cosT = sqrt(max(1.0 - (1.0 - cosI * cosI) / (uFilmIOR * uFilmIOR), 0.0));
        refl = 0.16 + 0.80 * (0.5 + 0.5 * cos(TAU * opd * cosT / WAVELENGTHS));
    }
    float f = 1.0 - cosI;
    return mix(refl, vec3(1.0), f * f * f * f * f);
}

vec3 coreGlow(vec3 p, vec3 rd)
{
    float mu = clamp(dot(normalize(p), -rd), 0.0, 1.0);
    return uCoreColor * uCorePower * (0.25 + 0.75 * mu * mu);
}

vec3 coreSheen(vec3 p, vec3 n)
{
    float r2 = dot(p, p);
    return uCoreColor * uCorePower * 0.035 * max(dot(n, -p) * inversesqrt(r2), 0.0) / (0.15 + r2);
}

// ---------- Renderer ----------
vec3 render(vec3 ro, vec3 rd, vec2 uv)
{
    vec3 col = vec3(0.010, 0.011, 0.016) * (0.25 + 0.75 * exp(-0.7 * dot(uv, uv)));

    float t = march(ro, rd, MARCH_STEPS);
    if (t > 0.0)
    {
        float id = gMat;
        vec3  p  = ro + rd * t;
        col = coreGlow(p, rd);
        if (id >= 0.0)
        {
            vec3  n    = calcNormal(p);
            float cosI = clamp(dot(n, -rd), 0.0, 1.0);
            vec3  rr   = reflect(rd, n);

            // Mirror lobe: one traced bounce; the studio is only evaluated when the bounce escapes
            vec3  ro2 = p + n * 0.004;
            vec3  mirror;
            float t2  = march(ro2, rr, REFLECT_STEPS);
            if (t2 > 0.0)
            {
                float id2 = gMat;
                vec3  p2  = ro2 + rr * t2;
                mirror = coreGlow(p2, rr);
                if (id2 >= 0.0)
                {
                    vec3 n2 = calcNormal(p2);
                    mirror = metalTint(id2, clamp(dot(n2, -rr), 0.0, 1.0)) *
                             (environment(reflect(rr, n2), 0.5 * uHazeWidth) + coreSheen(p2, n2));
                }
            }
            else
            {
                mirror = mirrorEnv(rr, n, cosI);
            }

            vec3 haze = uHaze > 0.0 ? environment(rr, uHazeWidth) * occlusion(p, n) : vec3(0.0);
            col = metalTint(id, cosI) * (mix(mirror, haze, uHaze) + coreSheen(p, n));
        }
    }

    float tc = -dot(ro, rd);
    if (t < 0.0 || tc < t)
    {
        float dc = length(ro + rd * tc);
        col += uCoreColor * uHalo / (1.0 + 30.0 * dc * dc);
    }
    return col;
}

void setupFrame()
{
    float cs = cos(uSpin), sn = sin(uSpin);
    gSpin = mat2(cs, sn, -sn, cs);

    float pitch = 0.5 + uTilt.x;                  // original fixed 0.5 rad tilt + cursor
    float yaw   = uYaw + uTilt.y;
    float cx = cos(pitch), sx = sin(pitch);
    float cy = cos(yaw),   sy = sin(yaw);
    gTumble = mat3(1.0, 0.0, 0.0,  0.0, cx, sx,  0.0, -sx, cx) *
              mat3(cy, 0.0, -sy,  0.0, 1.0, 0.0,  sy, 0.0, cy);

    gFw = normalize(-uCamPos);
    gRt = normalize(cross(gFw, vec3(0.0, 1.0, 0.0)));
    gUp = cross(gRt, gFw);
}

vec3 samplePixel(vec2 coord)
{
    vec2 uv = (2.0 * coord - uResolution) / min(uResolution.x, uResolution.y);
    return render(uCamPos, normalize(uv.x * gRt + uv.y * gUp + uFocal * gFw), uv);
}

#if defined(BASE_PASS)

// Pass 1: one sample per pixel into the HDR target
void main()
{
    setupFrame();
    fragColor = vec4(samplePixel(gl_FragCoord.xy), 1.0);
}

#else

vec3 toneMap(vec3 c) { return 1.0 - exp(-c * uExposure); }

// Pass 2: extra rays only where the base image has high local contrast
void main()
{
    vec2  fragCoord = gl_FragCoord.xy;
    ivec2 ip  = ivec2(fragCoord);
    vec3  col = texelFetch(uBase, ip, 0).rgb;

#if AA > 1
    // Contrast against the 4 neighbours, measured in display space
    ivec2 hi = ivec2(uResolution) - 1;
    vec3 c0 = sqrt(toneMap(col));
    vec3 d  = abs(sqrt(toneMap(texelFetch(uBase, min(ip + ivec2(1, 0), hi), 0).rgb)) - c0);
    d = max(d, abs(sqrt(toneMap(texelFetch(uBase, max(ip - ivec2(1, 0), ivec2(0)), 0).rgb)) - c0));
    d = max(d, abs(sqrt(toneMap(texelFetch(uBase, min(ip + ivec2(0, 1), hi), 0).rgb)) - c0));
    d = max(d, abs(sqrt(toneMap(texelFetch(uBase, max(ip - ivec2(0, 1), ivec2(0)), 0).rgb)) - c0));

    if (max(d.r, max(d.g, d.b)) > uAAThreshold)
    {
        setupFrame();
        vec3 acc = col;                           // the centre sample is reused
#if AA == 2
        // 4 samples total (same budget as the original 2x2): centre + 3 rotated offsets
        acc += samplePixel(fragCoord + vec2( 0.000,  0.380));
        acc += samplePixel(fragCoord + vec2(-0.329, -0.190));
        acc += samplePixel(fragCoord + vec2( 0.329, -0.190));
        col = acc * 0.25;
#else
        // AA x AA grid (odd AA), the centre cell is the base sample
        for (int j = 0; j < AA; j++)
        for (int i = 0; i < AA; i++)
        {
            if (2 * i + 1 == AA && 2 * j + 1 == AA) continue;
            vec2 off = (vec2(float(i), float(j)) + 0.5) / float(AA) - 0.5;
            acc += samplePixel(fragCoord + off);
        }
        col = acc / float(AA * AA);
#endif
    }
#endif

    col  = pow(toneMap(col), vec3(1.0 / 2.2));
    col += (fract(sin(dot(fragCoord, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) * uGrain;
    fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}

#endif
`
