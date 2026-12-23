const NOTE_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'] as const

/**
 * A string's open pitch as alphaTex writes it (64 -> "E4"). The same text as alphaTab's
 * `Tuning.getTextForTuning`, without loading alphaTab: the first launch writes exercises.
 */
export function tuningName(midi: number, withOctave: boolean): string {
  const name = NOTE_NAMES[midi % 12]!
  return withOctave ? `${name}${Math.floor(midi / 12) - 1}` : name
}
