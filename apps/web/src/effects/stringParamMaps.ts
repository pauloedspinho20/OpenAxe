/**
 * Shared web-string → core-numeric map for the enum/select params that exist
 * on the Phase-2 effects (issue #268) and tremolo. Both block facades
 * (RigBlock, NativeBlock) must send identical numbers for the same UI string,
 * so this is one module keyed by kind instead of two hand-rolled copies that
 * can drift apart. Returns `undefined` when the key isn't an enum select this
 * module owns (the caller then skips the param rather than pushing a silent 0
 * the core would misread as "first enum value").
 */
import type { BlockKind } from '../engine/blocks/Block'
import { isSynthKind } from './synthConfig'

const STEREO_MAP: Record<string, number> = { mono: 0, stereo: 1 }
const FILTER_TYPE_MAP: Record<string, number> = { wah: 0, envelope: 1, ladder: 2 }
const ENV_DIRECTION_MAP: Record<string, number> = { up: 0, down: 1 }
const WAH_VOICE_MAP: Record<string, number> = { classic: 0, vocal: 1, full: 2, bandpass: 3 }
const SLOPE_MAP: Record<string, number> = { '12': 0, '18': 1, '24': 2 }
// The EQ's cut slopes and mid band types (#644). Core's preset loader has the same names.
const EQ_SLOPE_MAP: Record<string, number> = { '12': 0, '24': 1 }
const EQ_BAND_TYPE_MAP: Record<string, number> = {
  bell: 0,
  'low-shelf': 1,
  'high-shelf': 2,
  notch: 3,
}
const FREEZE_MAP: Record<string, number> = { off: 0, on: 1 }
const SPEED_MAP: Record<string, number> = { stop: 0, chorale: 1, tremolo: 2 }
const SHAPE_MAP: Record<string, number> = { sine: 0, triangle: 1, square: 2 }
// Delay's ping-pong routing (#314) - orthogonal to its `model` character.
const STEREO_MODE_MAP: Record<string, number> = { stereo: 0, 'ping-pong': 1 }
// Its Tape model's tape (#322). Core's preset loader has the same names.
const TAPE_TYPE_MAP: Record<string, number> = { classic: 0, machine: 1 }
// Phaser's Script switch (#317) - the EVH pedal's Script/Block voices.
const SCRIPT_MAP: Record<string, number> = { script: 1, block: 0 }
// Flanger's feedback polarity (#624). Core's preset loader has the same names.
const POLARITY_MAP: Record<string, number> = { positive: 0, negative: 1 }
// Flanger's through-zero mode (#624), named the same in core's preset loader.
const THROUGH_ZERO_MAP: Record<string, number> = { off: 0, add: 1, cancel: 2 }
const CHARACTER_MAP: Record<string, number> = { clean: 0, opto: 1, fet: 2, varimu: 3 }

// `mode` is shared by three kinds with different enums, so it keys off kind.
const MODE_MAP: Record<string, Record<string, number>> = {
  tremolo: { normal: 0, harmonic: 1 },
  eq: { parametric: 0, graphic: 1 },
  filter: { pedal: 0, env: 1, lfo: 2 },
  'pitch-shifter': { detune: 0, whammy: 1 },
}

function enumFor(kind: BlockKind, key: string): Record<string, number> | undefined {
  switch (key) {
    case 'stereo':
      return STEREO_MAP
    case 'type':
      return FILTER_TYPE_MAP
    case 'env_direction':
      return ENV_DIRECTION_MAP
    case 'wah_voice':
      return WAH_VOICE_MAP
    case 'slope':
      return SLOPE_MAP
    case 'low_slope':
    case 'high_slope':
      return EQ_SLOPE_MAP
    case 'band1_type':
    case 'band2_type':
      return EQ_BAND_TYPE_MAP
    case 'freeze':
      return FREEZE_MAP
    case 'speed':
      return SPEED_MAP
    case 'shape':
      return SHAPE_MAP
    case 'stereo_mode':
      return STEREO_MODE_MAP
    case 'tape_type':
      return TAPE_TYPE_MAP
    case 'script':
      return SCRIPT_MAP
    case 'polarity':
      return POLARITY_MAP
    case 'through_zero':
      return THROUGH_ZERO_MAP
    case 'character':
      // The compressor's modes; on a synth it is a plain knob.
      return isSynthKind(kind) ? undefined : CHARACTER_MAP
    case 'mode':
      return MODE_MAP[kind]
    default:
      return undefined
  }
}

/** Map a UI string value to the core's numeric enum, or undefined if not one. */
export function mapStringParam(kind: BlockKind, key: string, value: string): number | undefined {
  return enumFor(kind, key)?.[value]
}

/** The UI string for a value read back from the core, or undefined if it has none. */
export function unmapStringParam(kind: BlockKind, key: string, value: number): string | undefined {
  const names = enumFor(kind, key)
  return names && Object.keys(names).find((name) => names[name] === Math.round(value))
}
