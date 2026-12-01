import { BREAKPOINTS, useMediaQuery } from '../hooks/useViewport'

export { useMediaQuery }

/** Narrow viewport breakpoint (tablet/mobile, matches --mw-lg = 920px). */
export function useNarrowViewport(query = `(max-width: ${BREAKPOINTS.lg}px)`): boolean {
  return useMediaQuery(query)
}
