/**
 * Instant preview of notes and chords for THEORY (issue #519): a small
 * Web Audio voice, independent of the song transport, so clicking a fret or a
 * key, or "Play" on a scale or chord, sounds immediately without writing a
 * song. Silently does nothing where Web Audio is unavailable (tests, old
 * browsers).
 */

export type Timbre = 'pluck' | 'keys'

let ctx: AudioContext | null = null
let out: GainNode | null = null
let voices: { osc: OscillatorNode; gain: GainNode }[] = []

function context(): AudioContext | null {
  const Ctor =
    typeof window === 'undefined'
      ? undefined
      : (window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
  if (!Ctor) return null
  if (!ctx) {
    ctx = new Ctor()
    out = ctx.createGain()
    out.gain.value = 0.22
    out.connect(ctx.destination)
  }
  if (ctx.state === 'suspended') void ctx.resume()
  return ctx
}

const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12)

function voice(c: AudioContext, midi: number, at: number, length: number, timbre: Timbre) {
  const osc = c.createOscillator()
  const gain = c.createGain()
  const filter = c.createBiquadFilter()
  osc.type = timbre === 'pluck' ? 'sawtooth' : 'triangle'
  osc.frequency.value = hz(midi)
  filter.type = 'lowpass'
  filter.frequency.setValueAtTime(timbre === 'pluck' ? 3200 : 2400, at)
  filter.frequency.exponentialRampToValueAtTime(timbre === 'pluck' ? 500 : 1200, at + length)
  gain.gain.setValueAtTime(0.0001, at)
  gain.gain.exponentialRampToValueAtTime(timbre === 'pluck' ? 0.9 : 0.6, at + 0.008)
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length)
  osc.connect(filter).connect(gain).connect(out!)
  osc.start(at)
  osc.stop(at + length + 0.05)
  const v = { osc, gain }
  voices.push(v)
  osc.onended = () => {
    voices = voices.filter((x) => x !== v)
  }
}

/** Stops whatever is sounding. */
export function stopAudition() {
  const c = ctx
  for (const v of voices) {
    try {
      v.gain.gain.cancelScheduledValues(0)
      if (c) v.gain.gain.setTargetAtTime(0.0001, c.currentTime, 0.01)
      v.osc.stop(c ? c.currentTime + 0.05 : 0)
    } catch {
      // already stopped
    }
  }
  voices = []
}

export interface AuditionStep {
  /** MIDI pitches sounding together. */
  notes: readonly number[]
  /** Seconds after the start. */
  at: number
  /** Ring time, seconds. */
  length: number
}

/** Steps for a run of single notes, `gap` seconds apart. */
export const runSteps = (pitches: readonly number[], gap: number): AuditionStep[] =>
  pitches.map((p, i) => ({ notes: [p], at: i * gap, length: gap * 1.8 }))

/** One strummed or blocked chord (`spread` seconds between strings, low to high). */
export const chordSteps = (pitches: readonly number[], spread = 0.035): AuditionStep[] =>
  [...pitches].sort((a, b) => a - b).map((p, i) => ({ notes: [p], at: i * spread, length: 1.8 }))

/** Plays the steps now; false when there is no audio output. */
export function audition(steps: readonly AuditionStep[], timbre: Timbre = 'pluck'): boolean {
  const c = context()
  if (!c || !out) return false
  stopAudition()
  const t0 = c.currentTime + 0.02
  for (const s of steps) for (const n of s.notes) voice(c, n, t0 + s.at, s.length, timbre)
  return true
}
