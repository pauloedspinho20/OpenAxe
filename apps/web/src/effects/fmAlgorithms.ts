/**
 * The FM Synth's 32 algorithms, for drawing them. The engine has its own copy
 * (kAlgorithms in packages/core/src/dsp/fm_synth.cpp); fmAlgorithms.test.ts
 * compares the two.
 */
import type { FmOperator } from './fmConfig'

export interface FmAlgorithm {
  /** Per operator, the ones that modulate it. */
  modulators: Record<FmOperator, FmOperator[]>
  /** The operators you hear. */
  carriers: FmOperator[]
  /** Whose output goes back into whom. */
  feedback: { from: FmOperator; to: FmOperator }
}

/** "modulator>target" pairs | carriers | feedback, or from>to where the loop spans several. */
const TABLE = [
  '2>1 4>3 5>4 6>5|13|6',
  '2>1 4>3 5>4 6>5|13|2',
  '2>1 3>2 5>4 6>5|14|6',
  '2>1 3>2 5>4 6>5|14|4>6',
  '2>1 4>3 6>5|135|6',
  '2>1 4>3 6>5|135|5>6',
  '2>1 4>3 5>3 6>5|13|6',
  '2>1 4>3 5>3 6>5|13|4',
  '2>1 4>3 5>3 6>5|13|2',
  '2>1 3>2 5>4 6>4|14|3',
  '2>1 3>2 5>4 6>4|14|6',
  '2>1 4>3 5>3 6>3|13|2',
  '2>1 4>3 5>3 6>3|13|6',
  '2>1 4>3 5>4 6>4|13|6',
  '2>1 4>3 5>4 6>4|13|2',
  '2>1 3>1 5>1 4>3 6>5|1|6',
  '2>1 3>1 5>1 4>3 6>5|1|2',
  '2>1 3>1 4>1 5>4 6>5|1|3',
  '2>1 3>2 6>4 6>5|145|6',
  '3>1 3>2 5>4 6>4|124|3',
  '3>1 3>2 6>4 6>5|1245|3',
  '2>1 6>3 6>4 6>5|1345|6',
  '3>2 6>4 6>5|1245|6',
  '6>3 6>4 6>5|12345|6',
  '6>4 6>5|12345|6',
  '3>2 5>4 6>4|124|6',
  '3>2 5>4 6>4|124|3',
  '2>1 4>3 5>4|136|5',
  '4>3 6>5|1235|6',
  '4>3 5>4|1236|5',
  '6>5|12345|6',
  '|123456|6',
]

const op = (s: string | undefined) => Number(s) as FmOperator

export const FM_ALGORITHMS: readonly FmAlgorithm[] = TABLE.map((row) => {
  const [pairs = '', carriers = '', loop = ''] = row.split('|')
  const modulators: FmAlgorithm['modulators'] = { 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] }
  for (const pair of pairs.split(' ').filter(Boolean)) {
    const [from, to] = pair.split('>')
    modulators[op(to)].push(op(from))
  }
  const [from, to = from] = loop.split('>')
  return { modulators, carriers: [...carriers].map(op), feedback: { from: op(from), to: op(to) } }
})

/** Algorithms count from 1. */
export const fmAlgorithm = (number: number): FmAlgorithm =>
  FM_ALGORITHMS[Math.min(32, Math.max(1, Math.round(number))) - 1]!

export const fmTargets = (algorithm: FmAlgorithm, from: FmOperator): FmOperator[] =>
  ([1, 2, 3, 4, 5, 6] as const).filter((to) => algorithm.modulators[to].includes(from))

export interface FmLayout {
  /** In columns from the left, and rows up from the carriers. */
  at: Record<FmOperator, { x: number; row: number }>
  columns: number
  rows: number
}

/** Carriers along the bottom, each modulator above what it modulates, as on the DX7's lid. */
export function layoutFmAlgorithm(algorithm: FmAlgorithm): FmLayout {
  const at = {} as FmLayout['at']
  let columns = 0
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length
  const place = (o: FmOperator, row: number): number => {
    const own = algorithm.modulators[o].filter((m) => fmTargets(algorithm, m).length === 1)
    const x = own.length > 0 ? mean(own.map((m) => place(m, row + 1))) : columns++
    at[o] = { x, row }
    return x
  }
  for (const carrier of algorithm.carriers) place(carrier, 0)
  // One that modulates several stands between them.
  for (const o of [1, 2, 3, 4, 5, 6] as const) {
    if (at[o]) continue
    const targets = fmTargets(algorithm, o).map((t) => at[t])
    at[o] = { x: mean(targets.map((t) => t.x)), row: targets[0]!.row + 1 }
  }
  return { at, columns, rows: Math.max(...Object.values(at).map((p) => p.row)) + 1 }
}
