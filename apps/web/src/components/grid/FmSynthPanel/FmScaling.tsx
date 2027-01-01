import { breakPointNote } from '../../../effects/fmConfig'
import { fmLevelScaling, type FmCurve } from './levelScaling'
import { FmGraph, type FmHandle } from './FmGraph'

/** The keyboard the graph spans, in MIDI notes: as far as a break point goes. */
const LOW = 21
const HIGH = 120
const POINTS = 99
/** What the graph shows, either side of no change, in steps of 0.75 dB. */
const RANGE = 99
const MAX = 99

interface Props {
  label: string
  breakPoint: number
  leftDepth: number
  rightDepth: number
  leftCurve: FmCurve
  rightCurve: FmCurve
  onChange: (change: { breakPoint?: number; leftDepth?: number; rightDepth?: number }) => void
}

const clamp = (v: number) => Math.round(Math.min(MAX, Math.max(0, v)))

/** How loud the operator is along the keyboard: drag the break point, and the depth at each end. */
export function FmScaling(props: Props) {
  const { label, breakPoint, leftDepth, rightDepth, leftCurve, rightCurve, onChange } = props
  const y = (note: number) => {
    const change = fmLevelScaling(note, props)
    return Math.min(1, Math.max(0, 0.5 - change / (2 * RANGE)))
  }
  const path = Array.from({ length: POINTS + 1 }, (_, i) => {
    const t = i / POINTS
    return `${i ? 'L' : 'M'}${t.toFixed(4)} ${y(LOW + t * (HIGH - LOW)).toFixed(4)}`
  }).join('')

  /** Dragging away from the middle deepens it, whichever way the curve goes. */
  const depth = (curve: FmCurve, py: number) =>
    clamp((curve[0] === '-' ? py - 0.5 : 0.5 - py) * 2 * MAX)
  const handleY = (curve: FmCurve, value: number) =>
    0.5 + ((curve[0] === '-' ? 1 : -1) * value) / (2 * MAX)
  const step = (curve: FmCurve, value: number, dy: number) =>
    clamp(value + (curve[0] === '-' ? -dy : dy))

  const handles: FmHandle[] = [
    {
      id: 'left',
      x: 0,
      y: handleY(leftCurve, leftDepth),
      mark: 'L',
      label: `Left depth: ${leftDepth}`,
      onDrag: (_x, py) => onChange({ leftDepth: depth(leftCurve, py) }),
      onStep: (_dx, dy) => onChange({ leftDepth: step(leftCurve, leftDepth, dy) }),
    },
    {
      id: 'break',
      x: breakPoint / MAX,
      y: 0.5,
      mark: 'B',
      label: `Break point: ${breakPointNote(breakPoint)}`,
      onDrag: (px) => onChange({ breakPoint: clamp(px * MAX) }),
      onStep: (dx, dy) => onChange({ breakPoint: clamp(breakPoint + dx + dy) }),
    },
    {
      id: 'right',
      x: 1,
      y: handleY(rightCurve, rightDepth),
      mark: 'R',
      label: `Right depth: ${rightDepth}`,
      onDrag: (_x, py) => onChange({ rightDepth: depth(rightCurve, py) }),
      onStep: (_dx, dy) => onChange({ rightDepth: step(rightCurve, rightDepth, dy) }),
    },
  ]
  return <FmGraph label={label} path={path} guides="M0 .5H1" handles={handles} />
}
