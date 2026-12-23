import type { LooperAction } from '../engine/looper'

/**
 * The closed set of actions a mapping can target. "Any incoming MIDI
 * message can be learned and bound to any scene/preset action" means the
 * *message* side is free-form (learned); the action side is this fixed set
 * of kinds.
 *
 * `param` targets a single effect knob (blockId + schema paramKey) and is
 * the only continuous kind: a bound CC's 7-bit value sweeps the param across
 * its schema range (see midi/params.ts). Every other kind is a discrete
 * trigger (see midi/message.ts's isTriggerEdge).
 *
 * The names are from before presets held scenes and are in saved mappings: a `slot`
 * is one of the current preset's eight scenes, and a `scene` a preset in the 512 list.
 */
export type MidiAction =
  | { kind: 'slot'; slot: number } // 0-7, a scene of the current preset
  | { kind: 'scene'; scene: number } // 0-511, a preset
  | { kind: 'nextScene' } // the next preset
  | { kind: 'prevScene' }
  | { kind: 'nextSlot' } // the next scene
  | { kind: 'prevSlot' }
  | { kind: 'param'; blockId: string; paramKey: string }
  | { kind: 'looper'; command: LooperAction } // the rig's Looper, in every preset

const LOOPER_LABELS: Record<LooperAction, string> = {
  record: 'Record',
  play: 'Play',
  overdub: 'Overdub',
  stop: 'Stop',
  undo: 'Undo / Redo',
  clear: 'Clear',
  halfSpeed: 'Half Speed',
  reverse: 'Reverse',
  once: 'Once',
  cycle: 'Cycle',
}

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
    case 'looper':
      return `looper:${action.command}`
  }
}

/** 1-based display text. */
export function actionLabel(action: MidiAction): string {
  switch (action.kind) {
    case 'slot':
      return `Scene ${action.slot + 1}`
    case 'scene':
      return `Preset ${action.scene + 1}`
    case 'nextScene':
      return 'Next Preset'
    case 'prevScene':
      return 'Previous Preset'
    case 'nextSlot':
      return 'Next Scene'
    case 'prevSlot':
      return 'Previous Scene'
    case 'param':
      return `Param ${action.paramKey}`
    case 'looper':
      return `Looper ${LOOPER_LABELS[action.command]}`
  }
}
