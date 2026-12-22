/**
 * Starter presets for the eight-scene model (issue #713): each is one rig whose scenes
 * are different sounds. The effects-only ones work offline; the others use the captures
 * of FACTORY_PACK, which the user downloads (see factoryDownload.ts).
 *
 * Blocks run in one row, IN to OUT. A bypassed block passes its input through, so the
 * amps and cabs a scene does not use are simply off.
 */
import type { NamModelBlockKind } from '../engine/blocks/AmpBlock'
import type { EffectParams } from '../engine/blocks/Block'
import { IN_RAIL, OUT_RAIL } from '../engine/gridConfig'
import { presetScenesEnabled } from '../config/presetScenes'
import type { EffectKind } from '../effects/Effect'
import { createEmptyPresetBank, loadPresetBank, savePresetBank } from '../presets/presetBankStore'
import { getPreset, savePreset } from '../presets/presetStore'
import { createScenes, expandPreset, type SceneColor } from '../presets/scenes'
import type { Preset, PresetBlockData } from '../presets/types'
import { FACTORY_PACK, type FactoryPack, type ResolvedPackModel } from './factoryPack'

type RigPart =
  | { kind: NamModelBlockKind; modelRef: number }
  | { kind: 'cab'; irRef: number }
  | { kind: EffectKind; params: EffectParams }

interface RigScene {
  name: string
  color: SceneColor
  /** Linear; 1.4 is +3 dB. */
  level?: number
  /** The blocks that are on. */
  on: readonly string[]
  /** Settings this scene has different. */
  params?: Record<string, EffectParams>
}

export interface FactoryRig {
  id: string
  name: string
  /** In signal order; the key is the block's id. Model and IR numbers index FACTORY_PACK.models. */
  blocks: Record<string, RigPart>
  /** Up to eight. The rest repeat the first. */
  scenes: readonly RigScene[]
}

const COMP: RigPart = {
  kind: 'compressor',
  params: { threshold: -18, ratio: 4, attack: 5, release: 100 },
}
const CHORUS: RigPart = { kind: 'chorus', params: { rate: 1.2, depth: 4, feedback: 0.15 } }
const DELAY: RigPart = {
  kind: 'delay',
  params: { model: 'tape', time: 350, feedback: 0.35, tone: 3500, mix: 0.25 },
}
const REVERB: RigPart = {
  kind: 'reverb',
  params: { reverbAlgorithm: 'hall', roomSize: 0.6, damping: 0.5, wetLevel: 40 },
}
const SLAPBACK: EffectParams = { model: 'tape', time: 110, feedback: 0.1, tone: 4500, mix: 0.3 }
const LONG_HALL: EffectParams = {
  reverbAlgorithm: 'hall',
  roomSize: 0.9,
  damping: 0.4,
  wetLevel: 80,
}

export const STARTER_RIGS: readonly FactoryRig[] = [
  {
    id: 'starter-effects-rig',
    name: 'Effects Rig',
    blocks: {
      comp: COMP,
      eq: { kind: 'eq', params: { bandCount: 4, band2_gain: 2, band3_gain: 1 } },
      chorus: CHORUS,
      delay: DELAY,
      reverb: REVERB,
    },
    scenes: [
      { name: 'Clean', color: 'blue', on: ['comp', 'eq'] },
      { name: 'Chorus', color: 'teal', on: ['comp', 'chorus'] },
      { name: 'Slapback', color: 'yellow', on: ['comp', 'delay'], params: { delay: SLAPBACK } },
      { name: 'Hall', color: 'purple', on: ['reverb'], params: { reverb: LONG_HALL } },
      { name: 'Ambient', color: 'pink', on: ['chorus', 'delay', 'reverb'] },
      { name: 'Lead', color: 'red', level: 1.4, on: ['comp', 'eq', 'delay', 'reverb'] },
      { name: 'Dry', color: 'green', on: [] },
    ],
  },
  {
    id: 'starter-tone-shaper',
    name: 'Tone Shaper',
    blocks: { comp: COMP, eq: { kind: 'eq', params: { bandCount: 4 } } },
    scenes: [
      { name: 'Flat', color: 'green', on: ['comp'] },
      {
        name: 'Bright',
        color: 'yellow',
        on: ['comp', 'eq'],
        params: { eq: { bandCount: 4, band3_gain: 5 } },
      },
      {
        name: 'Warm',
        color: 'orange',
        on: ['comp', 'eq'],
        params: { eq: { bandCount: 4, band0_gain: 3, band3_gain: -4 } },
      },
      {
        name: 'Mid Boost',
        color: 'red',
        level: 1.4,
        on: ['comp', 'eq'],
        params: { eq: { bandCount: 4, band1_frequency: 800, band1_gain: 5 } },
      },
    ],
  },
]

