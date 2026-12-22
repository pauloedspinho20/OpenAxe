import type { BlockKind } from '../engine/blocks/Block'
import { getParamSchema } from '../effects/paramSchema'
import { applyMidiParamValue } from '../midi/params'
import { forwardSynthMidi } from '../midi/synthMidi'
import { executeMidiAction } from '../midi/dispatch'
import { actionLabel } from '../midi/actions'
import { presetScenesEnabled } from '../config/presetScenes'
import { useGraphStore } from '../state/graphStore'
import { useMotionStore } from '../state/motionStore'
import { clamp01 } from './calibration'
import type { GestureId, MotionFeatureId, MotionFrame } from './types'

export type RigCurve = 'linear' | 'ease' | 'expo'

export interface CameraRigMapping {
  id: string
  blockId: string
  paramKey: string
  paramLabel: string
  featureId: MotionFeatureId
  /** Normalized 0..1 lower bound of the target knob range. */
  min: number
  /** Normalized 0..1 upper bound of the target knob range. */
  max: number
  invert: boolean
  curve: RigCurve
}

export type RigGestureAction = 'nextScene' | 'prevScene' | 'nextSlot' | 'prevSlot'

export const RIG_GESTURE_ACTIONS: readonly { value: RigGestureAction; label: string }[] = [
  { value: 'nextSlot', label: 'Next preset' },
  { value: 'prevSlot', label: 'Previous preset' },
  { value: 'nextScene', label: 'Next scene' },
  { value: 'prevScene', label: 'Previous scene' },
]

/** Once presets hold scenes (issue #712), a slot is a scene and a scene is a preset. */
export function rigGestureActionLabel(value: RigGestureAction): string {
  if (presetScenesEnabled()) return actionLabel({ kind: value })
  return RIG_GESTURE_ACTIONS.find((a) => a.value === value)?.label ?? value
}

export type ReadyMadeRigSetupId = 'mouth-wah' | 'head-tilt-volume' | 'neck-up-boost'

export interface ReadyMadeRigSetup {
  id: ReadyMadeRigSetupId
  label: string
  description: string
  featureId: MotionFeatureId
  /** What to say when the rig has no block this can drive. */
  needs: string
  preferredBlockKinds: readonly BlockKind[]
  preferredParamKeys: readonly string[]
  min: number
  max: number
  curve: RigCurve
}

export const READY_MADE_RIG_SETUPS: readonly ReadyMadeRigSetup[] = [
  {
    id: 'mouth-wah',
    label: 'Mouth wah',
    description: 'Open your mouth to sweep a Filter block.',
    featureId: 'mouthOpen',
    needs: 'a Filter block',
    preferredBlockKinds: ['filter'],
    preferredParamKeys: ['frequency'],
    min: 0.1,
    max: 0.9,
    curve: 'ease',
  },
  {
    id: 'head-tilt-volume',
    label: 'Head-tilt volume',
    description: 'Tilt your head to swell the output level.',
    featureId: 'headRoll',
    needs: 'an amp or EQ block',
    preferredBlockKinds: ['amp-cab', 'amp', 'eq'],
    preferredParamKeys: ['output_level', 'out_level'],
    min: 0.2,
    max: 0.85,
    curve: 'linear',
  },
  {
    id: 'neck-up-boost',
    label: 'Neck-up boost',
    description: 'Raise the guitar neck to hit a drive or amp model harder.',
    featureId: 'neckAngle',
    needs: 'a pedal or amp block',
    preferredBlockKinds: ['pedal', 'amp', 'amp-cab'],
    preferredParamKeys: ['input_level'],
    min: 0.25,
    max: 0.95,
    curve: 'ease',
  },
]

export function shapeRigCurve(curve: RigCurve, x: number): number {
  const v = clamp01(x)
  if (curve === 'ease') return v * v * (3 - 2 * v)
  if (curve === 'expo') return v * v * v
  return v
}

/** Evaluates a camera rig mapping into a full-precision 0..1 normalized param value (PRD §6.4 R5). */
export function evaluateRigMapping(mapping: CameraRigMapping, rawFeature01: number): number {
  const shaped = shapeRigCurve(mapping.curve, rawFeature01)
  const dir = mapping.invert ? 1 - shaped : shaped
  const lo = clamp01(Math.min(mapping.min, mapping.max))
  const hi = clamp01(Math.max(mapping.min, mapping.max))
  return clamp01(lo + dir * (hi - lo))
}

