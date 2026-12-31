import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ContextMenu, toast, type ContextMenuAnchor, type ContextMenuItem } from '@openaxe/ui'
import { planRelocation, useGraphStore, type BlockInstance } from '../../../state/graphStore'
import { useEngineVersion } from '../../../state/engineVersion'
import { useSelection } from '../../../state/selection'
import { copyToScenesLabel, useCopyToScenes } from '../CopyToScenesDialog/CopyToScenesDialog'
import { removeBlockFromPreset } from '../sceneBlockMessages'
import { canMoveTo } from '../../../engine/graphValidation'
import type { GraphRig } from '../../../engine/GraphRig'
import { GRID_ROWS, GRID_COLS, jack } from '../../../engine/gridConfig'
import { Glide, glideFromPlace, offsetBetween, rememberPlace } from '../glide'
import { gridCellElement, isPointOverGrid, resolveGridCell } from '../gridGeometry'
import { blockInstanceLabel } from '../blockOptions'
import { useLooperDescription } from '../../looper/LooperReadout'
import { cardLetter } from '../ChannelSelector/channelText'
import { BlockFace, blockHasBypass } from './BlockFace'

export interface BlockCardProps {
  instance: BlockInstance
  rig: GraphRig | null
  /**
   * Reports the dragged card's live state up to GridEditor: the cell under
   * the pointer, and whether dropping there is a valid move. Null once the
   * drag ends.
   */
  onDragChange?: (info: BlockDragInfo | null) => void
  /** Armed jack id for mobile two-tap connection (pulse). */
  armedJackId?: string | null
  /** Open the mobile action sheet (⋯) for this block. */
  onOpenMenu?: (blockId: string) => void
  /** Invoked when the user taps/activates the card to inspect it. */
  onSelectBlock?: () => void
  /** The phone grid's flat card: icon and name on the left, the on/off light on the right. */
  compact?: boolean
  /** While cables are being edited: the block they start from, or whether one can end here. */
  cableRole?: 'source' | 'target' | 'blocked' | undefined
  /** A tap while cables are being edited. */
  onCableTap?: (blockId: string) => void
  /** Another block is held over this one, and the two cannot swap. */
  refusesDrop?: boolean
  /** Another block is held over this one: the row of the cell a swap would send this one to. */
  yieldRow?: number | undefined
  yieldCol?: number | undefined
}

export interface BlockDragInfo {
  id: string
  cell: { row: number; col: number } | null
  valid: boolean
  /** Picked up by touch, so it can be dropped anywhere, the output rail included. */
  held?: boolean
  overRemove?: boolean
}

/** Marks what a held block can be dropped on to remove it. */
export const REMOVE_TARGET_ATTR = 'data-remove-target'

/** How long a touch rests on a card before it is picked up. */
const HOLD_MS = 300
/** Held this close to a rail of a scrolling grid, the grid moves along. */
const EDGE_PX = 36

/** How long a dragged card stays over another block before that one makes way for it. */
const DWELL_MS = 200

/** How much of the way from its cell to the pointer a snapped card leans. */
const SNAP_LEAN = 0.08

/** A click barely moves the pointer; anything past this is a drag, not a select. */
const CLICK_VS_DRAG_THRESHOLD_PX = 4

/** Anything with an optional bypass toggle - the 11 effect kinds and the 5 NAM model kinds have one. */
interface MaybeBypassable {
  setBypass?(bypassed: boolean): void
}

/**
 * A grid cell's basic identity card: kind, quick bypass/remove, jacks, and a
 * one-line status for Amp/Cab (loaded asset name). Full parameters and the
 * asset load/browse controls live in BlockInspector instead - click the card
 * to select it there, rather than crowding every detail into a small tile.
 */
