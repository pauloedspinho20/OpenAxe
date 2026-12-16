import { useLayoutEffect, useRef, useState } from 'react'

const EXIT_FALLBACK_MS = 400

function collectOwnAnimations(elements: readonly (HTMLElement | null)[]): Animation[] {
  const animations: Animation[] = []
  for (const el of elements) {
    if (!el || typeof el.getAnimations !== 'function') continue
    if (typeof getComputedStyle === 'function') {
      // Force style recalc so transitions triggered by `data-closing="true"`
      // are active before querying `getAnimations()`.
      void getComputedStyle(el).opacity
      void getComputedStyle(el).translate
    }
    for (const anim of el.getAnimations()) {
      const iterations = anim.effect?.getComputedTiming?.()?.iterations
      if (iterations === Infinity) continue
      animations.push(anim)
    }
  }
  return animations
}

export interface AnimatedPresence<
  THost extends HTMLElement = HTMLDivElement,
  TPanel extends HTMLElement = HTMLDivElement,
> {
  hostRef: React.RefObject<THost | null>
  panelRef: React.RefObject<TPanel | null>
  rendered: boolean
  closing: boolean
}

/**
 * Keeps an open/closed overlay mounted while its CSS exit transition runs,
 * listening only to animations on `hostRef` and `panelRef` (never subtrees)
 * so descendant spinners or meters cannot stall unmount.
 */
export function useAnimatedPresence<
  THost extends HTMLElement = HTMLDivElement,
  TPanel extends HTMLElement = HTMLDivElement,
>(open: boolean): AnimatedPresence<THost, TPanel> {
  const hostRef = useRef<THost | null>(null)
  const panelRef = useRef<TPanel | null>(null)
  const [rendered, setRendered] = useState(open)

  if (open && !rendered) {
    setRendered(true)
  }

  const closing = !open && rendered

  useLayoutEffect(() => {
    if (!closing) return

    const animations = collectOwnAnimations([hostRef.current, panelRef.current])
    if (animations.length === 0) {
      setRendered(false)
      return
    }

    let cancelled = false
    const finish = () => {
      if (!cancelled) setRendered(false)
    }

    const timer = window.setTimeout(finish, EXIT_FALLBACK_MS)
    void Promise.allSettled(animations.map((a) => a.finished)).then(() => {
      window.clearTimeout(timer)
      finish()
    })

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [closing])

  return {
    hostRef,
    panelRef,
    rendered: open || rendered,
    closing,
  }
}
