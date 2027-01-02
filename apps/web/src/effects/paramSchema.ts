import type { EffectKind } from './Effect'
import type { EffectParams } from './Effect'
import type { BlockKind } from '../engine/blocks/Block'
import { MIXER_INPUT_COUNT } from '../engine/blocks/MixerBlock'
import { PARAM_RANGES } from './generatedParamRanges'
import { TEMPO_SYNC_KEY, TEMPO_SYNC_OPTIONS, isTempoSynced } from './tempoSync'
import type { BlockInstance, EdgeInstance } from '../state/graphStore'
import { blockInstanceLabel } from '../components/grid/blockOptions'
import { isReturnKind, relayLinkOf, sendForBus } from '../engine/blocks/relays'
import type { KnobTaper } from './knobTaper'
import { FM_OPERATORS, FM_PARAM_DEFAULTS, type FmParam } from './fmConfig'
import { FM_SYNTH_CONFIG_FIELDS, synthConfigFields, type SynthKind } from './synthConfig'

interface KnobField {
  key: string
  label: string
  control: 'knob'
  min: number
  max: number
  step: number
  defaultValue: number
  formatValue: (value: number) => string
  /** Visually clusters fields (e.g. EQ's 4 bands) - purely a rendering hint. */
  group?: string
  /** The group's title where it differs from `group`, e.g. the block feeding a mixer input. */
  groupLabel?: string
  /** Text under the knob inside a titled group (GROUP_PANEL_KINDS), where `label` would repeat the title. */
  shortLabel?: string
  /** Knob diameter in px for this field; overrides the kind's default from KNOB_SIZE_BY_KIND. */
  size?: number
  /** Render as a small vertical fader with a detent at `defaultValue` instead of a knob (still a numeric param). */
  fader?: boolean
  /** If set, the field is only rendered when this returns true for the current values. */
  visible?: (values: EffectParams) => boolean
  /** Human-readable help shown in knob tooltip and Effect Details dialog. */
  description?: string
  /** If set, the knob renders disabled - used by the Mixer for inputs with no block connected (issue #428). */
  disabled?: boolean
  /** The knob stays in place, but renders disabled unless this returns true for the current values. */
  enabled?: (values: EffectParams) => boolean
  /** Non-linear knob travel (see effects/knobTaper.ts); the stored value stays in the param's unit. */
  taper?: KnobTaper
  /** The knob steps through exactly these values instead of sweeping min..max. */
  detents?: readonly number[]
  /** Shown only in the block's details dialog, not on the main panel (blocks with many controls). */
  detailsOnly?: boolean
}

interface SelectField {
  key: string
  label: string
  control: 'select'
  options: Array<{ value: string; label: string }>
  defaultValue: string
  group?: string
  /** If set, the field is only rendered when this returns true for the current values. */
  visible?: (values: EffectParams) => boolean
  /**
   * Model/character-style selector (Reverb's Algorithm, Delay's Model,
   * Tremolo's Shape, Compressor's Character, ...). Rendered in its own row
   * above the knob cluster instead of mixed into it, so the "which model is
   * this?" choice reads first.
   */
  primary?: boolean
  /** Human-readable help shown in select tooltip and Effect Details dialog. */
  description?: string
  /** Shown only in the block's details dialog, not on the main panel (blocks with many controls). */
  detailsOnly?: boolean
}

/**
 * An on/off param, rendered as a button. Stored as the number 0 or 1, not a
 * boolean: that is what the core param takes, and its preset loader skips
 * anything that isn't a number.
 */
export interface ToggleField {
  key: string
  label: string
  control: 'toggle'
  /** A small button, where a row of knobs leaves little room. */
  small?: boolean
  /** Text on the button itself, e.g. "Ø". */
  buttonLabel: string
  /** Accessible name - the button text alone rarely says what it switches. */
  ariaLabel: string
  min: number
  max: number
  defaultValue: number
  group?: string
  /** If set, the field is only rendered when this returns true for the current values. */
  visible?: (values: EffectParams) => boolean
  description?: string
  disabled?: boolean
  detailsOnly?: boolean
}

export type ParamFieldSchema = KnobField | SelectField | ToggleField

/** Knob diameter used when neither the field nor its kind sets one. */
export const DEFAULT_KNOB_SIZE = 54

/**
 * Per-kind knob diameter (px). Kinds listed here are also laid out tighter (see
 * EffectParamsPanel). A block that is only sometimes short of room doesn't need
 * it: the inspector shrinks its knobs to keep them on one row (see useRowFit).
 */
export const KNOB_SIZE_BY_KIND: Partial<Record<BlockKind, number>> = {
  eq: 40,
  mixer: 36,
  'multiband-compressor': 40,
}

/** Kinds whose main panel puts each group of controls in its own titled inner panel. */
export const GROUP_PANEL_KINDS: ReadonlySet<BlockKind> = new Set<BlockKind>([
  'mixer',
  'multiband-compressor',
])

type SymbolRange = { min: number; max: number }
/** reverb is excluded - see the comment above EFFECT_PARAM_SCHEMAS.reverb for why its knobs
 * can't be sourced from the generated per-symbol range map the way every other kind's can. */
type RangeKind = Exclude<keyof typeof PARAM_RANGES, 'reverb'>

/**
 * A knob's min/max, sourced from the core's own param table (issue #72)
 * instead of hand-duplicated here - packages/core/param_schema.json is the
 * source of truth, generated into generatedParamRanges.ts by
 * scripts/gen-param-schema.mjs. Everything else about a field (step,
 * defaultValue, formatValue, group, visible) is a UI presentation choice
 * with no core-side equivalent and stays hand-written below.
 */
function range(kind: RangeKind, symbol: string): SymbolRange {
  const forKind = PARAM_RANGES[kind] as Record<string, SymbolRange>
  const found = forKind[symbol]
  if (!found) throw new Error(`paramSchema: no generated range for ${kind}.${symbol}`)
  return found
}

const dB = (value: number) => `${value.toFixed(0)}dB`
/**
 * A linear I/O trim gain (0..1.5) rendered as dB: 1 → "0.0dB" (unity),
 * 1.5 → "+3.5dB", 0.5 → "−6.0dB", 0 → "−∞dB". Positive boosts carry an
 * explicit "+" so boost vs. cut reads at a glance; the minus is the same
 * U+2212 the meter peak readouts use.
 */
const trimDb = (value: number) => {
  if (value <= 0) return '−∞dB'
  const db = 20 * Math.log10(value)
  if (db === 0) return '0.0dB'
  const sign = db > 0 ? '+' : ''
  return `${sign}${db.toFixed(1).replace('-', '−')}dB`
}
/** A linear gain as dB, for level controls. */
export const gainDb = (value: number) => {
  if (value <= 0) return '−∞'
  const db = 20 * Math.log10(value)
  return `${db > 0.05 ? '+' : db < -0.05 ? '−' : ''}${Math.abs(db).toFixed(1)} dB`
}
const percent = (value: number) => `${Math.round(value * 100)}%`
const hz = (value: number) =>
  value >= 1000 ? `${(value / 1000).toFixed(1)}kHz` : `${Math.round(value)}Hz`
/** A cut that does nothing at the bottom of its range. */
const hzOrOff = (value: number) => (value <= 20 ? 'Off' : hz(value))
const ratio = (value: number) => `${value.toFixed(1)}:1`
const plain = (value: number) => value.toFixed(2)
// The reverb's width/predelay/spin/wander/earlySend params (see
// getReverbRawSchemas below) are already in their display unit, unlike `ms`/
// `percent` above (which convert from seconds/a 0-1 fraction) - these three
// just format the raw value, no conversion.
const msRaw = (value: number) => `${Math.round(value)}ms`
const msPrecise = (value: number) => `${value.toFixed(1)}ms`
const percentRaw = (value: number) => `${Math.round(value)}%`
const degrees = (value: number) => `${Math.round(value)}°`
const hzPrecise = (value: number) => `${value.toFixed(1)}Hz`

const semisWhole = (v: number) => `${Math.round(v)}st`
const signedDb = (value: number) => `${value > 0 ? '+' : ''}${value.toFixed(1)}dB`

/** The multiband compressor's bands, low to high: what their param keys start with. */
export const COMP_BANDS = ['low', 'mid', 'high'] as const
export type CompBand = (typeof COMP_BANDS)[number]

const COMP_CHARACTERS = [
  { value: 'clean', label: 'Clean' },
  { value: 'opto', label: 'Opto' },
  { value: 'fet', label: 'FET' },
  { value: 'varimu', label: 'Varimu' },
]

/** One band of the multiband compressor. Defaults match multiband_compressor.cpp's. */
function compBandFields(band: CompBand, attack: number, release: number): ParamFieldSchema[] {
  const group = `${band[0]!.toUpperCase()}${band.slice(1)}`
  const knob = (name: string, shortLabel: string) => ({
    key: `${band}_${name}`,
    label: `${group} ${shortLabel}`,
    shortLabel,
    control: 'knob' as const,
    ...range('multiband-compressor', `${band}_${name}`),
    group,
  })
  return [
    {
      ...knob('threshold', 'Threshold'),
      step: 1,
      defaultValue: -24,
      formatValue: dB,
      description: 'Level where this band starts to be turned down.',
    },
    {
      ...knob('ratio', 'Ratio'),
      step: 0.5,
      defaultValue: 3,
      formatValue: ratio,
      description: 'How hard this band is held above its threshold.',
    },
    {
      ...knob('attack', 'Attack'),
      step: 0.1,
      defaultValue: attack,
      formatValue: msPrecise,
      taper: 'log',
      detailsOnly: true,
      description: 'How fast this band is turned down. Too fast distorts low notes.',
    },
    {
      ...knob('release', 'Release'),
      step: 1,
      defaultValue: release,
      formatValue: msRaw,
      taper: 'log',
      detailsOnly: true,
      description: 'How long this band takes to recover once the signal falls back.',
    },
    {
      ...knob('gain', 'Gain'),
      step: 0.5,
      defaultValue: 0,
      formatValue: signedDb,
      description: 'Level of this band after its compression.',
    },
    {
      key: `${band}_on`,
      label: 'Compress',
      control: 'toggle',
      buttonLabel: 'On',
      ariaLabel: `Compress the ${band} band`,
      ...range('multiband-compressor', `${band}_on`),
      defaultValue: 1,
      group,
      detailsOnly: true,
      description: 'Off: this band is not compressed. It still plays, at its Gain.',
    },
  ]
}

/** One Mixer input's controls. */
function mixerInputFields(i: number): Array<KnobField | ToggleField> {
  const group = `In ${i + 1}`
  const fields: Array<KnobField | ToggleField> = [
    {
      key: `in${i}_level`,
      description: 'Mixer input level.',
      label: `In ${i + 1} Level`,
      shortLabel: 'Volume',
      control: 'knob',
      ...range('mixer', `in${i}_level`),
      step: 0.01,
      defaultValue: 1,
      formatValue: percent,
      group,
    },
    {
      key: `in${i}_pan`,
      description: 'Mixer input pan.',
      label: `In ${i + 1} Pan`,
      shortLabel: 'Pan',
      control: 'knob',
      ...range('mixer', `in${i}_pan`),
      step: 0.01,
      defaultValue: 0,
      formatValue: plain,
      group,
    },
    {
      key: `in${i}_invert`,
      description:
        'Flips the phase (polarity) of this input. If two blended paths sound thin, flip one and keep whichever setting has more low end.',
      label: `Input ${i + 1} Phase`,
      buttonLabel: 'Ø',
      ariaLabel: `Invert phase, Input ${i + 1}`,
      control: 'toggle',
      ...range('mixer', `in${i}_invert`),
      defaultValue: 0,
      group,
      detailsOnly: true,
    },
    {
      key: `in${i}_mute`,
      description: 'Silences this input.',
      label: `Input ${i + 1} Mute`,
      buttonLabel: 'M',
      ariaLabel: `Mute, Input ${i + 1}`,
      control: 'toggle',
      ...range('mixer', `in${i}_mute`),
      defaultValue: 0,
      group,
      detailsOnly: true,
    },
    {
      key: `in${i}_solo`,
      description: 'Silences every input that is not soloed.',
      label: `Input ${i + 1} Solo`,
      buttonLabel: 'S',
      ariaLabel: `Solo, Input ${i + 1}`,
      control: 'toggle',
      ...range('mixer', `in${i}_solo`),
      defaultValue: 0,
      group,
      detailsOnly: true,
    },
  ]
  return fields
}

