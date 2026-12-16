/**
 * The curated factory pack: a metadata-only manifest of Tone3000 tones the
 * maintainer curates (amp / amp-cab / pedal / cab-IR captures) plus the
 * presets that reference them. No model files are ever bundled - each model
 * is downloaded through the user's own authenticated Tone3000 account only
 * after the user reviews the full list and clicks Download (see
 * factory/factoryDownload.ts), with creator/source/url attribution recorded.
 *
 * Curation: add tone ids + model references to `FACTORY_PACK.models`, define
 * presets that use them, and list which bank slots each scene references.
 */
import { IN_RAIL, OUT_RAIL } from '../engine/gridConfig'
import type { NamModelBlockKind } from '../engine/blocks/AmpBlock'
import type { Gear, Tone3000Slot } from '../tone3000/types'
import type { Preset, PresetBlockData, PresetEdgeData } from '../presets/types'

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

export interface FactoryPackBlock {
  /** Index into FACTORY_PACK.models. */
  modelRef: number
  /** NAM model kinds all load a .nam capture; pick the closest to the captured gear. */
  kind: NamModelBlockKind
}

export interface FactoryPackPreset {
  id: string
  name: string
  /** Preset-bank slot (0-511) to place this preset into. */
  bankSlot: number
  /** Amp/NAM blocks in signal order (e.g. a pedal first, then the amp), each referencing a pack model. */
  blocks: FactoryPackBlock[]
  /** Optional cab block - an index into FACTORY_PACK.models whose slot === 'ir'. */
  irRef?: number
}

export interface FactoryPackScene {
  name: string
  /** Preset-bank slots this scene's slots reference, in order (max SLOTS_PER_SCENE entries). */
  slots: number[]
}

export interface FactoryPack {
  models: FactoryPackModel[]
  presets: FactoryPackPreset[]
  /** Scenes 1..n of the scene bank, wired in order. */
  scenes: FactoryPackScene[]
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
  presets: [
    { id: 'factory-clean', name: 'Clean', bankSlot: 0, blocks: [{ modelRef: 0, kind: 'amp-cab' }] },
    {
      id: 'factory-deluxe-clean',
      name: 'Deluxe Clean',
      bankSlot: 1,
      blocks: [{ modelRef: 1, kind: 'amp-cab' }],
    },
    {
      id: 'factory-crunch',
      name: 'Crunch',
      bankSlot: 2,
      blocks: [{ modelRef: 2, kind: 'amp-cab' }],
    },
    {
      id: 'factory-crunch-boost',
      name: 'Crunch Boost',
      bankSlot: 3,
      blocks: [
        { modelRef: 3, kind: 'pedal' },
        { modelRef: 2, kind: 'amp-cab' },
      ],
    },
    {
      id: 'factory-lead',
      name: 'Lead',
      bankSlot: 4,
      blocks: [{ modelRef: 4, kind: 'amp' }],
      irRef: 5,
    },
    { id: 'factory-metal', name: 'Metal', bankSlot: 5, blocks: [{ modelRef: 6, kind: 'amp-cab' }] },
    {
      id: 'factory-metal-boost',
      name: 'Metal Boost',
      bankSlot: 6,
      blocks: [
        { modelRef: 7, kind: 'pedal' },
        { modelRef: 8, kind: 'amp' },
      ],
      irRef: 9,
    },
    {
      id: 'factory-chime',
      name: 'Chime',
      bankSlot: 7,
      blocks: [{ modelRef: 10, kind: 'amp' }],
      irRef: 5,
    },
  ],
  scenes: [
    { name: 'Clean & Crunch', slots: [0, 1, 2, 3] },
    { name: 'Heavy', slots: [4, 5, 6, 7] },
  ],
}

/** A pack model that resolved to a downloadable/cached library asset. */
export interface ResolvedPackModel {
  assetId: string
  name: string
}

/**
 * Builds a Preset from a pack definition, wiring IN -> amp (and optional cab)
 * -> OUT. Returns null if any referenced model failed to download - the
 * preset can't be "ready to use" without its asset, so it's skipped.
 */
export function buildPackPreset(
  def: FactoryPackPreset,
  resolved: ReadonlyMap<number, ResolvedPackModel>,
): Preset | null {
  const blocks: PresetBlockData[] = []
  const edges: PresetEdgeData[] = []
  let nextId = 0
  const genId = (prefix: string) => `${prefix}${++nextId}`

  let previousId: string = IN_RAIL
  let col = 0
  for (const block of def.blocks) {
    const model = resolved.get(block.modelRef)
    if (!model) return null
    const blockId = genId('b')
    blocks.push({
      id: blockId,
      kind: block.kind,
      row: 0,
      col,
      params: {},
      modelId: model.assetId,
      modelName: model.name,
    })
    edges.push({
      id: genId('e'),
      from: { blockId: previousId, port: 0 },
      to: { blockId, port: 0 },
    })
    previousId = blockId
    col += 1
  }

  if (def.irRef != null) {
    const ir = resolved.get(def.irRef)
    if (!ir) return null
    const cabId = genId('b')
    blocks.push({
      id: cabId,
      kind: 'cab',
      row: 0,
      col,
      params: {},
      irId: ir.assetId,
      irName: ir.name,
    })
    edges.push({
      id: genId('e'),
      from: { blockId: previousId, port: 0 },
      to: { blockId: cabId, port: 0 },
    })
    previousId = cabId
    col += 1
  }

  edges.push({
    id: genId('e'),
    from: { blockId: previousId, port: 0 },
    to: { blockId: OUT_RAIL, port: 0 },
  })

  return {
    id: def.id,
    name: def.name,
    tags: ['factory'],
    favorite: false,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    blocks,
    edges,
    masterLevel: 1,
    masterMuted: false,
  }
}
