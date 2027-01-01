/**
 * The effects the palette offers, in the palette's order, with a one-line
 * summary each. Which effects exist comes from the app; a kind without a
 * summary here fails the effects test, so a new effect can't ship unlisted.
 */
import type { BlockKind } from '../../../web/src/engine/blocks/Block'
import { BLOCK_KIND_VENDORS, BLOCK_OPTIONS } from '../../../web/src/components/grid/blockOptions'
import { EFFECT_KINDS } from '../../../web/src/engine/blocks/blockRegistry'

export const EFFECT_SUMMARIES: Partial<Record<BlockKind, string>> = {
  'noise-gate': 'Cuts hum and hiss between notes, with hysteresis, hold and a range control.',
  compressor: 'Evens out your dynamics, with Clean, Opto, FET and Varimu characters and a dry mix.',
  'multiband-compressor':
    'Compresses lows, mids and highs separately, with a live display you can drag.',
  eq: 'Parametric bands with bell, shelf and notch shapes, a graphic mode, and low and high cuts.',
  chorus: 'Classic doubling and shimmer, free-running or in time with the song.',
  flanger: 'Jet-plane sweeps with feedback, free-running or in time.',
  phaser: 'A Phase 90-style phaser with the Script and Block voicings.',
  tremolo: 'Volume tremolo in sine, triangle or square, with a harmonic mode.',
  'granular-delay': 'Repeats made of tiny grains: clouds, octave shimmer, glitches and freeze.',
  'ring-mod': 'Bell tones, robot buzz and rough tremolo, with drive and stereo width.',
  delay: 'Digital, tape and analog delays with ping-pong, tape wow and tempo sync.',
  reverb: 'Hall, room, plate, spring and early reflections, with ducking.',
  filter: 'Wah, envelope and LFO auto-wah, and a ladder filter.',
  'pitch-shifter': 'Detune for thickness, or whammy for octaves and intervals.',
  rotary: 'A rotating speaker with stop, chorale and tremolo speeds and drive.',
}

/** The app's vendor labels, as a visitor would read them. */
function vendorName(vendor: string): string {
  return vendor.startsWith('packages/core') ? 'OpenAxe C++ core' : vendor
}

export interface EffectInfo {
  kind: BlockKind
  label: string
  vendor: string
  summary: string
}

export const EFFECTS: EffectInfo[] = BLOCK_OPTIONS.filter(
  (option) => EFFECT_KINDS.has(option.kind) && option.kind !== 'cab' && option.kind !== 'synth',
).map((option) => ({
  kind: option.kind,
  label: option.label,
  vendor: vendorName(BLOCK_KIND_VENDORS[option.kind]),
  summary: EFFECT_SUMMARIES[option.kind] ?? '',
}))
