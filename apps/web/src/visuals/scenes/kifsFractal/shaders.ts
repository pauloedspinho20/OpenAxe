/**
 * GLSL for the Folded Glass Fractal scene, by Sabo Sugi (see ./definition.ts for credit).
 * The renderer around it is in ../glassFractal/shaders.ts.
 */

/** Kaleidoscopic folds: mirror, sort the axes, twist, scale, repeat. */
export const KIFS_SDF = /* glsl */ `
uniform vec2  uTwist;        // (cos, sin) of twist angle
uniform float uOffsetY;

float map(vec3 p, out float trap) {
  p = uObjRot * p;
  vec3  off = vec3(1.0, uOffsetY, 1.0);
  mat2  tw  = mat2(uTwist.x, uTwist.y, -uTwist.y, uTwist.x);
  float k   = uFractalScale - 1.0;
  float s   = 1.0;
  trap = 1e9;

  for (int i = 0; i < FRACTAL_ITERS; i++) {
    p = abs(p);
    if (p.x < p.y) p.xy = p.yx;
    if (p.x < p.z) p.xz = p.zx;
    if (p.y < p.z) p.yz = p.zy;
    p.xy = tw * p.xy;
    p = p * uFractalScale - off * k;
    if (p.z < -0.5 * off.z * k) p.z += off.z * k;
    s *= uFractalScale;
    trap = min(trap, dot(p, p));
  }
  return sdBox(p, vec3(1.0)) / s;
}
`
