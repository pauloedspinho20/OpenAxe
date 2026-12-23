/**
 * Fin layout in fish space, from the original pen: body along +X (tail -0.52,
 * snout 0.50), Y up, Z lateral. `u` runs across the fin base, `v` root to tip;
 * angles are in the fin plane, degrees.
 */
export interface FinDef {
  readonly name: string
  readonly order: number
  readonly seg: readonly [number, number]
  readonly base: readonly [number, number, number, number]
  readonly rootMix: readonly [number, number]
  readonly rootLen: number
  readonly ang: readonly [number, number]
  readonly len: readonly [number, number, number]
  readonly curl: number
  readonly folds: number
  readonly foldAmp: number
  readonly billow: number
  readonly wave: readonly [number, number, number, number]
  readonly drag: number
  readonly peach: number
  readonly seed: number
  readonly flex?: number
  readonly follow?: number
  readonly taper?: number
  /** Drawn on both sides of the body. */
  readonly paired?: boolean
  readonly anchor?: readonly [number, number, number]
  readonly axisY?: readonly [number, number, number]
}

export const FIN_DEFS: readonly FinDef[] = [
  {
    name: 'caudalInner',
    order: 1,
    seg: [220, 90],
    base: [-0.49, 0.055, -0.49, -0.055],
    rootMix: [0.0, 0.33],
    rootLen: 0.13,
    ang: [108, 252],
    len: [0.6, 0.6, 0.12],
    curl: 0.0,
    folds: 10,
    foldAmp: 0.05,
    billow: 0.24,
    flex: 1,
    wave: [0.2, 2.8, 2.0, 1.6],
    drag: 0.4,
    peach: 0.9,
    seed: 0.57,
  },
  {
    name: 'caudal',
    order: 2,
    seg: [280, 110],
    base: [-0.49, 0.07, -0.49, -0.07],
    rootMix: [0.0, 0.33],
    rootLen: 0.16,
    ang: [95, 265],
    len: [0.76, 0.76, 0.16],
    curl: 0.0,
    folds: 13,
    foldAmp: 0.05,
    billow: 0.2,
    flex: 1,
    wave: [0.18, 2.6, 2.2, 1.5],
    drag: 0.35,
    peach: 1.0,
    seed: 0.13,
  },
  {
    name: 'anal',
    order: 3,
    seg: [220, 90],
    base: [0.13, 0, -0.45, 0],
    follow: -1,
    rootMix: [0.0, 0.2],
    rootLen: 0.13,
    ang: [268, 202],
    len: [0.38, 0.72, 0.1],
    curl: -0.3,
    folds: 9,
    foldAmp: 0.05,
    billow: 0.2,
    flex: 1,
    wave: [0.2, 2.5, 2.0, 1.45],
    drag: 0.5,
    peach: 0.95,
    seed: 0.77,
  },
  {
    name: 'dorsal',
    order: 4,
    seg: [220, 90],
    base: [0.02, 0, -0.44, 0],
    follow: 1,
    rootMix: [0.45, 0.0],
    rootLen: 0.13,
    ang: [78, 158],
    len: [0.42, 0.74, 0.1],
    curl: 0.35,
    folds: 9,
    foldAmp: 0.05,
    billow: 0.2,
    flex: 1,
    wave: [0.2, 2.4, 2.0, 1.4],
    drag: 0.5,
    peach: 0.75,
    seed: 0.31,
  },
  {
    name: 'pelvic',
    order: 5,
    paired: true,
    seg: [64, 96],
    anchor: [0.21, -0.82, 0.35],
    axisY: [0, -1, 0.6],
    rootMix: [0.0, 0.15],
    rootLen: 0.18,
    base: [0.025, 0, -0.025, 0],
    ang: [106, 134],
    len: [0.62, 0.62, 0.0],
    curl: 0.5,
    taper: 0.55,
    folds: 3,
    foldAmp: 0.035,
    billow: 0.08,
    wave: [0.2, 3.5, 1.5, 1.3],
    drag: 0.6,
    peach: 0.6,
    seed: 0.44,
  },
  {
    name: 'pectoral',
    order: 6,
    paired: true,
    seg: [120, 64],
    anchor: [0.28, -0.22, 0.8],
    axisY: [0, -0.35, 1],
    rootMix: [0.1, 0.1],
    rootLen: 0.24,
    base: [0.015, 0, -0.03, 0],
    ang: [100, 155],
    len: [0.4, 0.44, 0.08],
    curl: 0.3,
    taper: 0.15,
    folds: 5,
    foldAmp: 0.045,
    billow: 0.14,
    wave: [0.22, 3.0, 2.5, 2.0],
    drag: 0.35,
    peach: 0.4,
    seed: 0.91,
  },
]
