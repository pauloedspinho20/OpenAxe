import { GRID_ROWS, GRID_COLS } from '../../engine/gridConfig'

/** Find the grid container currently on the page - there's only ever one. */
export function findGridElement(): HTMLElement | null {
  return document.querySelector('[data-grid-bounds]')
}

/** Resolve a viewport point to a grid (row, col), clamped to the grid's bounds. */
export function resolveGridCell(
  gridEl: HTMLElement,
  clientX: number,
  clientY: number,
  opts?: { transposed?: boolean },
): { row: number; col: number } {
  const rect = gridEl.getBoundingClientRect()
  const transposed = opts?.transposed ?? gridEl.dataset.transposed === 'true'
  if (transposed) {
    // On mobile vertical we visually transpose: cols run top→bottom (rows in CSS),
    // rows run left→right (cols in CSS). Swap the axes so a touch downward
    // increments `col` (signal flow) and rightward increments `row`.
    const col = Math.min(
      GRID_COLS - 1,
      Math.max(0, Math.floor((clientY - rect.top) / (rect.height / GRID_COLS))),
    )
    const row = Math.min(
      GRID_ROWS - 1,
      Math.max(0, Math.floor((clientX - rect.left) / (rect.width / GRID_ROWS))),
    )
    return { row, col }
  }
  const col = Math.min(
    GRID_COLS - 1,
    Math.max(0, Math.floor((clientX - rect.left) / (rect.width / GRID_COLS))),
  )
  const row = Math.min(
    GRID_ROWS - 1,
    Math.max(0, Math.floor((clientY - rect.top) / (rect.height / GRID_ROWS))),
  )
  return { row, col }
}

/** The element of one grid cell. GridEditor draws them row by row, whichever way the grid runs. */
export function gridCellElement(
  gridEl: HTMLElement,
  { row, col }: { row: number; col: number },
): Element | null {
  return gridEl.children[row * GRID_COLS + col] ?? null
}

/** True if the point is actually within the grid's own bounding box (not just clamped to it). */
export function isPointOverGrid(gridEl: HTMLElement, clientX: number, clientY: number): boolean {
  const rect = gridEl.getBoundingClientRect()
  return (
    clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom
  )
}
