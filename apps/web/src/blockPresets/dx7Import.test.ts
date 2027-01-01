import { describe, expect, it } from 'vitest'
import { getParamSchema } from '../effects/paramSchema'
import { resolveBlockPresetParams } from './blockPresetParams'
import { dx7PatchFor, Dx7ImportError, parseDx7 } from './dx7Import'

/** The most each byte of a single voice can be, as the DX7's own manual lists them. */
const OP_MAX = [99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 3, 3, 7, 3, 7, 99, 1, 31, 99, 14]
const MAX = [
  ...Array.from({ length: 6 }, () => OP_MAX).flat(),
  ...Array<number>(8).fill(99),
  ...[31, 7, 1, 99, 99, 99, 99, 1, 5, 7, 48],
]

function random(seed: number) {
  let s = seed
  return () => (s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 2 ** 32
}
function randomVoice(seed: number, name = `VOICE ${seed}`): number[] {
  const next = random(seed)
  return [
    ...MAX.map((max) => Math.floor(next() * (max + 1))),
    ...name
      .padEnd(10)
      .slice(0, 10)
      .split('')
      .map((c) => c.charCodeAt(0)),
  ]
}
/** As the instrument packs a bank's voice, written from its manual. */
function pack(v: number[]): number[] {
  const out: number[] = []
  for (let op = 0; op < 6; op++) {
    const o = v.slice(op * 21, op * 21 + 21)
    out.push(...o.slice(0, 11))
    out.push(o[11]! | (o[12]! << 2), o[13]! | (o[20]! << 3), o[14]! | (o[15]! << 2), o[16]!)
    out.push(o[17]! | (o[18]! << 1), o[19]!)
  }
  out.push(...v.slice(126, 134), v[134]!, v[135]! | (v[136]! << 3), ...v.slice(137, 141))
  out.push(v[141]! | (v[142]! << 1) | (v[143]! << 4), v[144]!, ...v.slice(145))
  return out
}
function message(format: 0 | 9, data: number[]): number[] {
  const sum = data.reduce((a, b) => a + b, 0)
  const size = format === 0 ? [0x01, 0x1b] : [0x20, 0x00]
  return [0xf0, 0x43, 0, format, ...size, ...data, -sum & 0x7f, 0xf7]
}
const single = (seed: number) => message(0, randomVoice(seed))
const bank = (voices: number[][]) => message(9, voices.flatMap(pack))
const parse = (bytes: number[]) => parseDx7(Uint8Array.from(bytes))

describe('parseDx7', () => {
  it('reads the files the instrument writes: 163 bytes, and 4,104 for a bank', () => {
    expect(single(1)).toHaveLength(163)
    const voices = Array.from({ length: 32 }, (_, i) => randomVoice(i + 1))
    expect(bank(voices)).toHaveLength(4104)
    const file = parse(bank(voices))
    expect(file.damaged).toBe(false)
    expect(file.voices).toHaveLength(32)
    // A bank holds the same voices as 32 single files.
    voices.forEach((v, i) => expect(file.voices[i]).toEqual(parse(message(0, v)).voices[0]))
  })

  it('puts every byte in its own setting', () => {
    const base = [...MAX.map(() => 0), ...randomVoice(1).slice(145)]
    const from = parse(message(0, base)).voices[0]!.params
    const moved = new Set<string>()
    for (let i = 0; i < 145; i++) {
      const voice = [...base]
      voice[i] = MAX[i]!
      const { params } = parse(message(0, voice)).voices[0]!
      const changed = Object.keys(params).filter((key) => params[key] !== from[key])
      expect(changed, `byte ${i}`).toHaveLength(1)
      moved.add(changed[0]!)
    }
    expect(moved.size).toBe(145)
  })

  it('means what the instrument means', () => {
    const v = randomVoice(5)
    v.splice(0, 21, ...[1, 2, 3, 4, 5, 6, 7, 8, 39, 10, 11, 1, 2, 5, 3, 6, 98, 1, 12, 34, 0])
    v.splice(134, 11, ...[31, 7, 1, 99, 50, 51, 52, 0, 5, 4, 12])
    const { name, params } = parse(message(0, v)).voices[0]!
    expect(name).toBe('VOICE 5')
    // The first operator in the file is number 6.
    expect(params).toMatchObject({
      op6Rate1: 1,
      op6Level4: 8,
      op6BreakPoint: 39,
      op6LeftCurve: '-exp',
      op6RightCurve: '+exp',
      op6RateScaling: 5,
      op6AmpSens: 3,
      op6VelSens: 6,
      op6_level: 98,
      op6Mode: 'fixed',
      op6Coarse: 12,
      op6Fine: 34,
      op6Detune: -7,
      algorithm: 32,
      feedback: 7,
      oscSync: 'on',
      lfoDelay: 50,
      lfo_pitch: 51,
      lfo_amp: 52,
      lfoSync: 'off',
      lfoWave: 'random',
      lfoPitchSens: 4,
      transpose: -12,
    })
    expect(params.lfo_rate).toBeCloseTo(47.17, 1)
  })

  it('only gives settings the block takes as they are', () => {
    for (let seed = 1; seed < 40; seed++) {
      const patch = dx7PatchFor(parse(single(seed)).voices[0]!, {})
      const resolved = resolveBlockPresetParams('fm-synth', patch)
      expect(resolved).toMatchObject(patch)
      expect(Object.keys(resolved)).toHaveLength(getParamSchema('fm-synth').length)
    }
  })

  it('keeps who plays the block, and its output', () => {
    const now = { source: 'pitch', midiChannel: '3', level: -6, unison: 'on', cutoff: 200 }
    const patch = dx7PatchFor(parse(single(3)).voices[0]!, now)
    expect(patch).toMatchObject({ source: 'pitch', midiChannel: '3', level: -6, unison: 'off' })
    expect(patch.cutoff).not.toBe(200)
  })

  it('reads several messages from one file, past what is not a voice', () => {
    const other = [0xf0, 0x43, 0x10, 0x04, 1, 2, 0xf7]
    const file = parse([...other, ...single(1), 0, ...single(2), ...other])
    expect(file.voices.map((v) => v.name)).toEqual(['VOICE 1', 'VOICE 2'])
    expect(file.damaged).toBe(false)
  })

  it('loads a wrong checksum with a warning, and brings values into range', () => {
    const bytes = single(1)
    bytes[6] = 127
    const file = parse(bytes)
    expect(file.damaged).toBe(true)
    expect(file.voices[0]!.params.op6Rate1).toBe(99)
  })

  it('names a voice that has none', () => {
    expect(parse(message(0, randomVoice(1, ''))).voices[0]!.name).toBe('Voice 1')
  })

  it('refuses a file without a whole voice', () => {
    expect(() => parse([])).toThrow(/no DX7 voices/)
    expect(() => parse([...'RIFF'].map((c) => c.charCodeAt(0)))).toThrow(/no DX7 voices/)
    expect(() => parse(single(1).slice(0, 100))).toThrow(/incomplete/)
    expect(() => parse(bank([randomVoice(1)]).slice(0, 2000))).toThrow(Dx7ImportError)
  })

  it('never fails in another way, whatever is in the file', () => {
    const next = random(99)
    for (let run = 0; run < 1500; run++) {
      const bytes = run % 2 ? single(run) : message(9, Array(4096).fill(run & 0x7f) as number[])
      for (let i = 0; i < 6; i++)
        bytes[Math.floor(next() * bytes.length)] = Math.floor(next() * 256)
      bytes.length = Math.floor(next() * bytes.length) + 1
      try {
        for (const v of parse(bytes).voices) {
          const patch = dx7PatchFor(v, {})
          expect(resolveBlockPresetParams('fm-synth', patch)).toMatchObject(patch)
        }
      } catch (error) {
        if (!(error instanceof Dx7ImportError)) throw error
      }
    }
  })
})
