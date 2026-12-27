import type { BlockKind } from './Block'

export const EFFECT_KINDS = new Set<BlockKind>([
  'noise-gate',
  'compressor',
  'multiband-compressor',
  'eq',
  'chorus',
  'flanger',
  'phaser',
  'tremolo',
  'delay',
  'reverb',
  'ring-mod',
  'filter',
  'pitch-shifter',
  'granular-delay',
  'rotary',
  'cab',
])

/**
 * Every gear kind that's a NAM model capture rather than an IR. On Tone3000 all
 * five are model-format captures, `amp-cab` being one capture with the speaker
 * baked in; the kind only sets the browsing filter and the label.
 */
export type NamModelBlockKind = 'amp' | 'amp-cab' | 'pedal' | 'outboard' | 'space'

export const NAM_MODEL_KINDS = new Set<BlockKind>(['amp', 'amp-cab', 'pedal', 'outboard', 'space'])

/**
 * The Send/Return routing relays (issue #274, #566): a Send is input-only and
 * hops implicitly to every Return linked to its bus - output-only - with no
 * cable between them. They have no DSP params, bypass or asset; both relay
 * their single jack straight through. Links and numbering: ./relays.ts.
 */
export const SEND_RETURN_KINDS = new Set<BlockKind>(['send', 'return'])
