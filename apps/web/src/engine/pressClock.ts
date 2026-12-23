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
/**
 * How the readings, taken while the Looper is on screen, become one offset.
 *
 * An audio clock can stand still between two bursts, so a reading is anything from right
 * to one burst too low. Near the top they agree; above `nearTop` are the odd ones that
 * are too high, which Firefox has now and then. A step of `up` or `down` seconds is
 * another audio device or a suspended page, not noise.
 */
interface Reading {
  count: number
  nearTop: number
  up: number
  down: number
}
/** With the browser's own pair of times. */
const STAMPED: Reading = { count: 64, nearTop: 0.9, up: 0.05, down: 0.05 }
/**
 * With the render time only, which moves a whole burst at a time: about 0.1 s in WebKit
 * on Linux. It takes more readings, and ones nearer the top, to find the end of a burst.
 * Both `up` and `down` must clear a full burst so a reading late in a burst followed by
 * the next burst does not wipe the window.
 */
const RENDERED: Reading = { count: 128, nearTop: 0.99, up: 0.2, down: 0.2 }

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
  private reading = STAMPED
  /** How far ahead of the speakers the audio is rendered, at most. */
  private ahead = 0
  private late = MIN_LATE_S
  private lastAudio = -1
  private lastWall = -1

  constructor(context: Clock, now: () => number = () => performance.now()) {
    this.context = context
    this.now = now
  }

  /** Takes a reading. Call it now and then, so that the first press has some to go by. */
  sample(): void {
    const stamp = this.context.getOutputTimestamp?.()
    const at = stamp?.performanceTime
    const heard = stamp?.contextTime
    const nowS = this.now() / 1000
    const audioS = this.context.currentTime
    // Without the browser's own pair of times, or a wrong one: the render time, read now.
    const rendered = audioS - nowS
    const stamped = at && heard ? heard - at / 1000 : rendered
    const plausible = audioS < 0.05 || (heard ?? 0) > audioS * 0.1
    const usable =
      Boolean(at && heard) && plausible && Math.abs(stamped - rendered) < MAX_STAMP_OFF_S
    const offset = usable ? stamped : rendered
    this.reading = usable ? STAMPED : RENDERED
    const step = this.offsets.length > 0 ? offset - this.offset() : 0
    if (step > this.reading.up || step < -this.reading.down) {
      this.offsets = []
      this.ahead = 0
      this.lastAudio = -1
    }
    this.offsets.push(offset)
    this.offsets = this.offsets.slice(-this.reading.count)
    // On a burst-rendered clock without output timestamps (WebKit on Linux), a burst
    // advances currentTime by more than the elapsed wall time; `ahead` must cover that
    // burst so scheduled presses do not arrive behind the worklet's current frame.
    let burst = 0
    if (this.reading === RENDERED && this.lastAudio >= 0) {
      const dAudio = audioS - this.lastAudio
      const dWall = nowS - this.lastWall
      if (dAudio > dWall + 0.01 && dAudio <= MAX_AHEAD_S) burst = dAudio
    }
    this.lastAudio = audioS
    this.lastWall = nowS
    const ahead = Math.max(audioS - (nowS + this.offset()), burst)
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
    return sorted[Math.floor(sorted.length * this.reading.nearTop)] ?? 0
  }
}
