/** Glass Cube Fractal (see ./definition.ts for credit); the renderer is in ./glass.ts. */
import type { SceneContext } from '../../types'
import { glassFractal } from './definition'
import { createGlassFractal } from './glass'
import { CROSS_CUBE_SDF, MAX_LEVELS } from './shaders'

export function createScene(ctx: SceneContext) {
  const thickness = new Float32Array(MAX_LEVELS).fill(1 / 3)
  const size = { value: 1 }
  let morph = 0
  return createGlassFractal(ctx, {
    definition: glassFractal,
    sdf: CROSS_CUBE_SDF,
    uniforms: { uThick: { value: thickness }, uObjSize: size },
    surfEps: 0.0006,
    stepFactor: 0.9,
    animate(p, dt) {
      morph += dt * p.num('morphSpeed')
      size.value = p.num('objSize')
      // A breathing wave of slab thickness that reaches each level later.
      for (let i = 0; i < MAX_LEVELS; i++) {
        const wave = Math.sin(morph - i * p.num('levelPhaseLag') * 3)
        thickness[i] = (1 + p.num('morphAmount') * wave) / 3
      }
    },
  })
}
