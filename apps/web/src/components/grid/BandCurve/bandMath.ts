/** Pure helpers for the multiband compressor's display (kept out of the component so they are testable). */

/** How much of each band, low to high, is heard at `hz`. They add up to 1: the crossover is a
 *  fourth-order Linkwitz-Riley, whose bands stay in phase with each other. */
export function bandWeights(
  hz: number,
  lowSplit: number,
  highSplit: number,
): [number, number, number] {
  const lowPass = (split: number) => 1 / (1 + (hz / split) ** 4)
  const low = lowPass(lowSplit)
  const belowHigh = lowPass(highSplit)
  return [low, (1 - low) * belowHigh, (1 - low) * (1 - belowHigh)]
}

/** The block's gain in dB at `hz`, from what each band is turned up or down by. */
export function responseDb(
  hz: number,
  lowSplit: number,
  highSplit: number,
  bandDb: readonly number[],
  mix: number,
): number {
  const gain = bandWeights(hz, lowSplit, highSplit).reduce(
    (sum, weight, band) => sum + weight * (1 - mix + mix * 10 ** ((bandDb[band] ?? 0) / 20)),
    0,
  )
  return 20 * Math.log10(Math.max(gain, 1e-6))
}
