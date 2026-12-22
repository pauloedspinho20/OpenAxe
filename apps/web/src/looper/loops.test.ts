// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getCachedAsset, listCachedAssetIds, putCachedAsset } from '../engine/assetCache'
import { savePreset } from '../presets/presetStore'
import type { Preset } from '../presets/types'
import * as kv from '../storage/kv'
import {
  LoopFileError,
  NativeLoopFiles,
  WebLoopFiles,
  type LoopFiles,
  type LoopPort,
} from './loopFiles'
import { listLoops, loopAssetId, presetsUsingLoop } from './loopLibrary'
import {
  deleteLoop,
  loadLoop,
  nextLoopName,
  openLinkedLoop,
  renameLoop,
  resetLoopStore,
  saveLoop,
  useLoopStore,
} from './loopStore'
import { loopFromWav, loopToWav } from './loopWav'

const audio = (frames: number) => Float32Array.from({ length: frames * 2 }, (_, i) => i / 7 - 3)

/** A Looper that answers as the worklet does. */
function fakePort(loop: Float32Array | null, sampleRate = 48000) {
  const state = { loop, incoming: null as Float32Array | null, saved: false, fades: 2, lost: 0 }
  const port: LoopPort = {
    sampleRate,
    transfer: vi.fn(async (op, offset = 0, frames = 0, data) => {
      switch (op) {
        case 'readBegin':
          return { result: state.fades-- > 0 ? -1 : (state.loop?.length ?? 0) / 2 }
        case 'read':
          if (state.lost-- > 0) return { result: 0 }
          return { result: frames, audio: state.loop!.slice(offset * 2, (offset + frames) * 2) }
        case 'readEnd':
          state.saved = offset === 1
          return { result: 1 }
        case 'loadBegin':
          if (state.fades-- > 0) return { result: -1 }
          state.incoming = new Float32Array(frames * 2)
          return { result: 1 }
        case 'loadWrite':
          if (!state.incoming) return { result: 0 }
          state.incoming.set(data!, offset * 2)
          return { result: frames }
        case 'loadEnd':
          state.loop = state.incoming
          return { result: 1 }
        default:
          state.incoming = null
          return { result: 1 }
      }
    }),
  }
  return { state, port, files: new WebLoopFiles(port) }
}

beforeEach(async () => {
  for (const store of ['loops', 'assets', 'rigs']) await kv.kvClear(store)
})
afterEach(async () => {
  vi.restoreAllMocks()
  await resetLoopStore()
})

describe('the loop file', () => {
  it('keeps every sample, and is a float WAV at the recorded rate', async () => {
    const samples = audio(1000)
    const wav = loopToWav({ samples, sampleRate: 44100 })
    expect(wav.size).toBe(58 + samples.byteLength)
    const header = new DataView(await wav.arrayBuffer())
    expect(header.getUint16(20, true)).toBe(3)
    expect(header.getUint32(4, true)).toBe(wav.size - 8)
    expect(header.getUint32(46, true)).toBe(1000)
    expect(await loopFromWav(wav)).toEqual({ samples, sampleRate: 44100 })
  })

  it('refuses what is not a whole loop', async () => {
    const wav = loopToWav({ samples: audio(100), sampleRate: 48000 })
    for (const bad of [new Blob([]), new Blob(['not a loop at all']), wav.slice(0, 300)]) {
      expect(await loopFromWav(bad)).toBeNull()
    }
  })
})

describe('the library', () => {
  it('saves in pieces, reloads the same samples, renames and deletes', async () => {
    const loop = audio(100_000)
    const from = fakePort(loop)
    from.state.lost = 1 // recorded over while it was read: read again
    const saved = await saveLoop(from.files, 'Verse')
    expect(saved).toMatchObject({ name: 'Verse', frames: 100_000, sampleRate: 48000 })
    expect(from.state.saved).toBe(true)
    expect(useLoopStore.getState()).toMatchObject({ loops: [saved], activity: null })

    const to = fakePort(null)
    await loadLoop(to.files, saved)
    expect(to.state.loop).toEqual(loop)

    await renameLoop(saved, 'Chorus')
    expect((await listLoops()).map((l) => l.name)).toEqual(['Chorus'])
    await deleteLoop(saved.id)
    expect(await listLoops()).toEqual([])
    expect(await listCachedAssetIds()).toEqual([])
    expect(nextLoopName()).toBe('Loop 1')
  })

  it('leaves nothing behind when there is no room, and the loop stays unsaved', async () => {
    const put = kv.kvPut
    for (const full of ['assets', 'loops']) {
      const from = fakePort(audio(10))
      const spy = vi.spyOn(kv, 'kvPut').mockImplementation(async (store, ...rest) => {
        if (store === full) throw new DOMException('full', 'QuotaExceededError')
        return put(store, ...rest)
      })
      await expect(saveLoop(from.files, 'x')).rejects.toMatchObject({ reason: 'write' })
      expect(from.state.loop).toEqual(audio(10))
      spy.mockRestore()
      expect(await listCachedAssetIds()).toEqual([])
      expect(await listLoops()).toEqual([])
    }
  })

  it('names the presets that open a loop', async () => {
    const preset = (id: string, loop?: { id: string; name: string }): Preset => ({
      id,
      name: `Preset ${id}`,
      tags: [],
      favorite: false,
      createdAt: 0,
      updatedAt: 0,
      blocks: [{ id: 'l', kind: 'looper', row: 0, col: 0, params: {}, ...(loop && { loop }) }],
      edges: [],
      masterLevel: 1,
      masterMuted: false,
    })
    await savePreset(preset('a', { id: 'one', name: 'One' }))
    await savePreset(preset('b'))
    expect(await presetsUsingLoop('one')).toEqual(['Preset a'])
    expect(await presetsUsingLoop('two')).toEqual([])
  })
})

