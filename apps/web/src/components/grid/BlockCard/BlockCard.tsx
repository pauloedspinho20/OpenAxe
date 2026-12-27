import { memo, useEffect, useRef, useState } from 'react'
import {
  BlockIcon,
  ContextMenu,
  Led,
  toast,
  type ContextMenuAnchor,
  type ContextMenuItem,
} from '@openaxe/ui'
import { sceneUi } from '../../../state/sceneUi'
import { planRelocation, useGraphStore, type BlockInstance } from '../../../state/graphStore'
import { useEngineVersion } from '../../../state/engineVersion'
import { useSelection } from '../../../state/selection'
import { copyToScenesLabel, useCopyToScenes } from '../CopyToScenesDialog/CopyToScenesDialog'
import { removeBlockFromPreset } from '../sceneBlockMessages'
import { canMoveTo } from '../../../engine/graphValidation'
import type { GraphRig } from '../../../engine/GraphRig'
import { GRID_ROWS, GRID_COLS, jack } from '../../../engine/gridConfig'
import { isPointOverGrid, resolveGridCell } from '../gridGeometry'
import type { BlockKind } from '../../../engine/blocks/Block'
import { MIXER_INPUT_COUNT } from '@/engine/blocks/MixerBlock'
import { blockInstanceLabel } from '../blockOptions'
import { DotsHorizontalIcon } from '@openaxe/ui'
import { blockColorVar } from '../blockColors'
import { useLooperDescription } from '../../looper/LooperReadout'
import { JackDisconnect } from '../JackDisconnect/JackDisconnect'
import { jackElementId } from '../jackId'
import { cardLetter } from '../ChannelSelector/channelText'
import styles from './BlockCard.module.css'

export interface BlockCardProps {
  instance: BlockInstance
  rig: GraphRig | null
  /**
   * Reports the dragged card's live state up to GridEditor: the cell under
   * the pointer, the pixel offset (so cables can follow the card), and
   * whether dropping there is a valid move. Null once the drag ends.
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
  /** Another block is held over this one, and whether the two can swap. */
  dropState?: 'valid' | 'invalid' | undefined
}

