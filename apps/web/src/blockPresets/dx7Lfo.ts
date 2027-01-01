/**
 * How fast a DX7's LFO runs at each speed setting, in Hz. Measured on the
 * instrument by Jamie Bullock, as used in hexter (github.com/smbolton/hexter);
 * between these settings it is close to a straight line.
 */
const MEASURED: readonly (readonly [speed: number, hz: number])[] = [
  [0, 0.0625],
  [1, 0.1248],
  [2, 0.3115],
  [3, 0.4354],
  [4, 0.6198],
  [5, 0.7444],
  [6, 0.9305],
  [7, 1.1164],
  [8, 1.2842],
  [9, 1.4969],
  [10, 1.5678],
  [20, 3.2087],
  [30, 4.8005],
  [40, 6.3616],
  [50, 7.8864],
  [60, 9.3341],
  [65, 11.0119],
  [70, 15.7708],
  [75, 20.118],
  [80, 24.7315],
  [85, 29.8727],
  [90, 36.6502],
  [95, 42.4616],
  [99, 47.1744],
]

export function dx7LfoHz(speed: number): number {
  const next = MEASURED.findIndex(([s]) => s >= speed)
  const [s1, hz1] = MEASURED[next]!
  if (s1 === speed) return hz1
  const [s0, hz0] = MEASURED[next - 1]!
  return hz0 + ((hz1 - hz0) * (speed - s0)) / (s1 - s0)
}
