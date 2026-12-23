/** How far apart the sides must be, as a share of the louder one. Just under a pan of 1%. */
const DIFFERENCE = 0.005
/** -60 dB: below this a channel says nothing about being stereo. */
const FLOOR = 0.001
/** How long both sides must match before the channel counts as mono again. */
const MONO_AFTER_MS = 2000

/**
 * Tells whether a channel is playing in stereo, from the peaks of its two sides: every
 * channel has a left and a right, but a mono source in the centre has the same in both.
 * It keeps its answer through silence and short mono passages, so a meter does not
 * flip between one and two bars. Call it with each new pair of peaks and the time in ms.
 */
export function createStereoDetector(): (left: number, right: number, now: number) => boolean {
  let stereo = false
  let matchingSince: number | null = null

  return (left, right, now) => {
    const peak = Math.max(left, right)
    if (peak < FLOOR) {
      matchingSince = null
    } else if (Math.abs(left - right) > peak * DIFFERENCE) {
      stereo = true
      matchingSince = null
    } else {
      matchingSince ??= now
      if (now - matchingSince >= MONO_AFTER_MS) stereo = false
    }
    return stereo
  }
}