/**
 * Applies a ready-made RIG setup (PRD §6.4 R6) against the current live rig graph.
 * Returns a human-readable result message.
 */
export function applyReadyMadeRigSetup(setupId: ReadyMadeRigSetupId): {
  ok: boolean
  message: string
} {
  const setup = READY_MADE_RIG_SETUPS.find((s) => s.id === setupId)
  if (!setup) return { ok: false, message: 'Unknown setup.' }

  // Only a block the setup is made for: falling back to whatever else is on
  // the grid would sweep a knob the user never asked about.
  const blocks = useGraphStore.getState().blocks
  const target = setup.preferredBlockKinds
    .flatMap((kind) => blocks.filter((b) => b.kind === kind))
    .flatMap((block) => {
      const field = getParamSchema(block.kind, block.params).find((f) =>
        setup.preferredParamKeys.includes(f.key),
      )
      return field ? [{ block, field }] : []
    })[0]
  if (!target) return { ok: false, message: `Add ${setup.needs} to the grid first.` }
  const { block, field } = target
  const label = `${block.kind} · ${field.label}`

  useMotionStore.getState().upsertRigMapping({
    id: `rig:${block.id}:${field.key}`,
    blockId: block.id,
    paramKey: field.key,
    paramLabel: label,
    featureId: setup.featureId,
    min: setup.min,
    max: setup.max,
    invert: false,
    curve: setup.curve,
  })
  return {
    ok: true,
    message: `${setup.label} now drives ${label}. Arm RIG control when ready.`,
  }
}

let lastSynthCcByte = -1

/** Smallest change worth sending: well under what a knob shows or anyone hears. */
const MIN_CHANGE = 0.001
const lastSent = new Map<string, number>()

/** The next frame sends every value again (after arming, or a restart). */
export function resetRigDispatch(): void {
  lastSent.clear()
  lastSynthCcByte = -1
}

/**
 * Dispatches continuous camera RIG mappings & optional synth expression (PRD §6.4 R1, R4, R5, R7).
 * Strictly gated by `rigArmed` (per-session arm, off by default).
 */
export function dispatchRigMotionFrame(frame: MotionFrame): void {
  const state = useMotionStore.getState()
  if (!state.rigArmed || !frame.active) {
    if (lastSent.size > 0 || lastSynthCcByte !== -1) resetRigDispatch()
    return
  }

  for (const mapping of state.rigMappings) {
    const raw = frame.features[mapping.featureId] ?? 0
    const normalized = evaluateRigMapping(mapping, raw)
    // A still player must leave the knob alone: it stays free to turn by hand,
    // and the preset isn't rewritten thirty times a second.
    const previous = lastSent.get(mapping.id)
    if (previous !== undefined && Math.abs(previous - normalized) < MIN_CHANGE) continue
    lastSent.set(mapping.id, normalized)
    applyMidiParamValue(mapping.blockId, mapping.paramKey, Math.round(normalized * 127), normalized)
  }

  // R7: optional movement as Mod Wheel (CC 1) or Expression (CC 11) for synth blocks.
  if (state.synthExpressionEnabled) {
    const val = clamp01(frame.features[state.synthExpressionSource] ?? 0)
    const byte = Math.round(val * 127)
    if (byte !== lastSynthCcByte) {
      lastSynthCcByte = byte
      forwardSynthMidi(
        new Uint8Array([0xb0, state.synthExpressionCc, byte]),
        typeof performance !== 'undefined' ? performance.now() : 0,
      )
    }
  }
}

/** What a gesture does to the rig right now, or null. */
export function describeRigGesture(gesture: GestureId): string | null {
  const state = useMotionStore.getState()
  if (!state.rigArmed || !state.rigPresetGesturesEnabled) return null
  const action = state.rigGestureBindings[gesture]
  return action ? rigGestureActionLabel(action) : null
}

/**
 * Dispatches discrete gesture preset/scene switches (PRD §6.4 R3, R4).
 * Requires BOTH `rigArmed` AND `rigPresetGesturesEnabled` (both off by default).
 */
export function dispatchRigGesture(gesture: GestureId): void {
  const state = useMotionStore.getState()
  if (!state.rigArmed || !state.rigPresetGesturesEnabled) return
  const action = state.rigGestureBindings[gesture]
  if (!action) return

  executeMidiAction({ kind: action })
}