function eqBand(index: number, freqDefault: number): ParamFieldSchema[] {
  const group = `Band ${index + 1}`
  const typeKey = `band${index}_type`
  const fields: ParamFieldSchema[] = [
    {
      key: `band${index}_frequency`,
      label: 'Freq',
      control: 'knob',
      ...range('eq', `band${index}_frequency`),
      step: 10,
      defaultValue: freqDefault,
      formatValue: hz,
      group,
      visible: parametricOnly,
    },
    {
      key: `band${index}_gain`,
      label: 'Gain',
      control: 'knob',
      ...range('eq', `band${index}_gain`),
      step: 0.5,
      defaultValue: 0,
      formatValue: dB,
      group,
      // A notch always cuts all the way, so it has no gain.
      visible: (v) => parametricOnly(v) && v[typeKey] !== 'notch',
    },
    {
      key: `band${index}_q`,
      label: 'Q',
      control: 'knob',
      ...range('eq', `band${index}_q`),
      step: 0.1,
      defaultValue: 0.707,
      formatValue: plain,
      group,
      visible: parametricOnly,
    },
  ]
  if (index === 1 || index === 2) {
    fields.push({
      key: typeKey,
      label: `Band ${index + 1} Type`,
      control: 'select',
      options: [
        { value: 'bell', label: 'Bell' },
        { value: 'low-shelf', label: 'Low shelf' },
        { value: 'high-shelf', label: 'High shelf' },
        { value: 'notch', label: 'Notch' },
      ],
      defaultValue: 'bell',
      group,
      visible: parametricOnly,
      detailsOnly: true,
      description:
        'Bell lifts or cuts around the frequency. A shelf moves everything below or above it. Notch removes one narrow spot, such as hum or a ringing note.',
    })
  }
  return fields
}

/** The EQ's parametric bands are out of the signal path in graphic mode, so their knobs hide. */
const parametricOnly = (v: EffectParams) => v.mode !== 'graphic'
const graphicOnly = (v: EffectParams) => v.mode === 'graphic'

// Filter: which controls do something depends on its type and mode.
const filterTypeOf = (v: EffectParams) => v.type ?? 'wah'
const filterUsesEnvelope = (v: EffectParams) => filterTypeOf(v) === 'envelope' || v.mode === 'env'
const filterUsesLfo = (v: EffectParams) => v.mode === 'lfo'

/** ISO octave centres of the graphic EQ, in core order (graphic0_gain ... graphic9_gain). */
export const EQ_GRAPHIC_BANDS: ReadonlyArray<{ key: string; label: string; hz: number }> = [
  { key: 'graphic0_gain', label: '31', hz: 31.25 },
  { key: 'graphic1_gain', label: '62', hz: 62.5 },
  { key: 'graphic2_gain', label: '125', hz: 125 },
  { key: 'graphic3_gain', label: '250', hz: 250 },
  { key: 'graphic4_gain', label: '500', hz: 500 },
  { key: 'graphic5_gain', label: '1k', hz: 1000 },
  { key: 'graphic6_gain', label: '2k', hz: 2000 },
  { key: 'graphic7_gain', label: '4k', hz: 4000 },
  { key: 'graphic8_gain', label: '8k', hz: 8000 },
  { key: 'graphic9_gain', label: '16k', hz: 16000 },
]

function eqGraphicFields(): KnobField[] {
  const bands: KnobField[] = EQ_GRAPHIC_BANDS.map((b) => ({
    key: b.key,
    label: b.label,
    control: 'knob',
    ...range('eq', b.key),
    step: 0.5,
    defaultValue: 0,
    formatValue: dB,
    group: 'Graphic',
    fader: true,
    visible: graphicOnly,
  }))
  return bands
}

/** A fresh block stores no algorithm yet; the core starts it on Hall. */
const reverbAlgorithmOf = (v: EffectParams) => v.reverbAlgorithm ?? 'hall'

/**
 * Declarative per-effect-kind field list, driving one generic renderer
 * (EffectParamsPanel) instead of bespoke UI per effect. Ranges/defaults
 * mirror each effect class's own constructor/setter defaults. Fields only
 * expose each effect's real DSP parameters - the app's shared dry/wet Mix
 * and output Level are deliberately not here (see Effect.ts); effects that
 * ship a native dry/wet or output control (Compressor's Mix, Reverb's Dry)
 * declare that original param in its own place below.
 */
