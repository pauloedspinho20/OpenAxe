import { presetScenesEnabled } from '../config/presetScenes'

/**
 * The closed set of actions a mapping can target. "Any incoming MIDI
 * message can be learned and bound to any slot/scene action" means the
 * *message* side is free-form (learned); the action side is this fixed set
 * of kinds.
 *
 * `param` targets a single effect knob (blockId + schema paramKey) and is
 * the only continuous kind: a bound CC's 7-bit value sweeps the param across
 * its schema range (see midi/params.ts). Every other kind is a discrete
 * trigger (see midi/message.ts's isTriggerEdge).
 *
 * Once presets hold eight scenes (issue #712) a `slot` is a scene of the current
 * preset, and a `scene` is a preset in the 512 list.
 */
export type MidiAction =
  | { kind: 'slot'; slot: number } // 0-7, whatever scene is current
  | { kind: 'scene'; scene: number } // 0-63, absolute jump
  | { kind: 'nextScene' }
  | { kind: 'prevScene' }
  | { kind: 'nextSlot' } // presets with scenes only, like prevSlot
  | { kind: 'prevSlot' }
  | { kind: 'param'; blockId: string; paramKey: string }

/** Stable string identity - the learn-in-progress marker and the one-binding-per-action rule. */
export function actionKey(action: MidiAction): string {
  switch (action.kind) {
    case 'slot':
      return `slot:${action.slot}`
    case 'scene':
      return `scene:${action.scene}`
    case 'nextScene':
    case 'prevScene':
    case 'nextSlot':
    case 'prevSlot':
      return action.kind
    case 'param':
      return `param:${action.blockId}:${action.paramKey}`
  }
}

/** 1-based display text. */
export function actionLabel(action: MidiAction): string {
  const [slot, scene] = presetScenesEnabled() ? ['Scene', 'Preset'] : ['Slot', 'Scene']
  switch (action.kind) {
    case 'slot':
      return `${slot} ${action.slot + 1}`
    case 'scene':
      return `${scene} ${action.scene + 1}`
    case 'nextScene':
      return `Next ${scene}`
    case 'prevScene':
      return `Previous ${scene}`
    case 'nextSlot':
      return `Next ${slot}`
    case 'prevSlot':
      return `Previous ${slot}`
    case 'param':
      return `Param ${action.paramKey}`
  }
}
