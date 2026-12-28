// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest'
import { decodeWavFile } from '../capture/wavCodec'
import { buildTake, recordNativeDI } from '../audio/diRecorder'
import { loadDIWav } from '../diRecordings'
import { DEFAULT_DI_SAMPLE_ID } from '../diSamples'
import { listCachedAssetIds } from '../engine/assetCache'
import type { OpenAxeCaptureReply } from '../native/openaxe'
import * as kv from '../storage/kv'
import { useDIAuditionStore } from './diAuditionStore'
import {
  deleteDIRecording,
  refreshDIRecordings,
  renameDIRecording,
  saveDITake,
  useDIRecordingStore,
} from './diRecordingStore'

const take = () => buildTake([Float32Array.of(0.1, -0.5), Float32Array.of(0.25)], 48000)!
const names = () => useDIRecordingStore.getState().recordings?.map((r) => r.name)

beforeEach(async () => {
  vi.restoreAllMocks()
  for (const store of ['di-recordings', 'assets']) await kv.kvClear(store)
  useDIAuditionStore.setState({ selectedId: DEFAULT_DI_SAMPLE_ID })
})

it('joins the pieces of a take, and has nothing to save when none came in', async () => {
  expect(take()).toMatchObject({ peak: 0.5, seconds: 3 / 48000 })
  expect(buildTake([], 48000)).toBeNull()
})

it('saves a take, selects it and gives back the same audio', async () => {
  const saved = await saveDITake(take())
  expect(names()).toEqual(['Recording 1'])
  expect(useDIAuditionStore.getState().selectedId).toBe(saved.id)
  const wav = decodeWavFile(await loadDIWav(saved.id))
  expect(wav.sampleRate).toBe(48000)
  expect([...wav.samples]).toEqual([...Float32Array.of(0.1, -0.5, 0.25)])
})

it('renames without reusing a number, and deletes the audio too', async () => {
  const first = await saveDITake(take())
  const second = await saveDITake(take())
  await renameDIRecording(first, 'Riff')
  await saveDITake(take())
  expect(names()?.sort()).toEqual(['Recording 2', 'Recording 3', 'Riff'])

  useDIAuditionStore.getState().setSelectedId(second.id)
  await deleteDIRecording(second.id)
  expect(names()?.sort()).toEqual(['Recording 3', 'Riff'])
  expect(await listCachedAssetIds()).toHaveLength(2)
  expect(useDIAuditionStore.getState().selectedId).toBe(DEFAULT_DI_SAMPLE_ID)
  await expect(loadDIWav(second.id)).rejects.toThrow(/not on this device/)
})

it('goes back to a bundled sample when the selected recording is gone', async () => {
  useDIAuditionStore.getState().setSelectedId('di-gone')
  await refreshDIRecordings()
  expect(useDIAuditionStore.getState().selectedId).toBe(DEFAULT_DI_SAMPLE_ID)
})

it('leaves nothing behind when there is no room', async () => {
  const put = kv.kvPut
  vi.spyOn(kv, 'kvPut').mockImplementation(async (store, ...rest) => {
    if (store === 'di-recordings') throw new DOMException('full', 'QuotaExceededError')
    return put(store, ...rest)
  })
  await expect(saveDITake(take())).rejects.toThrow('full')
  expect(await listCachedAssetIds()).toEqual([])
})

/** A native recorder that ends by itself after `polls` status calls. */
function fakeBridge(polls: number) {
  const ops: string[] = []
  const capture = vi.fn(async ({ op }: { op: string }): Promise<OpenAxeCaptureReply> => {
    ops.push(op)
    if (op === 'diStatus') {
      return { ok: true, active: polls-- > 0, frames: 4800, sampleRate: 48000, livePeak: 0.4 }
    }
    if (op === 'diStop') {
      return { ok: true, frames: 4800, sampleRate: 48000, outputWavBase64: btoa('wav') }
    }
    return { ok: true }
  })
  return { ops, capture }
}

it('collects a native take when it is stopped or full', async () => {
  const full = fakeBridge(1)
  const onProgress = vi.fn()
  const done = await recordNativeDI(full, 'ch3', onProgress).done
  expect(full.capture).toHaveBeenNthCalledWith(1, { op: 'diStart', channel: 'ch3' })
  expect(done).toMatchObject({ seconds: 0.1, peak: 0.4 })
  expect(await done!.wav.text()).toBe('wav')
  expect(onProgress).toHaveBeenCalledWith({ seconds: 0.1, peak: 0.4 })

  const stopped = fakeBridge(Infinity)
  const recorder = recordNativeDI(stopped, 'l', () => {})
  setTimeout(recorder.stop, 20)
  expect(await recorder.done).toMatchObject({ seconds: 0.1 })
  expect(stopped.ops.at(-1)).toBe('diStop')
})

it('passes on why a native recording did not start', async () => {
  const capture = vi.fn(async () => ({ ok: false, error: 'capture: no input device is open' }))
  await expect(recordNativeDI({ capture }, 'l', () => {}).done).rejects.toThrow(/no input device/)
  expect(capture).toHaveBeenCalledTimes(1)
})
