import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  BottomSheet,
  clampMenuPosition,
  HardwareButton,
  HelpIcon,
  toast,
  type ContextMenuAnchor,
} from '@openaxe/ui'
import type { AppViewId } from '../../../appViews'
import { getAvailableTours, getContextualTourForView } from '../../../onboarding/tourCatalog'
import { startTour } from '../../../onboarding/tourRunner'
import { useTourStore } from '../../../onboarding/tourStore'
import type { TourId, TourRuntimeContext } from '../../../onboarding/types'
import { KeyboardShortcutsDialog } from './KeyboardShortcutsDialog'
import styles from './HelpMenu.module.css'

export interface HelpMenuProps {
  activeView: AppViewId
  selectView: (id: AppViewId) => void
  isPluginShell: boolean
  showMedia: boolean
  /** Controlled open state (used for global `?` shortcut). */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}

const VIEW_LABELS: Record<AppViewId, string> = {
  rig: 'RIG',
  studio: 'STUDIO',
  theory: 'THEORY',
  tabs: 'TABS',
  player: 'PLAYER',
  visuals: 'VISUALS',
  capture: 'CAPTURE',
}

interface HelpMenuBodyProps {
  ctx: TourRuntimeContext
  onSelectTour: (tourId: TourId) => void
  onOpenShortcuts: () => void
  onResetProgress: () => void
  asMenu?: boolean
  menuRef?: React.RefObject<HTMLDivElement | null>
}

function HelpMenuBody({
  ctx,
  onSelectTour,
  onOpenShortcuts,
  onResetProgress,
  asMenu = false,
  menuRef,
}: HelpMenuBodyProps) {
  const completedTours = useTourStore((s) => s.progress.completedTours)
  const contextualId = getContextualTourForView(ctx.activeView)
  const contextualCompleted = completedTours[contextualId] !== undefined
  const tours = getAvailableTours(ctx)
  const topicTours = tours.filter((t) => t.id !== contextualId)

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!asMenu) return
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
    const items = Array.from(
      e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    )
    if (items.length === 0) return
    const current = items.indexOf(document.activeElement as HTMLButtonElement)
    let next = 0
    if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = items.length - 1
    else if (current < 0) next = e.key === 'ArrowUp' ? items.length - 1 : 0
    else next = (current + (e.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length
    e.preventDefault()
    items[next]?.focus({ preventScroll: true })
  }

  return (
    <div
      ref={menuRef}
      role={asMenu ? 'menu' : undefined}
      aria-label={asMenu ? 'Help & Tours' : undefined}
      className={styles.body}
      onKeyDown={handleKeyDown}
    >
      <div className={styles.section}>
        <button
          type="button"
          role={asMenu ? 'menuitem' : undefined}
          className={`${styles.item} ${styles.primaryItem}`}
          onClick={() => onSelectTour(contextualId)}
        >
          <span className={styles.checkSlot} aria-hidden="true">
            {contextualCompleted ? '✓' : '▶'}
          </span>
          <span className={styles.itemText}>
            <span className={styles.itemTitle}>Tour {VIEW_LABELS[ctx.activeView]} View</span>
            <span className={styles.itemDesc}>Interactive walkthrough of this screen</span>
          </span>
        </button>
      </div>

      <hr className={styles.separator} />

      <div className={styles.section}>
        <span className={`label ${styles.sectionTitle}`}>Guided Tours</span>
        {topicTours.map((tour) => {
          const done = completedTours[tour.id] !== undefined
          return (
            <button
              key={tour.id}
              type="button"
              role={asMenu ? 'menuitem' : undefined}
              className={styles.item}
              onClick={() => onSelectTour(tour.id)}
            >
              <span
                className={`${styles.checkSlot} ${done ? styles.checkDone : ''}`}
                aria-hidden="true"
              >
                {done ? '✓' : ''}
              </span>
              <span className={styles.itemText}>
                <span className={styles.itemTitle}>{tour.title}</span>
                <span className={styles.itemDesc}>{tour.description}</span>
              </span>
            </button>
          )
        })}
      </div>

      <hr className={styles.separator} />

      <div className={styles.section}>
        <button
          type="button"
          role={asMenu ? 'menuitem' : undefined}
          className={styles.item}
          onClick={onOpenShortcuts}
        >
          <span className={styles.checkSlot} aria-hidden="true">
            ⌘
          </span>
          <span className={styles.itemText}>
            <span className={styles.itemTitle}>Keyboard Shortcuts</span>
            <span className={styles.itemDesc}>Global, Rig &amp; Media controls</span>
          </span>
        </button>

        <button
          type="button"
          role={asMenu ? 'menuitem' : undefined}
          className={`${styles.item} ${styles.mutedItem}`}
          onClick={onResetProgress}
        >
          <span className={styles.checkSlot} aria-hidden="true">
            ↺
          </span>
          <span className={styles.itemText}>
            <span className={styles.itemTitle}>Reset tour progress</span>
          </span>
        </button>
      </div>
    </div>
  )
}