/** Numbers are places in FACTORY_PACK.models. */
export const FACTORY_RIGS: readonly FactoryRig[] = [
  {
    id: 'factory-rig-clean-crunch',
    name: 'Clean & Crunch',
    blocks: {
      boost: { kind: 'pedal', modelRef: 3 },
      super: { kind: 'amp-cab', modelRef: 0 },
      deluxe: { kind: 'amp-cab', modelRef: 1 },
      marshall: { kind: 'amp-cab', modelRef: 2 },
      delay: DELAY,
      reverb: REVERB,
    },
    scenes: [
      { name: 'Clean', color: 'blue', on: ['super'] },
      { name: 'Deluxe Clean', color: 'teal', on: ['deluxe'] },
      { name: 'Crunch', color: 'orange', on: ['marshall'] },
      { name: 'Crunch Boost', color: 'red', on: ['boost', 'marshall'] },
      { name: 'Ambient', color: 'purple', on: ['deluxe', 'delay', 'reverb'] },
      { name: 'Solo', color: 'yellow', level: 1.4, on: ['boost', 'marshall', 'delay', 'reverb'] },
    ],
  },
  {
    id: 'factory-rig-heavy',
    name: 'Heavy',
    blocks: {
      boost: { kind: 'pedal', modelRef: 7 },
      jcm: { kind: 'amp', modelRef: 4 },
      evh: { kind: 'amp', modelRef: 8 },
      cab: { kind: 'cab', irRef: 5 },
      mesa: { kind: 'cab', irRef: 9 },
      peavey: { kind: 'amp-cab', modelRef: 6 },
      delay: DELAY,
      reverb: REVERB,
    },
    scenes: [
      { name: 'Rhythm', color: 'red', on: ['peavey'] },
      { name: 'Tight Rhythm', color: 'orange', on: ['boost', 'evh', 'mesa'] },
      { name: 'Lead', color: 'yellow', on: ['jcm', 'cab'] },
      { name: 'Solo', color: 'pink', level: 1.4, on: ['boost', 'jcm', 'cab', 'delay', 'reverb'] },
    ],
  },
  {
    id: 'factory-rig-chime',
    name: 'Chime',
    blocks: {
      ac30: { kind: 'amp', modelRef: 10 },
      cab: { kind: 'cab', irRef: 5 },
      chorus: CHORUS,
      delay: DELAY,
      reverb: REVERB,
    },
    scenes: [
      { name: 'Chime', color: 'yellow', on: ['ac30', 'cab'] },
      { name: 'Chorus', color: 'teal', on: ['ac30', 'cab', 'chorus'] },
      { name: 'Echo', color: 'orange', on: ['ac30', 'cab', 'delay'] },
      {
        name: 'Ambient',
        color: 'purple',
        on: ['ac30', 'cab', 'chorus', 'delay', 'reverb'],
        params: { reverb: LONG_HALL },
      },
    ],
  },
]

/** "3 presets with 14 scenes", for the text about the download. */
export function starterRigContents(pack: FactoryPack = FACTORY_PACK): string {
  if (!presetScenesEnabled()) {
    return `${pack.presets.length} presets in ${pack.scenes.length} scenes`
  }
  const scenes = FACTORY_RIGS.reduce((sum, rig) => sum + rig.scenes.length, 0)
  return `${FACTORY_RIGS.length} presets with ${scenes} scenes`
}

/**
 * The rig as a preset. Blocks whose model did not download are left out, and so are
 * the scenes that need them; null when that leaves no scene.
 */
export function buildRig(
  rig: FactoryRig,
  resolved: ReadonlyMap<number, ResolvedPackModel> = new Map(),
): Preset | null {
  const blocks: PresetBlockData[] = []
  for (const [id, part] of Object.entries(rig.blocks)) {
    const place = { id, kind: part.kind, row: 0, col: blocks.length, bypass: false }
    if ('params' in part) {
      blocks.push({ ...place, params: part.params })
    } else if ('irRef' in part) {
      const ir = resolved.get(part.irRef)
      if (ir) blocks.push({ ...place, params: {}, irId: ir.assetId, irName: ir.name })
    } else {
      const model = resolved.get(part.modelRef)
      if (model)
        blocks.push({ ...place, params: {}, modelId: model.assetId, modelName: model.name })
    }
  }
  const present = new Set(blocks.map((b) => b.id))
  const playable = rig.scenes.filter((s) => s.on.every((id) => present.has(id)))
  if (playable.length === 0) return null

  const scenes = createScenes(blocks).map((empty, i) => {
    const scene = playable[i] ?? playable[0]!
    return {
      ...empty,
      ...(i < playable.length && { name: scene.name, color: scene.color }),
      level: scene.level ?? 1,
      blocks: Object.fromEntries(
        blocks.map((b) => [
          b.id,
          { params: scene.params?.[b.id] ?? b.params, bypass: !scene.on.includes(b.id) },
        ]),
      ),
    }
  })
  const path = [IN_RAIL, ...blocks.map((b) => b.id), OUT_RAIL]
  const now = Date.now()
  return expandPreset({
    id: rig.id,
    name: rig.name,
    tags: ['factory'],
    favorite: false,
    createdAt: now,
    updatedAt: now,
    blocks,
    edges: path.slice(1).map((to, i) => ({
      id: `e${i + 1}`,
      from: { blockId: path[i]!, port: 0 },
      to: { blockId: to, port: 0 },
    })),
    masterLevel: 1,
    masterMuted: false,
    scenes,
    activeScene: 0,
  })
}

/**
 * Save presets and put them in the first empty places of the list. One the user
 * has edited is left as it is. Returns how many are in the list.
 */
export async function placeRigs(presets: readonly Preset[]): Promise<number> {
  if (presets.length === 0) return 0
  const bank = (await loadPresetBank()) ?? createEmptyPresetBank()
  let placed = 0
  for (const preset of presets) {
    const existing = await getPreset(preset.id)
    // Never edited: replace it, as a repeated download may add models that failed before.
    if (!existing || existing.updatedAt === existing.createdAt) await savePreset(preset)
    const at = bank.slots.includes(preset.id) ? -1 : bank.slots.indexOf(null)
    if (at >= 0) bank.slots[at] = preset.id
    if (bank.slots.includes(preset.id)) placed++
  }
  await savePresetBank(bank)
  return placed
}
