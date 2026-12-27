import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { clampMenuPosition, type ContextMenuAnchor } from '@openaxe/ui'

const LONG_PRESS_MS = 500
const LONG_PRESS_SLOP_PX = 8

/**
 * The options popover behind a header toggle (metronome, camera): right-click,
 * the keyboard's menu key or a touch long-press opens it; Escape or a press
 * elsewhere closes it and gives focus back.
 *
 * Render the popover in a portal with `menuRef` and `position` while `position`
 * is set. Spread `triggerProps` on the element around the button, and skip the
 * button's click when `consumeLongPress()` is true.
 */
export function useTriggerMenu() {
  const triggerRef = useRef<HTMLDivElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const press = useRef<{
    timer: ReturnType<typeof setTimeout> | null
    x: number
    y: number
    fired: boolean
  }>({ timer: null, x: 0, y: 0, fired: false })

  const [anchor, setAnchor] = useState<ContextMenuAnchor | null>(null)
  const [position, setPosition] = useState<ContextMenuAnchor | null>(null)
  const open = anchor !== null

  const clearLongPress = useCallback(() => {
    if (press.current.timer !== null) clearTimeout(press.current.timer)
    press.current.timer = null
  }, [])
  useEffect(() => clearLongPress, [clearLongPress])

  const close = useCallback(() => {
    setAnchor(null)
    setPosition(null)
  }, [])

  const openAt = (at: ContextMenuAnchor) => {
    setAnchor(at)
    setPosition(at)
  }

  const openBelowTrigger = () => {
    const rect = triggerRef.current?.getBoundingClientRect()
    openAt(rect ? { x: rect.left, y: rect.bottom + 6 } : { x: 8, y: 48 })
  }

  useLayoutEffect(() => {
    const el = menuRef.current
    if (!anchor || !el) return
    setPosition(
      clampMenuPosition(
        anchor,
        { width: el.offsetWidth, height: el.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
      ),
    )
  }, [anchor])

  useEffect(() => {
    if (!open) return
    const restore = document.activeElement
    menuRef.current
      ?.querySelector<HTMLElement>('[role="slider"], input, button:not(:disabled)')
      ?.focus()
    return () => {
      if (restore instanceof HTMLElement && restore.isConnected) {
        restore.focus({ preventScroll: true })
      }
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      // Prevented: a control inside (an open select) already used it.
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      e.stopPropagation()
      close()
    }
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null
      if (!target) return
      if (menuRef.current?.contains(target) || triggerRef.current?.contains(target)) return
      close()
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [open, close])

  const triggerProps = {
    onPointerDown: (e: ReactPointerEvent) => {
      if (e.pointerType !== 'touch') return
      clearLongPress()
      press.current = {
        x: e.clientX,
        y: e.clientY,
        fired: false,
        timer: setTimeout(() => {
          press.current.timer = null
          press.current.fired = true
          openBelowTrigger()
        }, LONG_PRESS_MS),
      }
    },
    onPointerMove: (e: ReactPointerEvent) => {
      const { timer, x, y } = press.current
      if (timer !== null && Math.hypot(e.clientX - x, e.clientY - y) > LONG_PRESS_SLOP_PX) {
        clearLongPress()
      }
    },
    onPointerUp: clearLongPress,
    onPointerCancel: clearLongPress,
    onContextMenu: (e: MouseEvent) => {
      e.preventDefault()
      // The keyboard's menu key has no pointer position.
      if (e.clientX === 0 && e.clientY === 0) openBelowTrigger()
      else openAt({ x: e.clientX, y: e.clientY })
    },
  }

  /** True once after a long-press opened the menu, so its click isn't a toggle. */
  const consumeLongPress = () => {
    const { fired } = press.current
    press.current.fired = false
    return fired
  }

  return { triggerRef, menuRef, position, close, triggerProps, consumeLongPress }
}