export const EFFECT_PARAM_SCHEMAS: Record<EffectKind, ParamFieldSchema[]> = {
  'noise-gate': [
    {
      key: 'threshold',
      label: 'Threshold',
      control: 'knob',
      ...range('noise-gate', 'threshold'),
      step: 1,
      defaultValue: -40,
      formatValue: dB,
      description: 'Level where the effect starts acting. Lower catches more signal.',
    },
    {
      key: 'hysteresis',
      label: 'Hysteresis',
      control: 'knob',
      ...range('noise-gate', 'hysteresis'),
      step: 0.5,
      defaultValue: 4,
      formatValue: dB,
      description: 'Gap between open/close thresholds. Prevents chattering.',
    },
    {
      key: 'attack',
      label: 'Attack',
      control: 'knob',
      ...range('noise-gate', 'attack'),
      step: 0.5,
      defaultValue: 0.5,
      formatValue: msRaw,
      description: 'How fast the effect engages after crossing threshold.',
    },
    {
      key: 'hold',
      label: 'Hold',
      control: 'knob',
      ...range('noise-gate', 'hold'),
      step: 5,
      defaultValue: 50,
      formatValue: msRaw,
      description: 'Time the gate stays open after signal drops.',
    },
    {
      key: 'release',
      label: 'Release',
      control: 'knob',
      ...range('noise-gate', 'release'),
      step: 10,
      defaultValue: 100,
      formatValue: msRaw,
      description: 'Time to fade back to idle after hold. Longer = smoother.',
    },
    {
      key: 'range',
      label: 'Range',
      control: 'knob',
      ...range('noise-gate', 'range'),
      step: 1,
      defaultValue: -80,
      formatValue: dB,
      description: 'Gain reduction when closed. -100 dB = silent.',
    },
    {
      key: 'mix',
      label: 'Mix',
      control: 'knob',
      min: 0,
      max: 1,
      step: 0.01,
      defaultValue: 0.4,
      formatValue: percent,
      description: 'Dry/wet blend. 0 = dry, 1 = fully wet.',
    },
  ],
  compressor: [
    {
      key: 'threshold',
      label: 'Threshold',
      control: 'knob',
      ...range('compressor', 'threshold'),
      step: 1,
      defaultValue: -18,
      formatValue: dB,
      description: 'Level where the effect starts acting. Lower catches more signal.',
    },
    {
      key: 'ratio',
      label: 'Ratio',
      control: 'knob',
      ...range('compressor', 'ratio'),
      step: 0.5,
      defaultValue: 4,
      formatValue: ratio,
      description: 'Compression ratio above threshold. 4:1 is moderate, higher is stronger.',
    },
    {
      key: 'attack',
      label: 'Attack',
      control: 'knob',
      ...range('compressor', 'attack'),
      step: 1,
      defaultValue: 5,
      formatValue: msRaw,
      description: 'How fast the effect engages after crossing threshold.',
    },
    {
      key: 'release',
      label: 'Release',
      control: 'knob',
      ...range('compressor', 'release'),
      step: 10,
      defaultValue: 100,
      formatValue: msRaw,
      description:
        'Time for gain reduction to recover once the signal falls back. Longer = smoother.',
    },
    {
      key: 'knee',
      label: 'Knee',
      control: 'knob',
      ...range('compressor', 'knee'),
      step: 1,
      defaultValue: 0,
      formatValue: dB,
      description: 'Softness at threshold. 0 = hard, higher = gentler onset.',
    },
    {
      key: 'makeup_gain',
      label: 'Makeup',
      control: 'knob',
      ...range('compressor', 'makeup_gain'),
      step: 0.5,
      defaultValue: 0,
      formatValue: dB,
      description: 'Output gain to make up for level lost to compression.',
    },
    {
      key: 'sidechain_hpf',
      label: 'Sidechain HPF',
      control: 'knob',
      ...range('compressor', 'sidechain_hpf'),
      step: 5,
      defaultValue: 20,
      formatValue: hzOrOff,
      description:
        "Makes the compressor react less to notes below this frequency, so low strings don't pull everything down. It does not filter the sound.",
    },
    {
      key: 'mix',
      label: 'Mix',
      control: 'knob',
      ...range('compressor', 'mix'),
      step: 0.01,
      defaultValue: 1,
      formatValue: percent,
      description: 'Dry/wet blend. 0 = dry, 1 = fully wet.',
    },
    {
      // character is a select in the UI, but a plain numeric param core-side
      // (0..3) - see range('compressor', 'character') if a range is ever
      // needed here; the option value strings are 100% UI-invented, nothing
      // in param_schema.json enumerates them.
      key: 'character',
      label: 'Character',
      control: 'select',
      options: COMP_CHARACTERS,
      defaultValue: 'clean',
    },
  ],
  'multiband-compressor': [
    ...compBandFields('low', 20, 200),
    ...compBandFields('mid', 10, 120),
    ...compBandFields('high', 5, 80),
    {
      key: 'low_split',
      label: 'Low Split',
      control: 'knob',
      ...range('multiband-compressor', 'low_split'),
      step: 1,
      defaultValue: 200,
      formatValue: hz,
      taper: 'log',
      group: 'Shared',
      detailsOnly: true,
      description: 'Where the low band ends and the mid band starts.',
    },
    {
      key: 'high_split',
      label: 'High Split',
      control: 'knob',
      ...range('multiband-compressor', 'high_split'),
      step: 10,
      defaultValue: 2000,
      formatValue: hz,
      taper: 'log',
      group: 'Shared',
      detailsOnly: true,
      description: 'Where the mid band ends and the high band starts.',
    },
    {
      key: 'knee',
      label: 'Knee',
      control: 'knob',
      ...range('multiband-compressor', 'knee'),
      step: 1,
      defaultValue: 6,
      formatValue: dB,
      group: 'Shared',
      detailsOnly: true,
      description: 'Softness at every threshold. 0 = hard, higher = gentler onset.',
    },
    {
      key: 'mix',
      label: 'Mix',
      control: 'knob',
      ...range('multiband-compressor', 'mix'),
      step: 0.01,
      defaultValue: 1,
      formatValue: percent,
      group: 'Shared',
      description:
        'Dry/wet blend. Use it instead of a parallel dry path, which would cancel at the splits.',
    },
    {
      key: 'character',
      label: 'Character',
      control: 'select',
      options: COMP_CHARACTERS,
      defaultValue: 'clean',
      group: 'Shared',
      detailsOnly: true,
      description: 'Compressor model used by every band.',
    },
  ],
  eq: [
    ...eqBand(0, 100),
    ...eqBand(1, 500),
    ...eqBand(2, 2000),
    ...eqBand(3, 6000),
    ...eqGraphicFields(),
    {
      key: 'low_cut',
      label: 'HPF',
      control: 'knob',
      ...range('eq', 'low_cut'),
      step: 5,
      defaultValue: 20,
      formatValue: hz,
      group: 'Cuts',
      description: 'High-pass filter after the bands. Trims boom without spending a band.',
    },
    {
      key: 'high_cut',
      label: 'LPF',
      control: 'knob',
      ...range('eq', 'high_cut'),
      step: 50,
      defaultValue: 20000,
      formatValue: hz,
      group: 'Cuts',
      description: 'Low-pass filter after the bands. Trims fizz without spending a band.',
    },
    {
      key: 'low_slope',
      label: 'HPF Slope',
      control: 'select',
      options: [
        { value: '12', label: '12 dB/oct' },
        { value: '24', label: '24 dB/oct' },
      ],
      defaultValue: '12',
      group: 'Cuts',
      detailsOnly: true,
      description: 'How fast the high-pass filter falls away. 24 dB/oct is the tighter cut.',
    },
    {
      key: 'high_slope',
      label: 'LPF Slope',
      control: 'select',
      options: [
        { value: '12', label: '12 dB/oct' },
        { value: '24', label: '24 dB/oct' },
      ],
      defaultValue: '12',
      group: 'Cuts',
      detailsOnly: true,
      description: 'How fast the low-pass filter falls away. 24 dB/oct is the tighter cut.',
    },
    {
      key: 'mix',
      label: 'Mix',
      control: 'knob',
      min: 0,
      max: 1,
      step: 0.01,
      defaultValue: 1,
      formatValue: percent,
      description: 'Dry/wet blend. 0 = dry, 1 = fully wet.',
    },
    {
      key: 'out_level',
      label: 'Output',
      control: 'knob',
      ...range('eq', 'out_level'),
      step: 0.5,
      defaultValue: 0,
      formatValue: dB,
      description:
        'Level after the EQ. Use it to match the bypassed level, so you judge the tone and not the volume.',
    },
    {
      key: 'mode',
      label: 'Mode',
      control: 'select',
      options: [
        { value: 'parametric', label: 'Parametric' },
        { value: 'graphic', label: 'Graphic' },
      ],
      defaultValue: 'parametric',
      group: 'Mode',
      primary: true,
      description: 'Parametric: 4 sweepable bands. Graphic: 10 fixed octave sliders.',
    },
  ],
  chorus: [
    {
      key: 'rate',
      label: 'Rate',
      control: 'knob',
      visible: (v) => !isTempoSynced(v),
      ...range('chorus', 'rate'),
      step: 0.05,
      defaultValue: 0.2,
      formatValue: hz,
      description: 'LFO rate. Controls speed of modulation.',
    },
    {
      key: 'depth',
      label: 'Depth',
      control: 'knob',
      ...range('chorus', 'depth'),
      step: 0.1,
      defaultValue: 0.8,
      formatValue: msRaw,
      description: 'Modulation depth. Deeper = more pitch movement.',
    },
    {
      key: 'delay',
      label: 'Delay',
      control: 'knob',
      ...range('chorus', 'delay'),
      step: 0.5,
      defaultValue: 5.5,
      formatValue: msRaw,
      description: 'Base delay time. Sets centre of the sweep.',
    },
    {
      key: 'feedback',
      label: 'Feedback',
      control: 'knob',
      ...range('chorus', 'feedback'),
      step: 0.01,
      defaultValue: 0.15,
      formatValue: percent,
      description: 'Regeneration around the effect. Adds thickness or resonance.',
    },
    {
      key: 'mix',
      label: 'Mix',
      control: 'knob',
      min: 0,
      max: 1,
      step: 0.01,
      defaultValue: 0.4,
      formatValue: percent,
      description: 'Dry/wet blend. 0 = dry, 1 = fully wet.',
    },
    {
      // Named values, not '0'/'1': stringParamMaps.ts already owns
      // `stereo` -> { mono: 0, stereo: 1 } for tremolo, so both block facades
      // send the same number and web/desktop can't drift.
      key: 'stereo',
      label: 'Image',
      control: 'select',
      options: [
        { value: 'stereo', label: 'Stereo' },
        { value: 'mono', label: 'Mono' },
      ],
      defaultValue: 'stereo',
      description:
        'Stereo offsets the two channels\u2019 LFOs by a quarter cycle for width. Mono sweeps them together, which survives a later mono sum instead of partly cancelling.',
    },
    {
      key: TEMPO_SYNC_KEY,
      label: 'Sync',
      control: 'select',
      options: TEMPO_SYNC_OPTIONS,
      defaultValue: 'off',
      description: 'Lock to the global tempo (header BPM). Off = free-running.',
    },
  ],
  flanger: [
    {
      key: 'rate',
      label: 'Rate',
      control: 'knob',
      visible: (v) => !isTempoSynced(v),
      ...range('flanger', 'rate'),
      step: 0.05,
      defaultValue: 0.2,
      formatValue: hz,
      description: 'LFO rate. Controls speed of modulation.',
    },
    {
      key: 'depth',
      label: 'Depth',
      control: 'knob',
      ...range('flanger', 'depth'),
      step: 0.1,
      defaultValue: 0.4,
      formatValue: msRaw,
      description: 'Modulation depth. Deeper = more pitch movement.',
    },
    {
      key: 'delay',
      label: 'Delay',
      control: 'knob',
      ...range('flanger', 'delay'),
      step: 0.05,
      defaultValue: 0.3,
      formatValue: msRaw,
      description: 'Base delay time. Sets the bottom of the sweep.',
    },
    {
      key: 'feedback',
      label: 'Feedback',
      control: 'knob',
      ...range('flanger', 'feedback'),
      step: 0.01,
      defaultValue: 0.25,
      formatValue: percent,
      description: 'Regeneration around the effect. Adds thickness or resonance.',
    },
    {
      key: 'polarity',
      label: 'Polarity',
      control: 'select',
      options: [
        { value: 'positive', label: 'Positive' },
        { value: 'negative', label: 'Negative' },
      ],
      defaultValue: 'positive',
      description:
        'Direction of the feedback. Positive is the bright, metallic jet. Negative is hollower.',
    },
    {
      key: 'spread',
      label: 'Spread',
      control: 'knob',
      ...range('flanger', 'spread'),
      step: 1,
      defaultValue: 0,
      formatValue: degrees,
      description:
        'Moves the right side\u2019s sweep ahead of the left. 0 keeps them together, 180 is the widest.',
    },
    {
      key: 'through_zero',
      label: 'Thru-Zero',
      control: 'select',
      options: [
        { value: 'off', label: 'Off' },
        { value: 'add', label: 'Add' },
        { value: 'cancel', label: 'Cancel' },
      ],
      defaultValue: 'off',
      description:
        'Tape-style flanging, where the effect catches up with the dry sound and passes it. Add peaks as they meet, Cancel drops out.',
    },
    {
      key: 'mix',
      label: 'Mix',
      control: 'knob',
      min: 0,
      max: 1,
      step: 0.01,
      defaultValue: 0.4,
      formatValue: percent,
      description: 'Dry/wet blend. 0 = dry, 1 = fully wet.',
    },
    {
      key: TEMPO_SYNC_KEY,
      label: 'Sync',
      control: 'select',
      options: TEMPO_SYNC_OPTIONS,
      defaultValue: 'off',
      description: 'Lock to the global tempo (header BPM). Off = free-running.',
    },
  ],
  phaser: [
    {
      key: 'rate',
      label: 'Speed',
      control: 'knob',
      ...range('phaser', 'rate'),
      step: 0.05,
      defaultValue: 0.5,
      formatValue: hz,
      description:
        'The pedal\u2019s Speed knob. Slow for the EVH swirl, fast for Leslie-like warble.',
    },
    {
      key: 'script',
      label: 'Voice',
      control: 'select',
      options: [
        { value: 'script', label: 'Script' },
        { value: 'block', label: 'Block' },
      ],
      defaultValue: 'script',
      description:
        'The EVH pedal\u2019s Script switch. Script is the vintage voice - light regeneration, soft chewy sweep. Block is hotter feedback for sharper, more resonant peaks.',
    },
    {
      key: 'mix',
      label: 'Mix',
      control: 'knob',
      min: 0,
      max: 1,
      step: 0.01,
      defaultValue: 0.4,
      formatValue: percent,
      description: 'Dry/wet blend. 0 = dry, 1 = fully wet.',
    },
  ],
  tremolo: [
    {
      key: 'rate',
      label: 'Rate',
      control: 'knob',
      visible: (v) => !isTempoSynced(v),
      ...range('tremolo', 'rate'),
      step: 0.1,
      defaultValue: 4,
      formatValue: hz,
      description: 'LFO rate. Controls speed of modulation.',
    },
    {
      key: 'depth',
      label: 'Depth',
      control: 'knob',
      ...range('tremolo', 'depth'),
      step: 0.01,
      defaultValue: 0.5,
      formatValue: percent,
      description: 'Amplitude modulation depth. Deeper = stronger volume pulse.',
    },
    {
      // shape is a select in the UI, backed by a plain numeric param
      // core-side (0..2, see range('tremolo', 'shape')) - the option value
      // strings are 100% UI-invented, same situation as compressor.character.
      key: 'shape',
      label: 'Shape',
      control: 'select',
      options: [
        { value: 'sine', label: 'Sine' },
        { value: 'triangle', label: 'Triangle' },
        { value: 'square', label: 'Square' },
      ],
      defaultValue: 'sine',
    },
    {
      key: 'stereo',
      label: 'Mode',
      control: 'select',
      options: [
        { value: 'mono', label: 'Mono' },
        { value: 'stereo', label: 'Stereo' },
      ],
      defaultValue: 'stereo',
      description: 'Stereo mode. Mono = same both sides, Stereo = antiphase width.',
    },
    {
      key: 'mode',
      label: 'Type',
      control: 'select',
      options: [
        { value: 'normal', label: 'Normal' },
        { value: 'harmonic', label: 'Harmonic' },
      ],
      defaultValue: 'normal',
      description: 'Mode selector for this block.',
    },
    {
      key: 'bias',
      label: 'Bias',
      control: 'knob',
      ...range('tremolo', 'bias'),
      step: 0.01,
      defaultValue: 0,
      formatValue: percent,
      visible: (v) => v.shape !== 'square',
      description:
        'Leans the wave. Up stays loud and dips briefly, down stays quiet and peaks briefly. 0 is even.',
    },
    {
      key: 'crossover',
      label: 'Crossover',
      control: 'knob',
      ...range('tremolo', 'crossover'),
      step: 10,
      defaultValue: 800,
      formatValue: hz,
      visible: (v) => v.mode === 'harmonic',
      description: 'Where Harmonic splits the lows from the highs.',
    },
    {
      key: 'mix',
      label: 'Mix',
      control: 'knob',
      min: 0,
      max: 1,
      step: 0.01,
      defaultValue: 0.4,
      formatValue: percent,
      description: 'Dry/wet blend. 0 = dry, 1 = fully wet.',
    },
    {
      key: TEMPO_SYNC_KEY,
      label: 'Sync',
      control: 'select',
      options: TEMPO_SYNC_OPTIONS,
      defaultValue: 'off',
      description: 'Lock to the global tempo (header BPM). Off = free-running.',
    },
  ],
  'ring-mod': [
    {
      key: 'frequency',
      label: 'Frequency',
      control: 'knob',
      ...range('ring-mod', 'frequency'),
      step: 0.1,
      taper: 'log',
      defaultValue: 400,
      formatValue: (value) => (value < 100 ? hzPrecise(value) : hz(value)),
      description:
        'Pitch of the tone your signal is multiplied by. High is bell-like, low is a rough buzz, and below about 20 Hz it pulses like a tremolo.',
    },
    {
      key: 'drive',
      label: 'Drive',
      control: 'knob',
      ...range('ring-mod', 'drive'),
      step: 0.01,
      defaultValue: 0.2,
      formatValue: percent,
      description: 'Adds grit to the effect without making it louder.',
    },
    {
      key: 'tone',
      label: 'Tone',
      control: 'knob',
      ...range('ring-mod', 'tone'),
      step: 10,
      taper: 'log',
      defaultValue: 20000,
      formatValue: (value) => (value >= 20000 ? 'Off' : hz(value)),
      description:
        'Cuts the highs of the effect, to soften its edge. Your dry signal is untouched.',
    },
    {
      key: 'width',
      label: 'Width',
      control: 'knob',
      ...range('ring-mod', 'width'),
      step: 0.01,
      defaultValue: 0.3,
      formatValue: percent,
      description: 'Spreads the effect between left and right. 0 is mono.',
    },
    {
      key: 'mix',
      label: 'Mix',
      control: 'knob',
      min: 0,
      max: 1,
      step: 0.01,
      defaultValue: 0.5,
      formatValue: percent,
      description: 'Dry/wet blend. 0 = dry, 1 = fully wet.',
    },
  ],
  filter: [
    {
      key: 'frequency',
      label: 'Frequency',
      control: 'knob',
      ...range('filter', 'frequency'),
      step: 1,
      taper: 'log',
      defaultValue: 800,
      formatValue: hz,
      description:
        'Filter frequency. Sweep it as a wah pedal, or set where the envelope or LFO starts.',
    },
    {
      key: 'q',
      label: 'Q',
      control: 'knob',
      ...range('filter', 'q'),
      step: 0.1,
      defaultValue: 2,
      formatValue: plain,
      description: 'Resonance/Q. Higher = narrower, more ringing.',
    },
    {
      key: 'drive',
      label: 'Drive',
      control: 'knob',
      ...range('filter', 'drive'),
      step: 0.01,
      defaultValue: 0,
      formatValue: percent,
      description: 'Saturation/drive. Adds grit before or inside the effect.',
    },
    {
      key: 'sensitivity',
      label: 'Sensitivity',
      control: 'knob',
      visible: filterUsesEnvelope,
      ...range('filter', 'sensitivity'),
      step: 0.01,
      defaultValue: 0.5,
      formatValue: percent,
      description: 'Sensitivity to picking dynamics. Higher = opens on softer playing.',
    },
    {
      key: 'depth',
      label: 'Depth',
      control: 'knob',
      visible: (v) => filterUsesEnvelope(v) || filterUsesLfo(v),
      ...range('filter', 'depth'),
      step: 0.01,
      defaultValue: 0.5,
      formatValue: percent,
      description: 'How far the envelope or LFO sweeps the filter.',
    },
    {
      key: 'env_attack',
      label: 'Attack',
      control: 'knob',
      visible: filterUsesEnvelope,
      detailsOnly: true,
      ...range('filter', 'env_attack'),
      step: 0.1,
      taper: 'log',
      defaultValue: 4,
      formatValue: msPrecise,
      description: 'How fast the filter moves when you pick. Slower softens the sweep.',
    },
    {
      key: 'env_release',
      label: 'Release',
      control: 'knob',
      visible: filterUsesEnvelope,
      detailsOnly: true,
      ...range('filter', 'env_release'),
      step: 1,
      taper: 'log',
      defaultValue: 65,
      formatValue: msRaw,
      description: 'How fast the filter returns as the note fades.',
    },
    {
      key: 'lfo_rate',
      label: 'LFO Rate',
      control: 'knob',
      visible: (v) => filterUsesLfo(v) && !isTempoSynced(v),
      ...range('filter', 'lfo_rate'),
      step: 0.1,
      defaultValue: 1,
      formatValue: hzPrecise,
      description: 'LFO rate for modulation.',
    },
    {
      key: 'mix',
      label: 'Mix',
      control: 'knob',
      min: 0,
      max: 1,
      step: 0.01,
      defaultValue: 0.5,
      formatValue: percent,
      description: 'Dry/wet blend. 0 = dry, 1 = fully wet.',
    },
    {
      key: 'mode',
      label: 'Mode',
      control: 'select',
      options: [
        { value: 'pedal', label: 'Pedal' },
        { value: 'env', label: 'Env' },
        { value: 'lfo', label: 'LFO' },
      ],
      defaultValue: 'pedal',
      description:
        'What moves the filter: the Frequency knob, your picking, or an LFO. Envelope always follows picking; LFO adds movement to it.',
    },
    {
      key: 'type',
      label: 'Type',
      control: 'select',
      options: [
        { value: 'wah', label: 'Wah' },
        { value: 'envelope', label: 'Envelope' },
        { value: 'ladder', label: 'Ladder' },
      ],
      defaultValue: 'wah',
      description: 'Filter type: Wah=bandpass sweep, Envelope=follower, Ladder=4-pole resonant.',
    },
    {
      key: 'env_direction',
      label: 'Direction',
      control: 'select',
      visible: filterUsesEnvelope,
      detailsOnly: true,
      options: [
        { value: 'up', label: 'Up' },
        { value: 'down', label: 'Down' },
      ],
      defaultValue: 'up',
      description: 'Whether picking sweeps the filter up or down from Frequency.',
    },
    {
      key: 'wah_voice',
      label: 'Voice',
      control: 'select',
      visible: (v) => filterTypeOf(v) === 'wah',
      options: [
        { value: 'classic', label: 'Classic' },
        { value: 'vocal', label: 'Vocal' },
        { value: 'full', label: 'Full' },
        { value: 'bandpass', label: 'Bandpass' },
      ],
      defaultValue: 'classic',
      description:
        'Classic keeps some low end, Vocal is narrower and leaner, Full is broad and thick, Bandpass is the peak alone.',
    },
    {
      key: 'slope',
      label: 'Slope',
      control: 'select',
      visible: (v) => filterTypeOf(v) === 'ladder',
      options: [
        { value: '12', label: '12 dB' },
        { value: '18', label: '18 dB' },
        { value: '24', label: '24 dB' },
      ],
      defaultValue: '24',
      description: 'How steeply the ladder cuts above Frequency, in dB per octave.',
    },
    {
      key: TEMPO_SYNC_KEY,
      label: 'Sync',
      control: 'select',
      visible: filterUsesLfo,
      options: TEMPO_SYNC_OPTIONS,
      defaultValue: 'off',
      description:
        'Lock the LFO to the global tempo (header BPM) for a tempo-synced auto-wah. Applies in LFO mode. Off = free-running.',
    },
  ],
  'pitch-shifter': [
    {
      key: 'mode',
      label: 'Mode',
      control: 'select',
      options: [
        { value: 'detune', label: 'Detune' },
        { value: 'whammy', label: 'Whammy' },
      ],
      defaultValue: 'whammy',
      primary: true,
      description: 'Mode selector for this block.',
    },
    {
      key: 'pitch',
      label: 'Pitch',
      control: 'knob',
      ...range('pitch-shifter', 'pitch'),
      step: 1,
      defaultValue: 0,
      formatValue: plain,
      description: 'Pitch shift in semitones.',
    },
    {
      key: 'detune_cents',
      label: 'Detune',
      control: 'knob',
      ...range('pitch-shifter', 'detune_cents'),
      step: 1,
      defaultValue: 5,
      formatValue: plain,
      description: 'Fine detune in cents for doubling/chorus width.',
    },
    {
      key: 'mix',
      label: 'Mix',
      control: 'knob',
      min: 0,
      max: 1,
      step: 0.01,
      defaultValue: 0.5,
      formatValue: percent,
      description: 'Dry/wet blend. 0 = dry, 1 = fully wet.',
    },
  ],
  'granular-delay': [
    {
      key: 'time',
      label: 'Time',
      control: 'knob',
      visible: (v) => !isTempoSynced(v),
      ...range('granular-delay', 'time'),
      step: 1,
      defaultValue: 400,
      formatValue: msRaw,
      description:
        'How long until the sound comes back. With Freeze on, it sets how much sound is held, up to 600 ms.',
    },
    {
      key: TEMPO_SYNC_KEY,
      label: 'Sync',
      control: 'select',
      options: TEMPO_SYNC_OPTIONS,
      defaultValue: 'off',
      description: 'Lock Time to the global tempo (header BPM). Off = free-running.',
    },
    {
      key: 'grain_size',
      label: 'Grain Size',
      control: 'knob',
      taper: 'log',
      ...range('granular-delay', 'grain_size'),
      step: 1,
      defaultValue: 80,
      formatValue: msRaw,
      description: 'Length of each piece of sound. Short is choppy, long is smooth.',
    },
    {
      key: 'density',
      label: 'Density',
      control: 'knob',
      ...range('granular-delay', 'density'),
      step: 1,
      defaultValue: 25,
      formatValue: hz,
      description: 'Grains per second. Low leaves gaps between short grains, high fills them.',
    },
    {
      key: 'pitch',
      label: 'Pitch',
      control: 'knob',
      ...range('granular-delay', 'pitch'),
      step: 1,
      defaultValue: 0,
      formatValue: semisWhole,
      description:
        'Shifts the grains in semitones. Every repeat shifts again, so with Feedback up they climb or fall.',
    },
    {
      key: 'jitter',
      label: 'Jitter',
      control: 'knob',
      ...range('granular-delay', 'jitter'),
      step: 0.01,
      defaultValue: 0.1,
      formatValue: percent,
      description: 'Scatters the grains around Time. 0 is a clean echo, 100% a loose cloud.',
    },
    {
      key: 'feedback',
      label: 'Feedback',
      control: 'knob',
      ...range('granular-delay', 'feedback'),
      step: 0.01,
      defaultValue: 0.3,
      formatValue: percent,
      description: 'How much of each repeat comes round again. It always fades away.',
    },
    {
      key: 'spread',
      label: 'Spread',
      control: 'knob',
      ...range('granular-delay', 'spread'),
      step: 0.01,
      defaultValue: 0.5,
      formatValue: percent,
      description: 'Places the grains between left and right, and moves repeats across.',
    },
    {
      key: 'character',
      label: 'Character',
      control: 'knob',
      ...range('granular-delay', 'character'),
      step: 0.01,
      defaultValue: 0,
      formatValue: percent,
      description: 'Makes each repeat darker and rougher than the one before.',
    },
    {
      key: 'freeze',
      label: 'Freeze',
      control: 'toggle',
      buttonLabel: 'On',
      ariaLabel: 'Freeze the sound',
      ...range('granular-delay', 'freeze'),
      defaultValue: 0,
      description:
        'Holds the last sound you played for as long as it is on, so you can play over it.',
    },
    {
      key: 'mix',
      label: 'Mix',
      control: 'knob',
      min: 0,
      max: 1,
      step: 0.01,
      defaultValue: 0.4,
      formatValue: percent,
      description: 'Effect level on top of your dry signal. 100% is the effect alone.',
    },
  ],
  rotary: [
    {
      key: 'drive',
      label: 'Drive',
      control: 'knob',
      ...range('rotary', 'drive'),
      step: 0.01,
      defaultValue: 0.2,
      formatValue: percent,
      description: 'Saturation/drive. Adds grit before or inside the effect.',
    },
    {
      key: 'horn_level',
      label: 'Horn',
      control: 'knob',
      ...range('rotary', 'horn_level'),
      step: 0.01,
      defaultValue: 0.7,
      formatValue: percent,
      description: 'Horn (high rotor) level. Balances shimmer.',
    },
    {
      key: 'drum_level',
      label: 'Drum',
      control: 'knob',
      ...range('rotary', 'drum_level'),
      step: 0.01,
      defaultValue: 0.7,
      formatValue: percent,
      description: 'Drum (low rotor) level. More = more throb.',
    },
    {
      key: 'mic_distance',
      label: 'Mic',
      control: 'knob',
      ...range('rotary', 'mic_distance'),
      step: 0.01,
      defaultValue: 0.3,
      formatValue: percent,
      description: 'Virtual mic distance. Close = bright/wide, far = darker/narrower.',
    },
    {
      key: 'spread',
      label: 'Mic Spread',
      control: 'knob',
      ...range('rotary', 'spread'),
      step: 1,
      defaultValue: 180,
      formatValue: degrees,
      description:
        'Angle between the two mics. 180 swings the most from side to side, 0 is one mic in the middle.',
    },
    {
      key: 'crossover',
      label: 'Crossover',
      control: 'knob',
      ...range('rotary', 'crossover'),
      step: 10,
      defaultValue: 800,
      formatValue: hz,
      description: 'Crossover frequency splitting high vs low rotors.',
    },
    {
      key: 'velocity',
      label: 'Velocity',
      control: 'knob',
      ...range('rotary', 'velocity'),
      step: 0.01,
      defaultValue: 0.5,
      formatValue: percent,
      description:
        'Fine trim on the selected speed: 50% is the mode\u2019s canonical rate, 0% half, 100% double. Stop stays stopped.',
    },
    {
      key: 'mix',
      label: 'Mix',
      control: 'knob',
      min: 0,
      max: 1,
      step: 0.01,
      defaultValue: 0.5,
      formatValue: percent,
      description: 'Dry/wet blend. 0 = dry, 1 = fully wet.',
    },
    {
      key: 'speed',
      label: 'Type',
      control: 'select',
      options: [
        { value: 'stop', label: 'Stop' },
        { value: 'chorale', label: 'Chorale' },
        { value: 'tremolo', label: 'Tremolo' },
      ],
      defaultValue: 'chorale',
      description:
        'Speed selector, like a type: Stop=braked, Chorale=slow, Tremolo=fast, with ramped acceleration.',
    },
  ],
  // 3 character models: Digital (clean), Analog (BBD-style filtering +
  // saturation), Tape (Analog + wow/flutter pitch modulation).
  delay: [
    {
      key: 'time',
      label: 'Time',
      control: 'knob',
      visible: (v) => !isTempoSynced(v),
      ...range('delay', 'time'),
      step: 5,
      defaultValue: 300,
      formatValue: msRaw,
      description: 'Base time/delay. Sets repeat/spacing.',
    },
    {
      key: 'feedback',
      label: 'Feedback',
      control: 'knob',
      ...range('delay', 'feedback'),
      step: 0.01,
      defaultValue: 0.4,
      formatValue: percent,
      description: 'Regeneration around the effect. Adds thickness or resonance.',
    },
    {
      key: 'tone',
      label: 'Tone',
      control: 'knob',
      ...range('delay', 'tone'),
      step: 50,
      defaultValue: 6000,
      formatValue: hz,
      description: 'Low-pass tone on repeats. Lower = darker decay.',
    },
    {
      key: 'wow_depth',
      label: 'Wow Depth',
      control: 'knob',
      ...range('delay', 'wow_depth'),
      step: 0.1,
      defaultValue: 1.5,
      formatValue: msRaw,
      visible: (v) => v.model === 'tape',
      description: 'Tape wow depth (Tape model). Adds pitch wobble.',
    },
    {
      key: 'wow_rate',
      label: 'Wow Rate',
      control: 'knob',
      ...range('delay', 'wow_rate'),
      step: 0.05,
      defaultValue: 0.5,
      formatValue: hz,
      visible: (v) => v.model === 'tape',
      description: 'Tape wow rate. Speed of wobble.',
    },

    {
      key: 'width',
      label: 'Width',
      control: 'knob',
      ...range('delay', 'width'),
      step: 0.01,
      defaultValue: 1,
      formatValue: percent,
      visible: (v) => v.stereo_mode === 'ping-pong',
      description: 'Stereo width. Only meaningful in Ping-Pong mode.',
    },
    {
      key: 'mix',
      label: 'Mix',
      control: 'knob',
      min: 0,
      max: 1,
      step: 0.01,
      defaultValue: 0.1,
      formatValue: percent,
      description: 'Dry/wet blend. 0 = dry, 1 = fully wet.',
    },
    {
      key: 'level',
      label: 'Level',
      control: 'knob',
      min: 0,
      max: 1.5,
      step: 0.01,
      defaultValue: 1,
      formatValue: percent,
      description: 'Output level trim after the effect.',
    },

    {
      // model is a select in the UI, backed by a plain numeric param
      // core-side (0..2, see range('delay', 'model')) - same situation as
      // compressor.character/tremolo.shape.
      key: 'model',
      label: 'Model',
      control: 'select',
      options: [
        { value: 'digital', label: 'Digital' },
        { value: 'analog', label: 'Analog' },
        { value: 'tape', label: 'Tape' },
      ],
      defaultValue: 'digital',
    },
    {
      key: 'tape_type',
      label: 'Tape',
      control: 'select',
      options: [
        { value: 'classic', label: 'Classic' },
        { value: 'machine', label: 'Machine' },
      ],
      defaultValue: 'classic',
      visible: (v) => v.model === 'tape',
      description:
        'Classic is a light, simple tape sound. Machine models a tape recorder: every repeat loses highs, and loud notes saturate. Uses more CPU.',
    },
    {
      // stereo_mode is a select in the UI over a plain numeric core param
      // (0 = Stereo, 1 = Ping-Pong), like model above. It is deliberately
      // independent of model, so any character can ping-pong (#314).
      key: 'stereo_mode',
      label: 'Mode',
      control: 'select',
      options: [
        { value: 'stereo', label: 'Stereo' },
        { value: 'ping-pong', label: 'Ping-Pong' },
      ],
      defaultValue: 'stereo',
    },
    {
      key: TEMPO_SYNC_KEY,
      label: 'Sync',
      control: 'select',
      options: TEMPO_SYNC_OPTIONS,
      defaultValue: 'off',
      description: 'Lock to the global tempo (header BPM). Off = free-running.',
    },
  ],
  // Four permissive reverb algorithms (packages/core, issue #372): Hall, Room, Plate,
  // Early Reflections. Each algorithm exposes a different subset of the
  // user-facing knobs — damping, width, dryLevel, wetLevel and duck are universal;
  // roomSize is on all but Early Reflections; predelay/spin/wander/earlySend vary by algorithm. Per-
  // field `visible` predicates hide knobs the current algorithm doesn't
  // support (the C++ side harmlessly ignores out-of-range indices).
  //
  // Not sourced from generatedParamRanges.ts, unlike every other kind above:
  // roomSize/damping are UI-only abstractions (no 1:1 core symbol at all -
  // computed via per-algorithm formulas into decay/high_cut), and the
  // remaining knobs' core symbols aren't consistent across the 4 algorithm
  // variants for "the same" UI concept (Hall's `delay` vs. Room's
  // `predelay` both back this one `predelay` knob) - see
  // packages/core/param_schema.json's reverb.comment and reverb.derived.
  //
  // The knob defaults here are placeholders: getParamSchema replaces them with
  // the current algorithm's own (see REVERB_SCHEMAS).
  reverb: [
    {
      key: 'roomSize',
      label: 'Size',
      control: 'knob',
      min: 0,
      max: 0.97,
      step: 0.01,
      defaultValue: 0.84,
      formatValue: percent,
      visible: (v) => reverbAlgorithmOf(v) !== 'early-reflections',
      description: 'Virtual room size. Larger = longer decay (per-algorithm).',
    },
    {
      key: 'damping',
      label: 'Damping',
      control: 'knob',
      min: 0,
      max: 1,
      step: 0.01,
      defaultValue: 0.5,
      formatValue: percent,
      description: 'High-frequency damping. Higher = darker, less ring.',
    },
    {
      key: 'width',
      label: 'Width',
      control: 'knob',
      min: 50,
      max: 150,
      step: 1,
      defaultValue: 100,
      formatValue: percentRaw,
      description: 'Stereo width of the reverb field. 100% = as recorded, higher = wider.',
    },
    {
      key: 'predelay',
      label: 'Predelay',
      control: 'knob',
      min: 0,
      max: 100,
      step: 1,
      defaultValue: 20,
      formatValue: msRaw,
      visible: (v) => reverbAlgorithmOf(v) !== 'early-reflections',
      description: 'Pre-delay before reverb onset. Separates dry from wet.',
    },
    {
      key: 'spin',
      label: 'Spin',
      control: 'knob',
      min: 0,
      max: 10,
      step: 0.1,
      defaultValue: 0.6,
      formatValue: hzPrecise,
      visible: (v) =>
        reverbAlgorithmOf(v) === 'hall' ||
        reverbAlgorithmOf(v) === 'room' ||
        reverbAlgorithmOf(v) === 'spring',
      description: 'Spin modulation in late field. More = animated diffusion.',
    },
    {
      key: 'wander',
      label: 'Wander',
      control: 'knob',
      min: 0,
      max: 40,
      step: 0.5,
      defaultValue: 8,
      formatValue: msRaw,
      visible: (v) =>
        reverbAlgorithmOf(v) === 'hall' ||
        reverbAlgorithmOf(v) === 'room' ||
        reverbAlgorithmOf(v) === 'spring',
      description: 'Wander time modulation. More = lusher movement.',
    },
    {
      key: 'earlySend',
      label: 'Early Send',
      control: 'knob',
      min: 0,
      max: 100,
      step: 1,
      defaultValue: 20,
      formatValue: percentRaw,
      visible: (v) => reverbAlgorithmOf(v) === 'hall' || reverbAlgorithmOf(v) === 'room',
      description: 'Send from early reflections into late field. Controls build-up.',
    },
    {
      key: 'dryLevel',
      label: 'Dry',
      control: 'knob',
      min: 0,
      max: 100,
      step: 1,
      defaultValue: 0,
      formatValue: percentRaw,
      description: 'Dry signal kept alongside the reverb. 0 = reverb only.',
    },
    {
      key: 'wetLevel',
      label: 'Level',
      control: 'knob',
      min: 0,
      max: 150,
      step: 1,
      defaultValue: 100,
      formatValue: percentRaw,
      description: 'Amount of reverb. Leaves the dry signal alone.',
    },
    {
      key: 'duck',
      label: 'Duck',
      control: 'knob',
      min: 0,
      max: 100,
      step: 1,
      defaultValue: 0,
      formatValue: percentRaw,
      description: 'Turns the reverb down while you play and lets it bloom in the gaps.',
    },
    {
      key: 'reverbAlgorithm',
      label: 'Algorithm',
      control: 'select',
      options: [
        { value: 'hall', label: 'Hall' },
        { value: 'room', label: 'Room' },
        { value: 'plate', label: 'Plate' },
        { value: 'early-reflections', label: 'Early Reflections' },
        { value: 'spring', label: 'Spring' },
      ],
      defaultValue: 'hall',
      description:
        'Reverb character: Hall=large diffuse, Room=tighter, Plate=dense, Early=reflections only, Spring=boingy tank.',
    },
  ],
}

