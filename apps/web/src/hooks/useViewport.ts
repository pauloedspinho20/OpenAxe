import { useSyncExternalStore } from 'react'

export const BREAKPOINTS = {
  xxs: 320,
  xs: 520,
  sm: 640,
  md: 720,
  lg: 920,
  xl: 1200,
  xxl: 1600,
} as const

export const MOBILE_BREAKPOINT = BREAKPOINTS.lg

/** Subscribe safely to `window.matchMedia(query)` without effect-time setState. */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {}
      const mql = window.matchMedia(query)
      mql.addEventListener('change', onChange)
      return () => mql.removeEventListener('change', onChange)
    },
    () => {
      if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
      return window.matchMedia(query).matches
    },
    () => false,
  )
}

/** True when the viewport width is at or below `breakpoint` px (defaults to `--mw-lg` = 920px). */
export function useIsMobile(breakpoint: number = MOBILE_BREAKPOINT): boolean {
  return useMediaQuery(`(max-width: ${breakpoint}px)`)
}

/** True on phones, where RIG fits the whole grid between its rails instead of scrolling the page. */
export function useIsPhone(): boolean {
  return useIsMobile(BREAKPOINTS.sm)
}

/** True when the primary input device is a coarse pointer (touchscreen). */
export function useIsCoarsePointer(): boolean {
  return useMediaQuery('(pointer: coarse)')
}

/** Common responsive viewport flags aligned with `design-tokens.json` breakpoints. */
export function useViewport() {
  const isSmallPhone = useIsMobile(BREAKPOINTS.sm)
  const isMobile = useIsMobile(MOBILE_BREAKPOINT)
  const isNarrow = useIsMobile(BREAKPOINTS.lg)
  const isCoarse = useIsCoarsePointer()
  return { isSmallPhone, isMobile, isNarrow, isCoarse }
}
