import { FM_OPERATORS, FM_PARAM_DEFAULTS } from '../effects/fmConfig'
import type { EffectParams } from '../engine/blocks/Block'
import { dx7LfoHz } from './dx7Lfo'

/** A voice from a DX7 file, as FM Synth settings. */
export interface Dx7Voice {
  name: string
  params: EffectParams
}

export interface Dx7File {
  voices: Dx7Voice[]
  /** A checksum didn't match: some of the file may have changed since it was saved. */
  damaged: boolean
}

/** Why a file can't be used, in words for the user. */
export class Dx7ImportError extends Error {}

/** More than any file of voices needs; 32 of them take 4 KB. */
export const DX7_MAX_BYTES = 4 * 1024 * 1024

const VOICE_BYTES = 155
const PACKED_BYTES = 128
const BANK_VOICES = 32
const HEADER = 6

const CURVES = ['-lin', '-exp', '+exp', '+lin'] as const
const LFO_WAVES = ['triangle', 'saw-down', 'saw-up', 'square', 'sine', 'random'] as const

/** An imported voice gets the converters of the instrument it was made on. */
const CHARACTER = 0.5

/** One of a bank's packed voices, laid out as a single voice. */
function unpack(packed: Uint8Array): Uint8Array {
  const voice = new Uint8Array(VOICE_BYTES)
  const byte = (i: number) => packed[i]!
  for (let op = 0; op < 6; op++) {
    const from = op * 17
    const to = op * 21
    voice.set(packed.subarray(from, from + 11), to)
    voice[to + 11] = byte(from + 11) & 3
    voice[to + 12] = (byte(from + 11) >> 2) & 3
    voice[to + 13] = byte(from + 12) & 7
    voice[to + 14] = byte(from + 13) & 3
    voice[to + 15] = (byte(from + 13) >> 2) & 7
    voice[to + 16] = byte(from + 14)
    voice[to + 17] = byte(from + 15) & 1
    voice[to + 18] = (byte(from + 15) >> 1) & 31
    voice[to + 19] = byte(from + 16)
    voice[to + 20] = (byte(from + 12) >> 3) & 15
  }
  voice.set(packed.subarray(102, 110), 126)
  voice[134] = byte(110) & 31
  voice[135] = byte(111) & 7
  voice[136] = (byte(111) >> 3) & 1
  voice.set(packed.subarray(112, 116), 137)
  voice[141] = byte(116) & 1
  voice[142] = (byte(116) >> 1) & 7
  voice[143] = (byte(116) >> 4) & 7
  voice[144] = byte(117)
  voice.set(packed.subarray(118, 128), 145)
  return voice
}

