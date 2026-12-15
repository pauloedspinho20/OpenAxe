/**
 * The Mono Synth's structured settings (#592's OpenAxeSynthConfigField):
 * oscillator ranges and waveforms, the note source, MIDI channel, tracking
 * profile and so on. In the UI and the graph store they are ordinary string
 * select params on the block (`osc1Wave: 'saw'`), so they persist with the
 * rig and replay through bindGraphRig like every other param. The block
 * facades (RigBlock on the web, NativeBlock on desktop and in the plugin)
 * spot these keys and send them to the core's config call instead of
 * setParam; this one table gives both the field ordinal and the value code,
 * so web and native can't drift.
 *
 * Keys and ordinals match packages/core/include/openaxe/api.h (and
 * kFieldKeys in synth_block.cpp, which the rig document uses). Value codes
 * are each option's index. Defaults match SynthConfig's in synth_block.h.
 * The hex-pickup fields (#597) are not here yet.
 */

export interface SynthConfigOption {
  value: string
  label: string
  /** The core's value for this option, when it isn't the option's index. */
  code?: number
}

export interface SynthConfigField {
  /** OpenAxeSynthConfigField ordinal. */
  field: number
  label: string
  options: SynthConfigOption[]
  defaultValue: string
  description: string
}

const RANGES: SynthConfigOption[] = [
  { value: 'lo', label: 'Lo' },
  { value: "32'", label: "32'" },
  { value: "16'", label: "16'" },
  { value: "8'", label: "8'" },
  { value: "4'", label: "4'" },
  { value: "2'", label: "2'" },
]

const WAVES: SynthConfigOption[] = [
  { value: 'triangle', label: 'Triangle' },
  { value: 'shark', label: 'Shark' },
  { value: 'saw', label: 'Saw' },
  { value: 'square', label: 'Square' },
  { value: 'wide', label: 'Wide pulse' },
  { value: 'narrow', label: 'Narrow pulse' },
]

/** OSC3 has a reverse saw where the others have the shark (code 6, not 1). */
const OSC3_WAVES: SynthConfigOption[] = [
  { value: 'triangle', label: 'Triangle' },
  { value: 'reverse-saw', label: 'Reverse saw', code: 6 },
  { value: 'saw', label: 'Saw', code: 2 },
  { value: 'square', label: 'Square', code: 3 },
  { value: 'wide', label: 'Wide pulse', code: 4 },
  { value: 'narrow', label: 'Narrow pulse', code: 5 },
]

const onOff = (off: string, on: string): SynthConfigOption[] => [
  { value: 'off', label: off },
  { value: 'on', label: on },
]

