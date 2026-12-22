/**
 * When a footswitch was pressed, in frames of the audio clock (issue #716).
 *
 * A message reaches the worklet some milliseconds after the press, and never the same
 * number: the main thread may be busy, and the audio is rendered in bursts as long as
 * the device's buffer. Acting on arrival would put that into the length of a loop. So
 * each press is placed at its own time plus a fixed delay, long enough for the message
 * to get there first. The delay is the same for the press that starts a loop and the
 * one that ends it.
 */

/** From the page to the worklet, which looks at its messages between two bursts. */
const DELIVERY_S = 0.008
/**
 * The page may only get to a press some time after it. That allowance follows the
 * latest one seen, up to a limit: after one long freeze the pedals must not stay slow.
 */
const MIN_LATE_S = 0.002
const MAX_LATE_S = 0.025
/** A browser that reports nonsense must not make the pedals useless. */
const MAX_AHEAD_S = 0.25
/** About six seconds of them while the Looper is on screen. */
const READINGS = 128
/**
 * An audio clock can stand still between two bursts (Firefox, WebKit), so a reading is
 * anything from right to one burst too low. Near the top they agree; the very top is for
 * odd ones.
 */
const NEAR_TOP = 0.97
/**
 * A step like this is another audio device or a suspended page, not noise. Downwards it
 * has to be more than a burst, which is about 0.1 s in WebKit on Linux.
 */
const JUMP_UP_S = 0.05
const JUMP_DOWN_S = 0.2

/**
 * WebKit divides contextTime by the sample rate once too often, so it hardly moves. A
 * reading this far from currentTime is not the time (see docs/known-issues.md).
 */
const MAX_STAMP_OFF_S = 0.5

type Clock = Pick<BaseAudioContext, 'currentTime' | 'sampleRate'> & {
  getOutputTimestamp?: () => AudioTimestamp
}

export class PressClock {
  private readonly context: Clock
  private readonly now: () => number
  /** Audio time minus performance time, the last few readings. */
  private offsets: number[] = []
  /** How far ahead of the speakers the audio is rendered, at most. */
  private ahead = 0
  private late = MIN_LATE_S

  constructor(context: Clock, now: () => number = () => performance.now()) {
    this.context = context
    this.now = now
  }

  /** Takes a reading. Call it now and then, so that the first press has some to go by. */
  sample(): void {
    const stamp = this.context.getOutputTimestamp?.()
    const at = stamp?.performanceTime
    const heard = stamp?.contextTime
    // Without the browser's own pair of times, or a wrong one: the render time, read now.
    const rendered = this.context.currentTime - this.now() / 1000
    const stamped = at && heard ? heard - at / 1000 : rendered
    const offset = Math.abs(stamped - rendered) < MAX_STAMP_OFF_S ? stamped : rendered
    const step = this.offsets.length > 0 ? offset - this.offset() : 0
    if (step > JUMP_UP_S || step < -JUMP_DOWN_S) {
      this.offsets = []
      this.ahead = 0
    }
    this.offsets.push(offset)
    if (this.offsets.length > READINGS) this.offsets.shift()
    const ahead = this.context.currentTime - (this.now() / 1000 + this.offset())
    this.ahead = Math.min(MAX_AHEAD_S, Math.max(this.ahead, ahead))
  }

  /** The frame, counted from the start of the context, at which a press takes effect. */
  frameOf(timeStamp: number): number {
    this.sample()
    const late = (this.now() - timeStamp) / 1000
    this.late = Math.min(MAX_LATE_S, Math.max(this.late, late))
    const delay = this.ahead + this.late + DELIVERY_S
    return Math.round((timeStamp / 1000 + this.offset() + delay) * this.context.sampleRate)
  }

  private offset(): number {
    const sorted = [...this.offsets].sort((a, b) => a - b)
    return sorted[Math.floor(sorted.length * NEAR_TOP)] ?? 0
  }
}
