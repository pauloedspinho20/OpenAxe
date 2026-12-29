/**
 * Tone3000 library: metadata for models/IRs the user has imported into the
 * local preset library (the bytes live in the engine's assetCache IndexedDB
 * blob store, keyed by the same id). Tracks attribution (creator, Tone3000
 * source url) which the partner terms require when a tone is used.
 */
import { create } from 'zustand'
import {
  getCachedAsset,
  hasCachedAsset,
  listCachedAssetIds,
  putCachedAsset,
} from '../engine/assetCache'
import { STORE_LIBRARY } from '../storage/db'
import { kvDelete, kvGetAll, kvPut } from '../storage/kv'
import { apiDownloadModel } from './client'
import type { ArchitectureVersion, EmbeddedUser, Gear, ToneFormat, Tone3000Slot } from './types'

/**
 * A snapshot of the parent Tone's public fields at import time - the detail
 * page's data doesn't need a network round trip (and Tone3000 API calls need
 * auth) to redisplay later, and this stays correct even if the tone is later
 * edited or removed upstream. Absent on entries imported before this existed.
 */
export interface Tone3000ToneSnapshot {
  id: number
  title: string
  description: string | null
  gear: Gear
  format: ToneFormat
  license: string
  images: string[] | null
  sizes: string[]
  makes: string[]
  tags: string[]
  downloads_count: number
  favorites_count: number
  models_count: number
  user: EmbeddedUser
  created_at: string | null
  url: string
}

/** A snapshot of the specific Tone3000Model actually loaded into this block. */
export interface Tone3000ModelSnapshot {
  id: number
  name: string
  size: string
  architecture_version: ArchitectureVersion
}

/** What the app knows about one imported Tone3000 asset (the bytes are in assetCache). */
export interface Tone3000LibraryEntry {
  /** Id shared with the assetCache blob (and with presets' modelId/irId). */
  id: string
  kind: Tone3000Slot
  name: string
  creator: string
  /** Where the model/IR came from on Tone3000 (attribution). */
  sourceUrl: string
  /** Tone's own title, when we have it. */
  toneTitle: string | null
  /** Thumbnail image URL from the tone page (tone.images?.[0]). */
  imageUrl: string | null
  importedAt: number
  /** Full parent-tone snapshot, for the model details dialog. Null on pre-existing entries. */
  tone: Tone3000ToneSnapshot | null
  /** The specific model snapshot, for the model details dialog. Null on pre-existing entries. */
  model: Tone3000ModelSnapshot | null
}

interface LibraryQuery {
  /** Query the cached library list. */
  list(): Promise<Tone3000LibraryEntry[]>
  /** Those whose file is still here. Settings → Clear Cache deletes the files, not the list. */
  listCached(): Promise<Tone3000LibraryEntry[]>
  /** Whether an asset id is already cached locally (offline-usable). */
  has(id: string): Promise<boolean>
  /** The cached blob for an id, or null if not cached. */
  getBlob(id: string): Promise<Blob | null>
  /** Download + cache a Tone3000 model/IR blob under `id`, returning the cached entry. */
  importAsset(params: {
    id: string
    kind: Tone3000Slot
    name: string
    creator: string
    sourceUrl: string
    toneTitle?: string | null
    imageUrl?: string | null
    modelUrl: string
    tone?: Tone3000ToneSnapshot | null
    model?: Tone3000ModelSnapshot | null
  }): Promise<Tone3000LibraryEntry>
  remove: (id: string) => Promise<void>
  refresh: () => Promise<void>
  /**
   * Bump the version counter after a library→chain load so
   * ChannelStrip re-renders (it subscribes to `version`).
   */
  notifyLoaded: () => Promise<void>
}

export const useTone3000Library = create<{
  entries: Tone3000LibraryEntry[]
  /** Bumped on every import or library->chain load so ChannelStrip re-renders. */
  version: number
}>(() => ({
  entries: [],
  version: 0,
}))

async function getLibrary(): Promise<Tone3000LibraryEntry[]> {
  return kvGetAll<Tone3000LibraryEntry>(STORE_LIBRARY)
    .catch(() => [])
    .then((list) => list.sort((a, b) => b.importedAt - a.importedAt))
}

export const Tone3000Library: LibraryQuery = {
  async list() {
    return getLibrary()
  },

  async listCached() {
    const [entries, ids] = await Promise.all([getLibrary(), listCachedAssetIds().catch(() => null)])
    // Unknown is not missing: a capture that turns out to be gone is reported when it loads.
    if (!ids) return entries
    const cached = new Set(ids)
    return entries.filter((entry) => cached.has(entry.id))
  },

  async has(id) {
    // Existence only - this is asked once per library row, and in a native
    // shell reading the bytes back just to discard them would mean fetching
    // every cached capture on render.
    return hasCachedAsset(id)
  },

  async getBlob(id) {
    return getCachedAsset(id)
  },

  async importAsset({
    id,
    kind,
    name,
    creator,
    sourceUrl,
    toneTitle,
    imageUrl,
    modelUrl,
    tone,
    model,
  }) {
    const blob = await apiDownloadModel(modelUrl)
    await putCachedAsset(id, blob)
    const entry: Tone3000LibraryEntry = {
      id,
      kind,
      name,
      creator,
      sourceUrl,
      toneTitle: toneTitle ?? null,
      imageUrl: imageUrl ?? null,
      importedAt: Date.now(),
      tone: tone ?? null,
      model: model ?? null,
    }
    await kvPut(STORE_LIBRARY, entry)
    const entries = await getLibrary()
    useTone3000Library.setState((s) => ({ entries, version: s.version + 1 }))
    return entry
  },

  async remove(id) {
    await kvDelete(STORE_LIBRARY, id)
    const entries = await getLibrary()
    useTone3000Library.setState((s) => ({ entries, version: s.version + 1 }))
  },

  async refresh() {
    await useTone3000Library.setState({ entries: await getLibrary() })
  },

  async notifyLoaded() {
    useTone3000Library.setState((s) => ({ version: s.version + 1 }))
  },
}
