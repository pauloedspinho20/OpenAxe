import type { StoreApi, UseBoundStore } from 'zustand'
import { SEND_RETURN_KINDS } from '../engine/blocks/blockRegistry'
import { RELAY_LINK_KEY } from '../engine/blocks/relays'
import { GRID_COLS, GRID_ROWS } from '../engine/gridConfig'
import type { BlockInstance, GraphState } from './graphStore'

/**
 * Loading a preset takes a moment and then replaces the whole grid. A block the
 * user places in that moment belongs to the preset being loaded (the same rule
 * as a scene chosen mid-load, see scenes/sceneNavigator.ts), so each placement
 * is numbered and a load keeps the ones made after it was asked for. Comparing
 * block ids instead would mistake another preset's blocks for placed ones when
 * two loads follow each other.
 */
let placements = 0
const placedAt = new Map<string, number>()

/** Called by graphStore.addBlock. A kept block retains its first number. */
export function notePlaced(id: string): void {
  if (!placedAt.has(id)) placedAt.set(id, ++placements)
}

/** Take this when a load is asked for; pass it to {@link replaceKeepingPlaced}. */
export function placementMark(): number {
  return placements
}

/** Whether a block was placed after a mark was taken. */
export function wasPlacedSince(id: string, mark: number): boolean {
  return (placedAt.get(id) ?? 0) > mark
}

/** The free cell closest to the wanted one, preferring its row. */
function nearestFreeCell(
  blocks: readonly BlockInstance[],
  row: number,
  col: number,
): { row: number; col: number } | null {
  const taken = new Set(blocks.map((b) => b.row * GRID_COLS + b.col))
  let best: { row: number; col: number } | null = null
  let bestDistance = Infinity
  for (let r = 0; r < GRID_ROWS; r++) {
    for (let c = 0; c < GRID_COLS; c++) {
      const distance = Math.abs(r - row) * GRID_COLS + Math.abs(c - col)
      if (distance < bestDistance && !taken.has(r * GRID_COLS + c)) {
        best = { row: r, col: c }
        bestDistance = distance
      }
    }
  }
  return best
}

/**
 * Run `replace` (which loads a whole new graph), then put back the blocks placed
 * since `mark`, under their own ids so a selection or an open catalog still
 * points at them. Returns the ids that were kept.
 */
export function replaceKeepingPlaced(
  store: UseBoundStore<StoreApi<GraphState>>,
  mark: number,
  replace: () => void,
): Set<string> {
  const placed = store.getState().blocks.filter((b) => wasPlacedSince(b.id, mark))
  replace()
  const kept = new Set<string>()
  for (const block of placed) {
    const { blocks, addBlock, setBlockParams, setBlockBypass } = store.getState()
    const cell = nearestFreeCell(blocks, block.row, block.col)
    if (!cell) {
      console.warn(`[presets] no free cell for the ${block.kind} placed while loading`)
      continue
    }
    // Another id means the preset has its own block of a one-per-rig kind.
    if (addBlock(block.kind, cell.row, cell.col, block.id) !== block.id) continue
    kept.add(block.id)
    // A relay's params are links into the rig that is gone; addBlock made new ones.
    // The same goes for a key, which is all the link of any other kind is.
    const { [RELAY_LINK_KEY]: _link, ...params } = block.params
    void _link
    if (!SEND_RETURN_KINDS.has(block.kind) && Object.keys(params).length > 0) {
      setBlockParams(block.id, params)
    }
    if (block.bypass !== undefined) setBlockBypass(block.id, block.bypass)
  }
  return kept
}
