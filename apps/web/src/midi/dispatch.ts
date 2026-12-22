import { SceneNavigator } from '../scenes/sceneNavigator'
import type { MidiAction } from './actions'
import { sendLooperPedal } from './looperPedal'
import { applyMidiParamValue } from './params'

/** Runs a matched action against the live scene navigator. Never throws - SceneNavigator itself never does. */
export function executeMidiAction(
  action: MidiAction,
  press: { hasRelease?: boolean | undefined; timeStamp?: number | undefined } = {},
): void {
  switch (action.kind) {
    case 'slot':
      void SceneNavigator.selectPresetScene(action.slot)
      break
    case 'nextSlot':
      SceneNavigator.stepPresetScene(1)
      break
    case 'prevSlot':
      SceneNavigator.stepPresetScene(-1)
      break
    case 'scene':
      void SceneNavigator.goToPreset(action.scene)
      break
    case 'nextScene':
      void SceneNavigator.nextPreset()
      break
    case 'prevScene':
      void SceneNavigator.prevPreset()
      break
    case 'looper':
      sendLooperPedal({
        action: action.command,
        pressed: true,
        hasRelease: press.hasRelease ?? false,
        timeStamp: press.timeStamp,
      })
      break
    case 'param':
      // Discrete dispatch has no CC value to map - the live path in midiAccess calls
      // executeMidiParamAction directly. Reaching here would be a programming error,
      // so do nothing rather than guess.
      break
  }
}

/**
 * Continuous path for mapped knobs: one incoming 7-bit CC value onto one
 * param. False when the mapped target no longer exists (block removed or
 * param renamed) - orphaned mappings are silent no-ops.
 */
export function executeMidiParamAction(
  blockId: string,
  paramKey: string,
  midiValue: number,
  normalizedValue?: number,
): boolean {
  return applyMidiParamValue(blockId, paramKey, midiValue, normalizedValue)
}
