/**
 * Moving a loop between the Looper and the library (issue #717): in the browser over
 * the rig's worklet, in the desktop app and the plugin by the shell itself, which
 * keeps the audio out of the webview (packages/shared/src/loop_files.cpp).
 */
import type { LoopMeter } from '../engine/looper'
import { loadCoreModule } from '../engine/coreModule'
import { getCachedAsset, putCachedAsset } from '../engine/assetCache'
import { saveFile } from '../media/theory/saveFile'
import { getOpenAxe, type OpenAxeBridge } from '../native/openaxe'
import { loopFromWav, loopToWav, type LoopAudio } from './loopWav'

export type LoopFileReason =
  | 'missing' // not in the library
  | 'empty' // no loop to save
  | 'changed' // recorded over while it was read
  | 'length' // longer than this Looper holds
  | 'damaged'
  | 'write' // no room, or no permission
  | 'cancelled'
  | 'failed'

export class LoopFileError extends Error {
  readonly reason: LoopFileReason
  constructor(reason: LoopFileReason, detail = '') {
    super(detail || reason)
    this.reason = reason
  }
}

export interface LoopTask {
  /** 0..1 */
  onProgress?: (fraction: number) => void
  signal?: AbortSignal
}

export interface LoopFiles {
  /** Saves the loop as it is now, without the layer being played, under an asset id. */
  save(key: string, task?: LoopTask): Promise<{ frames: number; sampleRate: number }>
  /** Replaces the loop in the Looper, which then is stopped at the top. */
  load(key: string, meter: LoopMeter | null, task?: LoopTask): Promise<void>
  /** Exports a saved loop, or the one in the Looper. Resolves with the path where the shell chose it. */
  export(name: string, key: string | null, task?: LoopTask): Promise<string | null>
}

/** A rig whose Looper can be saved from and loaded into. */
export interface LoopFilesRig {
  readonly loopFiles: LoopFiles
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function checkpoint(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new LoopFileError('cancelled')
}

/** OpenAxeLoopTransfer in openaxe/api.h. */
export const LOOP_TRANSFER = {
  readBegin: 0,
  read: 1,
  readEnd: 2,
  loadBegin: 3,
  loadWrite: 4,
  loadEnd: 5,
  loadCancel: 6,
} as const
export type LoopTransferOp = keyof typeof LOOP_TRANSFER
const BUSY = -1

/** The Looper in the rig's worklet. `transfer` answers with the core's result, null when the rig is gone. */
export interface LoopPort {
  readonly sampleRate: number
  transfer(
    op: LoopTransferOp,
    offset?: number,
    frames?: number,
    audio?: Float32Array<ArrayBuffer>,
  ): Promise<{ result: number; audio?: Float32Array } | null>
}

/** A piece takes the audio thread some 0.05 ms; a few are on their way at once. */
const PIECE_FRAMES = 16_384
const PIECES_AT_ONCE = 4
const READ_TRIES = 3
/** Until a fade in the Looper must have ended; without audio running it never does. */
const FADE_TRIES = 30

async function inPieces(
  total: number,
  move: (offset: number, frames: number) => Promise<void>,
  { onProgress, signal }: LoopTask,
): Promise<void> {
  for (let at = 0; at < total;) {
    const pieces: Promise<void>[] = []
    for (; at < total && pieces.length < PIECES_AT_ONCE; at += PIECE_FRAMES) {
      pieces.push(move(at, Math.min(PIECE_FRAMES, total - at)))
    }
    await Promise.all(pieces)
    checkpoint(signal)
    onProgress?.(Math.min(1, at / total))
  }
}

export class WebLoopFiles implements LoopFiles {
  private readonly port: LoopPort | null
  /** Without a port only saved loops can be exported. */
  constructor(port: LoopPort | null) {
    this.port = port
  }

  async save(key: string, task: LoopTask = {}): Promise<{ frames: number; sampleRate: number }> {
    const audio = await this.read(task)
    try {
      await putCachedAsset(key, loopToWav(audio))
    } catch (e) {
      throw new LoopFileError('write', String(e))
    }
    await this.port?.transfer('readEnd', 1)
    return { frames: audio.samples.length / 2, sampleRate: audio.sampleRate }
  }

  async export(name: string, key: string | null, task: LoopTask = {}): Promise<string | null> {
    let wav: Blob | null
    if (key) {
      wav = await getCachedAsset(key)
      if (!wav) throw new LoopFileError('missing')
    } else {
      wav = loopToWav(await this.read(task))
      await this.port?.transfer('readEnd', 0)
    }
    const file = `${name.replace(/[/\\:*?"<>|]/g, '-').trim() || 'Loop'}.wav`
    if ((await saveFile(wav, file, window, 'WAV audio')) === 'cancelled') {
      throw new LoopFileError('cancelled')
    }
    return null
  }

