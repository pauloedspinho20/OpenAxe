import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { EdgeInstance } from '../../../state/graphStore'
import { jackElementId } from '../jackId'
import { onGlideFrame } from '../glide'
import styles from './CableLayer.module.css'

interface Point {
  x: number
  y: number
}

export interface DragPreview {
  fromJackId: string
  clientX: number
  clientY: number
}

export interface CableLayerProps {
  edges: EdgeInstance[]
  /**
   * Any value that changes when block positions/count change - drives a recompute.
   * Cables of a moving block follow it by themselves.
   */
  recomputeKey: unknown
  dragPreview: DragPreview | null
  pendingConnection?: { fromJackId: string; toJackId: string } | null
  /** When true cables curve vertically (mobile top→bottom), otherwise horizontally (desktop). */
  vertical?: boolean
  /** The phone grid: rows are close together, and cables are changed in cable mode, not by a tap. */
  compact?: boolean
  /** Cables that run along their row and bend only at one end, by edge id. */
  bends?: ReadonlyMap<string, 'start' | 'end'> | undefined
  /** Cables to draw dimmed, by edge id. */
  mutedEdges?: ReadonlySet<string> | undefined
  /** Called when the user clicks one of the drawn cables to unhook it. Left out, they are only shown. */
  onDisconnect?: ((edgeId: string) => void) | undefined
}

/** How far from its end a cable with a bend leaves its row. */
const BEND_PX = 26

function cablePath(from: Point, to: Point, vertical = false, compact = false): string {
  if (vertical) {
    const dy = Math.abs(to.y - from.y)
    const d = compact ? dy / 2 : Math.max(24, dy / 2)
    return `M ${from.x} ${from.y} C ${from.x} ${from.y + d}, ${to.x} ${to.y - d}, ${to.x} ${to.y}`
  }
  const dx = Math.abs(to.x - from.x)
  const d = Math.max(24, dx / 2)
  return `M ${from.x} ${from.y} C ${from.x + d} ${from.y}, ${to.x - d} ${to.y}, ${to.x} ${to.y}`
}

/** A cable that stays in its row and changes rows only at one end, so it passes no other block. */
function bentCablePath(from: Point, to: Point, end: 'start' | 'end', vertical: boolean): string {
  const along = vertical ? 'y' : 'x'
  const length = to[along] - from[along]
  if (length <= BEND_PX) return cablePath(from, to, vertical, true)
  const turn =
    end === 'end'
      ? { ...from, [along]: to[along] - BEND_PX }
      : { ...to, [along]: from[along] + BEND_PX }
  return end === 'end'
    ? `M ${from.x} ${from.y} L ${cablePath(turn, to, vertical, true).slice(2)}`
    : `${cablePath(from, turn, vertical, true)} L ${to.x} ${to.y}`
}

/**
 * Marks the element whose jacks a CableLayer inside it connects. A preview of a rig can hold
 * the same block ids as the live grid behind it, so each looks for jacks in its own root.
 */
export const CABLE_ROOT_ATTR = 'data-cable-root'

/**
 * Purely presentational SVG overlay: draws one bezier cable per store edge
 * plus a live preview while a new one is being dragged. Jack positions are
 * measured from the real DOM elements BlockCard/GridEditor render
 * (`data-jack-id`) - there's no separate coordinate model to keep in sync.
 * All pointer interaction (drag-to-connect) is owned by GridEditor, which is
 * the nearest common ancestor of both the jacks and this layer.
 */
