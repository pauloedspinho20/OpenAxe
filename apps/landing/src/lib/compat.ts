/**
 * "Will it run here?": what the OpenAxe web app needs from a browser, checked
 * the same way the app checks it. Pure, over a window-like object, so it runs
 * in Vitest without a browser.
 *
 * Sources in apps/web:
 * - engine: `context.audioWorklet.addModule(...)` and a compiled
 *   `WebAssembly.Module` (engine/RigWorkletNode.ts)
 * - input: `navigator.mediaDevices.getUserMedia` (hooks/useAudioIO.ts)
 * - output device: `'setSinkId' in AudioContext.prototype` (hooks/useAudioIO.ts)
 * - MIDI: `navigator.requestMIDIAccess` (midi/midiAccess.ts)
 * - WebGPU: `navigator.gpu.requestAdapter()` (capture/trainer/webgpuTrainer.ts);
 *   VISUALS falls back to WebGL 2 and capture training to the CPU
 *   (docs/capture-training.md)
 */

export type CompatId = 'engine' | 'wasm' | 'input' | 'output' | 'midi' | 'gpu'

/** yes = works; partial = works another way; no = missing. */
export type CompatStatus = 'yes' | 'partial' | 'no'

export interface CompatItem {
  readonly id: CompatId
  readonly label: string
  /** Required items decide whether the engine can run at all. */
  readonly required: boolean
  readonly status: CompatStatus
  /** One plain sentence on what this means for the player. */
  readonly detail: string
  /** Short name for the verdict line ("OpenAxe will run, without …"). */
  readonly missingName: string
}

export type Verdict = 'all' | 'partial' | 'none'

export interface CompatResult {
  readonly verdict: Verdict
  readonly headline: string
  readonly items: readonly CompatItem[]
  /** False when the page isn't on HTTPS: some features hide there, so the check may undercount. */
  readonly secure: boolean
}

/** The parts of `window` the check reads. Everything is optional: a missing API is a `no`. */
export interface CompatEnv {
  isSecureContext?: boolean
  AudioContext?: unknown
  webkitAudioContext?: unknown
  AudioWorkletNode?: unknown
  WebAssembly?: unknown
  navigator?: {
    mediaDevices?: { getUserMedia?: unknown } | undefined
    requestMIDIAccess?: unknown
    gpu?: unknown
  }
}

export interface CompatProbes {
  /** Result of `navigator.gpu.requestAdapter()`: undefined while not asked yet. */
  gpuAdapter?: boolean | undefined
  /** Whether a WebGL 2 context can be created (VISUALS' fallback). */
  webgl2?: boolean | undefined
}

/** What every row is called, in order, for the server render before the check runs. */
export const COMPAT_REQUIREMENTS: readonly {
  id: CompatId
  label: string
  required: boolean
  need: string
}[] = [
  {
    id: 'engine',
    label: 'Audio engine',
    required: true,
    need: 'AudioWorklet, to run the amp engine.',
  },
  { id: 'wasm', label: 'WebAssembly', required: true, need: 'Runs the C++ engine in the page.' },
  { id: 'input', label: 'Guitar input', required: false, need: 'Microphone access, to hear you.' },
  {
    id: 'output',
    label: 'Output device',
    required: false,
    need: 'Picking an output in the app.',
  },
  { id: 'midi', label: 'MIDI', required: false, need: 'Footswitches and controllers.' },
  { id: 'gpu', label: 'WebGPU', required: false, need: 'Fast visuals and capture training.' },
]

const isFn = (value: unknown): boolean => typeof value === 'function'

function hasSinkId(ctor: unknown): boolean {
  if (!isFn(ctor)) return false
  const proto = (ctor as { prototype?: object }).prototype
  return !!proto && 'setSinkId' in proto
}

function hasWasm(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    isFn((value as { compile?: unknown }).compile) &&
    isFn((value as { instantiate?: unknown }).instantiate)
  )
}

const label = (id: CompatId) => COMPAT_REQUIREMENTS.find((r) => r.id === id)!.label

export function detectCompat(env: CompatEnv, probes: CompatProbes = {}): CompatResult {
  const nav = env.navigator ?? {}
  const audioCtor = env.AudioContext ?? env.webkitAudioContext
  const secure = env.isSecureContext !== false

  const engine = isFn(audioCtor) && isFn(env.AudioWorkletNode)
  const wasm = hasWasm(env.WebAssembly)
  const input = isFn(nav.mediaDevices?.getUserMedia)
  const output = hasSinkId(audioCtor)
  const midi = isFn(nav.requestMIDIAccess)
  // navigator.gpu can exist with no usable adapter; trust the adapter once asked.
  const gpu = probes.gpuAdapter ?? (typeof nav.gpu === 'object' && nav.gpu !== null)
  const webgl2 = probes.webgl2 ?? false

  const items: CompatItem[] = [
    {
      id: 'engine',
      label: label('engine'),
      required: true,
      status: engine ? 'yes' : 'no',
      detail: engine
        ? 'The amps, cabs and effects can run here.'
        : 'No AudioWorklet, so the engine has nowhere to run.',
      missingName: 'the audio engine',
    },
    {
      id: 'wasm',
      label: label('wasm'),
      required: true,
      status: wasm ? 'yes' : 'no',
      detail: wasm
        ? 'The C++ engine loads in the browser.'
        : 'WebAssembly is missing or turned off, so the engine can’t load.',
      missingName: 'WebAssembly',
    },
    {
      id: 'input',
      label: label('input'),
      required: false,
      status: input ? 'yes' : 'no',
      detail: input
        ? 'The app can hear your guitar once you allow the microphone.'
        : 'No microphone access: you can build a tone with the built-in DI loops, but not play live.',
      missingName: 'live input',
    },
    {
      id: 'output',
      label: label('output'),
      required: false,
      status: output ? 'yes' : 'partial',
      detail: output
        ? 'You can pick which output the app plays through.'
        : 'Sound goes to the system output. Pick your interface in your system settings.',
      missingName: 'output picking',
    },
    {
      id: 'midi',
      label: label('midi'),
      required: false,
      status: midi ? 'yes' : 'no',
      detail: midi
        ? 'Footswitches and MIDI controllers work.'
        : 'No Web MIDI here. Use Chrome, Edge or Firefox, or the desktop app, for footswitches.',
      missingName: 'MIDI',
    },
    {
      id: 'gpu',
      label: label('gpu'),
      required: false,
      status: gpu ? 'yes' : webgl2 ? 'partial' : 'no',
      detail: gpu
        ? 'Visuals and capture training run on your graphics card.'
        : webgl2
          ? 'Visuals use WebGL 2 and capture training uses the CPU: slower, but they work.'
          : 'No WebGPU or WebGL 2: visuals won’t draw, and capture training uses the CPU.',
      missingName: 'visuals',
    },
  ]

  const requiredMissing = items.some((item) => item.required && item.status !== 'yes')
  const missing = items.filter((item) => !item.required && item.status === 'no')

  let verdict: Verdict
  let headline: string
  if (requiredMissing) {
    verdict = 'none'
    headline =
      'This browser can’t run the engine. Try Chrome, Edge, Firefox or Safari, or the desktop app.'
  } else if (missing.length > 0) {
    verdict = 'partial'
    headline = `OpenAxe will run, without ${joinNames(missing.map((item) => item.missingName))}.`
  } else {
    verdict = 'all'
    headline = 'Everything OpenAxe needs is here.'
  }

  return { verdict, headline, items, secure }
}

/** "a", "a and b", "a, b and c". */
export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}