  async load(key: string, meter: LoopMeter | null, task: LoopTask = {}): Promise<void> {
    const { port } = this
    const { signal } = task
    if (!port) throw new LoopFileError('failed')
    // Everything that can go wrong with the file does so before the loop there is touched.
    const wav = await getCachedAsset(key)
    checkpoint(signal)
    if (!wav) throw new LoopFileError('missing')
    let audio = await loopFromWav(wav)
    if (!audio) throw new LoopFileError('damaged')
    if (audio.sampleRate !== port.sampleRate) audio = await resample(audio, port.sampleRate, signal)
    checkpoint(signal)

    const { samples } = audio
    const frames = samples.length / 2
    const cancel = () => void port.transfer('loadCancel')
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      for (let tries = 0; ; tries++) {
        const begun = await port.transfer('loadBegin', tries > FADE_TRIES ? 1 : 0, frames)
        checkpoint(signal)
        if (!begun) throw new LoopFileError('failed')
        if (begun.result === 1) break
        if (begun.result !== BUSY) throw new LoopFileError('length')
        await wait(5)
        checkpoint(signal)
      }
      await inPieces(
        frames,
        async (offset, count) => {
          const piece = samples.slice(offset * 2, (offset + count) * 2)
          const reply = await port.transfer('loadWrite', offset, count, piece)
          // Clear was pressed, or the rig changed.
          if (reply?.result !== count) throw new LoopFileError('cancelled')
        },
        task,
      )
      const { bars, numerator, denominator } = meter ?? { bars: 0, numerator: 4, denominator: 4 }
      const ended = await port.transfer('loadEnd', bars, numerator * 256 + denominator)
      if (ended?.result !== 1) throw new LoopFileError('cancelled')
    } finally {
      signal?.removeEventListener('abort', cancel)
    }
  }

  private async read(task: LoopTask): Promise<LoopAudio> {
    const { port } = this
    if (!port) throw new LoopFileError('empty')
    for (let tries = 0; tries < READ_TRIES; tries++) {
      let frames = BUSY
      for (let n = 0; frames === BUSY && n < 100; n++) {
        if (n > 0) await wait(5)
        frames = (await port.transfer('readBegin'))?.result ?? 0
      }
      checkpoint(task.signal)
      if (frames <= 0) throw new LoopFileError('empty')
      const samples = new Float32Array(frames * 2)
      let whole = true
      await inPieces(
        frames,
        async (offset, count) => {
          const reply = await port.transfer('read', offset, count)
          if (reply?.audio && reply.result === count) samples.set(reply.audio, offset * 2)
          else whole = false
        },
        task,
      )
      if (whole) return { samples, sampleRate: port.sampleRate }
    }
    throw new LoopFileError('changed')
  }
}

interface ResampleModule {
  _openaxe_loop_resample(
    audio: number,
    frames: number,
    outFrames: number,
    from: number,
    out: number,
    count: number,
  ): void
  _malloc(bytes: number): number
  HEAPF32: Float32Array
}

/** To the interface's rate, by the core, a second at a time so that the page keeps up. */
async function resample(
  { samples, sampleRate }: LoopAudio,
  to: number,
  signal: AbortSignal | undefined,
): Promise<LoopAudio> {
  // An instance of its own: what a loop makes it grow by is given back with it.
  const core = await loadCoreModule<ResampleModule>()
  if (typeof core?._openaxe_loop_resample !== 'function') throw new LoopFileError('failed')
  const frames = samples.length / 2
  const outFrames = Math.round((frames * to) / sampleRate)
  const out = new Float32Array(outFrames * 2)
  const step = Math.round(to)
  const inPtr = core._malloc(samples.byteLength)
  const outPtr = core._malloc(step * 8)
  if (!inPtr || !outPtr) throw new LoopFileError('failed')
  core.HEAPF32.set(samples, inPtr >> 2)
  for (let at = 0; at < outFrames; at += step) {
    const count = Math.min(step, outFrames - at)
    core._openaxe_loop_resample(inPtr, frames, outFrames, at, outPtr, count)
    out.set(core.HEAPF32.subarray(outPtr >> 2, (outPtr >> 2) + count * 2), at * 2)
    await wait(0)
    checkpoint(signal)
  }
  return { samples: out, sampleRate: to }
}

const POLL_MS = 5
const REASONS: ReadonlySet<string> = new Set<LoopFileReason>([
  'missing',
  'empty',
  'changed',
  'length',
  'damaged',
  'write',
  'cancelled',
])

export class NativeLoopFiles implements LoopFiles {
  private readonly bridge: Pick<OpenAxeBridge, 'looperFile'>
  constructor(bridge: Pick<OpenAxeBridge, 'looperFile'>) {
    this.bridge = bridge
  }

  async save(key: string, task?: LoopTask): Promise<{ frames: number; sampleRate: number }> {
    const { frames = 0, sampleRate = 0 } = await this.run({ task: 'save', key }, task)
    return { frames, sampleRate }
  }

  async load(key: string, meter: LoopMeter | null, task?: LoopTask): Promise<void> {
    await this.run({ task: 'load', key, ...meter }, task)
  }

  async export(name: string, key: string | null, task?: LoopTask): Promise<string | null> {
    return (await this.run({ task: 'export', name, ...(key && { key }) }, task)).path ?? null
  }

  private async run(
    start: { task: 'save' | 'load' | 'export'; key?: string; name?: string } & Partial<LoopMeter>,
    { onProgress, signal }: LoopTask = {},
  ) {
    checkpoint(signal)
    const cancel = () => void this.bridge.looperFile({ op: 'cancel' }).catch(() => {})
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      let reply = await this.bridge.looperFile({ op: 'start', ...start })
      while (reply.ok && !reply.done) {
        checkpoint(signal)
        onProgress?.(reply.progress ?? 0)
        await wait(POLL_MS)
        checkpoint(signal)
        reply = await this.bridge.looperFile({ op: 'poll' })
      }
      checkpoint(signal)
      if (!reply.ok) {
        const reason = REASONS.has(reply.reason ?? '') ? (reply.reason as LoopFileReason) : 'failed'
        throw new LoopFileError(reason, reply.error)
      }
      return reply
    } finally {
      signal?.removeEventListener('abort', cancel)
    }
  }
}

/** For the library without a rig: enough to export what is saved. */
export function loopFilesWithoutRig(): LoopFiles {
  const native = getOpenAxe()
  return native ? new NativeLoopFiles(native) : new WebLoopFiles(null)
}
