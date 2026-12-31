// @vitest-environment node
//
// The P-Synth's web tables against the real core (the committed WASM): the
// defaults the UI shows are what an untouched block plays, and every factory
// patch sounds, at a sane level, from a MIDI chord.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import coreSchema from '../../../../packages/core/param_schema.json'
import { getParamSchema } from '../effects/paramSchema'
import { POLY_SYNTH_CONFIG_FIELDS, synthConfigCode } from '../effects/synthConfig'
import { settingsFromCore } from '../native/nativeScenes'
import { POLY_SYNTH_FACTORY_PRESETS } from './factoryBlockPresets'

const GLUE = new URL('../../public/wasm-core/openaxe_core.js', import.meta.url)
const WASM = fileURLToPath(new URL('../../public/wasm-core/openaxe_core.wasm', import.meta.url))
const POLY_SYNTH = 26 // OPENAXE_BLOCK_POLY_SYNTH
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

function makeSynth() {
  const graph = core._openaxe_graph_create()
  const id = core._openaxe_add_block(graph, POLY_SYNTH, 0, 0)
  core._openaxe_reset(graph, 48000, FRAMES)
  return { graph, id }
}

// The core's order; getParamSchema's is grouped for the panel.
const SYMBOLS = coreSchema.effects['poly-synth'].params.map((p) => p.symbol)

describe('P-Synth against the core', () => {
  it('shows the defaults an untouched block plays', () => {
    const { graph } = makeSynth()
    const size = core._openaxe_serialize_state(graph, 0, 0)
    const text = core._malloc(size)
    core._openaxe_serialize_state(graph, text, size)
    const bytes = core.HEAPU8.subarray(text, text + size)
    const doc = JSON.parse(new TextDecoder().decode(bytes.subarray(0, bytes.indexOf(0))))
    // Also what a rig saved by the desktop app opens with.
    const {
      input_level: _in,
      output_level: _out,
      ...params
    } = settingsFromCore('poly-synth', doc.blocks[0]).params
    const shown = getParamSchema('poly-synth').map((f) => [f.key, f.defaultValue] as const)
    expect(Object.keys(params).sort()).toEqual(shown.map(([key]) => key).sort())
    for (const [key, value] of shown) {
      if (typeof value === 'number') expect(params[key], key).toBeCloseTo(value, 4)
      else expect(params[key], key).toBe(value)
    }
    core._free(text)
    core._openaxe_graph_destroy(graph)
  })

  it.each(POLY_SYNTH_FACTORY_PRESETS.map((p) => [p.name, p] as const))(
    '%s sounds from a chord, without clipping',
    (_name, preset) => {
      const { graph, id } = makeSynth()
      core._openaxe_connect(graph, IN, 0, id, 0)
      core._openaxe_connect(graph, id, 0, OUT, 0)
      for (const [key, value] of Object.entries(preset.params)) {
        const config = synthConfigCode('poly-synth', key, value)
        const index = SYMBOLS.indexOf(key)
        expect(config !== undefined || index >= 0, key).toBe(true)
        if (config) core._openaxe_set_synth_block_config(graph, id, config.field, config.code)
        else core._openaxe_set_param(graph, id, index, value)
      }
      // Guitar Halo listens to the input only: played here as MIDI all the same.
      core._openaxe_set_synth_block_config(graph, id, POLY_SYNTH_CONFIG_FIELDS.source!.field, 0)

      const bytes = core._malloc(12)
      const audio = core._malloc(FRAMES * 4 * 3)
      const pointers = core._malloc(12)
      for (let c = 0; c < 3; c++) core.HEAPU32[pointers / 4 + c] = audio + c * FRAMES * 4
      core.HEAPF32.fill(0, audio / 4, audio / 4 + FRAMES)
      core.HEAPU8.set([0x90, 48, 100, 0x90, 55, 100, 0x90, 64, 100, 0x90, 71, 100], bytes)
      core._openaxe_synth_block_midi(graph, bytes, 12, 0)
      let peak = 0
      let loudest = 0
      let window = 0
      const blocks = 1125 // 3 s
      for (let b = 1; b <= blocks; b++) {
        core._openaxe_process(graph, pointers, 1, pointers + 4, 2, FRAMES)
        const left = core.HEAPF32.subarray(audio / 4 + FRAMES, audio / 4 + 2 * FRAMES)
        for (const v of left) {
          peak = Math.max(peak, Math.abs(v))
          window += v * v
        }
        if (b % 75 === 0) {
          loudest = Math.max(loudest, Math.sqrt(window / (75 * FRAMES)))
          window = 0
        }
      }
      const db = 20 * Math.log10(loudest)
      if (process.env.SHOW_LEVELS) console.log(preset.name, db.toFixed(1), peak.toFixed(2))
      expect(db).toBeGreaterThan(-24)
      expect(db).toBeLessThan(-9)
      expect(peak).toBeLessThan(1)
      core._free(bytes)
      core._free(audio)
      core._free(pointers)
      core._openaxe_graph_destroy(graph)
    },
  )
})
