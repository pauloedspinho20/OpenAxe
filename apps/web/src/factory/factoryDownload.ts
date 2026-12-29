/**
 * Downloads the curated factory pack: for every model in FACTORY_PACK, fetch
 * the tone + its model files via the authenticated Tone3000 client, download
 * (or skip, if already cached) the chosen variant into the local library with
 * attribution, then build + place the pack's presets into the preset bank and
 * wire the pack's scenes. Runs strictly on a user-initiated "Download factory pack"
 * click in the first-run dialog - never silently.
 */
import { apiGetTone } from '../tone3000/client'
import { importToneModel, listToneModels, toneAssetId } from '../tone3000/importTone'
import { Tone3000Library } from '../tone3000/library'
import type { Tone, Tone3000Model } from '../tone3000/types'
import {
  FACTORY_PACK,
  type FactoryPack,
  type FactoryPackModel,
  type ResolvedPackModel,
} from './factoryPack'
import { buildRig, FACTORY_RIGS, placeRigs, type FactoryRig } from './factoryRigs'

export interface FactoryDownloadProgress {
  done: number
  total: number
  name: string
}

export interface FactoryDownloadSummary {
  downloaded: number
  skipped: number
  failed: { name: string; error: string }[]
  placedPresets: number
}

interface ResolvedModel extends ResolvedPackModel {
  ref: FactoryPackModel
  model: Tone3000Model
  tone: Tone
}

async function resolvePackModel(ref: FactoryPackModel): Promise<ResolvedModel> {
  const tone = await apiGetTone(ref.toneId)
  const models = await listToneModels(ref.toneId)
  const model = ref.modelId ? models.find((m) => m.id === ref.modelId) : models[0]
  if (!model) throw new Error(`No model file found for tone "${tone.title}" (id ${ref.toneId})`)
  return {
    ref,
    assetId: toneAssetId(ref.slot, model.id),
    name: model.name,
    model,
    tone,
  }
}

/**
 * Downloads the whole curated pack, then seeds presets. Never throws for individual model
 * failures. Aborting throws before the next file and places no presets; the files stay cached.
 */
export async function downloadFactoryPack(
  onProgress?: (progress: FactoryDownloadProgress) => void,
  pack: FactoryPack = FACTORY_PACK,
  rigs: readonly FactoryRig[] = FACTORY_RIGS,
  signal?: AbortSignal,
): Promise<FactoryDownloadSummary> {
  const summary: FactoryDownloadSummary = {
    downloaded: 0,
    skipped: 0,
    failed: [],
    placedPresets: 0,
  }
  const resolved = new Map<number, ResolvedPackModel>()
  const total = pack.models.length
  let done = 0

  for (let i = 0; i < pack.models.length; i++) {
    signal?.throwIfAborted()
    const ref = pack.models[i]!
    onProgress?.({ done, total, name: ref.name })
    try {
      const model = await resolvePackModel(ref)
      if (await Tone3000Library.has(model.assetId)) {
        summary.skipped += 1
      } else {
        await importToneModel(model.tone, model.model, ref.slot)
        summary.downloaded += 1
      }
      resolved.set(i, { assetId: model.assetId, name: model.name })
    } catch (err) {
      summary.failed.push({
        name: ref.name,
        error: err instanceof Error ? err.message : String(err),
      })
    }
    done += 1
    onProgress?.({ done, total, name: ref.name })
  }

  signal?.throwIfAborted()
  summary.placedPresets = await placeRigs(rigs.flatMap((rig) => buildRig(rig, resolved) ?? []))
  return summary
}
