import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { EffectParams } from '../../../engine/blocks/Block'
import { useEqResponse } from '../../../effects/eqResponse'
import { EQ_GRAPHIC_BANDS, getParamSchema } from '../../../effects/paramSchema'
import { hzToX, xToHz } from '../BlockSpectrum/spectrumMath'
import styles from './EqCurve.module.css'

interface Props {
  values: EffectParams
  setParam: (key: string, value: number) => void
  /** The rate the engine runs at: filters near the top of the range depend on it. */
  sampleRate: number
}

/** Full scale of the plot, either side of 0 dB: a little past a band's own +/-15. */
const RANGE_DB = 18
const GRID_DB = [-12, -6, 0, 6, 12]
const POINTS = 240
const FREQUENCIES = Float32Array.from({ length: POINTS + 1 }, (_, i) => xToHz(i / POINTS))
/** The cuts have no gain, so their handles get a row of their own, clear of the bands. */
const CUT_ROW_DB = -14
/** Drags this close to 0 dB land on it. */
const SNAP_DB = 0.3

const yOf = (db: number) => (RANGE_DB - db) / (2 * RANGE_DB)
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))
const roundHz = (hz: number) => (hz < 1000 ? Math.round(hz) : Math.round(hz / 10) * 10)
const round = (v: number, digits: number) => Number(v.toFixed(digits))
const fmtHz = (hz: number) => (hz >= 1000 ? `${round(hz / 1000, 2)} kHz` : `${Math.round(hz)} Hz`)
const fmtDb = (db: number) => `${db > 0 ? '+' : ''}${db.toFixed(1)} dB`

/** One draggable handle. A missing key means that direction is fixed. */
interface EqNode {
  id: string
  name: string
  mark: string
  hz: number
  db: number
  freqKey?: string
  gainKey?: string
  qKey?: string
  /** A cut filter rather than a band. */
  cut?: boolean
}

function nodesFor(values: EffectParams): EqNode[] {
  const fields = new Map(getParamSchema('eq', values).map((f) => [f.key, f]))
  const num = (key: string) => {
    const value = values[key] ?? fields.get(key)?.defaultValue
    return typeof value === 'number' ? value : 0
  }
  const bands: EqNode[] =
    values.mode === 'graphic'
      ? EQ_GRAPHIC_BANDS.map((b) => ({
          id: b.key,
          name: `${fmtHz(b.hz)} band`,
          mark: '',
          hz: b.hz,
          db: num(b.key),
          gainKey: b.key,
        }))
      : [0, 1, 2, 3].map((i) => {
          const notch = values[`band${i}_type`] === 'notch' // has no gain to drag
          return {
            id: `band${i}`,
            name: `Band ${i + 1}`,
            mark: String(i + 1),
            hz: num(`band${i}_frequency`),
            db: notch ? 0 : num(`band${i}_gain`),
            freqKey: `band${i}_frequency`,
            ...(notch ? {} : { gainKey: `band${i}_gain` }),
            qKey: `band${i}_q`,
          }
        })
  return [
    { id: 'low_cut', name: 'High-pass filter', mark: 'HP', freqKey: 'low_cut' },
    { id: 'high_cut', name: 'Low-pass filter', mark: 'LP', freqKey: 'high_cut' },
  ]
    .map((cut): EqNode => ({ ...cut, cut: true, hz: num(cut.freqKey), db: CUT_ROW_DB }))
    .concat(bands)
}

/**
 * The EQ's response with a handle per band: drag sideways for frequency, up and down
 * for gain, scroll for Q. Fills its positioned parent, so it can sit over a spectrum.
 */
