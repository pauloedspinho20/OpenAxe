/**
 * Listen mode for THEORY (issue #522): check a scale run or a chord as you
 * play it, at your own pace. The steps are the ones "Play" sounds; each step
 * is done once every one of its notes has been heard (a chord on a MIDI
 * keyboard, or its notes one by one on the guitar). Pure.
 *
 * Notes match by pitch class, not exact pitch: pitch detection on a guitar
 * often lands an octave off, and a keyboard player may well start in another
 * octave. The neck still shows where each note sits in the exercise.
 */

export interface ListenStep {
  /** MIDI pitches to play. */
  notes: readonly number[]
  /** What the view lights for this step ("string:fret" or a MIDI pitch). */
  ids: readonly string[]
}

export type ListenEvent =
  /** One of the current step's notes; the step still needs more. */
  | 'hit'
  /** The step is complete; the next one is due. */
  | 'step'
  /** The last step is complete. */
  | 'done'
  /** A note that isn't in the current step. */
  | 'miss'
  /** Nothing to check: a repeat of a note just played, or the run is over. */
  | 'ignored'

const pcOf = (n: number) => ((n % 12) + 12) % 12

export class ListenCheck {
  readonly steps: readonly ListenStep[]
  private at = 0
  private got = new Set<number>()
  private wrong = 0
  private started: number | null = null
  private ended: number | null = null

  constructor(steps: readonly ListenStep[]) {
    this.steps = steps.filter((s) => s.notes.length > 0)
  }

  /** Index of the step being played (steps.length once done). */
  get index(): number {
    return this.at
  }

  get done(): boolean {
    return this.at >= this.steps.length
  }

  get misses(): number {
    return this.wrong
  }

  /** The step to play now, or null once done. */
  get current(): ListenStep | null {
    return this.steps[this.at] ?? null
  }

  /** Pitch classes of the current step still to play. */
  get missing(): number[] {
    const step = this.current
    if (!step) return []
    return [...new Set(step.notes.map(pcOf))].filter((p) => !this.got.has(p))
  }

  /** Clean notes over all notes played, 0–100 (100 before anything is played). */
  get accuracy(): number {
    const total = this.at + this.wrong
    return total ? Math.round((100 * this.at) / total) : 100
  }

  /** Seconds from the first note to the last step (null until done). */
  get seconds(): number | null {
    return this.started === null || this.ended === null ? null : (this.ended - this.started) / 1000
  }

  feed(pitch: number, now: number): ListenEvent {
    const step = this.current
    if (!step) return 'ignored'
    const p = pcOf(pitch)
    const want = new Set(step.notes.map(pcOf))
    if (!want.has(p) || this.got.has(p)) {
      // A note still ringing from the step before (or played twice) isn't a mistake.
      const prev = this.steps[this.at - 1]
      if (this.got.has(p) || prev?.notes.some((n) => pcOf(n) === p)) return 'ignored'
      this.started ??= now
      this.wrong++
      return 'miss'
    }
    this.started ??= now
    this.got.add(p)
    if (this.got.size < want.size) return 'hit'
    this.at++
    this.got = new Set()
    if (this.done) {
      this.ended = now
      return 'done'
    }
    return 'step'
  }
}
