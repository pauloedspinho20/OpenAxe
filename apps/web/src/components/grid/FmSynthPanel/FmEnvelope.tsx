import { FmGraph, type FmHandle } from './FmGraph'

/** The widest each part is drawn: three stages, the held level and the release. */
const STAGE = 0.22
/** And the narrowest, so that the points of a fast one stay apart. */
const FASTEST = 0.055
const HELD = 0.08
const MAX = 99

interface Props {
  label: string
  /** Key prefixes, as `op1Rate` and `op1Level`; each has four, from 1. */
  rateKey: string
  levelKey: string
  value: (key: string) => number
  setParams: (params: Record<string, number>) => void
  /** Draws a line here, e.g. where the pitch is in tune. */
  centre?: number
}

const clamp = (v: number) => Math.round(Math.min(MAX, Math.max(0, v)))

/**
 * Four rates and four levels as a line: drag a point up or down for its level,
 * left or right for how long the way to it takes. The flat part lasts as long as
 * the note is held.
 */
export function FmEnvelope({ label, rateKey, levelKey, value, setParams, centre }: Props) {
  const rates = [1, 2, 3, 4].map((i) => value(`${rateKey}${i}`))
  const levels = [1, 2, 3, 4].map((i) => value(`${levelKey}${i}`))
  const width = (i: number) => FASTEST + (STAGE - FASTEST) * (1 - rates[i]! / MAX)
  const y = (level: number) => 1 - level / MAX

  let x = 0
  let path = `M0 ${y(levels[3]!)}`
  const points: { from: number; x: number; y: number }[] = []
  levels.forEach((level, i) => {
    if (i === 3) path += `H${(x += HELD)}`
    const from = x
    x += width(i)
    path += `L${x} ${y(level)}`
    points.push({ from, x, y: y(level) })
  })
  path += 'H1'
  const release = points[3]!.from

  const write = (i: number, rate: number, level: number) => {
    const next: Record<string, number> = {}
    if (clamp(rate) !== rates[i]) next[`${rateKey}${i + 1}`] = clamp(rate)
    if (clamp(level) !== levels[i]) next[`${levelKey}${i + 1}`] = clamp(level)
    if (Object.keys(next).length > 0) setParams(next)
  }

  const handles = points.map((p, i): FmHandle => ({
    id: String(i),
    x: p.x,
    y: p.y,
    mark: String(i + 1),
    label: `${label}, ${i === 3 ? 'release' : `stage ${i + 1}`}: rate ${rates[i]}, level ${levels[i]}`,
    onDrag: (px, py) =>
      write(i, MAX * (1 - (px - p.from - FASTEST) / (STAGE - FASTEST)), MAX * (1 - py)),
    onStep: (dx, dy) => write(i, rates[i]! - dx, levels[i]! + dy),
  }))
  const guides = `M${release} 0V1${centre === undefined ? '' : `M0 ${y(centre)}H1`}`

  return <FmGraph label={label} path={path} guides={guides} handles={handles} />
}
