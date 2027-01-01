// @vitest-environment node
//
// The FM Synth's web tables and factory patches against the real core (the
// committed WASM): defaults, loudness, clipping and aliasing.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import coreSchema from '../../../../packages/core/param_schema.json'
import { getParamSchema } from '../effects/paramSchema'
import { synthConfigCode } from '../effects/synthConfig'
import type { EffectParams } from '../engine/blocks/Block'
import { settingsFromCore } from '../native/nativeScenes'
import { FM_SYNTH_FACTORY_PRESETS } from './fmFactoryPresets'

const GLUE = new URL('../../public/wasm-core/openaxe_core.js', import.meta.url)
const WASM = fileURLToPath(new URL('../../public/wasm-core/openaxe_core.wasm', import.meta.url))
const FM_SYNTH = 27 // OPENAXE_BLOCK_FM_SYNTH
const IN = -1
const OUT = -2
const FRAMES = 128

const memory = WebAssembly.Memory.prototype as unknown as { toResizableBuffer?: () => ArrayBuffer }
memory.toResizableBuffer ??= function (this: WebAssembly.Memory) {
  return this.buffer
} as () => ArrayBuffer

let core: any
beforeAll(async () => {
  const { default: create } = await import(/* @vite-ignore */ GLUE.href)
  const wasm = await WebAssembly.compile(readFileSync(WASM))
  core = await create({
    instantiateWasm(imports: WebAssembly.Imports, done: (i: WebAssembly.Instance) => void) {
      void WebAssembly.instantiate(wasm, imports).then(done)
      return {}
    },
  })
})

// The core's order; getParamSchema's is grouped for the panel.
const SYMBOLS = coreSchema.effects['fm-synth'].params.map((p) => p.symbol)

/** The left and right output of a patch playing notes over silence. */
function play(
  params: EffectParams,
  notes: number[],
  seconds: number,
  rate = 48000,
  velocity = 100,
) {
  const graph = core._openaxe_graph_create()
  const id = core._openaxe_add_block(graph, FM_SYNTH, 0, 0)
  core._openaxe_reset(graph, rate, FRAMES)
  core._openaxe_connect(graph, IN, 0, id, 0)
  core._openaxe_connect(graph, id, 0, OUT, 0)
  for (const [key, value] of Object.entries({ ...params, source: 'midi' })) {
    const config = synthConfigCode('fm-synth', key, value)
    const index = SYMBOLS.indexOf(key)
    expect(config !== undefined || index >= 0, key).toBe(true)
    if (config) core._openaxe_set_synth_block_config(graph, id, config.field, config.code)
    else core._openaxe_set_param(graph, id, index, value)
  }
  const bytes = core._malloc(notes.length * 3)
  const audio = core._malloc(FRAMES * 4 * 3)
  const pointers = core._malloc(12)
  for (let c = 0; c < 3; c++) core.HEAPU32[pointers / 4 + c] = audio + c * FRAMES * 4
  core.HEAPF32.fill(0, audio / 4, audio / 4 + FRAMES)
  // Long enough for the settings to arrive.
  for (let b = 0; b < 20; b++) core._openaxe_process(graph, pointers, 1, pointers + 4, 2, FRAMES)
  core.HEAPU8.set(
    notes.flatMap((note) => [0x90, note, velocity]),
    bytes,
  )
  core._openaxe_synth_block_midi(graph, bytes, notes.length * 3, 0)
  const blocks = Math.ceil((seconds * rate) / FRAMES)
  const out = [new Float32Array(blocks * FRAMES), new Float32Array(blocks * FRAMES)] as const
  for (let b = 0; b < blocks; b++) {
    core._openaxe_process(graph, pointers, 1, pointers + 4, 2, FRAMES)
    for (const c of [0, 1] as const) {
      const at = audio / 4 + (c + 1) * FRAMES
      out[c].set(core.HEAPF32.subarray(at, at + FRAMES), b * FRAMES)
    }
  }
  core._free(bytes)
  core._free(audio)
  core._free(pointers)
  core._openaxe_graph_destroy(graph)
  return out
}

const dB = (amplitude: number) => 20 * Math.log10(Math.max(amplitude, 1e-9))
const peakOf = (channels: readonly Float32Array[]) =>
  Math.max(...channels.map((x) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0)))

/** The loudest 100 ms, over both channels: short enough to hear a mallet as it is. */
function loudness(channels: readonly Float32Array[]): number {
  const window = 4800
  let loudest = 0
  for (let at = 0; at + window <= channels[0]!.length; at += window / 4) {
    let sum = 0
    for (const x of channels) for (let i = at; i < at + window; i++) sum += x[i]! * x[i]!
    loudest = Math.max(loudest, sum / (2 * window))
  }
  return 10 * Math.log10(Math.max(loudest, 1e-12))
}

