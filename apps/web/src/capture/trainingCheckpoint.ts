/**
 * The last training run's checkpoint, kept in the asset cache (IndexedDB on
 * the web, the shared on-disk store on desktop and in the plugin) so a run
 * that was cancelled, stopped, crashed or simply finished can carry on with
 * more epochs later. One checkpoint at a time; a new run replaces it.
 *
 * Stored as one blob: a little-endian u32 header length, the JSON header
 * (padded to 4 bytes), then each network's weights, Adam m, Adam v and best
 * weights as float32.
 */
import { deleteCachedAsset, getCachedAsset, putCachedAsset } from '../engine/assetCache'
import type { CaptureHistoryPoint } from './captureStore'
import type { TrainCheckpoint } from './trainer/cpuTrainer'
import type { WaveNetPresetId } from './trainer/wavenetConfig'

const ASSET_ID = 'capture:training-checkpoint'
const FORMAT = 1

export interface SavedCheckpointInfo {
  /** Fingerprint of the aligned training audio (see `audioFingerprint`). */
  fingerprint: string
  preset: WaveNetPresetId
  learningRate: number
  spectralLoss: boolean
  /** The epoch count the run was started with. */
  totalEpochs: number
  /** Chart history up to the checkpoint. */
  history: CaptureHistoryPoint[]
  savedAt: number
}

export interface SavedCheckpoint {
  info: SavedCheckpointInfo
  checkpoint: TrainCheckpoint
}

interface Header extends SavedCheckpointInfo {
  format: number
  epoch: number
  step: number
  models: { n: number; bestValEsr: number | null }[]
}

/**
 * Identifies the aligned audio a run trained on: its length and an FNV-1a
 * hash of every 7th sample's bits. Re-aligning, re-recording or loading other
 * files changes it.
 */
export function audioFingerprint(input: Float32Array, output: Float32Array): string {
  let h = 0x811c9dc5
  const mix = (a: Float32Array) => {
    const bits = new Uint32Array(a.buffer, a.byteOffset, a.length)
    for (let i = 0; i < bits.length; i += 7) {
      h ^= bits[i]!
      h = Math.imul(h, 0x01000193) >>> 0
    }
  }
  mix(input)
  mix(output)
  return `${input.length}:${output.length}:${h.toString(16)}`
}

export function encodeCheckpoint(saved: SavedCheckpoint): Blob {
  const { info, checkpoint } = saved
  const header: Header = {
    ...info,
    format: FORMAT,
    epoch: checkpoint.epoch,
    step: checkpoint.step,
    models: checkpoint.models.map((m) => ({
      n: m.weights.length,
      // JSON has no Infinity.
      bestValEsr: Number.isFinite(m.bestValEsr) ? m.bestValEsr : null,
    })),
  }
  const json = new TextEncoder().encode(JSON.stringify(header))
  const pad = (4 - (json.length % 4)) % 4
  const len = new Uint32Array([json.length + pad])
  const padded = new Uint8Array(json.length + pad)
  padded.set(json)
  padded.fill(0x20, json.length) // spaces: still valid JSON
  const parts: BlobPart[] = [len, padded]
  for (const m of checkpoint.models) {
    for (const a of [m.weights, m.m, m.v, m.bestWeights]) parts.push(a as Float32Array<ArrayBuffer>)
  }
  return new Blob(parts, { type: 'application/octet-stream' })
}

export async function decodeCheckpoint(blob: Blob): Promise<SavedCheckpoint> {
  const buf = await blob.arrayBuffer()
  const headerLen = new Uint32Array(buf, 0, 1)[0]!
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, headerLen))) as Header
  if (header.format !== FORMAT) throw new Error('Unknown checkpoint format')
  let off = 4 + headerLen
  const take = (n: number) => {
    const a = new Float32Array(buf.slice(off, off + n * 4))
    if (a.length !== n) throw new Error('Truncated checkpoint')
    off += n * 4
    return a
  }
  const models = header.models.map(({ n, bestValEsr }) => ({
    weights: take(n),
    m: take(n),
    v: take(n),
    bestWeights: take(n),
    bestValEsr: bestValEsr ?? Infinity,
  }))
  const { format: _f, epoch, step, models: _m, ...info } = header
  return { info, checkpoint: { epoch, step, models } }
}

export async function loadCheckpoint(): Promise<SavedCheckpoint | null> {
  try {
    const blob = await getCachedAsset(ASSET_ID)
    return blob ? await decodeCheckpoint(blob) : null
  } catch {
    return null
  }
}

export async function clearCheckpoint(): Promise<void> {
  await deleteCachedAsset(ASSET_ID).catch(() => {})
}

/**
 * Saves checkpoints as they arrive, one write at a time: while a write is in
 * flight only the newest pending checkpoint is kept, so a fast run never
 * queues up a backlog of stale ones.
 */
export function createCheckpointWriter(
  onSaved?: (info: SavedCheckpointInfo, epoch: number) => void,
) {
  let pending: SavedCheckpoint | null = null
  let writing: Promise<void> | null = null
  const drain = async () => {
    while (pending) {
      const next = pending
      pending = null
      try {
        await putCachedAsset(ASSET_ID, encodeCheckpoint(next))
        onSaved?.(next.info, next.checkpoint.epoch)
      } catch {
        // A full or unavailable store only costs the ability to resume.
      }
    }
    writing = null
  }
  return {
    save(saved: SavedCheckpoint) {
      pending = saved
      writing ??= drain()
    },
    /** Resolves once everything handed to `save` is written. */
    flush(): Promise<void> {
      return writing ?? Promise.resolve()
    },
  }
}
