/**
 * How the live meters move: up at once, down smoothly. A click or a pick attack lasts a
 * few milliseconds, too short to see if the meter drops as fast as the sound does.
 */

/** Fall of the bar after a peak. At 120 BPM a metronome click fades to a quarter. */
const RELEASE_DB_PER_SECOND = 24
/** How long the dB readout keeps the loudest peak. */
const PEAK_WINDOW_MS = 1000
/** -60 dB: too low to light anything, so the bar can rest at zero. */
const FLOOR = 0.001

export interface MeterReading {
  /** For the bar. */
  level: number
  /** The loudest peak of the last second, for the readout. */
  held: number
}

/** One channel's movement. Call it on every frame with the newest peak and the time in ms. */
export function createMeterBallistics(): (peak: number, now: number) => MeterReading {
  let level = 0
  let last: number | null = null
  const recent: Array<[time: number, peak: number]> = []

  return (peak, now) => {
    const seconds = last === null ? 0 : Math.max(0, now - last) / 1000
    last = now
    const released = level * 10 ** ((-RELEASE_DB_PER_SECOND * seconds) / 20)
    level = Math.max(peak, released < FLOOR ? 0 : released)

    recent.push([now, peak])
    while (recent[0]![0] < now - PEAK_WINDOW_MS) recent.shift()
    let held = 0
    for (const [, p] of recent) held = Math.max(held, p)
    return { level, held }
  }
}
