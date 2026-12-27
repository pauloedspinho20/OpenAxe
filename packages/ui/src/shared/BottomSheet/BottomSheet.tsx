import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { CloseIcon } from '../../icons/GeneraIcons'
import { HardwareButton } from '../../primitives/HardwareButton/HardwareButton'
import { useAnimatedPresence } from '../useAnimatedPresence'
import styles from './BottomSheet.module.css'

export type BottomSheetDetent = 'peek' | 'half' | 'full'

const DETENT_ORDER: Record<BottomSheetDetent, number> = {
  peek: 0,
  half: 1,
  full: 2,
}

export interface BottomSheetProps {
  open: boolean
  onClose: () => void
  title: string
  subtitle?: string | undefined
  titleIcon?: ReactNode | undefined
  ariaLabel?: string | undefined
  headerContent?: ReactNode
  /** Modal renders a dimmed backdrop and aria-modal="true". Non-modal stays docked without blocking the background. */
  modal?: boolean | undefined
  detent?: BottomSheetDetent | undefined
  onDetentChange?: ((detent: BottomSheetDetent) => void) | undefined
  detents?: readonly BottomSheetDetent[] | undefined
  closeDisabled?: boolean | undefined
  zIndex?: number | undefined
  className?: string | undefined
  children: ReactNode
}

/**
 * Mobile-native bottom sheet with drag handle, optional snap detents
 * (`peek` / `half` / `full`), swipe-to-dismiss, and safe-area padding.
 */
export function BottomSheet({
  open,
  onClose,
  title,
  subtitle,
  titleIcon,
  ariaLabel,
  headerContent,
  modal = true,
  detent,
  onDetentChange,
  detents,
  closeDisabled = false,
  zIndex,
  className,
  children,
}: BottomSheetProps) {
  const dragRef = useRef<{ startY: number; startTime: number } | null>(null)
  const [dragOffsetY, setDragOffsetY] = useState(0)
  const [dragging, setDragging] = useState(false)
  const { hostRef, panelRef, rendered, closing } = useAnimatedPresence(open)

  useEffect(() => {
    if (!open || closeDisabled) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, closeDisabled, onClose])

  if (!rendered) return null

  const sortedDetents =
    detents && detents.length > 0
      ? [...detents].sort((a, b) => DETENT_ORDER[a] - DETENT_ORDER[b])
      : null

  const handlePointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (closing) return
    const isHandle = e.currentTarget.dataset.testid === 'bottom-sheet-handle'
    if (
      !isHandle &&
      (e.target as Element).closest('button, a, input, select, textarea, [role="button"]')
    ) {
      return
    }
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {}
    dragRef.current = { startY: e.clientY, startTime: performance.now() }
    setDragging(true)
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current
    if (!drag) return
    const rawDelta = e.clientY - drag.startY
    const currentIdx = sortedDetents && detent ? sortedDetents.indexOf(detent) : -1
    const hasTaller =
      sortedDetents !== null && currentIdx >= 0 && currentIdx < sortedDetents.length - 1
    const minOffset = hasTaller ? -160 : -80
    const clamped = Math.max(minOffset, rawDelta)
    setDragOffsetY(clamped < 0 ? clamped * 0.45 : clamped)
  }

  const finishDrag = (e: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current
    dragRef.current = null
    setDragging(false)
    setDragOffsetY(0)
    try {
      e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {}
    if (!drag) return

    const deltaY = e.clientY - drag.startY
    const elapsed = Math.max(1, performance.now() - drag.startTime)
    const velocity = deltaY / elapsed

    if (sortedDetents && detent && onDetentChange) {
      const idx = sortedDetents.indexOf(detent)
      if (Math.abs(deltaY) < 6 && e.currentTarget.dataset.testid === 'bottom-sheet-handle') {
        onDetentChange(sortedDetents[(idx + 1) % sortedDetents.length]!)
        return
      }
      if ((deltaY <= -56 || velocity <= -0.45) && idx >= 0 && idx < sortedDetents.length - 1) {
        onDetentChange(sortedDetents[idx + 1]!)
        return
      }
      if (deltaY >= 56 || velocity >= 0.45) {
        if (idx > 0) {
          onDetentChange(sortedDetents[idx - 1]!)
          return
        }
        if (!closeDisabled && (deltaY >= 72 || velocity >= 0.45)) {
          onClose()
        }
      }
      return
    }

    if (!closeDisabled && (deltaY >= 72 || velocity >= 0.45)) {
      onClose()
    }
  }

  const detentClass =
    detent === 'peek'
      ? styles.detentPeek
      : detent === 'half'
        ? styles.detentHalf
        : detent === 'full'
          ? styles.detentFull
          : ''

  const sheetCls = [
    styles.sheet,
    detentClass,
    !dragging ? styles.sheetSettled : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ')

  const hostStyle = zIndex ? ({ '--sheet-z': zIndex } as CSSProperties) : undefined
  const sheetStyle: CSSProperties | undefined =
    dragOffsetY !== 0 ? { translate: `0 ${dragOffsetY}px` } : undefined

  const sheetNode = (
    <div
      ref={panelRef}
      className={sheetCls}
      style={sheetStyle}
      role="dialog"
      aria-modal={modal || undefined}
      aria-label={ariaLabel ?? title}
      onClick={modal ? (e) => e.stopPropagation() : undefined}
    >
      <button
        type="button"
        className={styles.handleArea}
        data-testid="bottom-sheet-handle"
        aria-label="Resize or dismiss sheet"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
      >
        <span className={styles.handlePill} aria-hidden="true" />
      </button>

      <div
        className={styles.header}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
      >
        {titleIcon || subtitle ? (
          <div className={styles.titleRow}>
            {titleIcon && (
              <span className={styles.titleIcon} aria-hidden="true">
                {titleIcon}
              </span>
            )}
            <div className={styles.titleStack}>
              <span className={`label ${styles.title}`}>{title}</span>
              {subtitle && (
                <span className={styles.subtitle} title={subtitle}>
                  {subtitle}
                </span>
              )}
            </div>
          </div>
        ) : (
          <span className={`label ${styles.title}`}>{title}</span>
        )}
        {headerContent && <div className={styles.headerExtra}>{headerContent}</div>}
        <HardwareButton
          size="small"
          icon={<CloseIcon size={12} />}
          onClick={closing ? undefined : onClose}
          disabled={closeDisabled || closing}
          ariaLabel="Close"
          label="Close"
          iconOnly
        />
      </div>

      <div className={styles.body}>{children}</div>
    </div>
  )

  if (!modal) {
    return (
      <div
        ref={hostRef}
        className={styles.dockedHost}
        style={hostStyle}
        data-closing={closing ? 'true' : undefined}
        aria-hidden={closing || undefined}
      >
        {sheetNode}
      </div>
    )
  }

  return (
    <div
      ref={hostRef}
      className={styles.backdrop}
      style={hostStyle}
      data-closing={closing ? 'true' : undefined}
      aria-hidden={closing || undefined}
      onClick={closeDisabled || closing ? undefined : onClose}
      role="presentation"
    >
      {sheetNode}
    </div>
  )
}
