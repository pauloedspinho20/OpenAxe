/**
 * What each cymatics band plays: a sequence of notes the sand follows by
 * itself (the bands have no knob), and the scene params that set it apart
 * from the hero. Frequencies are equal-tempered, A4 = 440 Hz.
 */
export interface BandNote {
  readonly name: string
  readonly hz: number
}

export interface BandScore {
  readonly notes: readonly BandNote[]
  /** Seconds each note holds. */
  readonly every: number
  /** Cymatics params over the hero's (see apps/web/src/visuals/hero/settings.ts). */
  readonly scene: Readonly<Record<string, string | number | boolean>>
  /** Particle count multiplier over the hero's. */
  readonly particles: number
}

const n = (name: string, hz: number): BandNote => ({ name, hz })

export const BAND_SCORES = {
  /** An E minor arpeggio climbing two octaves. */
  arpeggio: {
    notes: [
      n('E2', 82.41),
      n('B2', 123.47),
      n('E3', 164.81),
      n('G3', 196),
      n('B3', 246.94),
      n('E4', 329.63),
      n('G4', 392),
      n('B4', 493.88),
    ],
    every: 2.4,
    scene: { palette: 'classic', brightness: 0.65 },
    particles: 0.55,
  },
  /** Warm sawtooth harmonics for the Capture section. */
  capture: {
    notes: [
      n('E2', 82.41),
      n('G2', 98),
      n('B2', 123.47),
      n('E3', 164.81),
      n('D3', 146.83),
      n('B2', 123.47),
    ],
    every: 2.1,
    scene: { palette: 'heat', waveform: 'sawtooth', harmonics: 0.65, brightness: 0.72 },
    particles: 0.55,
  },
  /** A low riff on the bottom strings. */
  riff: {
    notes: [n('E2', 82.41), n('G2', 98), n('A2', 110), n('C3', 130.81), n('B2', 123.47)],
    every: 1.9,
    scene: { palette: 'ocean', waveform: 'square', brightness: 0.68 },
    particles: 0.5,
  },
  /** The six open strings in standard tuning. */
  tuning: {
    notes: [
      n('E2', 82.41),
      n('A2', 110),
      n('D3', 146.83),
      n('G3', 196),
      n('B3', 246.94),
      n('E4', 329.63),
    ],
    every: 2.2,
    scene: { palette: 'classic', brightness: 0.78 },
    particles: 0.6,
  },
} as const satisfies Record<string, BandScore>

export type BandScoreId = keyof typeof BAND_SCORES

/** The note sounding at `time` seconds into the score. */
export function noteAt(score: BandScore, time: number): BandNote {
  const i = Math.floor(Math.max(0, time) / score.every) % score.notes.length
  return score.notes[i]!
}
