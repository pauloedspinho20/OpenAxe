import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { CloseIcon } from '../../icons/GeneraIcons'
import { HardwareButton } from '../../primitives/HardwareButton/HardwareButton'
import styles from './Drawer.module.css'

export interface DrawerProps {
  open: boolean
  onClose: () => void
  title: string
  icon?: ReactNode
  side?: 'left' | 'right' | undefined
  /** Render inside a modal backdrop on narrow viewports instead of inline in layout flow. */
  overlay?: boolean | undefined
  /** Gate window Escape handling when a parent host view is inactive. */
  active?: boolean | undefined
  showHeader?: boolean | undefined
  width?: string | undefined
  className?: string | undefined
  children: ReactNode
}

/**
 * Docked sidebar or mobile slide-over drawer (left Library / right Inspector),
 * unifying backdrop dismissal, Escape handling, safe-area padding, and close button.
 */
export function Drawer({
  open,
  onClose,
  title,
  icon,
  side = 'right',
  overlay = true,
  active = true,
  showHeader = true,
  width,
  className,
  children,
}: DrawerProps) {
  const swipeRef = useRef<{
    startX: number
    startY: number
    startTime: number
    locked: 'x' | 'y' | null
  } | null>(null)
  const [swipeOffset, setSwipeOffset] = useState(0)
  const [swiping, setSwiping] = useState(false)

  useEffect(() => {
    if (!open || !overlay || !active) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, overlay, active, onClose])

  if (!open) return null

  const handleHostPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!overlay) return
    swipeRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      startTime: performance.now(),
      locked: null,
    }
  }

  const handleHostPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const swipe = swipeRef.current
    if (!swipe) return
    const dx = e.clientX - swipe.startX
    const dy = e.clientY - swipe.startY
    if (swipe.locked === null) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return
      if (Math.abs(dx) > Math.abs(dy)) {
        swipe.locked = 'x'
        setSwiping(true)
        try {
          e.currentTarget.setPointerCapture(e.pointerId)
        } catch {}
      } else {
        swipe.locked = 'y'
        return
      }
    }
    if (swipe.locked !== 'x') return
    const clamped = side === 'left' ? Math.min(0, dx) : Math.max(0, dx)
    setSwipeOffset(clamped)
  }

  const finishHostSwipe = (e: React.PointerEvent<HTMLDivElement>) => {
    const swipe = swipeRef.current
    swipeRef.current = null
    setSwiping(false)
    setSwipeOffset(0)
    try {
      e.currentTarget.releasePointerCapture(e.pointerId)
    } catch {}
    if (!swipe || swipe.locked !== 'x') return
    const dx = e.clientX - swipe.startX
    const directionalDx = side === 'left' ? -dx : dx
    const elapsed = Math.max(1, performance.now() - swipe.startTime)
    const velocity = directionalDx / elapsed
    if (directionalDx >= 80 || velocity >= 0.4) {
      onClose()
    }
  }

  const style = width ? ({ '--drawer-w': width } as CSSProperties) : undefined
  const panelCls = [
    overlay ? styles.overlayPanel : styles.inlinePanel,
    overlay ? (side === 'left' ? styles.overlayLeft : styles.overlayRight) : '',
    overlay && !swiping ? styles.overlaySettled : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ')

  const panelStyle: CSSProperties | undefined =
    overlay && swipeOffset !== 0 ? { ...style, transform: `translateX(${swipeOffset}px)` } : style

  const panel = (
    <aside className={panelCls} style={panelStyle} aria-label={title}>
      {showHeader && (
        <div className={styles.header}>
          <strong className={styles.title}>
            {icon}
            <span>{title}</span>
          </strong>
          <HardwareButton
            size="small"
            iconOnly
            icon={<CloseIcon size={14} />}
            label={`Close ${title}`}
            onClick={onClose}
          />
        </div>
      )}
      {children}
    </aside>
  )

  if (!overlay) return panel

  return (
    <div
      className={`${styles.backdrop} ${side === 'left' ? styles.alignLeft : styles.alignRight}`}
      onClick={onClose}
      role="presentation"
    >
      <div
        className={styles.host}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={handleHostPointerDown}
        onPointerMove={handleHostPointerMove}
        onPointerUp={finishHostSwipe}
        onPointerCancel={finishHostSwipe}
      >
        {panel}
      </div>
    </div>
  )
}