export function HelpMenu({
  activeView,
  selectView,
  isPluginShell,
  showMedia,
  open: controlledOpen,
  onOpenChange,
}: HelpMenuProps) {
  const [internalOpen, setInternalOpen] = useState(false)
  const open = controlledOpen ?? internalOpen
  const setOpen = useCallback(
    (next: boolean) => {
      if (controlledOpen === undefined) setInternalOpen(next)
      onOpenChange?.(next)
    },
    [controlledOpen, onOpenChange],
  )

  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [anchor, setAnchor] = useState<ContextMenuAnchor | null>(null)
  const [pos, setPos] = useState<ContextMenuAnchor | null>(null)
  const triggerWrapRef = useRef<HTMLSpanElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)

  const computeAnchorBelowTrigger = useCallback((): ContextMenuAnchor | null => {
    const el = triggerWrapRef.current
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.right - 296, y: r.bottom + 6 }
  }, [])

  useEffect(() => {
    if (open && !anchor) {
      setAnchor(computeAnchorBelowTrigger() ?? { x: 16, y: 52 })
      setPos(null)
    }
    if (!open) {
      setAnchor(null)
      setPos(null)
    }
  }, [open, anchor, computeAnchorBelowTrigger])

  useLayoutEffect(() => {
    if (!open || !anchor || !menuRef.current) return
    const rect = menuRef.current.getBoundingClientRect()
    setPos(
      clampMenuPosition(
        anchor,
        { width: rect.width, height: rect.height },
        { width: window.innerWidth, height: window.innerHeight },
      ),
    )
  }, [open, anchor])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setOpen(false)
        const btn = triggerWrapRef.current?.querySelector('button')
        btn?.focus({ preventScroll: true })
      } else if (e.key === 'Tab') {
        setOpen(false)
      }
    }
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null
      if (!target) return
      if (menuRef.current?.contains(target) || triggerWrapRef.current?.contains(target)) return
      setOpen(false)
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [open, setOpen])

  const ctx: TourRuntimeContext = {
    activeView,
    selectView,
    isMobile: false,
    isPluginShell,
    showMedia,
  }

  const handleSelectTour = (tourId: TourId) => {
    setOpen(false)
    void startTour(tourId)
  }

  const handleReset = () => {
    useTourStore.getState().resetProgress()
    setOpen(false)
    toast.info('Tour progress reset')
  }

  const menuPos = pos ?? anchor

  return (
    <>
      <span ref={triggerWrapRef} className={styles.triggerWrap} data-tour="header-help">
        <HardwareButton
          label="Help"
          ariaLabel="Help & interactive tours"
          icon={<HelpIcon size={20} />}
          iconOnly
          active={open}
          ariaExpanded={open}
          title="Interactive tours & help (?)"
          onClick={() => {
            if (open) {
              setOpen(false)
            } else {
              setAnchor(computeAnchorBelowTrigger() ?? { x: 16, y: 52 })
              setPos(null)
              setOpen(true)
            }
          }}
        />
      </span>

      {open &&
        menuPos &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className={styles.popover}
            style={{ left: menuPos.x, top: menuPos.y }}
            aria-label="Help menu"
          >
            <HelpMenuBody
              ctx={ctx}
              asMenu
              menuRef={menuRef}
              onSelectTour={handleSelectTour}
              onOpenShortcuts={() => {
                setOpen(false)
                setShortcutsOpen(true)
              }}
              onResetProgress={handleReset}
            />
          </div>,
          document.body,
        )}

      <KeyboardShortcutsDialog
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
        showMedia={showMedia}
      />
    </>
  )
}

export interface HelpSheetProps {
  open: boolean
  onClose: () => void
  activeView: AppViewId
  selectView: (id: AppViewId) => void
  isPluginShell: boolean
  showMedia: boolean
}

export function HelpSheet({
  open,
  onClose,
  activeView,
  selectView,
  isPluginShell,
  showMedia,
}: HelpSheetProps) {
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const ctx: TourRuntimeContext = {
    activeView,
    selectView,
    isMobile: true,
    isPluginShell,
    showMedia,
  }

  return (
    <>
      <BottomSheet open={open} onClose={onClose} title="HELP & TOURS" ariaLabel="Help & Tours">
        <HelpMenuBody
          ctx={ctx}
          onSelectTour={(tourId) => {
            onClose()
            window.setTimeout(() => {
              void startTour(tourId)
            }, 150)
          }}
          onOpenShortcuts={() => {
            onClose()
            setShortcutsOpen(true)
          }}
          onResetProgress={() => {
            useTourStore.getState().resetProgress()
            onClose()
            toast.info('Tour progress reset')
          }}
        />
      </BottomSheet>

      <KeyboardShortcutsDialog
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
        showMedia={showMedia}
      />
    </>
  )
}