export function CableLayer({
  edges,
  recomputeKey,
  dragPreview,
  pendingConnection,
  vertical = false,
  compact = false,
  bends,
  mutedEdges,
  onDisconnect,
}: CableLayerProps) {
  const svgRef = useRef<SVGSVGElement>(null)
  const [paths, setPaths] = useState<Array<{ id: string; d: string }>>([])
  const [previewD, setPreviewD] = useState<string | null>(null)
  const [pendingD, setPendingD] = useState<string | null>(null)

  const pointFor = useCallback((elementId: string) => {
    const svg = svgRef.current
    const root = svg?.closest(`[${CABLE_ROOT_ATTR}]`) ?? document
    const el = root.querySelector(`[data-jack-id="${elementId}"]`)
    if (!svg || !el) return null
    const containerRect = svg.getBoundingClientRect()
    const r = el.getBoundingClientRect()
    return {
      x: r.left + r.width / 2 - containerRect.left,
      y: r.top + r.height / 2 - containerRect.top,
    }
  }, [])

  const recompute = useCallback(() => {
    const next: Array<{ id: string; d: string }> = []
    for (const edge of edges) {
      const from = pointFor(jackElementId(edge.from.blockId, 'out', edge.from.port))
      const to = pointFor(jackElementId(edge.to.blockId, 'in', edge.to.port))
      if (!from || !to) continue
      const bend = bends?.get(edge.id)
      const d = bend
        ? bentCablePath(from, to, bend, vertical)
        : cablePath(from, to, vertical, compact)
      next.push({ id: edge.id, d })
    }
    setPaths((prev) => {
      if (
        prev.length === next.length &&
        prev.every((p, i) => p.id === next[i]!.id && p.d === next[i]!.d)
      ) {
        return prev
      }
      return next
    })
  }, [edges, pointFor, vertical, compact, bends])

  useLayoutEffect(() => {
    recompute()
  }, [recompute, recomputeKey])

  // In the same frame as the block, or its cables would trail behind it.
  useEffect(() => onGlideFrame(() => flushSync(recompute)), [recompute])

  useEffect(() => {
    const svg = svgRef.current
    if (!svg?.parentElement) return
    window.addEventListener('resize', recompute)
    // The phone's rails stay put while the grid scrolls between them.
    const scroller = compact ? svg.closest('[data-grid-scroller]') : null
    scroller?.addEventListener('scroll', recompute, { passive: true })
    if (typeof ResizeObserver === 'undefined') {
      return () => {
        window.removeEventListener('resize', recompute)
        scroller?.removeEventListener('scroll', recompute)
      }
    }
    const ro = new ResizeObserver(recompute)
    ro.observe(svg.parentElement)
    return () => {
      ro.disconnect()
      scroller?.removeEventListener('scroll', recompute)
      window.removeEventListener('resize', recompute)
    }
  }, [recompute, compact])

  useLayoutEffect(() => {
    if (!dragPreview) {
      setPreviewD(null)
      return
    }
    const svg = svgRef.current
    const from = pointFor(dragPreview.fromJackId)
    if (!svg || !from) return
    const rect = svg.getBoundingClientRect()
    setPreviewD(
      cablePath(
        from,
        { x: dragPreview.clientX - rect.left, y: dragPreview.clientY - rect.top },
        vertical,
      ),
    )
  }, [dragPreview, pointFor, vertical])

  useLayoutEffect(() => {
    if (!pendingConnection) {
      setPendingD(null)
      return
    }
    const from = pointFor(pendingConnection.fromJackId)
    const to = pointFor(pendingConnection.toJackId)
    if (!from || !to) {
      setPendingD(null)
      return
    }
    setPendingD(cablePath(from, to, vertical, compact))
  }, [pendingConnection, pointFor, recomputeKey, vertical, compact])

  return (
    <svg
      ref={svgRef}
      className={`${styles.svg} ${compact ? styles.compact : ''}`}
      aria-hidden="true"
    >
      {paths.map((p) => (
        <g key={p.id}>
          <path
            className={[
              styles.cable,
              onDisconnect ? '' : styles.fixed,
              mutedEdges?.has(p.id) ? styles.muted : '',
            ]
              .filter(Boolean)
              .join(' ')}
            d={p.d}
            onClick={
              onDisconnect &&
              ((e) => {
                e.stopPropagation()
                onDisconnect(p.id)
              })
            }
          />
        </g>
      ))}
      {previewD && <path className={styles.cablePreview} d={previewD} />}
      {pendingD && (
        <path className={`${styles.cablePreview} ${styles.cablePending}`} d={pendingD} />
      )}
    </svg>
  )
}