/** Bass/Mid/Treble/Presence tone stack, ±12dB - shared by every NAM model block kind. */
const AMP_TONE_STACK: KnobField[] = [
  {
    key: 'bass',
    label: 'Bass',
    control: 'knob',
    ...range('amp', 'bass'),
    step: 0.5,
    defaultValue: 0,
    formatValue: dB,
    group: 'EQ',
    description: 'Low shelf after NAM. ±12 dB.',
  },
  {
    key: 'mid',
    label: 'Mid',
    control: 'knob',
    ...range('amp', 'mid'),
    step: 0.5,
    defaultValue: 0,
    formatValue: dB,
    group: 'EQ',
    description: 'Mid peak after NAM.',
  },
  {
    key: 'treble',
    label: 'Treble',
    control: 'knob',
    ...range('amp', 'treble'),
    step: 0.5,
    defaultValue: 0,
    formatValue: dB,
    group: 'EQ',
    description: 'High shelf after NAM.',
  },
  {
    key: 'presence',
    label: 'Presence',
    control: 'knob',
    ...range('amp', 'presence'),
    step: 0.5,
    defaultValue: 0,
    formatValue: dB,
    group: 'EQ',
    description: 'Presence after NAM. High-mid sheen.',
  },
]

/**
 * Pre/post trims - shared by every NAM model block kind and Cab (the
 * core's block input/output trims). NOT sourced from
 * generatedParamRanges.ts: the core's amp.input_level/output_level symbols
 * exist, but mean the loaded capture's dBu calibration (-100..100), a
 * completely different scale/meaning from these UI I/O trim knobs (0..1.5) -
 * see NativeBlock.ts's doc comment. packages/core/param_schema.json has no
 * entry for what these fields actually represent.
 */