describe('loading', () => {
  it('touches the Looper only once the file is known to be good', async () => {
    const { files, port } = fakePort(audio(5))
    await putCachedAsset('loop:bad', new Blob(['nonsense, but long enough']))
    await expect(files.load('loop:none', null)).rejects.toMatchObject({ reason: 'missing' })
    await expect(files.load('loop:bad', null)).rejects.toMatchObject({ reason: 'damaged' })
    expect(port.transfer).not.toHaveBeenCalled()
  })

  it('stops when Clear is pressed meanwhile', async () => {
    const { files, port, state } = fakePort(null)
    await putCachedAsset('loop:a', loopToWav({ samples: audio(50_000), sampleRate: 48000 }))
    const transfer = vi.mocked(port.transfer).getMockImplementation()!
    vi.mocked(port.transfer).mockImplementation(async (op, ...rest) => {
      if (op === 'loadWrite') state.incoming = null
      return transfer(op, ...rest)
    })
    await expect(files.load('loop:a', null)).rejects.toMatchObject({ reason: 'cancelled' })
  })
})

describe('the loop of a preset', () => {
  const link = { id: 'x', name: 'Riff' }
  const rigWith = (load: LoopFiles['load']) => ({ loopFiles: { load } as unknown as LoopFiles })
  const settle = () => new Promise((resolve) => setTimeout(resolve, 10))

  it('loads without being waited for, and the next preset takes its place', async () => {
    const loaded: string[] = []
    const shown = new Set<string | undefined>()
    const stop = useLoopStore.subscribe((s) => shown.add(s.activity?.name))
    const rig = rigWith(async (key, _meter, task) => {
      await settle()
      if (task?.signal?.aborted) throw new LoopFileError('cancelled')
      loaded.push(key)
    })
    openLinkedLoop(rig, link)
    openLinkedLoop(rig, { id: 'y', name: 'Other' })
    await vi.waitFor(() => expect(loaded).toEqual([loopAssetId('y')]))
    await vi.waitFor(() => expect(useLoopStore.getState().activity).toBeNull())
    expect(shown).toContain('Other')
    stop()
    expect(useLoopStore.getState().notice).toBeNull()
  })

  it('says when the loop is not on this device, until another preset opens', async () => {
    const { files } = fakePort(null)
    openLinkedLoop({ loopFiles: files }, link)
    await vi.waitFor(() =>
      expect(useLoopStore.getState().notice).toMatch(/“Riff”, is not on this device/),
    )
    openLinkedLoop({ loopFiles: files }, undefined)
    expect(useLoopStore.getState().notice).toBeNull()
  })
})

describe('in the desktop app and the plugin', () => {
  it('starts, polls until it is done, and passes on what went wrong', async () => {
    const replies = [
      { ok: true, progress: 0 },
      { ok: true, progress: 0.5 },
      { ok: true, done: true, path: '/Music/OpenAxe/Riff.wav' },
      { ok: false, reason: 'write', error: 'disk full' },
    ]
    const looperFile = vi.fn(async () => replies.shift()!)
    const files = new NativeLoopFiles({ looperFile })
    const onProgress = vi.fn()
    expect(await files.export('Riff', null, { onProgress })).toBe('/Music/OpenAxe/Riff.wav')
    expect(looperFile.mock.calls).toEqual([
      [{ op: 'start', task: 'export', name: 'Riff' }],
      [{ op: 'poll' }],
      [{ op: 'poll' }],
    ])
    expect(onProgress).toHaveBeenLastCalledWith(0.5)
    await expect(files.save('loop:a')).rejects.toMatchObject({ reason: 'write' })
    expect(await getCachedAsset('loop:a')).toBeNull()
  })
})
