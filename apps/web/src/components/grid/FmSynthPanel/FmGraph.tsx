import { useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import styles from './FmGraph.module.css'

export interface FmHandle {
  id: string
  /** 0..1 from the left and from the top. */
  x: number
  y: number
  mark: string
  label: string
  /** Where the pointer is now, as fractions of the graph. */
  onDrag: (x: number, y: number) => void
  /** Arrow keys, in steps; a page key is ten. */
  onStep: (dx: number, dy: number) => void
}

interface Props {
  label: string
  path: string
  /** Dashed lines: a level or a moment to compare with. */
  guides?: string
  handles: readonly FmHandle[]
  children?: ReactNode
}

const STEPS: Record<string, [number, number]> = {
  ArrowUp: [0, 1],
  ArrowDown: [0, -1],
  ArrowRight: [1, 0],
  ArrowLeft: [-1, 0],
  PageUp: [0, 10],
  PageDown: [0, -10],
}

/** A line with points to drag, or to move with the arrow keys. */
export function FmGraph({ label, path, guides, handles, children }: Props) {
  const root = useRef<HTMLDivElement | null>(null)
  const drag = useRef<{ id: string; dx: number; dy: number } | null>(null)

  const at = (e: PointerEvent) => {
    const box = root.current!.getBoundingClientRect()
    return {
      x: (e.clientX - box.left) / (box.width || 1),
      y: (e.clientY - box.top) / (box.height || 1),
    }
  }
  const onPointerDown = (h: FmHandle) => (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return
    e.currentTarget.setPointerCapture?.(e.pointerId)
    const p = at(e)
    drag.current = { id: h.id, dx: h.x - p.x, dy: h.y - p.y }
  }
  const onPointerMove = (h: FmHandle) => (e: PointerEvent<HTMLElement>) => {
    if (drag.current?.id !== h.id) return
    const p = at(e)
    h.onDrag(p.x + drag.current.dx, p.y + drag.current.dy)
  }
  const end = () => {
    drag.current = null
  }
  const onKeyDown = (h: FmHandle) => (e: KeyboardEvent) => {
    const step = STEPS[e.key]
    if (!step) return
    e.preventDefault()
    h.onStep(...step)
  }

  return (
    <div ref={root} className={styles.root} role="group" aria-label={label}>
      <svg className={styles.plot} viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
        {guides && <path className={styles.guide} d={guides} />}
        <path className={styles.area} d={`${path}V1H0Z`} />
        <path className={styles.line} d={path} />
      </svg>
      {children}
      {handles.map((h) => (
        <button
          key={h.id}
          type="button"
          className={styles.node}
          style={{ left: `${h.x * 100}%`, top: `${h.y * 100}%` }}
          aria-label={h.label}
          title={h.label}
          onPointerDown={onPointerDown(h)}
          onPointerMove={onPointerMove(h)}
          onPointerUp={end}
          onPointerCancel={end}
          onKeyDown={onKeyDown(h)}
        >
          <span className={styles.dot}>{h.mark}</span>
        </button>
      ))}
    </div>
  )
}
