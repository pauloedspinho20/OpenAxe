/**
 * The curated factory pack: a metadata-only manifest of Tone3000 tones the
 * maintainer curates (amp / amp-cab / pedal / cab-IR captures) plus the
 * presets that reference them. No model files are ever bundled - each model
 * is downloaded through the user's own authenticated Tone3000 account only
 * after the user reviews the full list and clicks Download (see
 * factory/factoryDownload.ts), with creator/source/url attribution recorded.
 *
 * Curation: add tone ids + model references to `FACTORY_PACK.models`. The presets
 * that use them are in factoryRigs.ts.
 */
import type { Gear, Tone3000Slot } from '../tone3000/types'

function m(
  toneId: number,
  slot: Tone3000Slot,
  name: string,
  creator: string,
  gear: Gear,
  license = 't3k',
): FactoryPackModel {
  return { toneId, slot, name, creator, gear, license }
}

export interface FactoryPackModel {
  /** Curated Tone3000 tone id. */
  toneId: number
  /** Which rack slot the model loads into. */
  slot: Tone3000Slot
  /** Optional: pin a specific model variant id from the tone; defaults to the first model returned. */
  modelId?: number
  /** Curated display name (usually the tone title). Shown in the pre-download disclosure. */
  name: string
  /** Catalog `user.username` of the capture's creator - always shown next to the name. */
  creator: string
  /** Tone3000 gear type, for the disclosure list. */
  gear: Gear
  /** Creator-chosen license id (`t3k`, `cc-by`, ...), preserved and shown. */
  license: string
}

export interface FactoryPack {
  models: FactoryPackModel[]
}

/**
 * The starter rig (issue #536). Only IDs plus the small metadata needed to
 * disclose what will be downloaded (name, creator, gear, license) live here -
 * never images, counts or model files. Picks come from the #535 curation
 * (popularity-based, all licensed `t3k`).
 */
export const FACTORY_PACK: FactoryPack = {
  models: [
    /* 0 */ m(
      88775,
      'model',
      'Fender Super Reverb 1965 - Edge of Breakup - A2',
      'amalgamaudio',
      'amp-cab',
    ),
    /* 1 */ m(51649, 'model', "Deluxe Reverb '65 Reissue Clean", 'gindabestari', 'amp-cab'),
    /* 2 */ m(87735, 'model', 'Marshall Jcm800 + V30 1960', 'flaviospanker', 'amp-cab'),
    /* 3 */ m(86314, 'model', 'Ibanez TS9 Tube Screamer', 'madhatteramplab', 'pedal'),
    /* 4 */ m(1071, 'model', 'Marshall JCM 800 2203', 'arthm', 'amp'),
    /* 5 */ m(2129, 'ir', 'Marshall 4x12 V30 IR', 'magister', 'cab'),
    /* 6 */ m(32868, 'model', 'Full Rig Peavey 5150 + Mesa 4x12', 'jpisoutoftune', 'amp-cab'),
    /* 7 */ m(87914, 'model', 'Boss SD-1 Super Overdrive', 'ampspedalspickups', 'pedal'),
    /* 8 */ m(88689, 'model', 'EVH 5150iii Ivory FULL Pack', 'ampspedalspickups', 'amp'),
    /* 9 */ m(84863, 'ir', 'Mesa Oversized 4x12 V30', 'jpisoutoftune', 'cab'),
    /* 10 */ m(31267, 'model', 'VOX AC30 CH [Hyper Accuracy+]', 'slamminmofo', 'amp'),
  ],
}

/** A pack model that resolved to a downloadable/cached library asset. */
export interface ResolvedPackModel {
  assetId: string
  name: string
}
