import { armillary } from './scenes/armillary/definition'
import { auraSmoke } from './scenes/auraSmoke/definition'
import { cinematicDof } from './scenes/cinematicDof/definition'
import { cloudLab } from './scenes/cloudLab/definition'
import { cymatics } from './scenes/cymatics/definition'
import { digitalCore } from './scenes/digitalCore/definition'
import { distilledCube } from './scenes/distilledCube/definition'
import { fluidFigure } from './scenes/fluidFigure/definition'
import { fluidSim } from './scenes/fluidSim/definition'
import { eventHorizon } from './scenes/eventHorizon/definition'
import { ferrofluid } from './scenes/ferrofluid/definition'
import { fractalStudio } from './scenes/fractalStudio/definition'
import { glassFractal } from './scenes/glassFractal/definition'
import { holoFish } from './scenes/holoFish/definition'
import { holoGrid } from './scenes/holoGrid/definition'
import { kifsFractal } from './scenes/kifsFractal/definition'
import { kochBloom } from './scenes/kochBloom/definition'
import { layeredMatter } from './scenes/layeredMatter/definition'
import { liquidBlobs } from './scenes/liquidBlobs/definition'
import { liquidInk } from './scenes/liquidInk/definition'
import { neonKaleidoscope } from './scenes/neonKaleidoscope/definition'
import { neuralBrain } from './scenes/neuralBrain/definition'
import { phaseTransition } from './scenes/phaseTransition/definition'
import { physarum } from './scenes/physarum/definition'
import { plasmaGlobe } from './scenes/plasmaGlobe/definition'
import { proceduralFire } from './scenes/proceduralFire/definition'
import { quantumCore } from './scenes/quantumCore/definition'
import type { SceneDefinition } from './types'

/**
 * Every scene the VISUALS view lists, in display order and kept together by
 * creator. Adding a scene:
 * create `scenes/<name>/definition.ts` (params, default modulations, credit,
 * `load: () => import('./scene')`) and a `scene.ts` exporting `createScene`,
 * then list the definition here. Nothing else in the host needs to change.
 */
export const SCENES: readonly SceneDefinition[] = [
  // Sabo Sugi
  distilledCube,
  holoGrid,
  digitalCore,
  neuralBrain,
  neonKaleidoscope,
  quantumCore,
  auraSmoke,
  layeredMatter,
  holoFish,
  liquidBlobs,
  liquidInk,
  armillary,
  glassFractal,
  kifsFractal,
  fluidFigure,
  // OpenAxe
  eventHorizon,
  kochBloom,
  // Robert Leitl
  ferrofluid,
  phaseTransition,
  // One scene each, by name
  plasmaGlobe, // Adam Chernick
  fractalStudio, // Bianca Dogareci
  physarum, // Domenicobrz
  cinematicDof, // kajukabla
  proceduralFire, // Leon Lin
  cloudLab, // Lovis Odin
  fluidSim, // Pavel Dobryakov
  cymatics, // Sidmaz666
]

export function findScene(id: string | null | undefined): SceneDefinition {
  return SCENES.find((s) => s.id === id) ?? SCENES[0]!
}
