import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { EffectParams } from '../../../engine/blocks/Block'
import { COMP_BANDS, getParamSchema } from '../../../effects/paramSchema'
import { onFrame } from '../../../hooks/frameLoop'
import { useViewActive } from '../../../hooks/viewActive'
import { dbToY, hzToX, xToHz, MAX_DB, MIN_DB } from '../BlockSpectrum/spectrumMath'
import { responseDb } from './bandMath'
import styles from './BandCurve.module.css'

interface Props {
  values: EffectParams
  setParam: (key: string, value: number) => void
  /** Each band's gain reduction right now, low to high, in dB (0 or below). Empty: none. */
  reductions: () => readonly number[]
}

/** Full scale of the gain curve, either side of 0 dB. Thresholds use the spectrum's own scale. */
const RANGE_DB = 24
const POINTS = 160
const FREQUENCIES = Array.from({ length: POINTS + 1 }, (_, i) => xToHz(i / POINTS))
/** Where the split handles sit, clear of the frequency labels under them. */
const SPLIT_Y = 0.86
/** How far into its band a handle stands, so that a threshold and a gain do not overlap. */
const THRESHOLD_AT = 0.22
const GAIN_AT = 0.6
/** Gain drags this close to 0 dB land on it. */
const SNAP_DB = 0.4
/** The shown reduction moves this much of the way to the reading each frame. */
const EASE = 0.35

const NAMES = { low: 'Low', mid: 'Mid', high: 'High' } as const
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))
const gainToY = (db: number) => (RANGE_DB - db) / (2 * RANGE_DB)
const roundHz = (hz: number) => (hz < 1000 ? Math.round(hz) : Math.round(hz / 10) * 10)
const fmtHz = (hz: number) =>
  hz >= 1000 ? `${Number((hz / 1000).toFixed(2))} kHz` : `${Math.round(hz)} Hz`
const fmtDb = (db: number, signed = false) => `${signed && db > 0 ? '+' : ''}${db.toFixed(1)} dB`

/** One draggable handle. It moves one param, along one axis. */
interface Handle {
  key: string
  name: string
  mark: string
  kind: 'split' | 'threshold' | 'gain'
  value: number
  text: string
  x: number
  y: number
  off?: boolean
}

/** The curve's points, as an SVG path. */
function curvePath(split: readonly [number, number], bandDb: readonly number[], mix: number) {
  return FREQUENCIES.map((hz, i) => {
    const y = gainToY(responseDb(hz, split[0], split[1], bandDb, mix))
    return `${i ? 'L' : 'M'}${(i / POINTS).toFixed(4)},${clamp(y, -0.1, 1.1).toFixed(4)}`
  }).join('')
}

/**
 * The multiband compressor's three bands, drawn over a spectrum: drag the splits, each band's
 * threshold and its gain. The line is what the block does to the sound right now, and the
 * red under it is how much each band is turned down. Fills its positioned parent.
 */
