import { ensureMigrated } from './migration'

/**
 * Single shared IndexedDB database for everything the app persists locally
 * (asset blobs, presets). Centralized here so adding a store bumps one
 * version number in one place - two modules independently calling
 * `indexedDB.open` with different versions for the same database name is a
 * recipe for version-conflict errors.
 */

// Migrated in #311 / #326: `nam-web-studio` -> `openaxe` with a one-time
// copy-then-delete migration (see ./migration.ts). New installs use `openaxe`
// directly; existing users are migrated on first launch after the update.
/**
 * v4: the preset schema changed from a fixed dual-chain shape (chainA/
 * chainB) to a generic block/edge graph (see presets/types.ts) - old rows
 * would just fail the new validation, so the presets store is wiped on
 * upgrade rather than leaving unreadable rows sitting in it.
 * v5: adds the scenes and midi stores; presets are untouched.
 * v6: adds the presetBank store (a single 512-slot row); all existing stores
 *     are untouched.
 * v7: adds the media store (media-center library: backing tracks and scores,
 *     issue #205); all existing stores are untouched.
 * v8: adds the setlists store (ordered songs for a gig or routine, issue
 *     #459); all existing stores are untouched.
 * v9: adds the block-presets store (per-block presets shared across rigs and
 *     scenes, issue #596); all existing stores are untouched.
 * v10: adds the rigs, rig-list and rig-midi stores (presets with eight scenes,
 *     issue #713). The stores before them (LEGACY_STORES) are no longer read. An older
 *     desktop app or plugin on the same disk store keeps to those.
 * v11: adds the loops store (the Looper's library, issue #717).
 * v12: adds the di-recordings store (DI takes recorded in the Input dialog).
 */
const DB_VERSION = 12

/** Blob store: downloaded .nam/IR files, keyed by an explicit id (see assetCache.ts). */
export const STORE_ASSETS = 'assets'
/** Tone3000 library metadata (what's been imported, who made it) - see src/tone3000/library.ts. */
export const STORE_LIBRARY = 'library'
/**
 * Presets, their list, scenes and MIDI mappings from before 0.24. Nothing reads them;
 * they are named here so that deleting all data covers them.
 */
export const LEGACY_STORES = ['presets', 'presetBank', 'scenes', 'midi'] as const
/** Media-center library (backing tracks + scores): keyPath 'id'; file bytes live in assets as `media:<id>` (see media/mediaDb.ts). */
export const STORE_MEDIA = 'media'
/** Media-center set lists: keyPath 'id' (see media/setlists.ts). */
export const STORE_SETLISTS = 'setlists'
/** Per-block user presets: keyPath 'id' (see blockPresets/blockPresetStore.ts). Lowercase kebab-case so native app_storage accepts the store name directly. */
export const STORE_BLOCK_PRESETS = 'block-presets'
/** Presets with eight scenes (issue #713): keyPath 'id' (see presets/presetStore.ts). */
export const STORE_RIGS = 'rigs'
/** Their 512 places (see presets/presetBankStore.ts). */
export const STORE_RIG_LIST = 'rig-list'
/** MIDI mappings to those presets and scenes (see midi/midiConfigStore.ts). */
export const STORE_RIG_MIDI = 'rig-midi'
/** Saved loops: keyPath 'id'; their audio is in assets as `loop:<id>` (see looper/loopLibrary.ts). */
export const STORE_LOOPS = 'loops'
/** DI takes: keyPath 'id'; their audio is in assets as `di-recording:<id>` (see diRecordings.ts). */
export const STORE_DI_RECORDINGS = 'di-recordings'

/**
 * Which stores declare a keyPath, and what it is. `null` means an out-of-line
 * store whose key is passed separately (assets, keyed by asset id).
 *
 * storage/kv.ts needs this: the native backend has no notion of a keyPath, so
 * it must be told the key for every record, and IndexedDB throws if a key is
 * passed for a store that has one.
 */
export const STORE_KEY_PATHS: Record<string, string | null> = {
  [STORE_ASSETS]: null,
  [STORE_LIBRARY]: 'id',
  ...Object.fromEntries(LEGACY_STORES.map((name) => [name, 'id'])),
  [STORE_MEDIA]: 'id',
  [STORE_SETLISTS]: 'id',
  [STORE_BLOCK_PRESETS]: 'id',
  [STORE_RIGS]: 'id',
  [STORE_RIG_LIST]: 'id',
  [STORE_RIG_MIDI]: 'id',
  [STORE_LOOPS]: 'id',
  [STORE_DI_RECORDINGS]: 'id',
}

async function openDb(): Promise<IDBDatabase> {
  const effectiveName = await ensureMigrated()
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(effectiveName, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      for (const [name, keyPath] of Object.entries(STORE_KEY_PATHS)) {
        if (db.objectStoreNames.contains(name)) continue
        db.createObjectStore(name, keyPath ? { keyPath } : undefined)
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

/** Remove all entries from an object store. */
export async function clearStore(storeName: string): Promise<void> {
  await withStore<undefined>(
    storeName,
    'readwrite',
    (store) => store.clear() as IDBRequest<undefined>,
  )
}

/**
 * Run one request against a store inside its own transaction, opening/closing the db each time.
 * A write counts once its transaction is complete: a full disk can show only then.
 */
export async function withStore<T>(
  storeName: string,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(storeName, mode)
      const request = run(tx.objectStore(storeName))
      if (mode === 'readonly') request.onsuccess = () => resolve(request.result)
      else tx.oncomplete = () => resolve(request.result)
      request.onerror = () => reject(request.error)
      tx.onabort = () => reject(tx.error ?? new Error('the write was given up'))
    })
  } finally {
    db.close()
  }
}