export const SYNTH_CONFIG_FIELDS: Readonly<Record<string, SynthConfigField>> = {
  osc1Range: {
    field: 0,
    label: 'Osc 1 Range',
    options: RANGES,
    defaultValue: "8'",
    description: "Octave footage. 8' is concert pitch; Lo runs it as a slow LFO.",
  },
  osc2Range: {
    field: 1,
    label: 'Osc 2 Range',
    options: RANGES,
    defaultValue: "8'",
    description: "Octave footage. 8' is concert pitch; Lo runs it as a slow LFO.",
  },
  osc3Range: {
    field: 2,
    label: 'Osc 3 Range',
    options: RANGES,
    defaultValue: "16'",
    description: 'Octave footage. With Osc 3 as modulator, Lo makes it a slow LFO.',
  },
  osc1Wave: {
    field: 3,
    label: 'Osc 1 Wave',
    options: WAVES,
    defaultValue: 'saw',
    description: 'Waveform of oscillator 1.',
  },
  osc2Wave: {
    field: 4,
    label: 'Osc 2 Wave',
    options: WAVES,
    defaultValue: 'saw',
    description: 'Waveform of oscillator 2.',
  },
  osc3Wave: {
    field: 5,
    label: 'Osc 3 Wave',
    options: OSC3_WAVES,
    defaultValue: 'triangle',
    description: 'Waveform of oscillator 3. Reverse saw in place of shark, for modulation.',
  },
  osc3KeyTrack: {
    field: 6,
    label: 'Osc 3 Keys',
    options: onOff('Free', 'Follows notes'),
    defaultValue: 'on',
    description: 'Off: oscillator 3 holds its pitch whatever you play (a drone or a steady LFO).',
  },
  noiseColor: {
    field: 7,
    label: 'Noise',
    options: [
      { value: 'white', label: 'White' },
      { value: 'pink', label: 'Pink' },
    ],
    defaultValue: 'white',
    description: 'Noise colour in the mixer and as a modulation source.',
  },
  source: {
    field: 8,
    label: 'Play From',
    options: [
      { value: 'midi', label: 'MIDI' },
      { value: 'pitch', label: 'Input pitch' },
      { value: 'both', label: 'MIDI + pitch' },
    ],
    defaultValue: 'pitch',
    description:
      'What plays the synth: notes from a MIDI controller, the pitch of the guitar or bass at its input, or both.',
  },
  midiChannel: {
    field: 9,
    label: 'MIDI Channel',
    options: [
      { value: 'omni', label: 'Omni' },
      ...Array.from({ length: 16 }, (_, i) => ({ value: String(i + 1), label: `Ch ${i + 1}` })),
    ],
    defaultValue: 'omni',
    description: 'The MIDI channel the synth answers. Omni: every channel.',
  },
  keyPriority: {
    field: 10,
    label: 'Key Priority',
    options: [
      { value: 'last', label: 'Last note' },
      { value: 'low', label: 'Lowest note' },
      { value: 'high', label: 'Highest note' },
    ],
    defaultValue: 'last',
    description: 'Which held key sounds when more than one is down (the synth is monophonic).',
  },
  trigger: {
    field: 11,
    label: 'Trigger',
    options: [
      { value: 'single', label: 'Legato' },
      { value: 'multi', label: 'Every note' },
    ],
    defaultValue: 'single',
    description:
      'Legato: the contours restart only after all keys are up. Every note: each new note restarts them.',
  },
  trackProfile: {
    field: 12,
    label: 'Instrument',
    options: [
      { value: 'guitar', label: 'Guitar' },
      { value: 'baritone', label: '7-string / baritone' },
      { value: 'bass', label: 'Bass' },
    ],
    defaultValue: 'guitar',
    description:
      "The pitch tracker's range. Pick what you're playing: the lowest note sets its latency.",
  },
  pitchMode: {
    field: 13,
    label: 'Pitch',
    options: [
      { value: 'quantize', label: 'Snap to notes' },
      { value: 'bend', label: 'Follow bends' },
      { value: 'free', label: 'Free' },
    ],
    defaultValue: 'quantize',
    description:
      'Snap: the synth plays the nearest note. Follow bends: notes snap, but bends and vibrato come through. Free: exactly the pitch you play.',
  },
  ampSource: {
    field: 14,
    label: 'Loudness',
    options: [
      { value: 'contour', label: 'Contour' },
      { value: 'dynamics', label: 'Your playing' },
    ],
    defaultValue: 'contour',
    description:
      "Contour: the loudness contour shapes each note. Your playing: the synth follows the input's own dynamics.",
  },
  octave: {
    field: 15,
    label: 'Octave',
    options: [
      { value: '-2', label: '−2', code: -2 },
      { value: '-1', label: '−1', code: -1 },
      { value: '0', label: '0', code: 0 },
      { value: '+1', label: '+1', code: 1 },
      { value: '+2', label: '+2', code: 2 },
    ],
    defaultValue: '0',
    description: 'Shifts the tracked or played notes by whole octaves.',
  },
}

export function isSynthConfigKey(key: string): boolean {
  return Object.hasOwn(SYNTH_CONFIG_FIELDS, key)
}

/**
 * The core field ordinal and value code for one synth config param, or
 * undefined for a key or value this table doesn't know (left unsent rather
 * than mapped to a wrong setting).
 */
export function synthConfigCode(
  key: string,
  value: unknown,
): { field: number; code: number } | undefined {
  const def = SYNTH_CONFIG_FIELDS[key]
  if (!def || typeof value !== 'string') return undefined
  const index = def.options.findIndex((o) => o.value === value)
  if (index < 0) return undefined
  return { field: def.field, code: def.options[index]?.code ?? index }
}