export function BandCurve({ values, setParam, reductions }: Props) {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const liveRef = useRef<SVGPathElement | null>(null)
  const fillRef = useRef<SVGPathElement | null>(null)
  const readingRefs = useRef<Array<HTMLSpanElement | null>>([])
  const drag = useRef<{ key: string; from: number; at: number } | null>(null)
  const [activeKey, setActiveKey] = useState<string | null>(null)
  const active = useViewActive()

  const fields = new Map(getParamSchema('multiband-compressor', values).map((f) => [f.key, f]))
  const num = (key: string) => {
    const value = values[key] ?? fields.get(key)?.defaultValue
    return typeof value === 'number' ? value : 0
  }
  const splits: [number, number] = [num('low_split'), num('high_split')]
  const gains = COMP_BANDS.map((band) => num(`${band}_gain`))
  const mix = num('mix')
  const edges = [0, hzToX(splits[0]), hzToX(splits[1]), 1]
  const staticPath = curvePath(splits, gains, mix)

  const handles: Handle[] = [
    ...COMP_BANDS.flatMap((band, i): Handle[] => {
      const left = edges[i]!
      const width = edges[i + 1]! - left
      const threshold = num(`${band}_threshold`)
      const off = num(`${band}_on`) < 0.5
      return [
        {
          key: `${band}_threshold`,
          name: `${NAMES[band]} threshold`,
          mark: 'T',
          kind: 'threshold',
          value: threshold,
          text: off ? `${fmtDb(threshold)}, band off` : fmtDb(threshold),
          x: left + width * THRESHOLD_AT,
          y: dbToY(threshold),
          off,
        },
        {
          key: `${band}_gain`,
          name: `${NAMES[band]} gain`,
          mark: NAMES[band][0]!,
          kind: 'gain',
          value: gains[i]!,
          text: fmtDb(gains[i]!, true),
          x: left + width * GAIN_AT,
          y: gainToY(gains[i]!),
        },
      ]
    }),
    ...(['low_split', 'high_split'] as const).map((key, i): Handle => ({
      key,
      name: i ? 'High split' : 'Low split',
      mark: '',
      kind: 'split',
      value: splits[i]!,
      text: fmtHz(splits[i]!),
      x: edges[i + 1]!,
      y: SPLIT_Y,
    })),
  ]

  // Redrawn on every frame, so it goes straight to the DOM rather than through React.
  const drawRef = useRef<(shown: readonly number[]) => void>(() => {})
  drawRef.current = (shown) => {
    const live = curvePath(
      splits,
      gains.map((gain, i) => gain + (shown[i] ?? 0)),
      mix,
    )
    liveRef.current?.setAttribute('d', live)
    // Down the live line, and back along the one without compression.
    const back = staticPath.slice(1).split('L').reverse().join('L')
    fillRef.current?.setAttribute('d', `${live}L${back}Z`)
    readingRefs.current.forEach((el, i) => {
      const text = Math.abs(shown[i] ?? 0).toFixed(1)
      if (el) el.textContent = text === '0.0' ? text : `−${text}`
    })
  }
  const reductionsRef = useRef(reductions)
  reductionsRef.current = reductions
  useEffect(() => {
    const shown = [0, 0, 0]
    drawRef.current(shown)
    if (!active) return
    return onFrame(() => {
      const now = reductionsRef.current()
      for (let i = 0; i < shown.length; i++) {
        shown[i] = shown[i]! + ((now[i] ?? 0) - shown[i]!) * EASE
        if (shown[i]! > -0.02) shown[i] = 0
      }
      drawRef.current(shown)
    })
  }, [active])

  const write = (handle: Handle, value: number) => {
    const field = fields.get(handle.key)
    if (field?.control !== 'knob') return
    const next = clamp(value, field.min, field.max)
    if (next !== handle.value) setParam(handle.key, next)
  }
  const reset = (handle: Handle) => {
    const value = fields.get(handle.key)?.defaultValue
    if (typeof value === 'number') write(handle, value)
  }

  const onPointerDown = (handle: Handle) => (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return
    e.currentTarget.setPointerCapture?.(e.pointerId)
    drag.current = {
      key: handle.key,
      from: handle.value,
      at: handle.kind === 'split' ? e.clientX : e.clientY,
    }
    setActiveKey(handle.key)
  }
  const onPointerMove = (handle: Handle) => (e: PointerEvent<HTMLElement>) => {
    const start = drag.current
    const box = rootRef.current?.getBoundingClientRect()
    if (start?.key !== handle.key || !box?.width || !box.height) return
    if (handle.kind === 'split') {
      write(handle, roundHz(xToHz(hzToX(start.from) + (e.clientX - start.at) / box.width)))
      return
    }
    const span = handle.kind === 'gain' ? 2 * RANGE_DB : MAX_DB - MIN_DB
    const db = start.from - ((e.clientY - start.at) / box.height) * span
    if (handle.kind === 'gain') {
      write(handle, Math.abs(db) < SNAP_DB ? 0 : Number(db.toFixed(1)))
    } else write(handle, Math.round(db))
  }
  const endDrag = () => {
    drag.current = null
  }

  const onKeyDown = (handle: Handle) => (e: KeyboardEvent) => {
    const step = {
      ArrowUp: 1,
      ArrowRight: 1,
      ArrowDown: -1,
      ArrowLeft: -1,
      PageUp: 6,
      PageDown: -6,
    }[e.key]
    if (step && handle.kind === 'split') {
      write(handle, roundHz(handle.value * 2 ** (step / 12)))
    } else if (step) {
      write(handle, handle.value + step * (handle.kind === 'gain' ? 0.5 : 1))
    } else if (e.key === 'Delete' || e.key === 'Backspace') reset(handle)
    else return
    e.preventDefault()
  }

  const shownHandle = handles.find((h) => h.key === activeKey)

  return (
    <div
      ref={rootRef}
      className={styles.root}
      role="group"
      aria-label="Compressor bands"
      data-tour="band-curve"
    >
      <svg className={styles.plot} viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden>
        <line x1={0} x2={1} y1={gainToY(0)} y2={gainToY(0)} className={styles.zero} />
        {COMP_BANDS.map((band, i) => {
          const y = dbToY(num(`${band}_threshold`))
          return (
            <line
              key={band}
              x1={edges[i]}
              x2={edges[i + 1]}
              y1={y}
              y2={y}
              className={`${styles.threshold} ${num(`${band}_on`) < 0.5 ? styles.off : ''}`}
            />
          )
        })}
        {[1, 2].map((i) => (
          <line key={i} x1={edges[i]} x2={edges[i]} y1={0} y2={1} className={styles.split} />
        ))}
        <path ref={fillRef} className={styles.reduction} />
        <path d={staticPath} className={styles.static} />
        <path ref={liveRef} className={styles.live} />
      </svg>
      {[12, -12].map((db) => (
        <span
          key={db}
          className={styles.scale}
          style={{ top: `${gainToY(db) * 100}%` }}
          aria-hidden
        >
          {db > 0 ? `+${db}` : db}
        </span>
      ))}
      {COMP_BANDS.map((band, i) => {
        const off = num(`${band}_on`) < 0.5
        return (
          <span
            key={band}
            className={`${styles.band} ${off ? styles.off : ''}`}
            style={{
              left: `${edges[i]! * 100}%`,
              width: `${(edges[i + 1]! - edges[i]!) * 100}%`,
            }}
            aria-hidden
          >
            {NAMES[band]}{' '}
            {off ? (
              'off'
            ) : (
              <span
                className={styles.reading}
                ref={(el) => {
                  readingRefs.current[i] = el
                }}
              />
            )}
          </span>
        )
      })}
      {shownHandle && (
        <span className={styles.readout} aria-hidden>
          {shownHandle.name}: {shownHandle.text}
        </span>
      )}
      {handles.map((handle) => {
        const field = fields.get(handle.key)
        const range = field?.control === 'knob' ? field : { min: 0, max: 0 }
        return (
          <button
            key={handle.key}
            type="button"
            role="slider"
            className={`${styles.node} ${styles[handle.kind]} ${handle.off ? styles.off : ''}`}
            style={{
              ['--x' as string]: `${handle.x * 100}%`,
              ['--y' as string]: `${handle.y * 100}%`,
            }}
            aria-label={handle.name}
            aria-orientation={handle.kind === 'split' ? 'horizontal' : 'vertical'}
            aria-valuemin={range.min}
            aria-valuemax={range.max}
            aria-valuenow={handle.value}
            aria-valuetext={handle.text}
            onPointerDown={onPointerDown(handle)}
            onPointerMove={onPointerMove(handle)}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onPointerEnter={() => {
              if (!drag.current) setActiveKey(handle.key)
            }}
            onPointerLeave={() => {
              if (!drag.current) setActiveKey(null)
            }}
            onFocus={() => setActiveKey(handle.key)}
            onBlur={() => setActiveKey(null)}
            onDoubleClick={() => reset(handle)}
            onKeyDown={onKeyDown(handle)}
          >
            <span className={styles.dot}>{handle.mark}</span>
          </button>
        )
      })}
    </div>
  )
}
