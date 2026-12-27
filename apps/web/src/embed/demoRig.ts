/**
 * The chain the embedded rig starts with: one row of the app's own C++
 * effects, IN to OUT. Effects only, because the repo bundles no .nam captures
 * or cab IRs (see presets/factoryPresets.ts); a visitor can still drop their
 * own capture on an Amp block.
 */
import {
  buildFactoryPreset,
  chorus,
  compressor,
  eq,
  reverb,
  tapeDelay,
} from '../presets/factoryPresets'
import type { Preset } from '../presets/types'

export const DEMO_RIG: Preset = buildFactoryPreset('embed-demo', 'Demo rig', [
  [compressor(), eq(), chorus(), tapeDelay(), reverb(0.45)],
])
