import { FM_OPERATORS } from '../effects/fmConfig'
import type { EffectParams } from '../engine/blocks/Block'
import { resolveBlockPresetParams } from './blockPresetParams'
import type { BlockPreset } from './types'

type Four = [attack: number, decay: number, sustain: number, release: number]

interface Operator {
  rates: Four
  levels: [peak: number, middle: number, hold: number]
  /** −7 to 7. */
  detune?: number
  /** How much harder playing turns it up, 0 to 7. */
  touch?: number
  /** How much LFO Amp moves it, 0 to 3. */
  lfo?: number
  /** Shorter notes up the keyboard, 0 to 7. */
  keys?: number
  /** How much it fades above middle C: on a modulator, a tone that stays round up there. */
  fade?: number
  /** A frequency of its own, as the DX7 dials it: a power of ten and hundredths. */
  fixed?: [coarse: number, fine: number]
}

/** `level` 0 to 99 and a multiple of the note, or 0.5 for the octave below. */
function op(level: number, ratio: number, settings: Operator) {
  const { rates, levels, fixed } = settings
  const coarse = Math.floor(ratio)
  const fine = Math.round((ratio / (coarse || 0.5) - 1) * 100)
  return {
    _level: level,
    Mode: fixed ? 'fixed' : 'ratio',
    Coarse: fixed ? fixed[0] : coarse,
    Fine: fixed ? fixed[1] : fine,
    ...Object.fromEntries(rates.map((rate, i) => [`Rate${i + 1}`, rate])),
    ...Object.fromEntries([...levels, 0].map((value, i) => [`Level${i + 1}`, value])),
    Detune: settings.detune ?? 0,
    VelSens: settings.touch ?? 2,
    AmpSens: settings.lfo ?? 0,
    RateScaling: settings.keys ?? 2,
    RightDepth: settings.fade ?? 0,
  }
}
type Settings = ReturnType<typeof op>

/** A patch from its operators, 1 to 6; the rest of `params` as the block has them. */
function patch(
  slug: string,
  name: string,
  category: string,
  description: string,
  algorithm: number,
  /** Output level in dB, so that all the patches are equally loud. */
  level: number,
  operators: [Settings, Settings, Settings, Settings, Settings, Settings],
  params: EffectParams = {},
): BlockPreset {
  const all: EffectParams = { algorithm, level, feedback: 0, ...params }
  for (const n of FM_OPERATORS) {
    for (const [key, value] of Object.entries(operators[n - 1]!)) all[`op${n}${key}`] = value
  }
  const resolved = resolveBlockPresetParams('fm-synth', all)
  // A misspelt setting would otherwise just sound wrong.
  const wrong = Object.keys(all).filter((key) => resolved[key] !== all[key])
  if (import.meta.env.DEV && wrong.length > 0) throw new Error(`${name}: ${wrong.join(', ')}`)
  return {
    id: `factory:fm-synth:${slug}`,
    kind: 'fm-synth',
    name,
    category,
    description,
    factory: true,
    params: resolved,
    createdAt: 0,
    updatedAt: 0,
  }
}

/** An operator with nothing to do. */
const silent = op(0, 1, { rates: [99, 99, 99, 99], levels: [99, 99, 99] })

/**
 * Factory patches for the FM Synth (issue #859), all made for OpenAxe. Keys,
 * basses and the rest keep the default source (MIDI and the input's pitch); those
 * under Guitar & Bass listen to the instrument and use it in the sound.
 */
