/**
 * Starter presets for the eight-scene model (issue #713): each is one rig whose scenes
 * are different sounds. The effects-only ones work offline; the others use the captures
 * of FACTORY_PACK, which the user downloads (see factoryDownload.ts).
 *
 * Blocks run in one row, IN to OUT. The captures of one kind share a block, a channel
 * each, and a scene picks the channel (issue #732). A bypassed block passes its input
 * through, so what a scene does not use is simply off.
 */
import type { NamModelBlockKind } from '../engine/blocks/AmpBlock'
import type { EffectParams } from '../engine/blocks/Block'
import { IN_RAIL, OUT_RAIL } from '../engine/gridConfig'
import type { EffectKind } from '../effects/Effect'
import { CHANNEL_COUNT } from '../presets/channels'
import { createEmptyPresetBank, loadPresetBank, savePresetBank } from '../presets/presetBankStore'
import { getPreset, savePreset } from '../presets/presetStore'
import { createScenes, expandPreset, type SceneColor } from '../presets/scenes'
import type { Preset, PresetBlockChannel, PresetBlockData } from '../presets/types'
import type { ResolvedPackModel } from './factoryPack'

type RigPart =
  /** One for each channel, A first. */
  | { kind: NamModelBlockKind; modelRefs: readonly number[] }
  | { kind: 'cab'; irRefs: readonly number[] }
  | { kind: EffectKind; params: EffectParams }

interface RigScene {
  name: string
  color: SceneColor
  /** Linear; 1.4 is +3 dB. */
  level?: number
  /** The blocks that are on. */
  on: readonly string[]
  /** The channel of a block that is not on A. */
  channels?: Record<string, 'B' | 'C' | 'D'>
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
      boost: { kind: 'pedal', modelRefs: [3] },
      // Super, Deluxe, Marshall
      amp: { kind: 'amp-cab', modelRefs: [0, 1, 2] },
      delay: DELAY,
      reverb: REVERB,
    },
    scenes: [
      { name: 'Clean', color: 'blue', on: ['amp'] },
      { name: 'Deluxe Clean', color: 'teal', on: ['amp'], channels: { amp: 'B' } },
      { name: 'Crunch', color: 'orange', on: ['amp'], channels: { amp: 'C' } },
      { name: 'Crunch Boost', color: 'red', on: ['boost', 'amp'], channels: { amp: 'C' } },
      {
        name: 'Ambient',
        color: 'purple',
        on: ['amp', 'delay', 'reverb'],
        channels: { amp: 'B' },
      },
      {
        name: 'Solo',
        color: 'yellow',
        level: 1.4,
        on: ['boost', 'amp', 'delay', 'reverb'],
        channels: { amp: 'C' },
      },
    ],
  },
  {
    id: 'factory-rig-heavy',
    name: 'Heavy',
    blocks: {
      boost: { kind: 'pedal', modelRefs: [7] },
      // EVH, JCM
      amp: { kind: 'amp', modelRefs: [8, 4] },
      cab: { kind: 'cab', irRefs: [9, 5] },
      peavey: { kind: 'amp-cab', modelRefs: [6] },
      delay: DELAY,
      reverb: REVERB,
    },
    scenes: [
      { name: 'Rhythm', color: 'red', on: ['peavey'] },
      { name: 'Tight Rhythm', color: 'orange', on: ['boost', 'amp', 'cab'] },
      { name: 'Lead', color: 'yellow', on: ['amp', 'cab'], channels: { amp: 'B', cab: 'B' } },
      {
        name: 'Solo',
        color: 'pink',
        level: 1.4,
        on: ['boost', 'amp', 'cab', 'delay', 'reverb'],
        channels: { amp: 'B', cab: 'B' },
      },
    ],
  },
  {
    id: 'factory-rig-chime',
    name: 'Chime',
    blocks: {
      ac30: { kind: 'amp', modelRefs: [10] },
      cab: { kind: 'cab', irRefs: [5] },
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
export function starterRigContents(): string {
  const scenes = FACTORY_RIGS.reduce((sum, rig) => sum + rig.scenes.length, 0)
  return `${FACTORY_RIGS.length} presets with ${scenes} scenes`
}

const letterIndex = (scene: RigScene, block: string) =>
  'ABCD'.indexOf(scene.channels?.[block] ?? 'A')

/**
 * The rig as a preset. Channels whose model did not download are left out, as are blocks
 * with none and the scenes that need them; null when that leaves no scene.
 */
export function buildRig(
  rig: FactoryRig,
  resolved: ReadonlyMap<number, ResolvedPackModel> = new Map(),
): Preset | null {
  const blocks: PresetBlockData[] = []
  /** By block, the place of each of its channels in the preset; -1 for one left out. */
  const channelOf = new Map<string, number[]>()
  /** By block, the channel for the scenes that have it off. */
  const idleOf = new Map<string, number>()
  for (const [id, part] of Object.entries(rig.blocks)) {
    const place = { id, kind: part.kind, row: 0, col: blocks.length, bypass: false }
    if ('params' in part) {
      blocks.push({ ...place, params: part.params })
      continue
    }
    const channels: PresetBlockChannel[] = []
    const places = ('irRefs' in part ? part.irRefs : part.modelRefs).map((ref) => {
      const asset = resolved.get(ref)
      if (!asset) return -1
      const { assetId, name } = asset
      return (
        channels.push({
          params: {},
          ...('irRefs' in part
            ? { irId: assetId, irName: name }
            : { modelId: assetId, modelName: name }),
        }) - 1
      )
    })
    channelOf.set(id, places)
    if (channels.length === 0) continue
    // A bypassed block still applies its output level, and a cab's default is below
    // unity: give the scenes that leave it off a channel that changes nothing.
    if (part.kind === 'cab' && rig.scenes.some((s) => !s.on.includes(id))) {
      idleOf.set(id, channels.push({ ...channels[0]!, params: { output_level: 1 } }) - 1)
    }
    blocks.push({
      ...place,
      ...channels[0]!,
      channel: 0,
      channels: Array.from({ length: CHANNEL_COUNT }, (_, i) => channels[i] ?? null),
    })
  }
  const present = new Set(blocks.map((b) => b.id))
  const channelFor = (scene: RigScene, id: string) =>
    channelOf.get(id)?.[letterIndex(scene, id)] ?? 0
  const playable = rig.scenes.filter((s) =>
    s.on.every((id) => present.has(id) && channelFor(s, id) >= 0),
  )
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
          {
            params: scene.params?.[b.id] ?? b.params,
            bypass: !scene.on.includes(b.id),
            ...(b.channels && {
              channel: (!scene.on.includes(b.id) && idleOf.get(b.id)) || channelFor(scene, b.id),
            }),
          },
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
    hasChannels: true,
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
