import { useEffect, useRef, useState } from 'react'

/** Work shorter than this shows no loading state at all. */
export const LOADING_DELAY_MS = 200
/** Once shown, a loading state stays at least this long. */
export const LOADING_MIN_MS = 400

/**
 * Keeps a loading state from flashing. Returns what to show: null until `value`
 * has been set for `LOADING_DELAY_MS`, and the last value for at least
 * `LOADING_MIN_MS` once shown. A value already set on mount shows at once.
 */
export function useSettledLoading<T>(value: T | null | undefined): T | null {
  const active = value != null
  const [shown, setShown] = useState(active)
  const [last, setLast] = useState<T | null>(value ?? null)
  const shownAt = useRef(0)

  if (value != null && value !== last) setLast(value)

  useEffect(() => {
    if (shown) shownAt.current = performance.now()
  }, [shown])

  useEffect(() => {
    if (active === shown) return
    const wait = active
      ? LOADING_DELAY_MS
      : Math.max(0, LOADING_MIN_MS - (performance.now() - shownAt.current))
    const timer = setTimeout(() => setShown(active), wait)
    return () => clearTimeout(timer)
  }, [active, shown])

  return shown ? (value ?? last) : null
}