export interface BlockDragInfo {
  id: string
  cell: { row: number; col: number } | null
  offset: { x: number; y: number }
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

/** A click barely moves the pointer; anything past this is a drag, not a select. */
const CLICK_VS_DRAG_THRESHOLD_PX = 4

/** Input jacks to draw. Send/Return relays (issue #274) show a single side: Send has an input jack (its output is the implicit hop to its Returns), Return has an output jack only. */
function portCount(kind: BlockKind): number {
  if (kind === 'return') return 0
  return kind === 'mixer' ? MIXER_INPUT_COUNT : 1
}

function outputPortCount(kind: BlockKind): number {
  // A send routes implicitly into its returns, so it draws no output jack.
  // Every other kind has exactly one - the splitter was the only multi-output
  // kind and it is gone.
  if (kind === 'send') return 0
  return 1
}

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
  dropState,
}: BlockCardProps) {
  const cardRef = useRef<HTMLDivElement>(null)
  const dragState = useRef<{
    startX: number
    startY: number
    isTouch: boolean
    held?: boolean
    scroller?: Element | null
    startScroll?: number
  } | null>(null)
  const wasHeld = useRef(false)
  const longPressTimer = useRef<number | null>(null)
  const longPressFired = useRef(false)
  const [dragOffset, setDragOffset] = useState<{ x: number; y: number } | null>(null)
  // Right-click menu anchor - one menu per card, opened at the click point.
  const [menuAnchor, setMenuAnchor] = useState<ContextMenuAnchor | null>(null)
  const selectedBlockId = useSelection((s) => s.selectedBlockId)
  const edges = useGraphStore((s) => s.edges)

  // Re-render once async block creation inside bindGraphRig's reconcile
  // finishes - graphStore's own state doesn't change when that happens, so
  // nothing else would trigger this component to look again.
  useEngineVersion((s) => s.version)
  const block = rig?.getBlock(instance.id) ?? null
  const hasBypass = !['mixer', 'send', 'return'].includes(instance.kind)
  // A string selector: the card re-renders only when its own name changes
  // (a second Send placed elsewhere turns this one into "Send 1"), never on
  // another block's knob drag.
  const label = useGraphStore((s) =>
    blockInstanceLabel(s.blocks.find((b) => b.id === instance.id) ?? instance, s.blocks),
  )
  const isSelected = selectedBlockId === instance.id
  const isLooper = instance.kind === 'looper'
  const looperState = useLooperDescription(isLooper ? rig : null)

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
    const offset = { x: 0, y: 0 }
    setDragOffset(offset)
    onDragChange?.({ id: instance.id, cell: null, offset, valid: false, held: true })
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
    setDragOffset(offset)
    const { cell, overRemove } = holdOver(e.currentTarget, e.clientX, e.clientY)
    const valid =
      cell !== null && planRelocation(useGraphStore.getState(), instance.id, cell.row, cell.col).ok
    onDragChange?.({ id: instance.id, cell, offset, valid, held: true, overRemove })
  }

  const dropHeld = (e: React.PointerEvent) => {
    const { startX, startY } = dragState.current!
    if (Math.hypot(e.clientX - startX, e.clientY - startY) <= 8) {
      // Held and let go in place.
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
    if (!cell || (cell.row === instance.row && cell.col === instance.col)) return
    const result = useGraphStore.getState().relocateBlock(instance.id, cell.row, cell.col)
    if (!result.ok) toast.error("Can't move there", { description: result.reason })
  }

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
      setDragOffset(null)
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
    setDragOffset({ x: 0, y: 0 })
    onDragChange?.({ id: instance.id, cell: null, offset: { x: 0, y: 0 }, valid: false })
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
    const offset = { x: dx, y: dy }
    setDragOffset(offset)
    const gridEl = (e.currentTarget as Element).closest('[data-grid-bounds]') as HTMLElement | null
    const cell = gridEl ? resolveGridCell(gridEl, e.clientX, e.clientY) : null
    if (!cell) {
      onDragChange?.({ id: instance.id, offset, valid: false, cell })
      return
    }
    const valid = canMoveTo(
      new Map(
        useGraphStore
          .getState()
          .blocks.map((b) => [b.id, { id: b.id, kind: b.kind, col: b.col }] as const),
      ),
      edges,
      instance.id,
      cell.col,
    ).ok
    onDragChange?.({ id: instance.id, cell, offset, valid })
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
      setDragOffset(null)
      onDragChange?.(null)
      return
    }
    if (!dragState.current) return
    if (dragState.current.held) {
      dropHeld(e)
      dragState.current = null
      setDragOffset(null)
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
    const tapThreshold = isTouch ? 8 : CLICK_VS_DRAG_THRESHOLD_PX

    if (cableRole) {
      if (distance <= tapThreshold) onCableTap?.(instance.id)
    } else if (distance <= tapThreshold) {
      useSelection.getState().select(instance.id)
      onSelectBlock?.()
    } else if (!isTouch) {
      const gridEl = (e.currentTarget as Element).closest(
        '[data-grid-bounds]',
      ) as HTMLElement | null
      if (gridEl) {
        const { row, col } = resolveGridCell(gridEl, e.clientX, e.clientY)
        const store = useGraphStore.getState()
        const occupied = store.blocks.some(
          (b) => b.id !== instance.id && b.row === row && b.col === col,
        )
        if (!occupied && (row !== instance.row || col !== instance.col)) {
          const result = store.moveBlock(instance.id, row, col)
          if (!result.ok) {
            toast.error("Can't move there", { description: result.reason })
          }
        }
      }
    }

    onDragChange?.(null)
    dragState.current = null
    setDragOffset(null)
  }

  const handleCardPointerCancel = () => {
    if (longPressTimer.current) {
      window.clearTimeout(longPressTimer.current)
      longPressTimer.current = null
    }
    longPressFired.current = false
    dragState.current = null
    setDragOffset(null)
    onDragChange?.(null)
  }

  const bypassed = instance.bypass ?? false
  const channel = sceneUi.visible ? cardLetter(instance) : null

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
    ...(sceneUi.visible
      ? [
          {
            id: 'copy-to-scenes',
            label: copyToScenesLabel(instance),
            onSelect: () => useCopyToScenes.setState({ blockId: instance.id }),
          } satisfies ContextMenuItem,
        ]
      : []),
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

  const cardClass = [
    styles.card,
    compact ? styles.compact : '',
    (cableRole ? cableRole === 'source' : isSelected) ? styles.cardSelected : '',
    bypassed ? styles.bypassed : '',
    cableRole === 'target' ? styles.cableTarget : '',
    cableRole === 'blocked' ? styles.cableBlocked : '',
    dropState === 'valid' ? styles.dropValid : '',
    dropState === 'invalid' ? styles.dropInvalid : '',
    dragOffset ? styles.dragged : '',
  ]
    .filter(Boolean)
    .join(' ')

  const action = cableRole
    ? cableRole === 'source'
      ? 'tap to finish its cables'
      : 'tap to connect or disconnect'
    : 'click or Enter to edit, arrow keys to move'

  return (
    <div
      ref={cardRef}
      data-tour="block-card"
      data-block-id={instance.id}
      className={cardClass}
      style={
        {
          ...(dragOffset
            ? { transform: `translate(${dragOffset.x}px, ${dragOffset.y}px)`, zIndex: 10 }
            : {}),
          ...(dragState.current === null
            ? {}
            : { boxShadow: 'var(--shadow-panel)', transition: 'box-shadow 0.3s ease-in-out' }),
          '--block-color': blockColorVar(instance.kind),
        } as React.CSSProperties
      }
      tabIndex={0}
      role="button"
      title={label}
      aria-pressed={isSelected}
      aria-label={`${label} block${channel ? `, channel ${channel}` : ''}${looperState && `, ${looperState}`} - ${action}`}
      onPointerDown={handleCardPointerDown}
      onPointerMove={handleCardPointerMove}
      onPointerUp={handleCardPointerUp}
      onPointerCancel={handleCardPointerCancel}
      onContextMenu={handleCardContextMenu}
      onKeyDown={handleKeyDown}
    >
      {compact ? (
        <>
          <span className={styles.compactName}>
            <BlockIcon kind={instance.kind} size={20} className={styles.blockIcon} />
            <span className={styles.blockLabel}>{label}</span>
          </span>
          {/* Phone browsers snap a tap to the nearest thing with a click handler, which
              without this one is the on/off button, even from well outside it. */}
          <span className={styles.compactOpen} onClick={() => {}} aria-hidden="true" />
          {channel && (
            <span className={styles.compactChannel} title={`Channel ${channel}`} aria-hidden="true">
              {channel}
            </span>
          )}
          {hasBypass && !cableRole && (
            <button
              type="button"
              className={styles.compactPower}
              onClick={toggleBypass}
              aria-pressed={!bypassed}
              aria-label={bypassed ? `Enable ${label}` : `Bypass ${label}`}
            >
              <span className={styles.compactLight}>
                <Led on={!bypassed} />
              </span>
            </button>
          )}
        </>
      ) : (
        <>
          <div className={styles.header}>
            <div className={styles.headerActions}>
              {hasBypass ? (
                <button
                  type="button"
                  className={`${styles.bypassBtn} ${bypassed ? '' : styles.bypassBtnOn}`}
                  onClick={toggleBypass}
                  title={bypassed ? 'Bypassed - click to enable' : 'Click to bypass'}
                  aria-label={bypassed ? `Enable ${label}` : `Bypass ${label}`}
                >
                  ●
                </button>
              ) : (
                <div />
              )}

              {channel && (
                <span className={styles.channel} title={`Channel ${channel}`} aria-hidden="true">
                  {channel}
                </span>
              )}

              <button
                type="button"
                className={styles.menuBtn}
                onClick={(e) => {
                  e.stopPropagation()
                  if (onOpenMenu) onOpenMenu(instance.id)
                  else useSelection.getState().select(instance.id)
                }}
                aria-label={`Actions for ${label}`}
                title="More actions — move, remove, disconnect"
              >
                <DotsHorizontalIcon />
              </button>
            </div>
          </div>

          {!bypassed ? (
            <div className={styles.blockIconWrapper}>
              <BlockIcon kind={instance.kind} size={32} className={styles.blockIcon} />
            </div>
          ) : (
            <div className={styles.blockBypassedLine} />
          )}

          <span className={styles.blockLabel}>{label}</span>
        </>
      )}

      <div className={styles.jacks}>
        <div className={styles.jacksIn}>
          {Array.from({ length: portCount(instance.kind) }, (_, port) => {
            const occupied = edges.some((e) => e.to.blockId === instance.id && e.to.port === port)
            const jackId = jackElementId(instance.id, 'in', port)
            const armed = armedJackId === jackId
            return (
              <span key={port} className={styles.jackWrap}>
                <div
                  className={`${styles.jack} ${armed ? styles.jackArmed : ''}`}
                  data-jack-id={jackId}
                  data-jack-side="in"
                  title={
                    occupied
                      ? 'Tap to rewire (or drag) — or click badge to disconnect'
                      : instance.kind === 'mixer'
                        ? `Input ${port + 1}`
                        : 'Input'
                  }
                />
                {occupied && !compact && (
                  <JackDisconnect
                    label={`Disconnect input ${port + 1}`}
                    onDisconnect={() =>
                      useGraphStore.getState().disconnectConnections(jack(instance.id, port), 'in')
                    }
                  />
                )}
              </span>
            )
          })}
        </div>
        <div className={styles.jacksOut}>
          {Array.from({ length: outputPortCount(instance.kind) }, (_, port) => {
            const jackId = jackElementId(instance.id, 'out', port)
            const armed = armedJackId === jackId
            return (
              <span key={port} className={styles.jackWrap}>
                <div
                  className={`${styles.jack} ${armed ? styles.jackArmed : ''}`}
                  data-jack-id={jackId}
                  data-jack-side="out"
                  title="Output — tap then tap input, or drag"
                />
              </span>
            )
          })}
        </div>
      </div>
      <ContextMenu
        open={menuAnchor !== null}
        anchor={menuAnchor}
        items={menuItems}
        onClose={() => setMenuAnchor(null)}
        label={`${label} actions`}
      />
    </div>
  )
}

/**
 * Memoized so a param change elsewhere in the rig (which replaces only the
 * edited block's object in the store array, leaving the others' references
 * intact) doesn't re-render every card. Cards re-render only when their own
 * `instance`, the live `rig`, or the drag callback identity changes.
 */
export const BlockCard = memo(BlockCardImpl)