/** A single voice's 155 bytes as settings. Values no DX7 can hold are brought into range. */
function toVoice(data: Uint8Array): Dx7Voice {
  const at = (i: number, max: number) => Math.min(data[i]! & 0x7f, max)
  const onOff = (i: number) => (at(i, 1) ? 'on' : 'off')
  const params: EffectParams = {}
  for (const op of FM_OPERATORS) {
    // The file counts down from operator 6.
    const i = (6 - op) * 21
    const own = `op${op}`
    for (let stage = 0; stage < 4; stage++) {
      params[`${own}Rate${stage + 1}`] = at(i + stage, 99)
      params[`${own}Level${stage + 1}`] = at(i + 4 + stage, 99)
    }
    Object.assign(params, {
      [`${own}BreakPoint`]: at(i + 8, 99),
      [`${own}LeftDepth`]: at(i + 9, 99),
      [`${own}RightDepth`]: at(i + 10, 99),
      [`${own}LeftCurve`]: CURVES[at(i + 11, 3)]!,
      [`${own}RightCurve`]: CURVES[at(i + 12, 3)]!,
      [`${own}RateScaling`]: at(i + 13, 7),
      [`${own}AmpSens`]: at(i + 14, 3),
      [`${own}VelSens`]: at(i + 15, 7),
      [`${own}_level`]: at(i + 16, 99),
      [`${own}Mode`]: at(i + 17, 1) ? 'fixed' : 'ratio',
      [`${own}Coarse`]: at(i + 18, 31),
      [`${own}Fine`]: at(i + 19, 99),
      [`${own}Detune`]: at(i + 20, 14) - 7,
      [`${own}Wave`]: 'sine',
      [`${own}On`]: 'on',
    })
  }
  for (let stage = 0; stage < 4; stage++) {
    params[`pitchRate${stage + 1}`] = at(126 + stage, 99)
    params[`pitchLevel${stage + 1}`] = at(130 + stage, 99)
  }
  Object.assign(params, {
    algorithm: at(134, 31) + 1,
    feedback: at(135, 7),
    oscSync: onOff(136),
    lfo_rate: dx7LfoHz(at(137, 99)),
    lfoDelay: at(138, 99),
    lfo_pitch: at(139, 99),
    lfo_amp: at(140, 99),
    lfoSync: onOff(141),
    lfoWave: LFO_WAVES[at(142, 5)]!,
    lfoPitchSens: at(143, 7),
    lfoDivision: 'off',
    transpose: at(144, 48) - 24,
    fineTune: 0,
    filterOn: 'off',
    unison: 'off',
    character: CHARACTER,
  })
  const name = String.fromCharCode(...data.subarray(145, 155))
    .replace(/[^\x20-\x7d]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return { name, params }
}

/** A DX7's own voice messages begin F0 43 0n, then 00 for one voice or 09 for a bank. */
function dataLength(bytes: Uint8Array, at: number): number {
  if (bytes[at] !== 0xf0 || bytes[at + 1] !== 0x43 || (bytes[at + 2] ?? 0xff) > 0x0f) return 0
  if (bytes[at + 3] === 0) return VOICE_BYTES
  return bytes[at + 3] === 9 ? PACKED_BYTES * BANK_VOICES : 0
}

/** Every voice in a `.syx` file of single voices or 32-voice banks. */
export function parseDx7(bytes: Uint8Array): Dx7File {
  const voices: Dx7Voice[] = []
  let damaged = false
  let cut = false
  let at = 0
  while (at < bytes.length) {
    const length = dataLength(bytes, at)
    if (!length) {
      at++
      continue
    }
    const data = bytes.subarray(at + HEADER, at + HEADER + length)
    // Inside a message every byte is below 0x80, so anything else is where it stops.
    if (data.length < length || data.some((b) => b > 0x7f)) {
      cut = true
      at++
      continue
    }
    const sum = data.reduce((total, b) => total + b, 0)
    if (((sum + (bytes[at + HEADER + length] ?? 0xff)) & 0x7f) !== 0) damaged = true
    if (length === VOICE_BYTES) voices.push(toVoice(data))
    else {
      for (let i = 0; i < length; i += PACKED_BYTES) {
        voices.push(toVoice(unpack(data.subarray(i, i + PACKED_BYTES))))
      }
    }
    at += HEADER + length
  }
  if (voices.length === 0) {
    throw new Dx7ImportError(
      cut ? 'This DX7 file is incomplete' : 'This file has no DX7 voices. Choose a DX7 .syx file',
    )
  }
  return {
    voices: voices.map((v, i) => ({ ...v, name: v.name || `Voice ${i + 1}` })),
    damaged: damaged || cut,
  }
}

/** What an imported voice leaves as the block has it: who plays it, and how loud it comes out. */
const KEPT = [
  'source',
  'midiChannel',
  'trackProfile',
  'pitchMode',
  'tracking_sens',
  'blend',
  'level',
] as const

/** A voice as the whole patch for a block, over `current`'s own note source and output. */
export function dx7PatchFor(voice: Dx7Voice, current: EffectParams): EffectParams {
  const kept = Object.fromEntries(
    KEPT.flatMap((key) => (current[key] === undefined ? [] : [[key, current[key]]])),
  )
  return { ...FM_PARAM_DEFAULTS, ...kept, ...voice.params }
}