export const FM_SYNTH_FACTORY_PRESETS: readonly BlockPreset[] = [
  patch(
    'glass-tines',
    'Glass Tines',
    'Keys',
    'A bright electric piano: soft touch is round, hard touch rings.',
    5,
    -5.7,
    [
      op(94, 1, { rates: [96, 32, 22, 62], levels: [99, 84, 0], keys: 3 }),
      op(66, 11, { rates: [97, 62, 40, 70], levels: [99, 48, 0], touch: 6, fade: 27, keys: 4 }),
      op(92, 1, { rates: [96, 28, 21, 62], levels: [99, 88, 0], detune: 3, keys: 3 }),
      op(74, 1, { rates: [96, 36, 24, 60], levels: [99, 80, 0], touch: 5, fade: 13 }),
      op(86, 2, { rates: [96, 36, 26, 62], levels: [99, 70, 0], detune: -3, keys: 3 }),
      op(62, 3, { rates: [96, 48, 30, 64], levels: [99, 60, 0], touch: 5, fade: 18 }),
    ],
    { feedback: 1, spread: 0.3, character: 0.1 },
  ),
  patch(
    'velvet-tines',
    'Velvet Tines',
    'Keys',
    'A dark, woody electric piano with a slow sway.',
    5,
    -4.8,
    [
      op(96, 1, { rates: [92, 28, 20, 58], levels: [99, 86, 0], lfo: 1, keys: 3 }),
      op(66, 1, { rates: [94, 38, 24, 60], levels: [99, 74, 0], touch: 5, fade: 14 }),
      op(88, 1, { rates: [92, 30, 20, 58], levels: [99, 82, 0], detune: -4, lfo: 1, keys: 3 }),
      op(50, 7, { rates: [96, 66, 44, 70], levels: [99, 40, 0], touch: 6, fade: 24 }),
      op(80, 0.5, { rates: [88, 34, 24, 58], levels: [99, 74, 0], keys: 3 }),
      op(54, 2, { rates: [92, 44, 30, 60], levels: [99, 60, 0], touch: 4, fade: 14 }),
    ],
    { lfoWave: 'sine', lfo_rate: 4.2, lfo_amp: 38, spread: 0.35, character: 0.25 },
  ),
  patch(
    'picked-clav',
    'Picked Clav',
    'Keys',
    'Dry, nasal and quick. Made for short, rhythmic playing.',
    3,
    -3.2,
    [
      op(95, 1, { rates: [99, 40, 30, 78], levels: [99, 80, 0], keys: 4 }),
      op(80, 3, { rates: [99, 44, 30, 76], levels: [99, 78, 30], touch: 4, fade: 20 }),
      op(66, 5, { rates: [99, 60, 40, 76], levels: [99, 60, 20], touch: 5, fade: 20 }),
      op(90, 2, { rates: [99, 46, 34, 78], levels: [99, 70, 0], detune: 2, keys: 4 }),
      op(74, 1, { rates: [99, 46, 34, 76], levels: [99, 76, 40], touch: 4, fade: 16 }),
      op(62, 4, { rates: [99, 62, 44, 76], levels: [99, 50, 10], touch: 5, fade: 18 }),
    ],
    { feedback: 3, character: 0.3 },
  ),
  patch(
    'quill-keys',
    'Quill Keys',
    'Keys',
    'A plucked keyboard with a hard edge on every note.',
    5,
    -1.7,
    [
      op(92, 1, { rates: [99, 34, 24, 70], levels: [99, 78, 0], touch: 1, keys: 4 }),
      op(82, 4, { rates: [99, 40, 28, 70], levels: [99, 80, 40], touch: 2, fade: 26 }),
      op(88, 2, { rates: [99, 38, 26, 70], levels: [99, 72, 0], touch: 1, keys: 4 }),
      op(76, 3, { rates: [99, 42, 30, 70], levels: [99, 78, 40], touch: 2, fade: 24 }),
      op(80, 4, { rates: [99, 44, 30, 70], levels: [99, 66, 0], detune: 3, touch: 1, keys: 4 }),
      op(66, 1, { rates: [99, 44, 30, 70], levels: [99, 76, 40], touch: 2, fade: 18 }),
    ],
    { feedback: 2, character: 0.15 },
  ),
  patch(
    'chapel-organ',
    'Chapel Organ',
    'Keys',
    'Six tones stacked like drawbars, with a little air at the front.',
    32,
    -0.2,
    [
      op(92, 1, { rates: [84, 99, 99, 66], levels: [99, 99, 99], touch: 0, keys: 0 }),
      op(88, 2, { rates: [84, 99, 99, 66], levels: [99, 99, 99], touch: 0, keys: 0 }),
      op(80, 3, { rates: [84, 99, 99, 68], levels: [99, 99, 99], touch: 0, keys: 0 }),
      op(80, 4, { rates: [84, 99, 99, 68], levels: [99, 99, 99], touch: 0, keys: 0 }),
      op(86, 0.5, { rates: [80, 99, 99, 64], levels: [99, 99, 99], touch: 0, keys: 0 }),
      op(70, 6, { rates: [92, 50, 99, 70], levels: [99, 84, 84], touch: 0, keys: 0 }),
    ],
    { lfoWave: 'sine', lfo_rate: 5.6, lfo_pitch: 6, lfoPitchSens: 2, spread: 0.4 },
  ),
  patch(
    'tower-bell',
    'Tower Bell',
    'Bells & Mallets',
    'A heavy bell with partials that drift apart as it fades.',
    5,
    -2.8,
    [
      op(90, 1, { rates: [96, 24, 16, 36], levels: [99, 84, 0], keys: 2 }),
      op(76, 3.5, { rates: [96, 26, 18, 36], levels: [99, 82, 0], touch: 3, fade: 24 }),
      op(86, 1, { rates: [96, 22, 15, 34], levels: [99, 86, 0], detune: 5, keys: 2 }),
      op(72, 3.52, { rates: [96, 28, 20, 36], levels: [99, 78, 0], touch: 3, fade: 24 }),
      op(78, 2.76, { rates: [96, 32, 22, 38], levels: [99, 72, 0], detune: -5, keys: 2 }),
      op(58, 5.4, { rates: [97, 44, 28, 40], levels: [99, 60, 0], touch: 4, fade: 24 }),
    ],
    { spread: 0.5 },
  ),
  patch(
    'rosewood-bars',
    'Rosewood Bars',
    'Bells & Mallets',
    'A wooden mallet instrument: a knock, then a short, warm note.',
    5,
    1.2,
    [
      op(97, 1, { rates: [99, 46, 36, 56], levels: [99, 70, 0], touch: 2, keys: 5 }),
      op(58, 4, { rates: [99, 74, 60, 70], levels: [99, 30, 0], touch: 5, fade: 18, keys: 4 }),
      op(74, 4, { rates: [99, 58, 46, 60], levels: [99, 50, 0], touch: 4, keys: 5 }),
      op(50, 2.4, { rates: [99, 78, 64, 70], levels: [99, 20, 0], touch: 5, fade: 18 }),
      op(72, 1, {
        rates: [99, 76, 66, 76],
        levels: [99, 30, 0],
        touch: 2,
        fixed: [2, 30],
        keys: 0,
      }),
      op(66, 1, {
        rates: [99, 82, 70, 76],
        levels: [99, 20, 0],
        touch: 4,
        fixed: [2, 62],
        keys: 0,
      }),
    ],
    { feedback: 4, spread: 0.45 },
  ),
  patch(
    'motor-vibes',
    'Motor Vibes',
    'Bells & Mallets',
    'Soft metal bars with the motor running.',
    5,
    0.3,
    [
      op(97, 1, { rates: [97, 28, 22, 44], levels: [99, 84, 0], lfo: 2, keys: 3 }),
      op(48, 4, { rates: [98, 58, 40, 54], levels: [99, 44, 0], touch: 6, fade: 18 }),
      op(80, 4, { rates: [98, 40, 30, 46], levels: [99, 64, 0], lfo: 2, touch: 3, keys: 3 }),
      op(40, 1, { rates: [98, 50, 36, 50], levels: [99, 60, 0], touch: 4, fade: 12 }),
      op(62, 10, { rates: [99, 64, 48, 60], levels: [99, 30, 0], touch: 5, keys: 4 }),
      silent,
    ],
    { lfoWave: 'sine', lfo_rate: 5.2, lfo_amp: 56, lfoSync: 'off', spread: 0.4 },
  ),
  patch(
    'thumb-keys',
    'Thumb Keys',
    'Bells & Mallets',
    'Small plucked tines over a hollow box.',
    5,
    0.9,
    [
      op(95, 1, { rates: [99, 42, 30, 52], levels: [99, 72, 0], touch: 3, keys: 4 }),
      op(62, 6.3, { rates: [99, 72, 54, 60], levels: [99, 36, 0], touch: 5, fade: 24 }),
      op(78, 3, { rates: [99, 54, 40, 56], levels: [99, 54, 0], touch: 4, keys: 4 }),
      op(52, 1, { rates: [99, 60, 44, 60], levels: [99, 50, 0], touch: 4, fade: 14 }),
      op(80, 1, {
        rates: [99, 74, 62, 74],
        levels: [99, 30, 0],
        touch: 4,
        fixed: [2, 12],
        keys: 0,
      }),
      op(60, 2, { rates: [99, 80, 66, 74], levels: [99, 20, 0], touch: 4, fade: 12 }),
    ],
    { spread: 0.5 },
  ),
  patch(
    'studio-bass',
    'Studio Bass',
    'Bass',
    'A firm, clicking bass that cuts through a mix.',
    16,
    -6.4,
    [
      op(98, 1, { rates: [97, 36, 28, 76], levels: [99, 88, 60], keys: 2 }),
      op(76, 1, { rates: [98, 46, 32, 72], levels: [99, 76, 50], touch: 4, fade: 18 }),
      op(66, 2, { rates: [99, 54, 40, 72], levels: [99, 62, 20], touch: 5, fade: 20 }),
      op(56, 3, { rates: [99, 60, 46, 72], levels: [99, 50, 0], touch: 5, fade: 20 }),
      op(60, 5, { rates: [99, 68, 54, 74], levels: [99, 30, 0], touch: 6, fade: 24 }),
      op(58, 1, { rates: [99, 60, 50, 72], levels: [99, 60, 20], touch: 4, fade: 18 }),
    ],
    { feedback: 3, character: 0.3 },
  ),
  patch(
    'rubber-bass',
    'Rubber Bass',
    'Bass',
    'Round and springy, with a low octave underneath.',
    5,
    -3,
    [
      op(97, 1, { rates: [95, 38, 30, 74], levels: [99, 86, 40], keys: 2 }),
      op(78, 1, { rates: [96, 48, 38, 70], levels: [99, 66, 30], touch: 5, fade: 18 }),
      op(92, 0.5, { rates: [94, 40, 30, 74], levels: [99, 88, 50], keys: 2 }),
      op(64, 0.5, { rates: [96, 52, 40, 70], levels: [99, 64, 20], touch: 4, fade: 16 }),
      op(70, 2, { rates: [99, 60, 50, 74], levels: [99, 50, 0], touch: 4, keys: 3 }),
      op(56, 2, { rates: [99, 62, 52, 74], levels: [99, 40, 0], touch: 4, fade: 18 }),
    ],
    { feedback: 1, glide: 0.03, character: 0.2 },
  ),
  patch(
    'eighth-growl',
    'Eighth Growl',
    'Bass',
    'A dirty bass that snarls in time: its tone moves on eighth notes.',
    16,
    -8.1,
    [
      op(98, 1, { rates: [96, 40, 30, 74], levels: [99, 94, 90], touch: 1 }),
      op(80, 1, { rates: [96, 40, 30, 70], levels: [99, 92, 88], lfo: 3, touch: 2, fade: 20 }),
      op(72, 2, { rates: [96, 40, 30, 70], levels: [99, 90, 84], lfo: 3, touch: 2, fade: 22 }),
      op(60, 1, { rates: [96, 40, 30, 70], levels: [99, 88, 84], lfo: 2, touch: 2, fade: 18 }),
      op(64, 3, { rates: [96, 44, 30, 70], levels: [99, 80, 70], lfo: 3, touch: 3, fade: 24 }),
      op(66, 1, { rates: [96, 44, 30, 70], levels: [99, 88, 84], touch: 2, fade: 18 }),
    ],
    { feedback: 5, lfoWave: 'saw-up', lfoDivision: '1/8', lfo_amp: 70, character: 0.5 },
  ),
  patch(
    'bright-brass',
    'Bright Brass',
    'Brass & Winds',
    'A section that swells into each note. Play harder for more edge.',
    22,
    -3.9,
    [
      op(92, 1, { rates: [70, 40, 40, 62], levels: [99, 94, 92], keys: 1 }),
      op(80, 1, { rates: [58, 42, 40, 58], levels: [99, 88, 84], touch: 4, fade: 20 }),
      op(88, 1, { rates: [68, 40, 40, 62], levels: [99, 94, 92], detune: 4, keys: 1 }),
      op(88, 1, { rates: [66, 40, 40, 62], levels: [99, 94, 92], detune: -4, keys: 1 }),
      op(82, 2, { rates: [70, 44, 40, 62], levels: [99, 90, 88], detune: 2, keys: 1 }),
      op(80, 1, { rates: [56, 42, 40, 58], levels: [99, 86, 82], touch: 4, fade: 22 }),
    ],
    {
      feedback: 5,
      lfoWave: 'sine',
      lfo_rate: 5,
      lfo_pitch: 8,
      lfoPitchSens: 2,
      lfoDelay: 50,
      spread: 0.4,
    },
  ),
  patch(
    'breath-flute',
    'Breath Flute',
    'Brass & Winds',
    'A soft pipe with a puff of air and a late vibrato.',
    5,
    -1.5,
    [
      op(97, 1, { rates: [64, 50, 50, 62], levels: [99, 95, 94], keys: 1, lfo: 1 }),
      op(54, 1, { rates: [66, 48, 50, 60], levels: [99, 80, 76], touch: 4, fade: 12 }),
      op(66, 2, { rates: [66, 50, 50, 64], levels: [99, 80, 76], touch: 3, lfo: 1 }),
      op(44, 1, { rates: [70, 50, 50, 60], levels: [99, 70, 60], touch: 4, fade: 12 }),
      op(66, 3, { rates: [90, 58, 60, 70], levels: [99, 40, 30], touch: 4, keys: 1 }),
      op(88, 7.31, { rates: [92, 50, 60, 70], levels: [99, 80, 70], touch: 2, fade: 18 }),
    ],
    {
      feedback: 7,
      lfoWave: 'sine',
      lfo_rate: 4.8,
      lfo_pitch: 14,
      lfo_amp: 14,
      lfoPitchSens: 2,
      lfoDelay: 60,
    },
  ),
  patch(
    'frosted-pad',
    'Frosted Pad',
    'Pads & Strings',
    'A cold, glassy pad that opens slowly and hangs on.',
    5,
    1.8,
    [
      op(90, 1, { rates: [44, 36, 30, 34], levels: [99, 94, 90], detune: 3, keys: 0 }),
      op(64, 2, { rates: [34, 30, 26, 32], levels: [99, 84, 70], touch: 2, fade: 17, lfo: 1 }),
      op(88, 1, { rates: [42, 36, 30, 34], levels: [99, 94, 90], detune: -4, keys: 0 }),
      op(58, 5, { rates: [30, 30, 26, 32], levels: [99, 76, 60], touch: 2, fade: 22, lfo: 2 }),
      op(76, 2, { rates: [38, 34, 30, 32], levels: [99, 90, 84], detune: 5, keys: 0 }),
      op(54, 7, { rates: [28, 28, 24, 30], levels: [99, 70, 50], touch: 2, fade: 23, lfo: 2 }),
    ],
    { lfoWave: 'triangle', lfo_rate: 0.3, lfo_amp: 46, lfoSync: 'off', spread: 0.8 },
  ),
  patch(
    'silk-strings',
    'Silk Strings',
    'Pads & Strings',
    'Four detuned players on every note, so it holds four notes.',
    3,
    -2.1,
    [
      op(92, 1, { rates: [54, 44, 40, 48], levels: [99, 95, 93], keys: 1 }),
      op(72, 1, { rates: [52, 42, 40, 46], levels: [99, 90, 88], touch: 2, fade: 16 }),
      op(56, 2, { rates: [50, 42, 40, 46], levels: [99, 86, 82], touch: 2, fade: 18 }),
      op(86, 2, { rates: [52, 44, 40, 48], levels: [99, 94, 92], detune: 3, keys: 1 }),
      op(66, 2, { rates: [50, 42, 40, 46], levels: [99, 88, 86], touch: 2, fade: 18 }),
      op(58, 1, { rates: [50, 42, 40, 46], levels: [99, 88, 86], touch: 2, fade: 16 }),
    ],
    {
      feedback: 5,
      unison: 'on',
      unison_detune: 14,
      spread: 0.8,
      lfoWave: 'sine',
      lfo_rate: 5.4,
      lfo_pitch: 7,
      lfoPitchSens: 2,
      lfoDelay: 40,
    },
  ),
  patch(
    'filtered-bloom',
    'Filtered Bloom',
    'Pads & Strings',
    'A rich chord under a filter that opens and closes on its own.',
    7,
    0.7,
    [
      op(92, 1, { rates: [60, 40, 36, 40], levels: [99, 96, 94], detune: 4, keys: 0 }),
      op(76, 1, { rates: [60, 40, 36, 40], levels: [99, 92, 90], touch: 1, fade: 17 }),
      op(90, 0.5, { rates: [58, 40, 36, 40], levels: [99, 96, 94], detune: -3, keys: 0 }),
      op(70, 1, { rates: [58, 40, 36, 40], levels: [99, 92, 90], touch: 1, fade: 17 }),
      op(66, 2, { rates: [58, 40, 36, 40], levels: [99, 90, 88], touch: 1, fade: 19 }),
      op(60, 1, { rates: [58, 40, 36, 40], levels: [99, 90, 88], touch: 1, fade: 17 }),
    ],
    {
      feedback: 5,
      filterOn: 'on',
      cutoff: 320,
      resonance: 0.25,
      filter_env: 0.55,
      f_attack: 1400,
      f_decay: 3200,
      f_sustain: 0.3,
      f_release: 1500,
      spread: 0.7,
      character: 0.2,
    },
  ),
  patch(
    'sixteenth-gate',
    'Sixteenth Gate',
    'Leads & Rhythm',
    'Hold a chord and it chops into sixteenths at the song tempo.',
    5,
    -1.6,
    [
      op(92, 1, { rates: [92, 50, 50, 64], levels: [99, 96, 95], lfo: 3, keys: 0 }),
      op(74, 2, { rates: [92, 50, 50, 64], levels: [99, 88, 84], touch: 3, fade: 20 }),
      op(88, 1, { rates: [92, 50, 50, 64], levels: [99, 96, 95], lfo: 3, detune: 5, keys: 0 }),
      op(70, 3, { rates: [92, 50, 50, 64], levels: [99, 86, 80], touch: 3, fade: 23 }),
      op(78, 2, { rates: [92, 50, 50, 64], levels: [99, 94, 92], lfo: 3, detune: -5, keys: 0 }),
      op(64, 1, { rates: [92, 50, 50, 64], levels: [99, 88, 86], touch: 3, fade: 16 }),
    ],
    { feedback: 4, lfoWave: 'square', lfoDivision: '1/16', lfo_amp: 92, spread: 0.6 },
  ),
  patch(
    'guitar-chime',
    'Guitar Chime',
    'Guitar & Bass',
    'Each note you pick rings a small bell an octave up, under your own sound.',
    5,
    -0.2,
    [
      op(92, 2, { rates: [98, 34, 24, 48], levels: [99, 78, 0], keys: 2 }),
      op(66, 7, { rates: [98, 48, 34, 50], levels: [99, 60, 0], touch: 4, fade: 22 }),
      op(84, 4, { rates: [98, 38, 28, 48], levels: [99, 70, 0], detune: 3, keys: 2 }),
      op(56, 3.5, { rates: [98, 50, 36, 50], levels: [99, 54, 0], touch: 4, fade: 22 }),
      op(76, 1, { rates: [96, 34, 26, 48], levels: [99, 76, 0], keys: 2 }),
      silent,
    ],
    { source: 'pitch', blend: 0.45, spread: 0.5 },
  ),
  patch(
    'electric-shadow',
    'Electric Shadow',
    'Guitar & Bass',
    'An electric piano that doubles your line and follows your bends.',
    5,
    -5.4,
    [
      op(95, 1, { rates: [96, 30, 22, 58], levels: [99, 86, 40], keys: 2 }),
      op(58, 12, { rates: [98, 62, 44, 66], levels: [99, 40, 0], touch: 5, fade: 26 }),
      op(90, 1, { rates: [96, 30, 22, 58], levels: [99, 86, 40], detune: 3, keys: 2 }),
      op(70, 1, { rates: [96, 38, 26, 58], levels: [99, 76, 30], touch: 4, fade: 14 }),
      op(78, 2, { rates: [96, 36, 26, 58], levels: [99, 70, 0], keys: 2 }),
      op(56, 1, { rates: [96, 42, 30, 58], levels: [99, 70, 0], touch: 4, fade: 14 }),
    ],
    { source: 'pitch', pitchMode: 'bend', blend: 0.55, spread: 0.3, character: 0.15 },
  ),
  patch(
    'string-driven',
    'String Driven',
    'Guitar & Bass',
    'Your guitar bends the tone itself. Dig in and it turns rough.',
    5,
    -4.9,
    [
      op(95, 1, { rates: [95, 40, 34, 60], levels: [99, 95, 92], keys: 1 }),
      op(64, 1, { rates: [95, 40, 34, 60], levels: [99, 90, 84], touch: 3, fade: 17 }),
      op(88, 1, { rates: [95, 40, 34, 60], levels: [99, 95, 92], detune: 4, keys: 1 }),
      op(58, 2, { rates: [95, 40, 34, 60], levels: [99, 88, 80], touch: 3, fade: 19 }),
      op(80, 0.5, { rates: [95, 40, 34, 60], levels: [99, 94, 90], keys: 1 }),
      op(50, 1, { rates: [95, 40, 34, 60], levels: [99, 88, 80], touch: 3, fade: 17 }),
    ],
    {
      source: 'pitch',
      pitchMode: 'bend',
      input_mod: 0.35,
      inputTarget: 'carriers',
      feedback: 2,
      blend: 0.8,
    },
  ),
  patch(
    'swell-choir',
    'Swell Choir',
    'Guitar & Bass',
    'A slow, breathy choir behind your playing. Let notes ring.',
    5,
    -3.8,
    [
      op(90, 1, { rates: [42, 36, 34, 34], levels: [99, 95, 92], detune: 4, keys: 0 }),
      op(66, 1, { rates: [44, 36, 34, 34], levels: [99, 90, 86], touch: 1, fade: 14 }),
      op(88, 1, { rates: [40, 36, 34, 34], levels: [99, 95, 92], detune: -5, keys: 0 }),
      op(56, 3, { rates: [40, 36, 34, 34], levels: [99, 86, 80], touch: 1, fade: 19 }),
      op(78, 2, { rates: [36, 36, 34, 32], levels: [99, 92, 88], detune: 2, keys: 0 }),
      op(54, 2, { rates: [36, 36, 34, 32], levels: [99, 86, 80], touch: 1, fade: 18 }),
    ],
    {
      source: 'pitch',
      glide: 0.06,
      feedback: 2,
      unison: 'on',
      unison_detune: 11,
      spread: 0.9,
      lfoWave: 'sine',
      lfo_rate: 4.6,
      lfo_pitch: 9,
      lfoPitchSens: 2,
      blend: 0.5,
    },
  ),
  patch(
    'sub-octave-bass',
    'Sub Octave',
    'Guitar & Bass',
    'A clean octave below a bass guitar, with just enough edge to hear it.',
    5,
    -3.5,
    [
      op(98, 0.5, { rates: [92, 40, 36, 68], levels: [99, 96, 94], touch: 1, keys: 0 }),
      op(50, 0.5, { rates: [94, 44, 36, 66], levels: [99, 84, 76], touch: 2, fade: 12 }),
      op(84, 1, { rates: [92, 40, 36, 68], levels: [99, 94, 90], touch: 1, keys: 0 }),
      op(58, 1, { rates: [94, 46, 36, 66], levels: [99, 80, 70], touch: 3, fade: 14 }),
      silent,
      silent,
    ],
    { source: 'pitch', trackProfile: 'bass', blend: 0.5 },
  ),
  patch(
    'bass-grinder',
    'Bass Grinder',
    'Guitar & Bass',
    'A bass guitar driving the top of a dense stack: thick, metallic and loud.',
    16,
    -7,
    [
      op(98, 1, { rates: [95, 42, 36, 68], levels: [99, 96, 94], touch: 1, keys: 0 }),
      op(72, 1, { rates: [95, 42, 36, 66], levels: [99, 90, 86], touch: 2, fade: 18 }),
      op(64, 0.5, { rates: [95, 42, 36, 66], levels: [99, 90, 86], touch: 2, fade: 18 }),
      op(56, 2, { rates: [95, 42, 36, 66], levels: [99, 86, 80], touch: 3, fade: 20 }),
      op(60, 1, { rates: [95, 42, 36, 66], levels: [99, 88, 82], touch: 2, fade: 20 }),
      op(56, 3, { rates: [95, 46, 36, 66], levels: [99, 80, 70], touch: 3, fade: 22 }),
    ],
    {
      source: 'pitch',
      trackProfile: 'bass',
      pitchMode: 'bend',
      input_mod: 0.3,
      inputTarget: 'modulators',
      feedback: 4,
      character: 0.4,
      blend: 0.7,
    },
  ),
]