const IN_OUT_LEVEL_FIELDS: KnobField[] = [
  {
    key: 'input_level',
    label: 'Input',
    control: 'knob',
    min: 0,
    max: 1.5,
    step: 0.01,
    defaultValue: 1,
    formatValue: trimDb,
    group: 'I/O',
    description: 'Block input trim into model/effect.',
  },
  {
    key: 'output_level',
    label: 'Output',
    control: 'knob',
    min: 0,
    max: 1.5,
    step: 0.01,
    defaultValue: 1,
    formatValue: trimDb,
    group: 'I/O',
    description: 'Block output trim to next block.',
  },
]

/**
 * Schema entries for grid block kinds beyond the 10 effects. The 5 NAM
 * model kinds (amp/amp-cab/pedal/outboard/space) each get the same 4-band
 * tone stack - model loading itself isn't a continuous "param" and stays a
 * dedicated action in the inspector, but the tone controls go through the
 * same generic knob panel as everything else.
 *
 * Slim size is intentionally not exposed per-block in the inspector
 * (see BlockInspector): slimmable models always run at full quality
 * (max slim size = 1) and are not per-block adjustable here. The
 * global quality in SettingsDialog remains the single place to trade
 * fidelity for CPU if needed, but per-block Slim knobs are hidden.
 */
const AMP_CONTROLS: ParamFieldSchema[] = [
  ...AMP_TONE_STACK,
  ...IN_OUT_LEVEL_FIELDS,
  {
    key: 'match_level',
    label: 'Loudness',
    control: 'toggle',
    buttonLabel: 'Match',
    ariaLabel: 'Match the loudness of captures',
    small: true,
    ...range('amp', 'match_level'),
    defaultValue: 0,
    detailsOnly: true,
    description:
      'Plays every capture about equally loud, so you compare their tone and not their volume. Output still works on top.',
  },
]

// ── Mono Synth (#595) ─────────────────────────────────────────────────────
// 31 knobs and 16 selectors: the main panel keeps only what you reach for
// while playing (Play From, Cutoff, Emphasis, Contour, Glide, Blend, Level);
// everything else is `detailsOnly` and lives in the details dialog's
// SynthPanel, grouped by section. Knob defaults mirror kDefaults in
// packages/core/src/dsp/synth_block.cpp; selector fields come from
// synthConfig.ts and reach the core through its config call, not setParam.

const semis = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}st`
const cents = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(Math.round(v))}¢`
const msOrS = (v: number) =>
  v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}s` : `${Math.round(v)}ms`
const seconds = (v: number) => (v < 1 ? `${Math.round(v * 1000)}ms` : `${v.toFixed(2)}s`)
const onOffFmt = (v: number) => (v >= 0.5 ? 'On' : 'Off')
const kbdFmt = (v: number) => ['Off', '1/3', '2/3', 'Full'][Math.round(v * 3)] ?? percent(v)
const dbFmt = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)}dB`
const modMixFmt = (v: number) =>
  v <= 0.01 ? 'Osc 3' : v >= 0.99 ? 'Noise' : `${Math.round((1 - v) * 100)}/${Math.round(v * 100)}`

type SynthKnob = Omit<KnobField, 'control' | 'min' | 'max'> & { key: string }
const synthKnob = (f: SynthKnob, main = false, kind: SynthKind = 'synth'): KnobField => ({
  control: 'knob',
  ...range(kind, f.key),
  ...f,
  ...(main ? {} : { detailsOnly: true }),
})

function synthSelect(
  key: string,
  group: string,
  main = false,
  kind: SynthKind = 'synth',
): SelectField {
  const def = synthConfigFields(kind)[key]
  if (!def || !('options' in def)) throw new Error(`paramSchema: no ${kind} choice ${key}`)
  return {
    key,
    label: def.label,
    control: 'select',
    options: def.options.map(({ value, label }) => ({ value, label })),
    defaultValue: def.defaultValue,
    group,
    description: def.description,
    ...(main ? { primary: true } : { detailsOnly: true }),
  }
}

