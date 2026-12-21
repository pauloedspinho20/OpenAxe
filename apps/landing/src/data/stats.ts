/**
 * Every number the site states about the app. Counts come from the app's own
 * registries, so the site can't claim a block the build doesn't ship (it once
 * said "14 effects" while two were compiled out). Write `{STATS.effects}`,
 * never a literal.
 */
import { BLOCK_OPTIONS } from '../../../web/src/components/grid/blockOptions'
import { EFFECT_KINDS, NAM_MODEL_KINDS } from '../../../web/src/engine/blocks/blockRegistry'
import { GRID_COLS, GRID_ROWS } from '../../../web/src/engine/gridConfig'
import { ROOMS } from './rooms'

/**
 * What the grid's palette actually offers. Not PALETTE_BLOCK_KINDS: a kind can
 * be enabled in effects.config.json yet have no palette entry (Space does).
 */
const inPalette = BLOCK_OPTIONS.map((option) => option.kind)

export const STATS = {
  /** Block types a user can place on the grid. */
  blockTypes: inPalette.length,
  /** Effects in the palette (cab IRs are counted with the gear, not here). */
  effects: inPalette.filter((kind) => EFFECT_KINDS.has(kind) && kind !== 'cab').length,
  /** Placeable blocks that load a NAM capture (pedal, amp, amp + cab, outboard). */
  namBlockTypes: inPalette.filter((kind) => NAM_MODEL_KINDS.has(kind)).length,
  gridRows: GRID_ROWS,
  gridCols: GRID_COLS,
  /** "4×10" */
  grid: `${GRID_ROWS}×${GRID_COLS}`,
  /** Top-level views (RIG, THEORY, …). */
  views: ROOMS.length,
  /**
   * Latency the engine itself adds to the signal, in ms. Blocks process in
   * place inside the host's buffer (ARCHITECTURE.md § Latency); the pitch
   * shifter is the exception and reports its own delay for compensation.
   */
  engineLatencyMs: 0,
} as const
