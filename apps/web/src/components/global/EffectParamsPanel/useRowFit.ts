import { useLayoutEffect, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'

export interface RowFit {
  /** Between two controls, in px. */
  gap: number
  /** Of a knob's full diameter. */
  knobScale: number
  /** Selects cut a long value short instead of showing all of it. */
  narrowSelects: boolean
}

/** Loosest first: the gaps close before anything gets smaller. */
export const ROW_FITS: readonly RowFit[] = [
  { gap: 24, knobScale: 1, narrowSelects: false },
  { gap: 16, knobScale: 1, narrowSelects: false },
  { gap: 12, knobScale: 1, narrowSelects: false },
  { gap: 8, knobScale: 1, narrowSelects: false },
  { gap: 8, knobScale: 0.9, narrowSelects: false },
  { gap: 8, knobScale: 0.8, narrowSelects: true },
  { gap: 6, knobScale: 0.7, narrowSelects: true },
  { gap: 4, knobScale: 0.6, narrowSelects: true },
]

/**
 * Picks the loosest of ROW_FITS at which `row`'s children fit beside each
 * other. Steps down before the browser paints, so no wrong size is ever seen.
 *
 * Starts over when `contentKey` or the width of `within` changes. `within` must
 * be an ancestor whose width doesn't depend on the row's, or the two would
 * chase each other. Pass the element from state, not a ref: an ancestor's ref is
 * not set yet when this mounts with it. Without it the row is left at its loosest.
 */
export function useRowFit(
  row: RefObject<HTMLElement | null>,
  within: HTMLElement | null | undefined,
  contentKey: string,
): RowFit {
  const [width, setWidth] = useState(0)
  // Only measured again when this changes, never started over: it follows from the step.
  const [rowWidth, setRowWidth] = useState(0)
  const key = `${width}|${contentKey}`
  const [state, setState] = useState({ key, step: 0 })
  const step = state.key === key ? state.step : 0

  useLayoutEffect(() => {
    const el = row.current
    if (!within || !el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      // Before this frame is painted, or the controls would overlap for one.
      flushSync(() => {
        setWidth(within.clientWidth)
        setRowWidth(el.clientWidth)
      })
    })
    observer.observe(within)
    observer.observe(el)
    return () => observer.disconnect()
  }, [row, within])

  useLayoutEffect(() => {
    const el = row.current
    if (!within || !el || step >= ROW_FITS.length - 1) return
    // Boxes, not scrollWidth: a label may stick out past the last knob.
    const right = Math.max(
      ...Array.from(el.children, (child) => child.getBoundingClientRect().right),
    )
    if (right > el.getBoundingClientRect().right + 1) setState({ key, step: step + 1 })
  }, [row, within, key, step, rowWidth])

  return ROW_FITS[step]!
}
