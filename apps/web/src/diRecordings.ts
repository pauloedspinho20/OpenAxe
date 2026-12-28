/**
 * DI takes recorded in the Input dialog: a record per take, its audio (a mono float
 * WAV) as an asset. They play through the rig like the bundled DI samples.
 */
import { getDISample } from './diSamples'
import { deleteCachedAsset, getCachedAsset, putCachedAsset } from './engine/assetCache'
import { STORE_DI_RECORDINGS } from './storage/db'
import { kvDelete, kvGetAll, kvPut } from './storage/kv'

/** A recording ends by itself here. The native recorder has the same limit (kMaxDIRecordingSeconds). */
export const MAX_DI_SECONDS = 120

export interface DIRecording {
  id: string
  name: string
  createdAt: number
  seconds: number
}

const ID_PREFIX = 'di-'
const ASSET_PREFIX = 'di-recording:'

export const isDIRecordingId = (id: string): boolean => id.startsWith(ID_PREFIX)
export const isDIRecordingAssetId = (assetId: string): boolean => assetId.startsWith(ASSET_PREFIX)
const assetId = (id: string) => `${ASSET_PREFIX}${id}`

/** Newest first. */
export async function listDIRecordings(): Promise<DIRecording[]> {
  const all = await kvGetAll<DIRecording>(STORE_DI_RECORDINGS)
  return all.sort((a, b) => b.createdAt - a.createdAt)
}

export async function addDIRecording(
  name: string,
  wav: Blob,
  seconds: number,
): Promise<DIRecording> {
  const recording = {
    id: `${ID_PREFIX}${crypto.randomUUID()}`,
    name,
    createdAt: Date.now(),
    seconds,
  }
  try {
    await putCachedAsset(assetId(recording.id), wav)
    await kvPut(STORE_DI_RECORDINGS, recording)
  } catch (e) {
    await deleteCachedAsset(assetId(recording.id)).catch(() => {})
    throw e
  }
  return recording
}

export async function putDIRecording(recording: DIRecording): Promise<void> {
  await kvPut(STORE_DI_RECORDINGS, recording)
}

export async function removeDIRecording(id: string): Promise<void> {
  await kvDelete(STORE_DI_RECORDINGS, id)
  await deleteCachedAsset(assetId(id))
}

/** The WAV file of a bundled sample or a recording. */
export async function loadDIWav(id: string): Promise<ArrayBuffer> {
  const sample = getDISample(id)
  if (sample) {
    const response = await fetch(encodeURI(sample.url))
    if (!response.ok) throw new Error(`Failed to fetch ${sample.url}: ${response.status}`)
    return response.arrayBuffer()
  }
  if (!isDIRecordingId(id)) throw new Error(`Unknown DI sample: ${id}`)
  const wav = await getCachedAsset(assetId(id))
  if (!wav) throw new Error('This DI recording is not on this device.')
  return wav.arrayBuffer()
}
