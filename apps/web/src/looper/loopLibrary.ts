/**
 * The loop library (issue #717): a record per loop, its audio as an asset. The
 * desktop app and the plugin share one on disk; the browser keeps its own.
 */
import type { LoopMeter } from '../engine/looper'
import { deleteCachedAsset } from '../engine/assetCache'
import { listPresets } from '../presets/presetStore'
import { STORE_LOOPS } from '../storage/db'
import { kvDelete, kvGet, kvGetAll, kvPut } from '../storage/kv'

export interface SavedLoop {
  id: string
  name: string
  createdAt: number
  frames: number
  sampleRate: number
  /** For a loop recorded with Sync (issue #718). */
  meter?: LoopMeter
}

const ASSET_PREFIX = 'loop:'
export const loopAssetId = (id: string): string => `${ASSET_PREFIX}${id}`
export const isLoopAssetId = (assetId: string): boolean => assetId.startsWith(ASSET_PREFIX)

export const loopSeconds = (loop: SavedLoop): number => loop.frames / loop.sampleRate

/** Newest first. */
export async function listLoops(): Promise<SavedLoop[]> {
  return (await kvGetAll<SavedLoop>(STORE_LOOPS)).sort((a, b) => b.createdAt - a.createdAt)
}

export async function getLoop(id: string): Promise<SavedLoop | undefined> {
  return kvGet<SavedLoop>(STORE_LOOPS, id)
}

/** Its audio must be there already. */
export async function putLoop(loop: SavedLoop): Promise<void> {
  await kvPut(STORE_LOOPS, loop)
}

export async function removeLoop(id: string): Promise<void> {
  await kvDelete(STORE_LOOPS, id)
  await deleteCachedAsset(loopAssetId(id))
}

/** Names of the presets that open a loop. */
export async function presetsUsingLoop(id: string): Promise<string[]> {
  const presets = await listPresets()
  return presets.filter((p) => p.blocks.some((b) => b.loop?.id === id)).map((p) => p.name)
}