const SYNTH_FIELDS: ParamFieldSchema[] = [
  // Play - what drives the synth.
  synthSelect('source', 'Play', true),
  synthSelect('midiChannel', 'Play'),
  synthSelect('trackProfile', 'Play'),
  synthSelect('pitchMode', 'Play'),
  synthSelect('octave', 'Play'),
  synthSelect('keyPriority', 'Play'),
  synthSelect('trigger', 'Play'),
  synthSelect('ampSource', 'Play'),
  synthKnob({
    key: 'tracking_sens',
    label: 'Sensitivity',
    group: 'Play',
    step: 0.01,
    defaultValue: 0.5,
    formatValue: percent,
    description:
      'How quiet a note the pitch tracker still follows. Higher picks up softer playing, and more noise.',
  }),
  synthKnob({
    key: 'velocity',
    label: 'Velocity',
    group: 'Play',
    step: 0.01,
    defaultValue: 0.5,
    formatValue: percent,
    description: 'How much MIDI velocity, or picking strength, changes each note.',
  }),
  synthKnob({
    key: 'bend_range',
    label: 'Bend Range',
    group: 'Play',
    step: 1,
    defaultValue: 2,
    formatValue: semisWhole,
    description: 'Semitones a full MIDI pitch-bend moves the note.',
  }),
  // Oscillators
  synthSelect('osc1Range', 'Oscillators'),
  synthSelect('osc1Wave', 'Oscillators'),
  synthSelect('osc2Range', 'Oscillators'),
  synthSelect('osc2Wave', 'Oscillators'),
  synthKnob({
    key: 'osc2_detune',
    label: 'Osc 2 Detune',
    group: 'Oscillators',
    step: 0.01,
    defaultValue: 0.07,
    taper: 'cubic-bipolar',
    formatValue: semis,
    description:
      'Oscillator 2 against oscillator 1. A few hundredths of a semitone thicken the sound; whole semitones make intervals.',
  }),
  synthSelect('osc3Range', 'Oscillators'),
  synthSelect('osc3Wave', 'Oscillators'),
  synthKnob({
    key: 'osc3_detune',
    label: 'Osc 3 Detune',
    group: 'Oscillators',
    step: 0.01,
    defaultValue: 0,
    taper: 'cubic-bipolar',
    formatValue: semis,
    description: 'Oscillator 3 against oscillator 1.',
  }),
  synthSelect('osc3KeyTrack', 'Oscillators'),
  synthKnob({
    key: 'tune',
    label: 'Tune',
    group: 'Oscillators',
    step: 1,
    defaultValue: 0,
    formatValue: cents,
    description: 'Fine tuning of the whole synth, in cents.',
  }),
  // Mixer
  synthKnob({
    key: 'osc1_level',
    label: 'Osc 1',
    group: 'Mixer',
    step: 0.01,
    defaultValue: 1,
    formatValue: percent,
    description: 'Level of oscillator 1 into the filter.',
  }),
  synthKnob({
    key: 'osc2_level',
    label: 'Osc 2',
    group: 'Mixer',
    step: 0.01,
    defaultValue: 0.8,
    formatValue: percent,
    description: 'Level of oscillator 2 into the filter.',
  }),
  synthKnob({
    key: 'osc3_level',
    label: 'Osc 3',
    group: 'Mixer',
    step: 0.01,
    defaultValue: 0,
    formatValue: percent,
    description: 'Level of oscillator 3 into the filter.',
  }),
  synthKnob({
    key: 'noise_level',
    label: 'Noise',
    group: 'Mixer',
    step: 0.01,
    defaultValue: 0,
    formatValue: percent,
    description: 'Level of the noise source into the filter.',
  }),
  synthSelect('noiseColor', 'Mixer'),
  synthKnob({
    key: 'ext_level',
    label: 'External',
    group: 'Mixer',
    step: 0.01,
    defaultValue: 0,
    formatValue: percent,
    description:
      'Your guitar or bass itself, through the synth filter and contours. Push it to drive the filter.',
  }),
  // Filter
  synthKnob(
    {
      key: 'cutoff',
      label: 'Cutoff',
      group: 'Filter',
      step: 1,
      defaultValue: 1200,
      taper: 'log',
      formatValue: hz,
      description: 'Filter cutoff frequency.',
    },
    true,
  ),
  synthKnob(
    {
      key: 'emphasis',
      label: 'Emphasis',
      group: 'Filter',
      step: 0.01,
      defaultValue: 0.3,
      formatValue: percent,
      description: 'Resonance at the cutoff. Near the top the filter sings on its own.',
    },
    true,
  ),
  synthKnob(
    {
      key: 'contour_amount',
      label: 'Contour',
      group: 'Filter',
      step: 0.01,
      defaultValue: 0.5,
      formatValue: percent,
      description: 'How far the filter contour sweeps the cutoff on each note.',
    },
    true,
  ),
  synthKnob({
    key: 'kbd_track',
    label: 'Kbd Track',
    group: 'Filter',
    step: 1 / 3,
    defaultValue: 1 / 3,
    detents: [0, 1 / 3, 2 / 3, 1],
    formatValue: kbdFmt,
    description: 'How much the cutoff follows the note: off, one third, two thirds or fully.',
  }),
  synthKnob({
    key: 'character',
    label: 'Character',
    group: 'Filter',
    step: 0.01,
    defaultValue: 0.2,
    formatValue: percent,
    description: 'Drive into the filter. Low is clean, high is thick and saturated.',
  }),
  // Contours
  synthKnob({
    key: 'f_attack',
    label: 'Filter Attack',
    group: 'Contours',
    step: 1,
    defaultValue: 5,
    taper: 'log',
    formatValue: msOrS,
    description: 'Filter contour: time to reach full sweep.',
  }),
  synthKnob({
    key: 'f_decay',
    label: 'Filter Decay',
    group: 'Contours',
    step: 1,
    defaultValue: 300,
    taper: 'log',
    formatValue: msOrS,
    description: 'Filter contour: time to fall to the sustain level.',
  }),
  synthKnob({
    key: 'f_sustain',
    label: 'Filter Sustain',
    group: 'Contours',
    step: 0.01,
    defaultValue: 0.3,
    formatValue: percent,
    description: 'Filter contour: level held while the note sounds.',
  }),
  synthKnob({
    key: 'a_attack',
    label: 'Attack',
    group: 'Contours',
    step: 1,
    defaultValue: 2,
    taper: 'log',
    formatValue: msOrS,
    description: 'Loudness contour: time to reach full level.',
  }),
  synthKnob({
    key: 'a_decay',
    label: 'Decay',
    group: 'Contours',
    step: 1,
    defaultValue: 400,
    taper: 'log',
    formatValue: msOrS,
    description: 'Loudness contour: time to fall to the sustain level.',
  }),
  synthKnob({
    key: 'a_sustain',
    label: 'Sustain',
    group: 'Contours',
    step: 0.01,
    defaultValue: 0.8,
    formatValue: percent,
    description: 'Loudness contour: level held while the note sounds.',
  }),
  synthKnob({
    key: 'release',
    label: 'Release',
    group: 'Contours',
    step: 1,
    defaultValue: 1,
    detents: [0, 1],
    formatValue: onOffFmt,
    description:
      'On: when the note ends, the contours fade out over their decay times. Off: a short fixed release.',
  }),
  synthKnob(
    {
      key: 'glide',
      label: 'Glide',
      group: 'Contours',
      step: 0.001,
      defaultValue: 0,
      taper: 'cubic',
      formatValue: seconds,
      description: 'Time to slide from one note to the next.',
    },
    true,
  ),
  // Modulation
  synthKnob({
    key: 'mod_mix',
    label: 'Mod Mix',
    group: 'Modulation',
    step: 0.01,
    defaultValue: 0,
    formatValue: modMixFmt,
    description: 'Modulation source: oscillator 3, noise, or a blend.',
  }),
  synthKnob({
    key: 'mod_amount',
    label: 'Mod Amount',
    group: 'Modulation',
    step: 0.01,
    defaultValue: 0,
    formatValue: percent,
    description: 'Modulation depth. A MIDI mod wheel takes over from this knob once you move it.',
  }),
  synthKnob({
    key: 'mod_osc',
    label: 'To Pitch',
    group: 'Modulation',
    step: 1,
    defaultValue: 0,
    detents: [0, 1],
    formatValue: onOffFmt,
    description: 'Send modulation to the oscillators’ pitch (vibrato, trills).',
  }),
  synthKnob({
    key: 'mod_filter',
    label: 'To Filter',
    group: 'Modulation',
    step: 1,
    defaultValue: 0,
    detents: [0, 1],
    formatValue: onOffFmt,
    description: 'Send modulation to the filter cutoff (wah, growl).',
  }),
  synthKnob({
    key: 'lfo_rate',
    label: 'LFO Rate',
    group: 'Modulation',
    step: 0.01,
    defaultValue: 5,
    taper: 'log',
    formatValue: hzPrecise,
    description: 'Speed of any oscillator set to the Lo range, which then works as an LFO.',
  }),
  // Output
  synthKnob(
    {
      key: 'blend',
      label: 'Blend',
      group: 'Output',
      step: 0.01,
      defaultValue: 1,
      formatValue: percent,
      description: 'Synth against your dry signal. 100% is synth only.',
    },
    true,
  ),
  synthKnob(
    {
      key: 'level',
      label: 'Level',
      group: 'Output',
      step: 0.1,
      defaultValue: 0,
      formatValue: dbFmt,
      description: 'Output level of the synth.',
    },
    true,
  ),
]

// ── P-Synth ────────────────────────────────────────────────────────────
// Laid out like the Mono Synth's: a few knobs in the inspector, the rest in
// PolySynthDetailsPanel. Defaults mirror kDefaults in poly_synth_block.cpp.

const polyKnob = (f: SynthKnob, main = false) => synthKnob(f, main, 'poly-synth')
const polySelect = (key: string, group: string, main = false) =>
  synthSelect(key, group, main, 'poly-synth')
const polyKbdFmt = (v: number) =>
  v <= 0.005 ? 'Off' : v >= 0.995 ? 'Full' : Math.abs(v - 0.5) < 0.005 ? 'Half' : percent(v)

