/**
 * What the Looper's library is doing (issue #717), for every place that shows it: the
 * block's card, its panel and its details. One thing happens at a time.
 */
import { create } from 'zustand'
import {
  LoopFileError,
  loopFilesWithoutRig,
  type LoopFileReason,
  type LoopFiles,
  type LoopFilesRig,
  type LoopTask,
} from './loopFiles'
import type { LoopMeter } from '../engine/looper'
import { getLoop, listLoops, loopAssetId, putLoop, removeLoop, type SavedLoop } from './loopLibrary'

/** A preset's reference to a saved loop. The name is for when the loop is not there. */
export interface LoopLink {
  id: string
  name: string
}

export interface LoopActivity {
  kind: 'save' | 'load' | 'export'
  name: string
  progress: number
}

interface LoopState {
  /** Null until read. */
  loops: SavedLoop[] | null
  activity: LoopActivity | null
  /** Why the loop linked to the preset is not in the Looper. */
  notice: string | null
}

export const useLoopStore = create<LoopState>(() => ({ loops: null, activity: null, notice: null }))
const { setState, getState } = useLoopStore

/** Also picks up what the other shell saved. */
export async function refreshLoops(): Promise<void> {
  setState({ loops: await listLoops() })
}

let queue: Promise<unknown> = Promise.resolve()
/** A load on its way or waiting. Another load, or another preset, takes its place. */
let loading: AbortController | null = null

function run<T>(
  kind: LoopActivity['kind'],
  name: string,
  work: (task: LoopTask) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const result = queue.then(async () => {
    if (signal?.aborted) throw new LoopFileError('cancelled')
    const show = (progress: number) => setState({ activity: { kind, name, progress } })
    show(0)
    try {
      return await work({ onProgress: show, ...(signal && { signal }) })
    } finally {
      setState({ activity: null })
    }
  })
  queue = result.catch(() => {})
  return result
}

/** Saves the loop as it is now. Rejects with a LoopFileError, the loop untouched. */
export async function saveLoop(
  files: LoopFiles,
  name: string,
  meter: LoopMeter | null = null,
): Promise<SavedLoop> {
  const loop = await run('save', name, async (task) => {
    const id = crypto.randomUUID()
    const audio = await files.save(loopAssetId(id), task)
    const saved: SavedLoop = { id, name, createdAt: Date.now(), ...audio, ...(meter && { meter }) }
    try {
      await putLoop(saved)
    } catch (e) {
      await removeLoop(id).catch(() => {})
      throw new LoopFileError('write', String(e))
    }
    return saved
  })
  await refreshLoops()
  return loop
}

export async function loadLoop(files: LoopFiles, { id, name }: LoopLink): Promise<void> {
  loading?.abort()
  const mine = new AbortController()
  loading = mine
  setState({ notice: null })
  try {
    await run(
      'load',
      name,
      async (task) => {
        const saved = await getLoop(id).catch(() => undefined)
        await files.load(loopAssetId(id), saved?.meter ?? null, task)
      },
      mine.signal,
    )
  } finally {
    if (loading === mine) loading = null
  }
}

/** A saved loop, or with null the one in the Looper. Resolves with where the shell put it. */
export function exportLoop(
  files: LoopFiles | null,
  name: string,
  loop: SavedLoop | null,
): Promise<string | null> {
  const from = files ?? loopFilesWithoutRig()
  return run('export', name, (task) => from.export(name, loop && loopAssetId(loop.id), task))
}

export async function renameLoop(loop: SavedLoop, name: string): Promise<void> {
  await putLoop({ ...loop, name })
  await refreshLoops()
}

export async function deleteLoop(id: string): Promise<void> {
  await removeLoop(id)
  await refreshLoops()
}

/**
 * A preset was opened: bring its loop, if it has one. Not waited for, as the preset
 * plays without it.
 */
export function openLinkedLoop(rig: object, link: LoopLink | null | undefined): void {
  loading?.abort()
  setState({ notice: null })
  if (!link || !('loopFiles' in rig)) return
  const wanted = loadLoop((rig as LoopFilesRig).loopFiles, link)
  const mine = loading
  wanted.catch((e: unknown) => {
    const reason: LoopFileReason = e instanceof LoopFileError ? e.reason : 'failed'
    // Cancelled by the player, or by the next preset, which has a notice of its own.
    if (reason === 'cancelled' || (loading && loading !== mine)) return
    setState({ notice: linkNotice(link.name, reason) })
  })
}

/** Tests only. */
export async function resetLoopStore(): Promise<void> {
  loading?.abort()
  await queue
  loading = null
  setState({ loops: null, activity: null, notice: null })
}

/** The first of "Loop 1", "Loop 2" that is free. */
export function nextLoopName(): string {
  const taken = new Set(getState().loops?.map((l) => l.name))
  let n = 1
  while (taken.has(`Loop ${n}`)) n++
  return `Loop ${n}`
}

function linkNotice(name: string, reason: LoopFileReason): string {
  if (reason === 'missing') {
    return `The loop linked to this preset, “${name}”, is not on this device. The rest of the preset works.`
  }
  return `The loop linked to this preset, “${name}”, did not load. ${loopErrorText(reason)}`
}

export function loopErrorText(reason: LoopFileReason): string {
  switch (reason) {
    case 'missing':
      return 'It is no longer in the library.'
    case 'empty':
      return 'There is no finished loop in the Looper.'
    case 'changed':
      return 'The loop changed while it was being read. Try again.'
    case 'length':
      return 'It is longer than this Looper can hold.'
    case 'damaged':
      return 'Its file is damaged.'
    case 'write':
      return 'There may not be enough free space. Nothing was saved, and the loop is still in the Looper. Delete what you do not need, then try again.'
    default:
      return 'Something went wrong. Try again.'
  }
}
