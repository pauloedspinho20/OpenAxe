/**
 * The FM Synth's patch (epic #854): 158 settings that reach the core through its
 * config call, and the defaults of the 30 params that go through setParam.
 * Keys, ordinals, ranges and defaults are those of FmFieldKey, FmRange and
 * FmDefaultFields in packages/core (fmSynth.integration.test.ts compares them).
 */
import type { SynthConfigField, SynthConfigOption, SynthNumberField } from './synthConfig'

export const FM_OPERATORS = [1, 2, 3, 4, 5, 6] as const
export type FmOperator = (typeof FM_OPERATORS)[number]

type Choice = Omit<SynthConfigField, 'field'>
type Amount = Omit<SynthNumberField, 'field'>

const options = (...pairs: [value: string, label: string][]): SynthConfigOption[] =>
  pairs.map(([value, label]) => ({ value, label }))

const SWITCH = options(['off', 'Off'], ['on', 'On'])
const CURVES = options(['-lin', '−Lin'], ['-exp', '−Exp'], ['+exp', '+Exp'], ['+lin', '+Lin'])

export const FM_WAVES = options(
  ['sine', 'Sine'],
  ['squared', 'Squared sine'],
  ['half', 'Half sine'],
  ['half-squared', 'Half squared'],
  ['double', 'Double sine'],
  ['double-squared', 'Double squared'],
  ['double-half', 'Double half'],
  ['double-half-squared', 'Double half sq.'],
)

const amount = (
  label: string,
  max: number,
  defaultValue: number,
  description: string,
  more: Partial<Amount> = {},
): Amount => ({ label, min: 0, max, defaultValue, description, ...more })

const choice = (
  label: string,
  values: SynthConfigOption[],
  defaultValue: string,
  description: string,
): Choice => ({ label, options: values, defaultValue, description })

