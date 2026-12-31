import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { BlockIcon } from '@openaxe/ui'
import { useShallow } from 'zustand/react/shallow'
import type { BlockKind } from '../../../engine/blocks/Block'
import { whyNotAdd } from '../../../engine/blocks/onePerRig'
import { useGraphStore } from '../../../state/graphStore'
import { BLOCK_OPTIONS } from '../blockOptions'
import { Glide, rememberPlace } from '../glide'
import { findGridElement, gridCellElement, isPointOverGrid, resolveGridCell } from '../gridGeometry'
import { blockColorVar } from '../blockColors'
import { TunerDialog } from '../TunerDialog/TunerDialog'
import { openCatalogForNewBlock } from '../openCatalogForNewBlock'
import { BlockChip } from './BlockChip'
import styles from './BlockPalette.module.css'

// Any number of Sends/Returns may be placed (issue #566) - only the cell matters.
function canPlaceKindAt(_kind: BlockKind, row: number, col: number): boolean {
  const { blocks } = useGraphStore.getState()
  return !blocks.some((b) => b.row === row && b.col === col)
}

function measureGridCellSize(gridEl: HTMLElement | null): number {
  const width = gridEl?.firstElementChild?.getBoundingClientRect().width ?? 0
  return width > 0 ? Math.round(width) : 80
}

interface DragState {
  kind: BlockKind
  label: string
  overGrid: boolean
  valid: boolean
  targetSize: number
  chipScale: number
  /** The cell the ghost has snapped to, as "row,col". */
  snapped: string | null
  /** Let go where it can't be placed, and on its way back to the shelf. */
  returning?: boolean
}

const middleOf = (el: Element) => {
  const r = el.getBoundingClientRect()
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
}

export interface PaletteDragInfo {
  kind: BlockKind
  cell: { row: number; col: number } | null
  valid: boolean
}

export interface BlockPaletteProps {
  tunerAnalyser: AnalyserNode | null
  onDragChange?: ((info: PaletteDragInfo | null) => void) | undefined
}

/**
 * A persistent shelf of every placeable block kind below the grid. Each chip
 * mirrors the BlockCard hardware tile at compact scale and expands to match the
 * target grid cell size while dragging onto the grid.
 */