export function EqCurve({ values, setParam, sampleRate }: Props) {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const drag = useRef<{ id: string; x: number; y: number; hz: number; db: number } | null>(null)
  const [activeId, setActiveId] = useState<string | null>(null)
  const response = useEqResponse(values, sampleRate, FREQUENCIES)

  const fields = new Map(getParamSchema('eq', values).map((f) => [f.key, f]))
  const nodes = nodesFor(values)
  const numberOf = (key: string) => {
    const value = values[key] ?? fields.get(key)?.defaultValue
    return typeof value === 'number' ? value : 0
  }
  const write = (key: string | undefined, value: number) => {
    const field = key ? fields.get(key) : undefined
    if (!key || field?.control !== 'knob') return
    setParam(key, clamp(value, field.min, field.max))
  }
  const reset = (node: EqNode) => {
    const key = node.gainKey ?? node.freqKey
    const value = key ? fields.get(key)?.defaultValue : undefined
    if (typeof value === 'number') write(key, value)
  }
  const scaleQ = (node: EqNode, factor: number) => {
    if (node.qKey) write(node.qKey, round(numberOf(node.qKey) * factor, 3))
  }

  // React's wheel handler is passive, so it could not stop the dialog scrolling.
  const wheelRef = useRef<(e: WheelEvent) => void>(() => {})
  wheelRef.current = (e) => {
    const id = (e.target as Element).closest<HTMLElement>('[data-node]')?.dataset.node
    const node = nodes.find((n) => n.id === id)
    if (!node?.qKey) return
    e.preventDefault()
    const pixels = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY
    scaleQ(node, 2 ** (-clamp(pixels, -200, 200) / 400))
  }
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const onWheel = (e: WheelEvent) => wheelRef.current(e)
    root.addEventListener('wheel', onWheel, { passive: false })
    return () => root.removeEventListener('wheel', onWheel)
  }, [])

  const onPointerDown = (node: EqNode) => (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return
    e.currentTarget.setPointerCapture?.(e.pointerId)
    drag.current = { id: node.id, x: e.clientX, y: e.clientY, hz: node.hz, db: node.db }
    setActiveId(node.id)
  }
  const onPointerMove = (node: EqNode) => (e: PointerEvent<HTMLElement>) => {
    const from = drag.current
    const box = rootRef.current?.getBoundingClientRect()
    if (from?.id !== node.id || !box?.width || !box.height) return
    if (node.freqKey && e.clientX !== from.x) {
      write(node.freqKey, roundHz(xToHz(hzToX(from.hz) + (e.clientX - from.x) / box.width)))
    }
    if (node.gainKey && e.clientY !== from.y) {
      const db = from.db - ((e.clientY - from.y) / box.height) * 2 * RANGE_DB
      write(node.gainKey, Math.abs(db) < SNAP_DB ? 0 : round(db, 1))
    }
  }
  const endDrag = () => {
    drag.current = null
  }

  const onKeyDown = (node: EqNode) => (e: KeyboardEvent) => {
    const semitone = 2 ** (1 / 12)
    const up = { ArrowUp: 1, ArrowDown: -1 }[e.key]
    const right = { ArrowRight: 1, ArrowLeft: -1 }[e.key]
    const page = { PageUp: 1, PageDown: -1 }[e.key]
    if (up && node.gainKey) write(node.gainKey, round(node.db + up * 0.5, 1))
    else if (right && node.freqKey) {
      // At least 1 Hz, or rounding would pin the handle at the bottom of the range.
      const next = roundHz(node.hz * semitone ** right)
      write(node.freqKey, next === node.hz ? node.hz + right : next)
    } else if (page && node.qKey) scaleQ(node, 1.1 ** page)
    else if (e.key === 'Delete' || e.key === 'Backspace') reset(node)
    else return
    e.preventDefault()
  }

  const describe = (node: EqNode) =>
    [
      fmtHz(node.hz),
      node.gainKey ? fmtDb(node.db) : null,
      node.qKey ? `Q ${numberOf(node.qKey).toFixed(2)}` : null,
    ]
      .filter(Boolean)
      .join(', ')

  // Bands add up, so the total can pass what any one handle shows, or the plot's edge.
  let peak = 0
  response?.forEach((db, i) => {
    if (db > response[peak]!) peak = i
  })
  const active = nodes.find((n) => n.id === activeId)
  const readout = active
    ? `${active.name}: ${describe(active)}`
    : response && response[peak]! > 0.05
      ? `Highest point: ${fmtDb(response[peak]!)} at ${fmtHz(roundHz(FREQUENCIES[peak]!))}`
      : null

  return (
    <div ref={rootRef} className={styles.root} role="group" aria-label="EQ curve">
      <svg className={styles.plot} viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden>
        {GRID_DB.map((db) => (
          <line
            key={db}
            x1={0}
            x2={1}
            y1={yOf(db)}
            y2={yOf(db)}
            className={db === 0 ? styles.zero : styles.grid}
          />
        ))}
        {response && (
          <polyline
            className={styles.line}
            points={Array.from(response, (db, i) =>
              [i / POINTS, clamp(yOf(db), -0.1, 1.1)].map((v) => v.toFixed(4)).join(','),
            ).join(' ')}
          />
        )}
      </svg>
      {[12, 6, -6].map((db) => (
        <span key={db} className={styles.scale} style={{ top: `${yOf(db) * 100}%` }} aria-hidden>
          {db > 0 ? `+${db}` : db}
        </span>
      ))}
      {readout && (
        <span className={styles.readout} aria-hidden>
          {readout}
        </span>
      )}
      {nodes.map((node) => {
        const key = (node.gainKey ?? node.freqKey)!
        const field = fields.get(key)
        const range = field?.control === 'knob' ? field : { min: 0, max: 0 }
        return (
          <button
            key={node.id}
            type="button"
            role="slider"
            data-node={node.id}
            className={`${styles.node} ${node.cut ? styles.cut : ''}`}
            style={{
              ['--x' as string]: `${clamp(hzToX(node.hz), 0, 1) * 100}%`,
              ['--y' as string]: `${yOf(node.db) * 100}%`,
            }}
            aria-label={node.name}
            aria-orientation={node.gainKey ? 'vertical' : 'horizontal'}
            aria-valuemin={range.min}
            aria-valuemax={range.max}
            aria-valuenow={node.gainKey ? node.db : node.hz}
            aria-valuetext={describe(node)}
            onPointerDown={onPointerDown(node)}
            onPointerMove={onPointerMove(node)}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onPointerEnter={() => {
              if (!drag.current) setActiveId(node.id)
            }}
            onPointerLeave={() => {
              if (!drag.current) setActiveId(null)
            }}
            onFocus={() => setActiveId(node.id)}
            onBlur={() => setActiveId(null)}
            onDoubleClick={() => reset(node)}
            onKeyDown={onKeyDown(node)}
          >
            <span className={styles.dot}>{node.mark}</span>
          </button>
        )
      })}
    </div>
  )
}