const POLY_SYNTH_FIELDS: ParamFieldSchema[] = [
  // Play
  polySelect('source', 'Play', true),
  polySelect('midiChannel', 'Play'),
  polySelect('trackProfile', 'Play'),
  polySelect('pitchMode', 'Play'),
  polySelect('octave', 'Play'),
  polyKnob({
    key: 'tracking_sens',
    label: 'Sensitivity',
    group: 'Play',
    step: 0.01,
    defaultValue: 0.5,
    formatValue: percent,
    description:
      'How quiet a note the pitch tracker still follows. Higher picks up softer playing, and more noise.',
  }),
  polyKnob({
    key: 'velocity',
    label: 'Velocity',
    group: 'Play',
    step: 0.01,
    defaultValue: 0.5,
    formatValue: percent,
    description: 'How much MIDI velocity, or picking strength, changes each note.',
  }),
  polyKnob({
    key: 'bend_range',
    label: 'Bend Range',
    group: 'Play',
    step: 1,
    defaultValue: 2,
    formatValue: semisWhole,
    description: 'Semitones a full MIDI pitch-bend moves the notes.',
  }),
  polyKnob({
    key: 'glide',
    label: 'Glide',
    group: 'Play',
    step: 0.001,
    defaultValue: 0,
    taper: 'cubic',
    formatValue: seconds,
    description: 'Time each voice takes to slide from its last note to the next.',
  }),
  polySelect('unison', 'Play'),
  polyKnob({
    key: 'unison_detune',
    label: 'Unison Detune',
    group: 'Play',
    step: 0.1,
    defaultValue: 8,
    formatValue: (v) => `${v.toFixed(1)}¢`,
    description: 'How far apart the eight voices spread with Unison on.',
  }),
  polyKnob({
    key: 'tune',
    label: 'Tune',
    group: 'Play',
    step: 1,
    defaultValue: 0,
    formatValue: cents,
    description: 'Fine tuning of the whole synth, in cents.',
  }),
  // Oscillators
  polySelect('oscARange', 'Oscillators'),
  polySelect('oscAShape', 'Oscillators'),
  polyKnob({
    key: 'pw_a',
    label: 'PW A',
    group: 'Oscillators',
    step: 0.01,
    defaultValue: 0.5,
    detents: [0.5],
    formatValue: percent,
    description: 'Pulse width of oscillator A. 50% is a square; needs its pulse wave.',
  }),
  polySelect('oscBRange', 'Oscillators'),
  polySelect('oscBShape', 'Oscillators'),
  polyKnob({
    key: 'pw_b',
    label: 'PW B',
    group: 'Oscillators',
    step: 0.01,
    defaultValue: 0.5,
    detents: [0.5],
    formatValue: percent,
    description: 'Pulse width of oscillator B. 50% is a square; needs its pulse wave.',
  }),
  polyKnob({
    key: 'osc_b_detune',
    label: 'Osc B Detune',
    group: 'Oscillators',
    step: 0.01,
    defaultValue: 0.07,
    taper: 'cubic-bipolar',
    formatValue: semis,
    description:
      'Oscillator B against oscillator A. A few hundredths of a semitone thicken the sound; whole semitones make intervals.',
  }),
  polySelect('sync', 'Oscillators'),
  // Mixer
  polyKnob({
    key: 'osc_a_level',
    label: 'Osc A',
    group: 'Mixer',
    step: 0.01,
    defaultValue: 0.8,
    formatValue: percent,
    description: 'Level of oscillator A into the filter.',
  }),
  polyKnob({
    key: 'osc_b_level',
    label: 'Osc B',
    group: 'Mixer',
    step: 0.01,
    defaultValue: 0.8,
    formatValue: percent,
    description:
      'Level of oscillator B into the filter. At zero it can still drive Sync and Poly Mod.',
  }),
  polyKnob({
    key: 'noise_level',
    label: 'Noise',
    group: 'Mixer',
    step: 0.01,
    defaultValue: 0,
    formatValue: percent,
    description: 'White noise into the filter.',
  }),
  // Filter
  polyKnob(
    {
      key: 'cutoff',
      label: 'Cutoff',
      group: 'Filter',
      step: 1,
      defaultValue: 1400,
      taper: 'log',
      formatValue: hz,
      description: 'Where the 24 dB filter starts closing.',
    },
    true,
  ),
  polyKnob(
    {
      key: 'resonance',
      label: 'Resonance',
      group: 'Filter',
      step: 0.01,
      defaultValue: 0.2,
      formatValue: percent,
      description: 'Emphasis at the cutoff. Near the top the filter sings on its own.',
    },
    true,
  ),
  polyKnob(
    {
      key: 'env_amount',
      label: 'Env Amount',
      group: 'Filter',
      step: 0.01,
      defaultValue: 0.4,
      formatValue: percent,
      description: 'How far the filter envelope opens the cutoff, up to six octaves.',
    },
    true,
  ),
  polyKnob({
    key: 'kbd_track',
    label: 'Kbd Track',
    group: 'Filter',
    step: 0.01,
    defaultValue: 0.5,
    detents: [0, 0.5, 1],
    formatValue: polyKbdFmt,
    description: 'How far the cutoff follows the notes up the keyboard.',
  }),
  polyKnob({
    key: 'character',
    label: 'Character',
    group: 'Filter',
    step: 0.01,
    defaultValue: 0.2,
    formatValue: percent,
    description: 'Mixer drive, oscillator drift and small differences from voice to voice.',
  }),
  // Envelopes
  polyKnob({
    key: 'f_attack',
    label: 'Filter Attack',
    group: 'Envelopes',
    step: 1,
    defaultValue: 5,
    taper: 'log',
    formatValue: msOrS,
    description: 'Time the filter envelope takes to rise.',
  }),
  polyKnob({
    key: 'f_decay',
    label: 'Filter Decay',
    group: 'Envelopes',
    step: 1,
    defaultValue: 600,
    taper: 'log',
    formatValue: msOrS,
    description: 'Time the filter envelope takes to fall to its sustain level.',
  }),
  polyKnob({
    key: 'f_sustain',
    label: 'Filter Sustain',
    group: 'Envelopes',
    step: 0.01,
    defaultValue: 0.4,
    formatValue: percent,
    description: 'Level the filter envelope holds while a note is down.',
  }),
  polyKnob({
    key: 'f_release',
    label: 'Filter Release',
    group: 'Envelopes',
    step: 1,
    defaultValue: 500,
    taper: 'log',
    formatValue: msOrS,
    description: 'Time the filter envelope takes to fade after a note ends.',
  }),
  polyKnob({
    key: 'a_attack',
    label: 'Attack',
    group: 'Envelopes',
    step: 1,
    defaultValue: 5,
    taper: 'log',
    formatValue: msOrS,
    description: 'Time the loudness envelope takes to rise.',
  }),
  polyKnob({
    key: 'a_decay',
    label: 'Decay',
    group: 'Envelopes',
    step: 1,
    defaultValue: 600,
    taper: 'log',
    formatValue: msOrS,
    description: 'Time the loudness envelope takes to fall to its sustain level.',
  }),
  polyKnob({
    key: 'a_sustain',
    label: 'Sustain',
    group: 'Envelopes',
    step: 0.01,
    defaultValue: 0.8,
    formatValue: percent,
    description: 'Level the loudness envelope holds while a note is down.',
  }),
  polyKnob(
    {
      key: 'a_release',
      label: 'Release',
      group: 'Envelopes',
      step: 1,
      defaultValue: 400,
      taper: 'log',
      formatValue: msOrS,
      description: 'Time the loudness envelope takes to fade after a note ends.',
    },
    true,
  ),
  // Modulation
  polySelect('lfoShape', 'Modulation'),
  polyKnob({
    key: 'lfo_rate',
    label: 'LFO Rate',
    group: 'Modulation',
    step: 0.01,
    defaultValue: 4,
    taper: 'log',
    formatValue: hzPrecise,
    description: 'Speed of the LFO, shared by every voice.',
  }),
  polyKnob({
    key: 'lfo_amount',
    label: 'LFO Amount',
    group: 'Modulation',
    step: 0.01,
    defaultValue: 0,
    formatValue: percent,
    description: 'Depth of the LFO. A MIDI mod wheel takes over from this knob once you move it.',
  }),
  polySelect('lfoPitch', 'Modulation'),
  polySelect('lfoPw', 'Modulation'),
  polySelect('lfoFilter', 'Modulation'),
  polyKnob({
    key: 'pmod_env',
    label: 'Filter Env',
    group: 'Modulation',
    step: 0.01,
    defaultValue: 0,
    formatValue: percent,
    description: 'How much of the filter envelope goes into Poly Mod.',
  }),
  polyKnob({
    key: 'pmod_osc_b',
    label: 'Osc B',
    group: 'Modulation',
    step: 0.01,
    defaultValue: 0,
    formatValue: percent,
    description: 'How much of oscillator B goes into Poly Mod, for bell and metal tones.',
  }),
  polySelect('pmodPitch', 'Modulation'),
  polySelect('pmodFilter', 'Modulation'),
  // Output
  polyKnob(
    {
      key: 'blend',
      label: 'Blend',
      group: 'Output',
      step: 0.01,
      defaultValue: 1,
      formatValue: percent,
      description: 'Synth against your dry signal. 100% is synth only.',
    },
    true,
  ),
  polyKnob(
    {
      key: 'level',
      label: 'Level',
      group: 'Output',
      step: 0.1,
      defaultValue: 0,
      formatValue: dbFmt,
      description: 'Output level of the synth.',
    },
    true,
  ),
]

// ── FM Synth (epic #854) ───────────────────────────────────────────────
// 30 knobs for playing and automating, and the 158 settings of fmConfig.ts.
// The details dialog lays them out as Play and Edit (FmSynthDetailsPanel).

const fmKnob = (
  key: FmParam,
  f: Omit<SynthKnob, 'key' | 'defaultValue'>,
  main = false,
): KnobField => synthKnob({ key, defaultValue: FM_PARAM_DEFAULTS[key], ...f }, main, 'fm-synth')
const signedPercent = (v: number) =>
  `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(Math.round(v * 100))}%`
const whole = (v: number) => String(Math.round(v))

/** Under which heading a setting is listed. */
function fmGroup(key: string): string {
  const op = /^op(\d)/.exec(key)
  if (op) return `Operator ${op[1]}`
  if (key.startsWith('pitchRate') || key.startsWith('pitchLevel')) return 'Pitch Envelope'
  if (key.startsWith('lfo')) return 'LFO'
  if (key.startsWith('filter')) return 'Filter'
  return ['algorithm', 'oscSync', 'inputTarget'].includes(key) ? 'Tone' : 'Play'
}

const FM_SYNTH_FIELDS: ParamFieldSchema[] = [
  ...Object.entries(FM_SYNTH_CONFIG_FIELDS).map(([key, def]): ParamFieldSchema =>
    'options' in def
      ? synthSelect(key, fmGroup(key), key === 'source', 'fm-synth')
      : {
          key,
          label: def.label,
          control: 'knob',
          min: def.min,
          max: def.max,
          step: 1,
          defaultValue: def.defaultValue,
          formatValue: def.format ?? whole,
          group: fmGroup(key),
          description: def.description,
          detailsOnly: true,
        },
  ),
  ...FM_OPERATORS.map((op) =>
    fmKnob(`op${op}_level`, {
      label: `Op ${op} Level`,
      group: `Operator ${op}`,
      step: 1,
      formatValue: whole,
      description:
        'Output level. On an operator you hear it is loudness; on one that modulates another it is brightness.',
    }),
  ),
  fmKnob(
    'brightness',
    {
      label: 'Brightness',
      group: 'Tone',
      step: 0.01,
      formatValue: signedPercent,
      description: 'Turns every modulator up or down together. 0 is the patch as written.',
    },
    true,
  ),
  fmKnob('feedback', {
    label: 'Feedback',
    group: 'Tone',
    step: 0.1,
    formatValue: (v) => v.toFixed(1),
    description: 'How much the looped operator modulates itself: from a sine to a buzz to noise.',
  }),
  fmKnob('attack', {
    label: 'Attack',
    group: 'Tone',
    step: 0.01,
    formatValue: signedPercent,
    description: "Lengthens or shortens every operator's attack. 0 is the patch as written.",
  }),
  fmKnob('decay', {
    label: 'Decay',
    group: 'Tone',
    step: 0.01,
    formatValue: signedPercent,
    description: "Lengthens or shortens every operator's decay. 0 is the patch as written.",
  }),
  fmKnob(
    'release',
    {
      label: 'Release',
      group: 'Tone',
      step: 0.01,
      formatValue: signedPercent,
      description: 'Lengthens or shortens how notes fade. 0 is the patch as written.',
    },
    true,
  ),
  fmKnob(
    'input_mod',
    {
      label: 'Input Mod',
      group: 'Tone',
      step: 0.01,
      formatValue: percent,
      description:
        'Your instrument at the input modulates the operators, so playing it changes the tone of held notes.',
    },
    true,
  ),
  fmKnob(
    'character',
    {
      label: 'Character',
      group: 'Tone',
      step: 0.01,
      formatValue: percent,
      description: 'From clean to the grain and stepped levels of an early digital synth.',
    },
    true,
  ),
  fmKnob('lfo_rate', {
    label: 'LFO Rate',
    group: 'LFO',
    step: 0.01,
    taper: 'log',
    formatValue: hzPrecise,
    description: 'Speed of the LFO while LFO Tempo is on Free.',
  }),
  fmKnob('lfo_pitch', {
    label: 'LFO Pitch',
    group: 'LFO',
    step: 1,
    formatValue: whole,
    description: 'Vibrato. A MIDI mod wheel adds to it.',
  }),
  fmKnob('lfo_amp', {
    label: 'LFO Amp',
    group: 'LFO',
    step: 1,
    formatValue: whole,
    description: "Tremolo or wah, on the operators whose own LFO Amp isn't 0.",
  }),
  fmKnob('cutoff', {
    label: 'Cutoff',
    group: 'Filter',
    step: 1,
    taper: 'log',
    formatValue: hz,
    description: 'Where the 24 dB filter starts closing. Needs Filter on.',
  }),
  fmKnob('resonance', {
    label: 'Resonance',
    group: 'Filter',
    step: 0.01,
    formatValue: percent,
    description: 'Emphasis at the cutoff. Near the top the filter sings on its own.',
  }),
  fmKnob('filter_env', {
    label: 'Filter Env',
    group: 'Filter',
    step: 0.01,
    formatValue: signedPercent,
    description: 'How far the filter envelope moves the cutoff, up to six octaves either way.',
  }),
  ...(
    [
      ['f_attack', 'Filter Attack', 'Time the filter envelope takes to rise.'],
      ['f_decay', 'Filter Decay', 'Time the filter envelope takes to fall to its sustain level.'],
      ['f_release', 'Filter Release', 'Time the filter envelope takes to fade after a note ends.'],
    ] as const
  ).map(([key, label, description]) =>
    fmKnob(key, {
      label,
      group: 'Filter',
      step: 1,
      taper: 'log',
      formatValue: msOrS,
      description,
    }),
  ),
  fmKnob('f_sustain', {
    label: 'Filter Sustain',
    group: 'Filter',
    step: 0.01,
    formatValue: percent,
    description: 'Level the filter envelope holds while a note is down.',
  }),
  fmKnob('unison_detune', {
    label: 'Unison Detune',
    group: 'Play',
    step: 0.1,
    formatValue: (v) => `${v.toFixed(1)}¢`,
    description: 'How far apart the four voices of a note are with Unison on.',
  }),
  fmKnob('spread', {
    label: 'Spread',
    group: 'Play',
    step: 0.01,
    formatValue: percent,
    description: 'Places the voices across the stereo field. 0 is mono.',
  }),
  fmKnob('glide', {
    label: 'Glide',
    group: 'Play',
    step: 0.001,
    taper: 'cubic',
    formatValue: seconds,
    description: 'Time a note takes to slide from the last one.',
  }),
  fmKnob('velocity', {
    label: 'Velocity',
    group: 'Play',
    step: 0.01,
    formatValue: percent,
    description: 'How much playing harder matters. 100% is as the patch says.',
  }),
  fmKnob('tracking_sens', {
    label: 'Sensitivity',
    group: 'Play',
    step: 0.01,
    formatValue: percent,
    description:
      'How quiet a note the pitch tracker still follows. Higher picks up softer playing, and more noise.',
  }),
  fmKnob(
    'blend',
    {
      label: 'Blend',
      group: 'Output',
      step: 0.01,
      formatValue: percent,
      description: 'Synth against your dry signal. 100% is synth only.',
    },
    true,
  ),
  fmKnob(
    'level',
    {
      label: 'Level',
      group: 'Output',
      step: 0.1,
      formatValue: dbFmt,
      description: 'Output level of the synth.',
    },
    true,
  ),
]