export function BlockPalette({ tunerAnalyser, onDragChange }: BlockPaletteProps) {
  // The kinds alone, so that knob moves don't re-render this.
  const kinds = useGraphStore(useShallow((s) => s.blocks.map((b) => b.kind)))
  const [drag, setDrag] = useState<DragState | null>(null)
  const [tunerOpen, setTunerOpen] = useState(false)
  const dragRef = useRef<DragState | null>(null)
  const ghostRef = useRef<HTMLDivElement>(null)
  // Where the ghost's middle is on the page.
  const [glide] = useState(
    () =>
      new Glide(
        (at) => {
          const ghost = ghostRef.current
          if (ghost && at) ghost.style.translate = `calc(${at.x}px - 50%) calc(${at.y}px - 50%)`
        },
        () => setDrag((d) => (d?.returning ? null : d)),
      ),
  )
  const startAt = useRef({ x: 0, y: 0 })
  const pickedUp = drag !== null
  // Before the ghost is first painted.
  useLayoutEffect(() => {
    if (pickedUp) glide.jumpTo(startAt.current)
  }, [glide, pickedUp])
  useEffect(() => () => glide.stop(), [glide])

  const clearDrag = (el: EventTarget & Element, pointerId: number) => {
    try {
      el.releasePointerCapture(pointerId)
    } catch {
      // Nothing to release - fine.
    }
    const current = dragRef.current
    dragRef.current = null
    setDrag(null)
    onDragChange?.(null)
    return current
  }

  const handlePointerDown = (
    e: React.PointerEvent,
    kind: BlockKind,
    label: string,
    disabled?: boolean,
  ) => {
    if (disabled) return
    e.preventDefault()
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // Synthetic/inactive pointer - the drag still works via clientX/clientY tracking below.
    }
    const chipWidth = e.currentTarget.getBoundingClientRect().width || 54
    const targetSize = measureGridCellSize(findGridElement())
    const chipScale = Math.min(1, Math.max(0.55, chipWidth / targetSize))
    const next: DragState = {
      kind,
      label,
      overGrid: false,
      valid: true,
      targetSize,
      chipScale,
      snapped: null,
    }
    startAt.current = { x: e.clientX, y: e.clientY }
    glide.jumpTo(startAt.current)
    dragRef.current = next
    setDrag(next)
  }

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragRef.current) return
    const gridEl = findGridElement()
    const overGrid = !!gridEl && isPointOverGrid(gridEl, e.clientX, e.clientY)
    const cell = overGrid && gridEl ? resolveGridCell(gridEl, e.clientX, e.clientY) : null
    const valid = cell ? canPlaceKindAt(dragRef.current.kind, cell.row, cell.col) : false
    const targetSize = measureGridCellSize(gridEl)
    const prev = dragRef.current
    const target = cell && valid && gridEl ? gridCellElement(gridEl, cell) : null
    const snapped = target && cell ? `${cell.row},${cell.col}` : null
    const pointer = { x: e.clientX, y: e.clientY }
    glide.moveTo(target ? middleOf(target) : pointer, snapped !== prev.snapped)
    const next: DragState = { ...prev, overGrid, valid, targetSize, snapped }
    dragRef.current = next
    if (
      prev.overGrid !== overGrid ||
      prev.valid !== valid ||
      prev.targetSize !== targetSize ||
      prev.snapped !== snapped
    ) {
      setDrag(next)
    }
    onDragChange?.(cell ? { kind: dragRef.current.kind, cell, valid } : null)
  }

  const handlePointerCancel = (e: React.PointerEvent) => {
    clearDrag(e.currentTarget, e.pointerId)
  }

  const handlePointerUp = (e: React.PointerEvent) => {
    const current = clearDrag(e.currentTarget, e.pointerId)
    if (!current) return

    const gridEl = findGridElement()
    const cell =
      gridEl && isPointOverGrid(gridEl, e.clientX, e.clientY)
        ? resolveGridCell(gridEl, e.clientX, e.clientY)
        : null
    if (!cell || !canPlaceKindAt(current.kind, cell.row, cell.col)) {
      setDrag({ ...current, overGrid: false, returning: true })
      glide.moveTo(middleOf(e.currentTarget), true)
      return
    }
    const id = useGraphStore.getState().addBlock(current.kind, cell.row, cell.col)
    // The new card takes over from the ghost.
    if (ghostRef.current) rememberPlace(id, ghostRef.current)
    openCatalogForNewBlock(id, current.kind)
  }

  const groups = Array.from(new Set(BLOCK_OPTIONS.map((o) => o.group)))
  const groupedOptions = groups.map((group) => ({
    group,
    items: BLOCK_OPTIONS.filter((o) => o.group === group),
  }))

  return (
    <div className={styles.paletteRow} data-tour="block-palette">
      {groupedOptions.map(({ group, items }) => (
        <div
          key={group}
          className={styles.group}
          style={{ '--group-count': items.length } as React.CSSProperties}
        >
          <span className={`label ${styles.groupLabel}`}>{group}</span>
          <div className={styles.chips}>
            {items.map((option) => {
              const taken = whyNotAdd(option.kind, kinds)
              const disabled = option.disabled || taken !== null
              return (
                <BlockChip
                  key={option.kind}
                  kind={option.kind}
                  label={option.label}
                  disabled={disabled}
                  dragging={drag?.kind === option.kind}
                  aria-label={
                    taken
                      ? `${option.label} - ${taken}`
                      : option.disabled
                        ? `${option.label} - not yet available (${option.vendor})`
                        : `Drag ${option.label} onto the grid`
                  }
                  title={taken ?? (option.disabled ? option.vendor : option.label)}
                  onPointerDown={(e) => handlePointerDown(e, option.kind, option.label, disabled)}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  onPointerCancel={handlePointerCancel}
                />
              )
            })}
          </div>
        </div>
      ))}

      {drag && (
        <div
          ref={ghostRef}
          data-palette-ghost
          className={`${styles.ghost} ${drag.overGrid ? (drag.valid ? styles.ghostOverGrid : styles.ghostInvalid) : ''}`}
          style={
            {
              width: `${drag.targetSize}px`,
              height: `${drag.targetSize}px`,
              '--ghost-rest-scale': String(drag.chipScale),
              '--block-color': blockColorVar(drag.kind),
            } as React.CSSProperties
          }
        >
          <BlockIcon kind={drag.kind} size={32} className={styles.ghostIcon} />
          <span className={styles.ghostLabel}>{drag.label}</span>
        </div>
      )}

      <TunerDialog open={tunerOpen} onClose={() => setTunerOpen(false)} analyser={tunerAnalyser} />
    </div>
  )
}
