import { useRef } from 'react'
import { FM_OPERATORS, type FmOperator } from '../../../effects/fmConfig'
import {
  fmAlgorithm,
  fmTargets,
  layoutFmAlgorithm,
  type FmAlgorithm,
} from '../../../effects/fmAlgorithms'
import { useFmLevels, type FmRig } from './useFmEditor'
import styles from './FmAlgorithmDiagram.module.css'

/** One cell of the drawing, in its own units; an operator fills the middle. */
const CELL_X = 30
const CELL_Y = 30
const BOX = 20
/** Room for the line under the carriers, and for a feedback loop at the right. */
const BELOW = 5
const EDGE = 6
/** The most room the diagram takes, in pixels. */
const MAX_WIDTH = 240
const MAX_HEIGHT = 160

function geometry(algorithm: FmAlgorithm) {
  const { at, columns, rows } = layoutFmAlgorithm(algorithm)
  const width = columns * CELL_X + EDGE
  const height = rows * CELL_Y + BELOW
  const centre = (op: FmOperator) => ({
    x: (at[op].x + 0.5) * CELL_X,
    y: (rows - 1 - at[op].row + 0.5) * CELL_Y,
  })
  return { width, height, centre }
}

/** From the bottom of a modulator to the top of its target, square-cornered. */
function cables(algorithm: FmAlgorithm, { width, height, centre }: ReturnType<typeof geometry>) {
  const d: string[] = []
  const half = BOX / 2
  for (const from of FM_OPERATORS) {
    const a = centre(from)
    for (const to of fmTargets(algorithm, from)) {
      const b = centre(to)
      const mid = (a.y + b.y) / 2
      d.push(`M${a.x} ${a.y + half}V${mid}H${b.x}V${b.y - half}`)
    }
  }
  for (const op of algorithm.carriers) {
    const a = centre(op)
    d.push(`M${a.x} ${a.y + half}V${height - 2}`)
  }
  const xs = algorithm.carriers.map((op) => centre(op).x)
  d.push(`M${Math.min(...xs) - half} ${height - 2}H${Math.max(...xs) + half}`)
  const from = centre(algorithm.feedback.from)
  const to = centre(algorithm.feedback.to)
  const right = Math.min(to.x + half + 5, width - 1)
  d.push(`M${from.x} ${from.y + half + 3}H${right}V${to.y - half - 3}H${to.x}`)
  return d.join('')
}

const isCarrier = (algorithm: FmAlgorithm, op: FmOperator) => algorithm.carriers.includes(op)

/** An algorithm as a small picture: squares are heard, circles modulate. */
export function FmAlgorithmIcon({ number }: { number: number }) {
  const algorithm = fmAlgorithm(number)
  const g = geometry(algorithm)
  return (
    <svg className={styles.icon} viewBox={`0 0 ${g.width} ${g.height}`} aria-hidden="true">
      <path className={styles.cables} d={cables(algorithm, g)} />
      {FM_OPERATORS.map((op) => {
        const { x, y } = g.centre(op)
        const carrier = isCarrier(algorithm, op)
        return (
          <g key={op}>
            <rect
              className={carrier ? styles.iconCarrier : styles.iconModulator}
              x={x - BOX / 2}
              y={y - BOX / 2}
              width={BOX}
              height={BOX}
              rx={carrier ? 2 : BOX / 2}
            />
            <text
              className={carrier ? styles.iconCarrierText : styles.iconText}
              x={x}
              y={y + 4.2}
              textAnchor="middle"
            >
              {op}
            </text>
          </g>
        )
      })}
    </svg>
  )
}

interface Props {
  algorithm: number
  /** Operators that are switched off. */
  off: ReadonlySet<FmOperator>
  selected?: FmOperator | undefined
  onSelect: (op: FmOperator) => void
  active: boolean
  blockId: string | null
  rig: FmRig | null
}

/**
 * The algorithm with a button for every operator, filling up with how loud it is.
 * Carriers are square and stand on the output line; modulators are round.
 */
export function FmAlgorithmDiagram({
  algorithm: number,
  off,
  selected,
  onSelect,
  active,
  blockId,
  rig,
}: Props) {
  const algorithm = fmAlgorithm(number)
  const g = geometry(algorithm)
  const scale = Math.min(MAX_WIDTH / g.width, MAX_HEIGHT / g.height, 1.9)
  const fills = useRef<Partial<Record<FmOperator, HTMLSpanElement | null>>>({})
  useFmLevels(active, blockId, rig, (levels) => {
    for (const op of FM_OPERATORS) {
      const fill = fills.current[op]
      if (fill) fill.style.transform = `scaleY(${(levels[op - 1] ?? 0).toFixed(3)})`
    }
  })

  return (
    <div
      className={styles.diagram}
      style={{ inlineSize: g.width * scale, blockSize: g.height * scale }}
      role="group"
      aria-label={`Algorithm ${number}`}
    >
      <svg className={styles.wires} viewBox={`0 0 ${g.width} ${g.height}`} aria-hidden="true">
        <path className={styles.cables} d={cables(algorithm, g)} />
      </svg>
      {FM_OPERATORS.map((op) => {
        const { x, y } = g.centre(op)
        const carrier = isCarrier(algorithm, op)
        const targets = fmTargets(algorithm, op).join(' and ')
        const role = carrier ? 'heard' : `modulates ${targets}`
        return (
          <button
            key={op}
            type="button"
            className={`${styles.op} ${carrier ? styles.carrier : styles.modulator} ${off.has(op) ? styles.off : ''}`}
            style={{
              left: `${((x - BOX / 2) / g.width) * 100}%`,
              top: `${((y - BOX / 2) / g.height) * 100}%`,
              width: `${(BOX / g.width) * 100}%`,
              height: `${(BOX / g.height) * 100}%`,
            }}
            aria-label={`Operator ${op}, ${role}${off.has(op) ? ', off' : ''}`}
            title={`Operator ${op}: ${role}`}
            {...(selected !== undefined && { 'aria-pressed': selected === op })}
            onClick={() => onSelect(op)}
          >
            <span
              ref={(el) => {
                fills.current[op] = el
              }}
              className={styles.fill}
            />
            <span className={styles.number}>{op}</span>
          </button>
        )
      })}
    </div>
  )
}
