/** Radians the head must drop from where it rested. ~10 degrees. */
const NOD_DEPTH = 0.17
/** Part of the drop that has to be undone for it to be a nod, not a look down. */
const RECOVERY = 0.6
const MAX_NOD_MS = 800
const REST_TAU_SEC = 0.5

/**
 * Finds a deliberate nod: the head drops and comes back up within a moment.
 * Works on the angle itself rather than on frame-to-frame speed, so it gives
 * the same answer at 15 and 30 fps. `pitch` is in radians, positive = down.
 */
export class NodDetector {
  private rest: number | null = null
  private lastMs = 0
  private dropStartMs: number | null = null
  private lowest = 0

  reset(): void {
    this.rest = null
    this.dropStartMs = null
  }

  /** True on the frame a nod completes. */
  update(pitch: number, timestampMs: number): boolean {
    if (this.rest === null) {
      this.rest = pitch
      this.lastMs = timestampMs
      return false
    }
    const dt = Math.max(0, (timestampMs - this.lastMs) / 1000)
    this.lastMs = timestampMs

    if (this.dropStartMs === null) {
      if (pitch - this.rest >= NOD_DEPTH) {
        this.dropStartMs = timestampMs
        this.lowest = pitch
      } else {
        this.rest += (pitch - this.rest) * (1 - Math.exp(-dt / REST_TAU_SEC))
      }
      return false
    }

    if (timestampMs - this.dropStartMs > MAX_NOD_MS) {
      // Still down: they are looking at the neck. That is the new rest.
      this.rest = pitch
      this.dropStartMs = null
      return false
    }
    this.lowest = Math.max(this.lowest, pitch)
    if (pitch <= this.lowest - (this.lowest - this.rest) * RECOVERY) {
      this.dropStartMs = null
      return true
    }
    return false
  }
}
