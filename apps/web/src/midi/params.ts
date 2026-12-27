import { knobMapping } from '../effects/knobTaper'
import { getParamSchema } from '../effects/paramSchema'
import { useGraphStore } from '../state/graphStore'

/**
 * MIDI control for effect knobs and toggles - the counterpart to dispatch.ts's
 * discrete scene/slot triggers.
 *
 * A bound CC's 7-bit value (0-127) sweeps the param across its schema
 * range, quantized to the schema step exactly the way Knob.commit does, so a
 * mapped CC and a dragged knob always land on the same lattice of values.
 * Writes go through graphStore.setBlockParams, never straight to the live
 * block - useBlockParamValues syncs the knobs back from the store, so the UI
 * follows an incoming CC without any extra wiring.
 *
 * Unknown targets (block removed, param renamed, select-type field) resolve
 * to null and dispatch treats them as no-ops - orphaned mappings can only
 * ever do nothing, never throw.
 */
export function midiValueToParam(
  blockId: string,
  paramKey: string,
  midiValue: number,
  normalizedValue?: number,
): number | null {
  const block = useGraphStore.getState().blocks.find((b) => b.id === blockId)
  if (!block) return null
  const field = getParamSchema(block.kind).find((f) => f.key === paramKey)
  if (!field || field.control === 'select') return null
  const clamped =
    normalizedValue !== undefined && Number.isFinite(normalizedValue)
      ? Math.min(1, Math.max(0, normalizedValue))
      : Math.min(127, Math.max(0, midiValue)) / 127
  // A switch: the upper half of the CC range is on, as footswitches send it.
  if (field.control === 'toggle') return clamped >= 0.5 ? field.max : field.min
  // A tapered or detented knob (#595) sweeps its position, not its unit, so a
  // CC on a cutoff or an envelope time feels like turning the knob.
  if (field.taper || field.detents) {
    const m = knobMapping(field)
    return m.fromKnob(m.min + clamped * (m.max - m.min))
  }
  const { min, max, step } = field
  const raw = min + clamped * (max - min)
  if (normalizedValue !== undefined && Number.isFinite(normalizedValue)) {
    return Math.min(max, Math.max(min, raw))
  }
  return Math.min(max, Math.max(min, Math.round(raw / step) * step))
}

/** Applies one incoming CC value to a mapped param. False when the target is gone. */
export function applyMidiParamValue(
  blockId: string,
  paramKey: string,
  midiValue: number,
  normalizedValue?: number,
): boolean {
  const value = midiValueToParam(blockId, paramKey, midiValue, normalizedValue)
  if (value === null) return false
  useGraphStore.getState().setBlockParams(blockId, { [paramKey]: value })
  return true
}