export const BLOCK_PARAM_SCHEMAS: Partial<Record<BlockKind, ParamFieldSchema[]>> = {
  synth: SYNTH_FIELDS,
  'poly-synth': POLY_SYNTH_FIELDS,
  'fm-synth': FM_SYNTH_FIELDS,
  looper: [
    {
      key: 'level',
      label: 'Loop Level',
      control: 'knob',
      ...range('looper', 'level'),
      step: 0.01,
      defaultValue: 1,
      formatValue: trimDb,
      description: 'How loud the loop plays. Your live signal is not changed.',
    },
    {
      key: 'count_in',
      label: 'Count-in',
      control: 'knob',
      ...range('looper', 'count_in'),
      step: 1,
      detents: [0, 1, 2],
      defaultValue: 1,
      formatValue: (v) => (v < 0.5 ? 'Off' : v < 1.5 ? '1 bar' : '2 bars'),
      enabled: (values) => Number(values.sync ?? 0) >= 0.5,
      description:
        'With Sync on, the bars counted before a recording starts. While your DAW plays there is no count-in: the recording starts at its next bar.',
    },
    {
      key: 'sync',
      label: 'Sync',
      control: 'toggle',
      buttonLabel: 'Sync',
      ariaLabel: 'Sync the loop to the tempo',
      ...range('looper', 'sync'),
      defaultValue: 0,
      description:
        'Starts and ends the loop on the bar, at the tempo and time signature of the metronome. In a plugin, those of your DAW.',
    },
  ],
  // Send/Return relays (issue #566): their only knobs are the block I/O
  // trims - a Send's level into its Returns / the interface, a Return's trim
  // on what comes back.
  send: [
    {
      ...IN_OUT_LEVEL_FIELDS[1]!,
      label: 'Level',
      description: 'Send level into its Returns or the interface output.',
    },
  ],
  return: [
    {
      ...IN_OUT_LEVEL_FIELDS[0]!,
      label: 'Trim',
      description: 'Trim on what the Return receives, before it rejoins the rig.',
    },
  ],
  amp: AMP_CONTROLS,
  'amp-cab': AMP_CONTROLS,
  pedal: AMP_CONTROLS,
  outboard: AMP_CONTROLS,
  space: AMP_CONTROLS,
  cab: [
    {
      // The UI calls this irMix (camelCase); the core symbol is ir_mix -
      // the bridge aliases it, the same way it does slimSize.
      key: 'irMix',
      label: 'IR Mix',
      control: 'knob',
      ...range('cab', 'ir_mix'),
      step: 0.01,
      defaultValue: 1,
      formatValue: percent,
    },
    {
      // Post-IR high-pass (lowCut -> low_cut) and low-pass (highCut ->
      // high_cut) shaping the wet signal before the dry blend (issue #373).
      key: 'lowCut',
      label: 'Low Cut',
      control: 'knob',
      ...range('cab', 'low_cut'),
      step: 5,
      defaultValue: 20,
      formatValue: hz,
      description: 'High-pass on the IR output. Trims boom and handling noise.',
    },
    {
      key: 'highCut',
      label: 'High Cut',
      control: 'knob',
      ...range('cab', 'high_cut'),
      step: 50,
      defaultValue: 20000,
      formatValue: hz,
      description: 'Low-pass on the IR output. Trims fizz and harsh highs.',
    },
    IN_OUT_LEVEL_FIELDS[0]!,
    // -6 dB, matching the core's kCabDefaultOutputTrim.
    { ...IN_OUT_LEVEL_FIELDS[1]!, defaultValue: 0.5 },
  ],
  mixer: [
    ...Array.from({ length: MIXER_INPUT_COUNT }, (_, i) => mixerInputFields(i)).flat(),
    {
      key: 'out_level',
      description: 'Level of the mixed signal. Turn it down when several loud inputs add up.',
      label: 'Output Level',
      shortLabel: 'Volume',
      control: 'knob',
      ...range('mixer', 'out_level'),
      step: 0.01,
      defaultValue: 1,
      formatValue: percent,
      group: 'Output',
    },
  ],
}

/** Raw reverb params for an algorithm variant, from generated ranges (issue #263 expert mode). */
export function getReverbRawSchemas(algorithm: string): ParamFieldSchema[] {
  const variant = (
    PARAM_RANGES.reverb as Record<
      string,
      Record<string, { min: number; max: number; default: number }>
    >
  )[algorithm]
  if (!variant) return []
  const fields: ParamFieldSchema[] = []
  for (const [symbol, range] of Object.entries(variant)) {
    // Map symbol to label/unit formatting: use symbol as label (capitalize) and infer formatter from range span.
    const label = symbol
      .split('_')
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ')
    const span = range.max - range.min
    let step = 1
    let format = plain
    if (symbol.includes('cut') || symbol.includes('xo') || symbol.includes('freq')) {
      step = span > 1000 ? 10 : 1
      format = hz
    } else if (symbol.includes('decay')) {
      step = 0.1
      format = plain
    } else if (symbol.includes('delay') || symbol.includes('predelay')) {
      step = 1
      format = msRaw
    } else if (range.max <= 1 && range.min >= 0) {
      step = 0.01
      format = percent
    } else if (span <= 10) {
      step = 0.1
      format = plain
    }
    fields.push({
      key: symbol,
      label,
      control: 'knob',
      min: range.min,
      max: range.max,
      step,
      // The DSP's own initial value: an untouched knob must show what is playing.
      defaultValue: range.default,
      formatValue: format,
    })
  }
  return fields
}

/**
 * The core symbol(s) behind each reverb knob, first match wins. Mirrors
 * ReverbControlSymbols in packages/core/src/engine.cpp.
 */
const REVERB_KNOB_SYMBOLS: Readonly<Record<string, readonly string[]>> = {
  roomSize: ['decay'],
  damping: ['high_cut', 'in_high_cut'],
  width: ['width'],
  predelay: ['predelay', 'delay'],
  spin: ['spin'],
  wander: ['wander'],
  earlySend: ['early_send'],
  dryLevel: ['dry_level'],
  wetLevel: ['wet_level'],
  duck: ['duck'],
}

/** Core param value -> knob value: the inverse of SetReverbControl's scaling in engine.cpp. */
function reverbKnobValue(key: string, core: number): number {
  if (key === 'roomSize') return ((core - 0.1) / (10 - 0.1)) * 0.97
  if (key === 'damping') return (16000 - core) / (16000 - 1000)
  return core
}

/**
 * The reverb knobs with each algorithm's own defaults. Nothing is sent to the
 * engine for a knob nobody has touched, so its default has to be the value the
 * DSP starts with - which differs per algorithm. Built once: the panels rely on
 * a field keeping its identity between renders.
 */
const REVERB_SCHEMAS: ReadonlyMap<string, ParamFieldSchema[]> = new Map(
  Object.entries(PARAM_RANGES.reverb as Record<string, Record<string, { default: number }>>).map(
    ([algorithm, symbols]) => [
      algorithm,
      EFFECT_PARAM_SCHEMAS.reverb.map((field) => {
        if (field.control !== 'knob') return field
        const symbol = REVERB_KNOB_SYMBOLS[field.key]?.find((s) => s in symbols)
        const core = symbol === undefined ? undefined : symbols[symbol]
        return core ? { ...field, defaultValue: reverbKnobValue(field.key, core.default) } : field
      }),
    ],
  ),
)

/** The fields to render for these values, with `visible` and `enabled` applied. */
export function shownFields(
  schema: readonly ParamFieldSchema[],
  values: EffectParams,
): ParamFieldSchema[] {
  return schema
    .filter((f) => !f.visible || f.visible(values))
    .map((f) =>
      f.control === 'knob' && f.enabled?.(values) === false ? { ...f, disabled: true } : f,
    )
}

/**
 * Looks up the field schema for any grid block kind - the 11 effect kinds plus the 4 new ones.
 * Pass the block's params where defaults matter: a reverb's depend on its algorithm.
 */
export function getParamSchema(kind: BlockKind, values: EffectParams = {}): ParamFieldSchema[] {
  if (kind === 'reverb') {
    const schema = REVERB_SCHEMAS.get(String(reverbAlgorithmOf(values)))
    if (schema) return schema
  }
  if (kind in EFFECT_PARAM_SCHEMAS) return EFFECT_PARAM_SCHEMAS[kind as EffectKind]
  return BLOCK_PARAM_SCHEMAS[kind] ?? []
}

/**
 * The Mixer's per-input controls, resolved against the live graph (issue #428).
 *
 * A mixer input with a connected source block is labelled by that block
 * (`Delay Volume` / `Delay Pan` / `Delay Phase`) instead of the static `Input N ...`.
 * Send/Return relays label by the pair (`Send 1`), not their `return-*` kind.
 * Inputs with no cable stay on their numbered labels and render disabled. An
 * input fed by the IN rail keeps its numbered label but stays enabled.
 */
export function getMixerParamSchema(
  blockId: string,
  blocks: BlockInstance[],
  edges: EdgeInstance[],
): ParamFieldSchema[] {
  const inputs = getMixerInputs(blockId, blocks, edges)
  return getParamSchema('mixer').map((field): ParamFieldSchema => {
    const match = /^in(\d+)_(level|pan|invert|mute|solo)$/.exec(field.key)
    const input = match && inputs[Number(match[1])]
    if (!input || field.control === 'select') return field
    const disabled = !input.connected
    const groupLabel = mixerInputName(input, Number(match[1]))
    if (!input.sourceLabel) {
      return field.control === 'knob' ? { ...field, groupLabel, disabled } : { ...field, disabled }
    }
    const { noun, action } = MIXER_FIELD_WORDS[match[2] as keyof typeof MIXER_FIELD_WORDS]
    const label = `${input.sourceLabel} ${noun}`
    return field.control === 'toggle'
      ? { ...field, label, ariaLabel: `${action}, ${input.sourceLabel}`, disabled }
      : { ...field, label, groupLabel, disabled }
  })
}

const MIXER_FIELD_WORDS = {
  level: { noun: 'Volume', action: '' },
  pan: { noun: 'Pan', action: '' },
  invert: { noun: 'Phase', action: 'Invert phase' },
  mute: { noun: 'Mute', action: 'Mute' },
  solo: { noun: 'Solo', action: 'Solo' },
} as const

export interface MixerInput {
  connected: boolean
  /** The block feeding this input; null with no cable, or straight from the IN rail. */
  sourceLabel: string | null
}

/** A Mixer channel's title: the block feeding it, else its number. */
export function mixerInputName(input: MixerInput, index: number): string {
  return input.sourceLabel ?? `Input ${index + 1}`
}

/** What feeds each Mixer input, in input order. */
export function getMixerInputs(
  blockId: string,
  blocks: BlockInstance[],
  edges: EdgeInstance[],
): MixerInput[] {
  return Array.from({ length: MIXER_INPUT_COUNT }, (_, port) => {
    const edge = edges.find((e) => e.to.blockId === blockId && e.to.port === port)
    const source = edge && blocks.find((b) => b.id === edge.from.blockId)
    if (!source) return { connected: edge !== undefined, sourceLabel: null }
    // A Return is labelled by the Send it reads - that is where the signal
    // really comes from (issue #274, #566).
    const origin = isReturnKind(source.kind) ? sendForBus(blocks, relayLinkOf(source)) : undefined
    return { connected: true, sourceLabel: blockInstanceLabel(origin ?? source, blocks) }
  })
}
