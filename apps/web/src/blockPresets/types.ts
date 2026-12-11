import type { BlockKind, EffectParams } from '../engine/blocks/Block'

/**
 * A saved parameter snapshot for a single block kind (Synth, Reverb, Delay, EQ,
 * Compressor, etc.), independent of rig presets, the 512-slot preset bank, and
 * 8-slot performance scenes.
 *
 * Factory presets live in code (`factoryBlockPresets.ts`) with `factory: true`;
 * user presets persist in `STORE_BLOCK_PRESETS` (IndexedDB on web, shared
 * `block-presets` on-disk directory on desktop and DAW plugins).
 */
export interface BlockPreset {
  id: string
  kind: BlockKind
  name: string
  /** Optional grouping heading in the preset picker (e.g. 'Bass', 'Lead & Brass'). */
  category?: string
  /** Short one-line summary shown as a tooltip / hint. */
  description?: string
  /** Built-in factory patches cannot be overwritten or deleted in-place. */
  factory?: boolean
  /** Schema parameter values (both numeric DSP params and string config selects). */
  params: EffectParams
  createdAt: number
  updatedAt: number
}
