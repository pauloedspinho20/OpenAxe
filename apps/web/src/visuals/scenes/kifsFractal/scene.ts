/** Folded Glass Fractal (see ./definition.ts for credit); the renderer is in ../glassFractal/glass.ts. */
import { Vector2 } from 'three'

import type { SceneContext } from '../../types'
import { createGlassFractal } from '../glassFractal/glass'
import { kifsFractal } from './definition'
import { KIFS_SDF } from './shaders'

export function createScene(ctx: SceneContext) {
  const twist = { value: new Vector2(1, 0) }
  const offsetY = { value: 1 }
  let twistPhase = 0
  let morphPhase = 0
  return createGlassFractal(ctx, {
    definition: kifsFractal,
    sdf: KIFS_SDF,
    uniforms: { uTwist: twist, uOffsetY: offsetY },
    surfEps: 0.0012,
    stepFactor: 1.38,
    animate(p, dt) {
      twistPhase += dt * p.num('twistSpeed')
      morphPhase += dt * p.num('morphSpeed')
      const angle = 0.12 + 0.18 * Math.sin(twistPhase)
      twist.value.set(Math.cos(angle), Math.sin(angle))
      offsetY.value = 1 + p.num('morphAmount') * Math.sin(morphPhase)
    },
  })
}