const signed = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v)}`

const NOTES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B']
/** The DX7 counts from A, three octaves and a third below middle C (39, its C3). */
export const breakPointNote = (v: number) => {
  const midi = Math.round(v) + 21
  return `${NOTES[midi % 12]}${Math.floor(midi / 12) - 2}`
}

/** One operator's settings in the core's order; each key is `op1` to `op6` and this. */
const OPERATOR: readonly (readonly [suffix: string, def: Choice | Amount])[] = [
  ...[1, 2, 3, 4].map(
    (i) =>
      [
        `Rate${i}`,
        amount(
          `Rate ${i}`,
          99,
          i === 4 ? 70 : 99,
          i === 4
            ? 'How fast the operator falls silent after the note ends. 99 is immediate.'
            : `How fast the envelope moves to level ${i}. 99 is immediate.`,
        ),
      ] as const,
  ),
  ...[1, 2, 3, 4].map(
    (i) =>
      [
        `Level${i}`,
        amount(
          `Level ${i}`,
          99,
          i === 4 ? 0 : 99,
          i === 3
            ? 'The level held while the note is down.'
            : i === 4
              ? 'The level before the note and after it ends, normally 0.'
              : `The level the envelope reaches at the end of stage ${i}.`,
        ),
      ] as const,
  ),
  [
    'BreakPoint',
    amount('Break Point', 99, 39, 'The note that level scaling bends away from.', {
      format: breakPointNote,
    }),
  ],
  ['LeftDepth', amount('Left Depth', 99, 0, 'How much the level changes below the break point.')],
  ['RightDepth', amount('Right Depth', 99, 0, 'How much the level changes above the break point.')],
  [
    'LeftCurve',
    choice('Left Curve', CURVES, '-lin', 'Minus gets quieter down the keyboard, plus gets louder.'),
  ],
  [
    'RightCurve',
    choice('Right Curve', CURVES, '-lin', 'Minus gets quieter up the keyboard, plus gets louder.'),
  ],
  [
    'RateScaling',
    amount('Rate Scaling', 7, 0, 'Shortens the envelope up the keyboard, as on a piano.'),
  ],
  ['AmpSens', amount('LFO Amp', 3, 0, 'How much LFO Amp moves this operator.')],
  ['VelSens', amount('Velocity', 7, 2, 'How much playing harder turns this operator up.')],
  [
    'Mode',
    choice(
      'Pitch Mode',
      options(['ratio', 'Ratio'], ['fixed', 'Fixed']),
      'ratio',
      'Ratio follows the note. Fixed holds one frequency, for knocks and drums.',
    ),
  ],
  ['Coarse', amount('Coarse', 31, 1, 'Whole multiples of the note. 0 is half of it.')],
  ['Fine', amount('Fine', 99, 0, 'Raises the frequency by up to almost double.')],
  ['Detune', amount('Detune', 7, 0, 'A few cents up or down.', { min: -7, format: signed })],
  [
    'Wave',
    choice('Wave', FM_WAVES, 'sine', 'The shape of the operator. Patches from a DX7 use sines.'),
  ],
  ['On', choice('On', SWITCH, 'on', 'Turns the operator on or off.')],
]

const PITCH_EG: readonly (readonly [string, Amount])[] = [
  ...[1, 2, 3, 4].map(
    (i) =>
      [
        `pitchRate${i}`,
        amount(
          `Pitch Rate ${i}`,
          99,
          99,
          i === 4
            ? 'How fast the pitch moves after the note ends.'
            : `How fast the pitch moves to level ${i}. 99 is immediate.`,
        ),
      ] as const,
  ),
  ...[1, 2, 3, 4].map(
    (i) =>
      [
        `pitchLevel${i}`,
        amount(
          `Pitch Level ${i}`,
          99,
          50,
          i === 4
            ? 'The pitch a note starts from and returns to. 50 is in tune.'
            : 'The pitch at the end of this stage. 50 is in tune; 0 and 99 are four octaves away.',
        ),
      ] as const,
  ),
]

/** The default patch, an electric piano, where it differs from an untouched operator. */
const EPIANO: readonly (readonly [
  rates: readonly number[],
  levels: readonly number[],
  velocity: number,
  coarse: number,
  detune: number,
])[] = [
  [[96, 30, 24, 60], [99, 80, 0], 2, 1, 0],
  [[95, 58, 40, 70], [99, 70, 0], 5, 14, 0],
  [[95, 26, 22, 60], [99, 90, 0], 2, 1, 2],
  [[95, 32, 22, 60], [99, 88, 0], 5, 1, 0],
  [[95, 26, 22, 60], [99, 90, 0], 1, 1, -4],
  [[95, 32, 22, 60], [99, 88, 0], 4, 1, 3],
]

function operatorDefault(op: FmOperator, suffix: string): number | undefined {
  const [rates, levels, velocity, coarse, detune] = EPIANO[op - 1]!
  const numbered = /^(Rate|Level)(\d)$/.exec(suffix)
  if (numbered) return (numbered[1] === 'Rate' ? rates : levels)[Number(numbered[2]) - 1]
  return { RateScaling: 3, VelSens: velocity, Coarse: coarse, Detune: detune }[suffix]
}

export type FmConfigField = SynthConfigField | SynthNumberField

/** `shared`: the note-source settings all the synths have in common. */
export function buildFmConfigFields(
  shared: Readonly<Record<string, SynthConfigField>>,
): Readonly<Record<string, FmConfigField>> {
  const defs: [string, Choice | Amount][] = []
  for (const op of FM_OPERATORS) {
    for (const [suffix, def] of OPERATOR) {
      const value = operatorDefault(op, suffix)
      const label = `Op ${op} ${def.label}`
      defs.push([
        `op${op}${suffix}`,
        value === undefined || 'options' in def
          ? { ...def, label }
          : { ...def, label, defaultValue: value },
      ])
    }
  }
  defs.push(
    [
      'algorithm',
      amount('Algorithm', 32, 5, 'Which operators you hear, and which change the tone of others.', {
        min: 1,
      }),
    ],
    [
      'oscSync',
      choice(
        'Key Sync',
        SWITCH,
        'on',
        'On: every note starts the operators at the same point, for a steady attack.',
      ),
    ],
    ...PITCH_EG.map(([key, def]): [string, Amount] => [key, def]),
    [
      'lfoWave',
      choice(
        'LFO Wave',
        options(
          ['triangle', 'Triangle'],
          ['saw-down', 'Saw down'],
          ['saw-up', 'Saw up'],
          ['square', 'Square'],
          ['sine', 'Sine'],
          ['random', 'Random'],
        ),
        'triangle',
        'The shape of the LFO.',
      ),
    ],
    ['lfoSync', choice('LFO Key Sync', SWITCH, 'on', 'On: every note restarts the LFO.')],
    ['lfoDelay', amount('LFO Delay', 99, 0, 'How long the LFO waits before it fades in.')],
    [
      'lfoPitchSens',
      amount('Pitch Sensitivity', 7, 3, 'The range of LFO Pitch and of the mod wheel.'),
    ],
    [
      'lfoDivision',
      choice(
        'LFO Tempo',
        options(
          ['off', 'Free'],
          ['1/1', '1/1'],
          ['1/2', '1/2'],
          ['1/4', '1/4'],
          ['1/4d', '1/4 dotted'],
          ['1/8', '1/8'],
          ['1/8d', '1/8 dotted'],
          ['1/8t', '1/8 triplet'],
          ['1/16', '1/16'],
        ),
        'off',
        "Locks the LFO to the app's tempo, or the DAW's in the plugin. Free uses LFO Rate.",
      ),
    ],
    ['filterOn', choice('Filter', SWITCH, 'off', 'A 24 dB low-pass filter in every voice.')],
    [
      'filterKeys',
      amount('Filter Keys', 100, 50, 'How far the cutoff follows the notes up the keyboard.', {
        format: (v) => `${v}%`,
      }),
    ],
    [
      'transpose',
      amount('Transpose', 24, 0, 'Shifts every note by semitones.', {
        min: -24,
        format: (v) => `${signed(v)}st`,
      }),
    ],
    [
      'fineTune',
      amount('Fine Tune', 100, 0, 'Tunes the synth against the band.', {
        min: -100,
        format: (v) => `${signed(v)}¢`,
      }),
    ],
    [
      'bendRange',
      amount('Bend Range', 12, 2, 'Semitones a full MIDI pitch-bend moves the notes.', {
        format: (v) => `${v}st`,
      }),
    ],
    [
      'unison',
      choice('Unison', SWITCH, 'off', 'Four voices on every note, which leaves room for four.'),
    ],
    [
      'inputTarget',
      choice(
        'Input Mod To',
        options(['carriers', 'Carriers'], ['modulators', 'Modulators']),
        'carriers',
        'Carriers: your instrument changes the tone directly. Modulators: it goes in at the top of the algorithm.',
      ),
    ],
    [
      'source',
      {
        ...shared.source!,
        defaultValue: 'both',
        description:
          'What plays the synth: a MIDI controller (chords of up to sixteen notes), the pitch of the guitar or bass at its input (one note at a time), or both.',
      },
    ],
    ['midiChannel', shared.midiChannel!],
    ['trackProfile', shared.trackProfile!],
    ['pitchMode', shared.pitchMode!],
  )
  return Object.fromEntries(
    defs.map(([key, def], field) => [key, { ...def, field } as FmConfigField]),
  )
}

/** What the core's own params start at: kDefaults in fm_synth_block.cpp, by symbol. */
export const FM_PARAM_DEFAULTS = {
  op1_level: 96,
  op2_level: 56,
  op3_level: 92,
  op4_level: 74,
  op5_level: 86,
  op6_level: 66,
  brightness: 0,
  feedback: 3,
  attack: 0,
  decay: 0,
  release: 0,
  input_mod: 0,
  character: 0,
  lfo_rate: 5,
  lfo_pitch: 0,
  lfo_amp: 0,
  cutoff: 8000,
  resonance: 0.1,
  filter_env: 0,
  f_attack: 5,
  f_decay: 600,
  f_sustain: 0.5,
  f_release: 400,
  unison_detune: 8,
  spread: 0,
  glide: 0,
  velocity: 1,
  tracking_sens: 0.5,
  blend: 1,
  level: 0,
} as const
export type FmParam = keyof typeof FM_PARAM_DEFAULTS
