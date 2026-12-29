/** The one way a TONE3000 tone becomes a library entry, for everything that downloads one. */
import { apiListModels } from './client'
import {
  Tone3000Library,
  type Tone3000LibraryEntry,
  type Tone3000ModelSnapshot,
  type Tone3000ToneSnapshot,
} from './library'
import type { Tone, Tone3000Model, Tone3000Slot } from './types'

/** The id a file has in the library, in the asset cache and in presets. */
export const toneAssetId = (slot: Tone3000Slot, modelId: number): string =>
  `tone3000:${slot}:${modelId}`

const nameOf = (item: string | { name: string }): string =>
  typeof item === 'string' ? item : item.name

/** What the library keeps of a tone. Takes a snapshot too, and returns it unchanged. */
export function toneSnapshot(tone: Tone | Tone3000ToneSnapshot): Tone3000ToneSnapshot {
  return {
    id: tone.id,
    title: tone.title,
    description: tone.description,
    gear: tone.gear,
    format: tone.format,
    license: tone.license,
    images: tone.images ?? null,
    sizes: tone.sizes ?? [],
    makes: (tone.makes ?? []).map(nameOf),
    tags: (tone.tags ?? []).map(nameOf),
    downloads_count: tone.downloads_count,
    favorites_count: tone.favorites_count,
    models_count: tone.models_count,
    user: tone.user,
    created_at: tone.created_at ?? null,
    url: tone.url,
  }
}

const modelSnapshot = (model: Tone3000Model): Tone3000ModelSnapshot => ({
  id: model.id,
  name: model.name,
  size: model.size,
  architecture_version: model.architecture_version,
})

/**
 * The files of a tone: its Architecture 2 ones, or all of them if it has none. The API leaves
 * Architecture 2 out unless it is asked for.
 */
export async function listToneModels(toneId: number): Promise<Tone3000Model[]> {
  const a2 = await apiListModels(toneId, { pageSize: 50, architecture: 2 })
  if (a2.data.length > 0) return a2.data
  return (await apiListModels(toneId, { pageSize: 50 })).data
}

/** The file to use when nobody chose one: Architecture 2, then standard size, then the first. */
export function pickToneModel(models: readonly Tone3000Model[]): Tone3000Model | undefined {
  const rank = (m: Tone3000Model) =>
    (m.architecture_version === '2' ? 0 : 2) + (m.size?.toLowerCase() === 'standard' ? 0 : 1)
  return [...models].sort((a, b) => rank(a) - rank(b))[0]
}

/** Downloads one file of a tone into the library, with its attribution. */
export function importToneModel(
  tone: Tone | Tone3000ToneSnapshot,
  model: Tone3000Model,
  slot: Tone3000Slot,
): Promise<Tone3000LibraryEntry> {
  return Tone3000Library.importAsset({
    id: toneAssetId(slot, model.id),
    kind: slot,
    name: model.name || tone.title,
    creator: tone.user.username,
    sourceUrl: tone.url,
    toneTitle: tone.title,
    imageUrl: tone.images?.[0] ?? null,
    modelUrl: model.model_url,
    tone: toneSnapshot(tone),
    model: modelSnapshot(model),
  })
}

/** The library entry of a file, downloaded only if it isn't there yet. */
export async function ensureToneModel(
  tone: Tone | Tone3000ToneSnapshot,
  model: Tone3000Model,
  slot: Tone3000Slot,
): Promise<Tone3000LibraryEntry> {
  const id = toneAssetId(slot, model.id)
  if (await Tone3000Library.has(id)) {
    const entry = (await Tone3000Library.list()).find((e) => e.id === id)
    if (entry) return entry
  }
  return importToneModel(tone, model, slot)
}