/** Magnitudes up to 20 kHz of a power-of-two stretch, under a Blackman-Harris window. */
function spectrum(x: Float32Array, rate: number): Float64Array {
  const n = x.length
  const re = new Float64Array(n)
  const im = new Float64Array(n)
  const bits = Math.log2(n)
  for (let i = 0; i < n; i++) {
    const t = (2 * Math.PI * i) / n
    const w =
      0.35875 - 0.48829 * Math.cos(t) + 0.14128 * Math.cos(2 * t) - 0.01168 * Math.cos(3 * t)
    let r = 0
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b)
    re[r] = x[i]! * w
  }
  for (let size = 2; size <= n; size *= 2) {
    for (let k = 0; k < size / 2; k++) {
      const c = Math.cos((-2 * Math.PI * k) / size)
      const s = Math.sin((-2 * Math.PI * k) / size)
      for (let i = k; i < n; i += size) {
        const j = i + size / 2
        const a = re[j]! * c - im[j]! * s
        const b = re[j]! * s + im[j]! * c
        re[j] = re[i]! - a
        im[j] = im[i]! - b
        re[i]! += a
        im[i]! += b
      }
    }
  }
  const bins = Math.floor((20000 * n) / rate)
  return Float64Array.from(
    { length: bins },
    (_, i) => (2 * Math.hypot(re[i]!, im[i]!)) / (n * 0.35875),
  )
}

/** What is at 48 kHz and not at 192 kHz, against the loudest partial. */
function aliases(params: EffectParams): number {
  // Only the voice itself: character adds its own on purpose, an LFO smears the lines.
  const plain = { ...params, character: 0, lfo_amp: 0, lfo_pitch: 0 }
  const at = (rate: number) => {
    const size = (8192 * rate) / 48000
    const [left] = play(plain, [96], 0.3, rate)
    return spectrum(left.subarray(rate * 0.1, rate * 0.1 + size), rate)
  }
  const real = at(48000)
  const ideal = at(192000)
  const top = real.reduce((a, b) => Math.max(a, b), 0)
  let worst = 1e-9
  for (let i = 8; i < real.length - 4; i++) {
    const expected = Math.max(...ideal.subarray(i - 4, i + 5))
    if (real[i]! > expected * 2) worst = Math.max(worst, real[i]!)
  }
  return dB(worst / top)
}

describe('FM Synth against the core', () => {
  it('shows the defaults an untouched block plays', () => {
    const graph = core._openaxe_graph_create()
    core._openaxe_add_block(graph, FM_SYNTH, 0, 0)
    core._openaxe_reset(graph, 48000, FRAMES)
    const size = core._openaxe_serialize_state(graph, 0, 0)
    const text = core._malloc(size)
    core._openaxe_serialize_state(graph, text, size)
    const bytes = core.HEAPU8.subarray(text, text + size)
    const doc = JSON.parse(new TextDecoder().decode(bytes.subarray(0, bytes.indexOf(0))))
    const {
      input_level: _in,
      output_level: _out,
      ...params
    } = settingsFromCore('fm-synth', doc.blocks[0]).params
    const shown = getParamSchema('fm-synth').map((f) => [f.key, f.defaultValue] as const)
    expect(Object.keys(params).sort()).toEqual(shown.map(([key]) => key).sort())
    for (const [key, value] of shown) {
      if (typeof value === 'number') expect(params[key], key).toBeCloseTo(value, 4)
      else expect(params[key], key).toBe(value)
    }
    core._free(text)
    core._openaxe_graph_destroy(graph)
  })
})

/** What a chord of any patch comes to, in dB; 1.5 either way is the 3 dB they may differ. */
const LOUDNESS = -21

describe('FM Synth factory patches', () => {
  it('are measured by a check that hears aliasing', () => {
    const harsh: EffectParams = { algorithm: 1, feedback: 7 }
    for (const n of [1, 2, 3, 4, 5, 6]) {
      Object.assign(harsh, { [`op${n}_level`]: 99, [`op${n}Coarse`]: n === 1 ? 1 : 9 })
      for (const stage of [1, 2, 3]) harsh[`op${n}Level${stage}`] = 99
    }
    expect(aliases(harsh)).toBeGreaterThan(-50)
  })

  it('have names and ids of their own', () => {
    const ids = new Set(FM_SYNTH_FACTORY_PRESETS.map((p) => p.id))
    const names = new Set(FM_SYNTH_FACTORY_PRESETS.map((p) => p.name))
    expect(ids.size).toBe(24)
    expect(names.size).toBe(24)
  })

  it.each(FM_SYNTH_FACTORY_PRESETS.map((p) => [p.name, p.params] as const))(
    '%s is as loud as the rest, never clips, and stays clean up high',
    (name, params) => {
      // Where each is played: basses two octaves down.
      const low = /Bass|Growl|Sub|Grinder/.test(name) ? 24 : 0
      // Wet only, as a patch for guitar is mixed with what it follows.
      const wet = { ...params, blend: 1 }
      const chord = play(wet, [60 - low, 64 - low, 67 - low], 2)
      const level = loudness(chord)
      const eight = [48, 52, 55, 59, 60, 64, 67, 71]
      const peak = peakOf(play(wet, eight, 1.5, 48000, 127))
      const alias = aliases(wet)
      if (process.env.SHOW_LEVELS) {
        process.stderr.write(
          `\nLV ${name}|${level.toFixed(1)}|${peak.toFixed(2)}|${alias.toFixed(1)}\n`,
        )
      }
      expect.soft(Math.abs(level - LOUDNESS), `level ${level}`).toBeLessThan(1.5)
      expect.soft(peak, 'peak').toBeLessThan(1)
      expect.soft(alias, 'aliases').toBeLessThan(-60)
    },
  )
})
