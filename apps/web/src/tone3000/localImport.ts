/**
 * Persists a model/IR the user loaded from a local file, so a preset or scene
 * that references it can restore it later. The bytes go into the same
 * assetCache blob store the Tone3000 imports use, with a library entry so it
 * is listed (and deletable) alongside them. Without this, a locally loaded
 * file only lived in the live block and every preset switch dropped it.
 */
import { putCachedAsset } from '../engine/assetCache'
import { STORE_LIBRARY } from '../storage/db'
import { kvPut } from '../storage/kv'
import { Tone3000Library, type Tone3000LibraryEntry } from './library'
import type { Tone3000Slot } from './types'

/** A fresh id per upload, so two different files with the same name never overwrite each other. */
export function newLocalAssetId(kind: Tone3000Slot): string {
  return `local-${kind}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

export async function saveLocalAsset(params: {
  id: string
  kind: Tone3000Slot
  name: string
  blob: Blob
}): Promise<Tone3000LibraryEntry> {
  const { id, kind, name, blob } = params
  await putCachedAsset(id, blob)
  const entry: Tone3000LibraryEntry = {
    id,
    kind,
    name,
    creator: 'Local file',
    sourceUrl: '',
    toneTitle: null,
    imageUrl: null,
    importedAt: Date.now(),
    tone: null,
    model: null,
  }
  await kvPut(STORE_LIBRARY, entry)
  await Tone3000Library.refresh()
  return entry
}