function BlockCardImpl({
  instance,
  rig,
  onDragChange,
  armedJackId,
  onOpenMenu,
  onSelectBlock,
  compact = false,
  cableRole,
  onCableTap,
  refusesDrop = false,
  yieldRow,
  yieldCol,
}: BlockCardProps) {
  const cardRef = useRef<HTMLDivElement>(null)
  const dragState = useRef<{
    startX: number
    startY: number
    isTouch: boolean
    held?: boolean
    scroller?: Element | null
    startScroll?: number
    /** Past what a click may move. */
    moved?: boolean
    /** The cell the card has snapped to, as "row,col". */
    snapped?: string | null
    /** Whether it has been over another cell, so that its own one attracts it too. */
    leftHome?: boolean
    /** The cell under the pointer, as "row,col", and whether the drag shows there yet. */
    over?: string | null
    settled?: boolean
    /** Shows the drag as of the last pointer move. */
    show?: () => void
  } | null>(null)
  const dwellTimer = useRef<number | undefined>(undefined)
  const wasHeld = useRef(false)
  const longPressTimer = useRef<number | null>(null)
  const longPressFired = useRef(false)
  const [dragging, setDragging] = useState(false)
  // Right-click menu anchor - one menu per card, opened at the click point.
  const [menuAnchor, setMenuAnchor] = useState<ContextMenuAnchor | null>(null)
  const selectedBlockId = useSelection((s) => s.selectedBlockId)
  const edges = useGraphStore((s) => s.edges)

  // Re-render once async block creation inside bindGraphRig's reconcile
  // finishes - graphStore's own state doesn't change when that happens, so
  // nothing else would trigger this component to look again.
  useEngineVersion((s) => s.version)
  const block = rig?.getBlock(instance.id) ?? null
  const hasBypass = blockHasBypass(instance.kind)
  // A string selector: the card re-renders only when its own name changes
  // (a second Send placed elsewhere turns this one into "Send 1"), never on
  // another block's knob drag.
  const label = useGraphStore((s) =>
    blockInstanceLabel(s.blocks.find((b) => b.id === instance.id) ?? instance, s.blocks),
  )
  const isSelected = selectedBlockId === instance.id
  const isLooper = instance.kind === 'looper'
  const looperState = useLooperDescription(isLooper ? rig : null)

  // The card's place is set on the element itself, in `translate`, so a moving card
  // re-renders nothing.
  const [glide] = useState(
    () =>
      new Glide((at) => {
        const card = cardRef.current
        if (!card) return
        card.style.translate = at ? `${at.x}px ${at.y}px` : ''
        card.toggleAttribute('data-gliding', at !== null)
      }),
  )
  // After a drop, on whichever render puts the block in its cell.
  useLayoutEffect(() => {
    if (cardRef.current) glideFromPlace(instance.id, cardRef.current, glide)
  })
  const yielding = yieldRow !== undefined && yieldCol !== undefined
  useLayoutEffect(() => {
    const cell = cardRef.current?.parentElement
    const grid = cell?.parentElement
    const to = yielding && grid ? gridCellElement(grid, { row: yieldRow, col: yieldCol }) : null
    if (!cell || !to) return
    glide.moveTo(offsetBetween(cell, to), true)
    return () => glide.moveTo({ x: 0, y: 0 }, true)
  }, [glide, yielding, yieldRow, yieldCol])
  useEffect(() => {
    glide.start()
    return () => {
      glide.stop()
      window.clearTimeout(dwellTimer.current)
    }
  }, [glide])

  /** Follow the pointer, or snap to the cell under it when a drop there would work. */
  const dragTo = (
    pointer: { x: number; y: number },
    cell: { row: number; col: number } | null,
    valid: boolean,
  ) => {
    const drag = dragState.current
    const home = cardRef.current?.parentElement
    if (!drag || !home) return
    if (cell && (cell.row !== instance.row || cell.col !== instance.col)) drag.leftHome = true
    const grid = home.parentElement
    const target = cell && valid && drag.leftHome && grid ? gridCellElement(grid, cell) : null
    const snapped = target && cell ? `${cell.row},${cell.col}` : null
    const glides = snapped !== (drag.snapped ?? null) || !drag.moved
    drag.snapped = snapped
    drag.moved = true
    if (!target) return glide.moveTo(pointer, glides)
    // It leans a little towards the pointer, so it still feels held.
    const at = offsetBetween(home, target)
    glide.moveTo(
      { x: at.x + (pointer.x - at.x) * SNAP_LEAN, y: at.y + (pointer.y - at.y) * SNAP_LEAN },
      glides,
    )
  }

  /**
   * Shows the drag here. A free cell counts at once, and one with a block in it when the
   * pointer has stayed there for DWELL_MS, so a drag across a row doesn't move every block
   * it passes. A drop doesn't wait for that.
   */
  const showDrag = (pointer: { x: number; y: number }, info: Omit<BlockDragInfo, 'id'>) => {
    const drag = dragState.current
    if (!drag) return
    const over = info.cell && `${info.cell.row},${info.cell.col}`
    const show = () => {
      const cell = drag.settled ? info.cell : null
      const valid = cell !== null && info.valid
      dragTo(pointer, cell, valid)
      onDragChange?.({ ...info, id: instance.id, cell, valid })
    }
    drag.show = show
    if (over !== drag.over) {
      drag.over = over
      window.clearTimeout(dwellTimer.current)
      drag.settled = info.cell !== null && !isTaken(info.cell)
      if (over && !drag.settled) {
        dwellTimer.current = window.setTimeout(() => {
          if (dragState.current !== drag) return
          drag.settled = true
          drag.show?.()
        }, DWELL_MS)
      }
    }
    show()
  }

  /** Before letting go: if the block stays in its cell, it glides back from where it is. */
  const rememberDrop = () => {
    if (cardRef.current) rememberPlace(instance.id, cardRef.current)
  }

  // Once a card is picked up, the finger moves it instead of scrolling the page. Only a
  // listener that is not passive can say so, which React's are.
  useEffect(() => {
    const card = cardRef.current
    if (!card) return
    const keepScrollStill = (e: TouchEvent) => {
      if (dragState.current?.held && e.cancelable) e.preventDefault()
    }
    // Letting go is not a tap as well: that would land on the menu it just opened.
    const dropClick = (e: TouchEvent) => {
      if (wasHeld.current && e.cancelable) e.preventDefault()
      wasHeld.current = false
    }
    card.addEventListener('touchmove', keepScrollStill, { passive: false })
    card.addEventListener('touchend', dropClick, { passive: false })
    return () => {
      card.removeEventListener('touchmove', keepScrollStill)
      card.removeEventListener('touchend', dropClick)
    }
  }, [])

  const pickUp = (card: Element) => {
    const drag = dragState.current
    if (!drag) return
    drag.held = true
    wasHeld.current = true
    drag.scroller = card.closest('[data-grid-scroller]')
    drag.startScroll = drag.scroller?.scrollTop ?? 0
    navigator.vibrate?.(10)
    setDragging(true)
    onDragChange?.({ id: instance.id, cell: null, valid: false, held: true })
  }

  /** Where a held card is: its cell, or the output rail, where dropping it removes it. */
  const holdOver = (card: Element, x: number, y: number) => {
    const target = document.querySelector(`[${REMOVE_TARGET_ATTR}]`)?.getBoundingClientRect()
    const overRemove = target !== undefined && target.height > 0 && y >= target.top
    const gridEl = card.closest('[data-grid-bounds]') as HTMLElement | null
    const cell =
      !overRemove && gridEl && isPointOverGrid(gridEl, x, y) ? resolveGridCell(gridEl, x, y) : null
    return { cell, overRemove }
  }

  const moveHeld = (e: React.PointerEvent) => {
    const { startX, startY, scroller, startScroll = 0 } = dragState.current!
    if (scroller) {
      const box = scroller.getBoundingClientRect()
      const removeTop =
        document.querySelector(`[${REMOVE_TARGET_ATTR}]`)?.getBoundingClientRect().top ?? box.bottom
      const rail = box.bottom - removeTop
      if (e.clientY < box.top + rail + EDGE_PX) scroller.scrollTop -= 8
      else if (e.clientY > removeTop - EDGE_PX && e.clientY < removeTop) scroller.scrollTop += 8
    }
    const scrolled = (scroller?.scrollTop ?? 0) - startScroll
    const offset = { x: e.clientX - startX, y: e.clientY - startY + scrolled }
    const { cell, overRemove } = holdOver(e.currentTarget, e.clientX, e.clientY)
    const valid =
      cell !== null && planRelocation(useGraphStore.getState(), instance.id, cell.row, cell.col).ok
    showDrag(offset, { cell, valid, held: true, overRemove })
  }

  const dropHeld = (e: React.PointerEvent) => {
    const { startX, startY } = dragState.current!
    if (Math.hypot(e.clientX - startX, e.clientY - startY) <= 8) {
      // Held and let go in place.
      rememberDrop()
      if (onOpenMenu) onOpenMenu(instance.id)
      else useSelection.getState().select(instance.id)
      return
    }
    const { cell, overRemove } = holdOver(e.currentTarget, e.clientX, e.clientY)
    if (overRemove) {
      removeBlockFromPreset(instance.id, { offerUndo: true })
      if (useSelection.getState().selectedBlockId === instance.id) useSelection.getState().clear()
      return
    }
    rememberDrop()
    if (!cell || (cell.row === instance.row && cell.col === instance.col)) return
    const result = useGraphStore.getState().relocateBlock(instance.id, cell.row, cell.col)
    if (!result.ok) toast.error("Can't move there", { description: result.reason })
  }

  /** Whether another block is in this cell, so a drop there swaps the two. */
  const isTaken = ({ row, col }: { row: number; col: number }) =>
    useGraphStore
      .getState()
      .blocks.some((b) => b.id !== instance.id && b.row === row && b.col === col)

  const handleCardPointerDown = (e: React.PointerEvent) => {
    // Right/middle mouse presses must not start a drag or arm the mobile
    // long-press sheet - onContextMenu owns those presses. (Touch contacts
    // arrive with button 0, so this only filters mouse buttons.)
    if (e.pointerType === 'mouse' && e.button !== 0) return
    if ((e.target as Element).closest('[data-jack-id], button, input, select')) return
    const isTouch = e.pointerType === 'touch'
    // Long-press for mobile action sheet (500ms) — also accessible via ⋯ button.
    longPressFired.current = false
    wasHeld.current = false
    if (longPressTimer.current) window.clearTimeout(longPressTimer.current)
    const card = e.currentTarget
    if (isTouch) {
      if (!cableRole) longPressTimer.current = window.setTimeout(() => pickUp(card), HOLD_MS)
      dragState.current = { startX: e.clientX, startY: e.clientY, isTouch }
      return
    }
    longPressTimer.current = window.setTimeout(() => {
      longPressFired.current = true
      if (onOpenMenu) onOpenMenu(instance.id)
      else useSelection.getState().select(instance.id)
      dragState.current = null
      setDragging(false)
      onDragChange?.(null)
    }, 500)
    dragState.current = { startX: e.clientX, startY: e.clientY, isTouch }
    if (cableRole) return
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // The pointer isn't tracked as active (e.g. a synthetic event) - the
      // drag still works via direct pointermove/pointerup on this element,
      // it just won't keep tracking if the pointer leaves its bounds.
    }
    onDragChange?.({ id: instance.id, cell: null, valid: false })
  }

  const handleCardPointerMove = (e: React.PointerEvent) => {
    if (!dragState.current) return
    if (dragState.current.held) return moveHeld(e)
    const dx = e.clientX - dragState.current.startX
    const dy = e.clientY - dragState.current.startY
    // Cancel long-press if pointer moved
    if (longPressTimer.current && Math.hypot(dx, dy) > 8) {
      window.clearTimeout(longPressTimer.current)
      longPressTimer.current = null
    }
    if (dragState.current.isTouch) {
      if (Math.hypot(dx, dy) > 8) dragState.current = null
      return
    }
    if (cableRole) return
    if (!dragState.current.moved && Math.hypot(dx, dy) <= CLICK_VS_DRAG_THRESHOLD_PX) return
    setDragging(true)
    const offset = { x: dx, y: dy }
    const gridEl = (e.currentTarget as Element).closest('[data-grid-bounds]') as HTMLElement | null
    const cell = gridEl ? resolveGridCell(gridEl, e.clientX, e.clientY) : null
    if (!gridEl || !cell) {
      showDrag(offset, { cell: null, valid: false })
      return
    }
    const state = useGraphStore.getState()
    if (isTaken(cell)) {
      // Past the grid's edge the cell is only the nearest one, which is no reason to swap.
      const over = isPointOverGrid(gridEl, e.clientX, e.clientY)
      const valid = over && planRelocation(state, instance.id, cell.row, cell.col).ok
      showDrag(offset, { cell: over ? cell : null, valid })
      return
    }
    const valid = canMoveTo(
      new Map(state.blocks.map((b) => [b.id, { id: b.id, kind: b.kind, col: b.col }] as const)),
      edges,
      instance.id,
      cell.col,
    ).ok
    showDrag(offset, { cell, valid })
  }

  const handleCardPointerUp = (e: React.PointerEvent) => {
    if (longPressTimer.current) {
      window.clearTimeout(longPressTimer.current)
      longPressTimer.current = null
    }
    if (longPressFired.current) {
      longPressFired.current = false
      try {
        e.currentTarget.releasePointerCapture(e.pointerId)
      } catch {}
      dragState.current = null
      setDragging(false)
      onDragChange?.(null)
      return
    }
    if (!dragState.current) return
    if (dragState.current.held) {
      dropHeld(e)
      dragState.current = null
      setDragging(false)
      onDragChange?.(null)
      return
    }
    const { startX, startY, isTouch } = dragState.current
    if (!isTouch) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId)
      } catch {
        // Nothing to release - fine.
      }
    }
    const distance = Math.hypot(e.clientX - startX, e.clientY - startY)
    const { moved } = dragState.current
    if (moved) rememberDrop()
    const tapThreshold = isTouch ? 8 : CLICK_VS_DRAG_THRESHOLD_PX

    if (cableRole) {
      if (distance <= tapThreshold) onCableTap?.(instance.id)
    } else if (distance <= tapThreshold && !moved) {
      useSelection.getState().select(instance.id)
      onSelectBlock?.()
    } else if (!isTouch) {
      const gridEl = (e.currentTarget as Element).closest(
        '[data-grid-bounds]',
      ) as HTMLElement | null
      if (gridEl) {
        const { row, col } = resolveGridCell(gridEl, e.clientX, e.clientY)
        const store = useGraphStore.getState()
        const swap = isTaken({ row, col })
        const canDrop = !swap || isPointOverGrid(gridEl, e.clientX, e.clientY)
        if (canDrop && (row !== instance.row || col !== instance.col)) {
          const result = swap
            ? store.relocateBlock(instance.id, row, col)
            : store.moveBlock(instance.id, row, col)
          if (!result.ok) {
            toast.error("Can't move there", { description: result.reason })
          }
        }
      }
    }

    onDragChange?.(null)
    dragState.current = null
    setDragging(false)
  }

  const handleCardPointerCancel = () => {
    if (longPressTimer.current) {
      window.clearTimeout(longPressTimer.current)
      longPressTimer.current = null
    }
    longPressFired.current = false
    if (dragging) rememberDrop()
    dragState.current = null
    setDragging(false)
    onDragChange?.(null)
  }

  const bypassed = instance.bypass ?? false
  const channel = cardLetter(instance)

  /**
   * Right-click (Ctrl-click on macOS trackpads) opens the block's context
   * menu in place - the same actions the ⋯ button's sheet offers, without
   * leaving the grid. Left-click select/drag, long-press, and keyboard paths
   * are untouched.
   */
  const handleCardContextMenu = (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    // Android sends this for a held touch too, which has picked the card up.
    if (cableRole || dragState.current?.isTouch) return
    useSelection.getState().select(instance.id)
    setMenuAnchor({ x: e.clientX, y: e.clientY })
  }

  // Menu actions mirror BlockActionSheet's handlers (single source of truth
  // stays there for change-type; bypass/remove/disconnect are one-liners).
  const incoming = edges.filter((e) => e.to.blockId === instance.id)
  const outgoing = edges.filter((e) => e.from.blockId === instance.id)

  const menuItems: ContextMenuItem[] = [
    ...(hasBypass
      ? [
          {
            id: 'bypass',
            label: bypassed ? 'Enable block' : 'Bypass block',
            onSelect: () => toggleBypass(),
          } satisfies ContextMenuItem,
        ]
      : []),
    {
      id: 'copy-to-scenes',
      label: copyToScenesLabel(instance),
      onSelect: () => useCopyToScenes.setState({ blockId: instance.id }),
    },
    {
      id: 'disconnect',
      label: 'Disconnect all cables',
      disabled: incoming.length === 0 && outgoing.length === 0,
      onSelect: () => {
        incoming.forEach((e) => useGraphStore.getState().disconnect(e.id))
        outgoing.forEach((e) => useGraphStore.getState().disconnect(e.id))
        useGraphStore.getState().disconnectConnections(jack(instance.id, 0), 'in')
        useGraphStore.getState().disconnectConnections(jack(instance.id, 0), 'out')
        toast('Disconnected', { description: `${label} — all cables removed` })
      },
    },
    ...(onOpenMenu
      ? [
          {
            id: 'more',
            label: 'More actions',
            onSelect: () => onOpenMenu(instance.id),
          } satisfies ContextMenuItem,
        ]
      : []),
    {
      id: 'remove',
      label: 'Remove block',
      danger: true,
      onSelect: () => {
        removeBlockFromPreset(instance.id)
        useSelection.getState().clear()
      },
    },
  ]

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      if (cableRole) return onCableTap?.(instance.id)
      useSelection.getState().select(instance.id)
      onSelectBlock?.()
      return
    }
    if (cableRole) return
    let row = instance.row
    let col = instance.col
    switch (e.key) {
      case 'ArrowUp':
        row -= 1
        break
      case 'ArrowDown':
        row += 1
        break
      case 'ArrowLeft':
        col -= 1
        break
      case 'ArrowRight':
        col += 1
        break
      default:
        return
    }
    if (row < 0 || row >= GRID_ROWS || col < 0 || col >= GRID_COLS) return
    e.preventDefault()
    const store = useGraphStore.getState()
    if (store.blocks.some((b) => b.id !== instance.id && b.row === row && b.col === col)) return
    const result = store.moveBlock(instance.id, row, col)
    if (!result.ok) {
      toast.error("Can't move there", { description: result.reason })
    }
  }

  const toggleBypass = () => {
    useGraphStore.getState().setBlockBypass(instance.id, !bypassed)
    ;(block as MaybeBypassable | null)?.setBypass?.(!bypassed)
  }

  const action = cableRole
    ? cableRole === 'source'
      ? 'tap to finish its cables'
      : 'tap to connect or disconnect'
    : 'click or Enter to edit, arrow keys to move'

  return (
    <BlockFace
      ref={cardRef}
      data-tour="block-card"
      blockId={instance.id}
      kind={instance.kind}
      label={label}
      channel={channel}
      bypassed={bypassed}
      selected={cableRole ? cableRole === 'source' : isSelected}
      compact={compact}
      dragged={dragging}
      yielding={yielding}
      outline={cableRole === 'target' ? 'valid' : refusesDrop ? 'invalid' : undefined}
      dimmed={cableRole === 'blocked'}
      armedJackId={armedJackId}
      tabIndex={0}
      role="button"
      aria-pressed={isSelected}
      aria-label={`${label} block${channel ? `, channel ${channel}` : ''}${looperState && `, ${looperState}`} - ${action}`}
      onPointerDown={handleCardPointerDown}
      onPointerMove={handleCardPointerMove}
      onPointerUp={handleCardPointerUp}
      onPointerCancel={handleCardPointerCancel}
      onContextMenu={handleCardContextMenu}
      onKeyDown={handleKeyDown}
      onToggleBypass={compact && cableRole ? undefined : toggleBypass}
      onOpenMenu={() => {
        if (onOpenMenu) onOpenMenu(instance.id)
        else useSelection.getState().select(instance.id)
      }}
      isInputOccupied={(port) =>
        edges.some((e) => e.to.blockId === instance.id && e.to.port === port)
      }
      onDisconnectInput={(port) =>
        useGraphStore.getState().disconnectConnections(jack(instance.id, port), 'in')
      }
    >
      <ContextMenu
        open={menuAnchor !== null}
        anchor={menuAnchor}
        items={menuItems}
        onClose={() => setMenuAnchor(null)}
        label={`${label} actions`}
      />
    </BlockFace>
  )
}

/**
 * Memoized so a param change elsewhere in the rig (which replaces only the
 * edited block's object in the store array, leaving the others' references
 * intact) doesn't re-render every card. Cards re-render only when their own
 * `instance`, the live `rig`, or the drag callback identity changes.
 */
export const BlockCard = memo(BlockCardImpl)
