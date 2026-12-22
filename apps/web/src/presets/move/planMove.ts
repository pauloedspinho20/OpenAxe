/**
 * The move from 64 scenes of eight presets to presets that hold eight scenes (issue
 * #713). Pure: old data in, new data and a report out. The same input always gives
 * the same output, ids included, so an interrupted move can simply run again.
 *
 * Presets that differ only in model, IR or knobs become scenes on the channels of one
 * preset (issue #732).
 */
import {
  normalizeRelays,
  RELAY_COMPENSATION_KEY,
  relayHardwareOf,
  relayLinkOf,
} from '../../engine/blocks/relays'
import type { RigTone, SongTone } from '../../media/mediaDb'
import { START_KEY } from '../../media/tone'
import type { MidiMapping } from '../../midi/midiConfigStore'
import type { SceneBank } from '../../scenes/types'
import { CHANNEL_COUNT, hasChannelsKind } from '../channels'
import { PRESET_SLOT_COUNT, type PresetBank } from '../presetBank'
import { createScenes, expandPreset, settingsOf } from '../scenes'
import { settingsFor, toChannels, type Converted } from '../toChannels'
import type { Preset, PresetBlockData } from '../types'
import { knobsOnOneBlock, reportAdded, type AddedReport, type SplitReport } from './planChannels'

export interface OldRigData {
  presets: readonly Preset[]
  bank: PresetBank | null
  scenes: SceneBank | null
  mappings: readonly MidiMapping[]
  /** Knobs the camera moves; those mappings are kept elsewhere and stay as they are. */
  cameraTargets?: readonly { blockId: string; paramLabel: string }[]
}

/** What one old scene slot became. */
export interface MovedSlot {
  /** 0-7 */
  slot: number
  /** The old preset's name. */
  name: string
  presetId: string
  presetName: string
  /** Its place in the new list, 0-511. */
  place: number
  /** 0-7 */
  scene: number
}

export interface MovedScene {
  /** 0-63 */
  index: number
  name: string
  slots: MovedSlot[]
}

export interface LostKnob {
  knob: string
  presetName: string
  /** 0-7, the only scenes it is lost in. Absent when it is lost in all. */
  scenes?: number[]
}

export interface MoveReport {
  presetsBefore: number
  presetsAfter: number
  /** Saved, but past the 512 places of the list. */
  unplaced: number
  /** Old scenes that had presets in them. */
  scenes: MovedScene[]
  /** MIDI mappings that chose an old scene, and the place they choose now; null when removed. */
  sceneMappings: { from: number; to: number | null }[]
  /** Knobs a mapping no longer reaches in one of the new presets. */
  lostKnobs: LostKnob[]
  /** Blocks that needed a second copy, for more than 4 settings. */
  added: AddedReport[]
  /** Presets that had no room for one. */
  split: SplitReport[]
  /** Names of the songs whose links changed. */
  songs: string[]
  /** Songs with a section on an empty slot, which has nothing to link to. */
  songsWithGaps: string[]
  /** Records too damaged to read. They stay in the old copy. */
  unreadable: string[]
}

export type SlotMap = readonly (readonly (RigTone | null)[])[]

export interface MovePlan {
  presets: Preset[]
  slots: (string | null)[]
  active: number | null
  mappings: MidiMapping[]
  /** By old scene and slot. */
  slotMap: SlotMap
  report: MoveReport
}

interface Alias {
  from: string
  to: string
  preset: Preset
}

const cell = (b: PresetBlockData) => `${b.row}:${b.col}`

function readable(preset: Preset): boolean {
  return (
    typeof preset?.id === 'string' &&
    Array.isArray(preset.blocks) &&
    Array.isArray(preset.edges) &&
    preset.blocks.every((b) => b && typeof b.params === 'object' && b.params !== null) &&
    preset.edges.every((e) => e?.from && e.to)
  )
}

/** Equal for presets that differ only in what a scene or a channel can hold. Block ids do not count. */
export function rigKey(preset: Preset): string {
  // Already has its own scenes, so it cannot become one.
  if (preset.scenes) return `own:${preset.id}`
  const cells = new Map(preset.blocks.map((b) => [b.id, cell(b)]))
  const at = (id: string) => cells.get(id) ?? id
  const blocks = preset.blocks.map((b) =>
    JSON.stringify([
      cell(b),
      b.kind,
      relayLinkOf(b),
      relayHardwareOf(b),
      b.params[RELAY_COMPENSATION_KEY] ?? 0,
    ]),
  )
  const edges = preset.edges.map((e) =>
    JSON.stringify([at(e.from.blockId), e.from.port, at(e.to.blockId), e.to.port]),
  )
  // A mute of the whole rig is not something a scene has.
  return JSON.stringify([blocks.sort(), edges.sort(), preset.masterMuted ?? false])
}

interface Sound {
  slot: number
  preset: Preset
}

const assetsOf = (p: Preset) =>
  JSON.stringify(p.blocks.map((b) => [cell(b), b.modelId ?? null, b.irId ?? null]).sort())

/**
 * Whether presets on the same blocks can be scenes of one: with the same models always,
 * and else when no block needs more settings than it has channels.
 */
function fitTogether(presets: readonly Preset[]): boolean {
  if (new Set(presets.map(assetsOf)).size === 1) return true
  return presets[0]!.blocks.every((block) => {
    if (!hasChannelsKind(block.kind)) return true
    const scenes = presets.map((p) => {
      const content = p.blocks.find((b) => cell(b) === cell(block))!
      return { content, bypassed: content.bypass ?? false }
    })
    return settingsFor(block.kind, scenes).settings.length <= CHANNEL_COUNT
  })
}

/** One preset whose scenes are all the same sound, the old one. */
function fromOne(preset: Preset, id: string): Preset {
  if (preset.scenes) return { ...preset, id }
  const scenes = createScenes(preset.blocks)
  scenes[0]!.name = preset.name
  return { ...preset, id, scenes, activeScene: 0 }
}

/**
 * Several presets on the same blocks as scenes of one. A sound keeps its old slot
 * number, so a footswitch still finds it, and unused numbers repeat the first sound.
 */
function fromMany(
  sounds: Sound[],
  id: string,
  name: string,
  mapped: ReadonlySet<string>,
  aliases: Alias[],
): Converted {
  const base = sounds[0]!.preset
  const byCell = sounds.map(({ preset }) => new Map(preset.blocks.map((b) => [cell(b), b])))
  const baseIds = new Set(base.blocks.map((b) => b.id))

  // A knob mapping names a block by id, so prefer an id that has one.
  const ids = new Map<string, string>()
  for (const b of base.blocks) {
    const same = byCell.map((blocks) => blocks.get(cell(b))!.id)
    const wanted = same.find((s) => mapped.has(s) && (s === b.id || !baseIds.has(s)))
    const taken = wanted !== undefined && [...ids.values()].includes(wanted)
    ids.set(b.id, wanted !== undefined && !taken ? wanted : b.id)
  }
  const blocks = base.blocks.map((b) => ({ ...b, id: ids.get(b.id)! }))
  const rename = (blockId: string) => ids.get(blockId) ?? blockId

  const loudest = Math.max(...sounds.map(({ preset }) => preset.masterLevel))
  const scenes = createScenes(blocks)
  sounds.forEach(({ slot, preset }, i) => {
    scenes[slot] = {
      name: preset.name,
      color: null,
      level: loudest > 0 ? preset.masterLevel / loudest : 1,
      blocks: Object.fromEntries(blocks.map((b) => [b.id, settingsOf(byCell[i]!.get(cell(b))!)])),
    }
  })
  const first = scenes[sounds[0]!.slot]!
  const used = new Set(sounds.map((s) => s.slot))
  scenes.forEach((_, i) => {
    if (!used.has(i)) scenes[i] = { ...first, name: '' }
  })

  const presets = sounds.map((s) => s.preset)
  const merged: Preset = {
    ...base,
    id,
    name,
    tags: [...new Set(presets.flatMap((p) => p.tags ?? []))],
    favorite: presets.some((p) => p.favorite),
    createdAt: Math.min(...presets.map((p) => p.createdAt)),
    updatedAt: Math.max(...presets.map((p) => p.updatedAt)),
    blocks,
    edges: base.edges.map((e) => ({
      ...e,
      from: { ...e.from, blockId: rename(e.from.blockId) },
      to: { ...e.to, blockId: rename(e.to.blockId) },
    })),
    masterLevel: loudest,
    scenes,
    activeScene: sounds[0]!.slot,
  }
  for (const blocksAt of byCell) {
    for (const b of blocks) {
      const old = blocksAt.get(cell(b))!.id
      if (old !== b.id) aliases.push({ from: old, to: b.id, preset: merged })
    }
  }
  const soundIn = scenes.map((_, i) =>
    Math.max(
      0,
      sounds.findIndex((s) => s.slot === i),
    ),
  )
  return toChannels(merged, (scene, block) => byCell[soundIn[scene]!]!.get(cell(block))!)
}

export function planMove(old: OldRigData): MovePlan {
  const byId = new Map<string, Preset>()
  const unreadable: string[] = []
  for (const raw of old.presets) {
    if (!readable(raw)) {
      unreadable.push(typeof raw?.name === 'string' ? raw.name : 'Unnamed')
      continue
    }
    byId.set(raw.id, { ...raw, blocks: normalizeRelays(raw.blocks) })
  }
  const bank = old.bank?.slots ?? []

  const mapped = new Set<string>()
  for (const m of old.mappings) if (m.action.kind === 'param') mapped.add(m.action.blockId)
  for (const t of old.cameraTargets ?? []) mapped.add(t.blockId)

  const presets: Preset[] = []
  const ids = new Set<string>()
  const aliases: Alias[] = []
  const newId = (wanted: string): string => {
    let id = wanted
    for (let n = 2; ids.has(id) || (id !== wanted && byId.has(id)); n++) id = `${wanted}~${n}`
    ids.add(id)
    return id
  }
  const report: MoveReport = {
    presetsBefore: byId.size,
    presetsAfter: 0,
    unplaced: 0,
    scenes: [],
    sceneMappings: [],
    lostKnobs: [],
    added: [],
    split: [],
    songs: [],
    songsWithGaps: [],
    unreadable,
  }
  const knobs = [
    ...old.mappings.flatMap(({ action }) =>
      action.kind === 'param' ? [{ blockId: action.blockId, knob: action.paramKey }] : [],
    ),
    ...(old.cameraTargets ?? []).map((t) => ({ blockId: t.blockId, knob: t.paramLabel })),
  ]
  /** Add what an old preset or scene became, and give the place of its first preset. */
  const add = (result: Converted): number => {
    const place = presets.length
    const [first, second] = result.presets
    presets.push(first!)
    if (second) {
      presets.push({ ...second, id: newId(second.id) })
      report.split.push({
        presetName: first!.name,
        place,
        secondName: second.name,
        secondPlace: place + 1,
        scenes: result.presetOf.flatMap((p, i) => (p === 1 ? [i] : [])),
      })
    }
    report.added.push(...reportAdded(result))
    report.lostKnobs.push(...knobsOnOneBlock(result, knobs))
    return place
  }
  /** Place and conversion by old preset, for one that became a preset of its own. */
  const alone = new Map<string, { place: number; result: Converted }>()
  const addAlone = (preset: Preset) => {
    let own = alone.get(preset.id)
    if (!own) {
      const result = toChannels(fromOne(preset, newId(preset.id)))
      own = { place: add(result), result }
      alone.set(preset.id, own)
    }
    return own
  }

  const used = new Set<string>()
  const moved: MovedScene[] = []
  const slotMap = (old.scenes?.scenes ?? []).map((scene) => {
    const groups: { key: string; sounds: Sound[] }[] = []
    scene.slots.forEach((bankSlot, slot) => {
      const preset = bankSlot === null ? undefined : byId.get(bank[bankSlot] ?? '')
      if (!preset) return
      used.add(preset.id)
      const key = rigKey(preset)
      const group = groups.find(
        (g) => g.key === key && fitTogether([...g.sounds.map((s) => s.preset), preset]),
      )
      if (group) group.sounds.push({ slot, preset })
      else groups.push({ key, sounds: [{ slot, preset }] })
    })

    const sceneName = scene.name.trim() || `Scene ${scene.index + 1}`
    const slots: MovedSlot[] = []
    let merged = 0
    for (const { sounds } of groups) {
      const several = new Set(sounds.map((s) => s.preset.id)).size > 1
      let place: number
      let result: Converted
      if (several) {
        merged++
        const name = merged > 1 ? `${sceneName} ${merged}` : sceneName
        const id = newId(sounds[0]!.preset.id)
        result = fromMany(sounds, id, name, mapped, aliases)
        place = add(result)
      } else {
        ;({ place, result } = addAlone(sounds[0]!.preset))
      }
      for (const s of sounds) {
        const own = s.preset.activeScene ?? 0
        const at = several ? s.slot : s.preset.scenes?.[own] ? own : 0
        const part = result.presetOf[at]!
        const preset = presets[place + part]!
        slots.push({
          slot: s.slot,
          name: s.preset.name,
          presetId: preset.id,
          presetName: preset.name,
          place: place + part,
          scene: at,
        })
      }
    }
    slots.sort((a, b) => a.slot - b.slot)
    if (slots.length > 0) moved.push({ index: scene.index, name: scene.name, slots })
    return scene.slots.map((_, i): RigTone | null => {
      const at = slots.find((s) => s.slot === i)
      return at ? { presetId: at.presetId, scene: at.scene } : null
    })
  })

  // Then everything no scene used: in list order, and what had no place by age.
  for (const id of bank) {
    const preset = id === null ? undefined : byId.get(id)
    if (preset && !used.has(preset.id)) addAlone(preset)
  }
  const rest = [...byId.values()].filter((p) => !used.has(p.id) && !alone.has(p.id))
  rest.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0) || (a.id < b.id ? -1 : 1))
  for (const preset of rest) addAlone(preset)

  const { active, openOn } = activeAfter(old, slotMap, presets, alone)
  if (openOn !== null && active !== null) {
    presets[active] = expandPreset({ ...presets[active]!, activeScene: openOn })
  }

  report.presetsAfter = presets.length
  report.unplaced = Math.max(0, presets.length - PRESET_SLOT_COUNT)
  report.scenes = moved
  return {
    presets: presets.map((p) => expandPreset(p)),
    slots: Array.from({ length: PRESET_SLOT_COUNT }, (_, i) => presets[i]?.id ?? null),
    active: active !== null && active < PRESET_SLOT_COUNT ? active : null,
    mappings: moveMappings(old, moved, presets, aliases, report),
    slotMap,
    report,
  }
}

/** Where the player was: the place in the list, and the scene the preset should open on. */
function activeAfter(
  old: OldRigData,
  slotMap: SlotMap,
  presets: readonly Preset[],
  alone: ReadonlyMap<string, { place: number; result: Converted }>,
): { active: number | null; openOn: number | null } {
  const at = old.scenes && slotMap[old.scenes.activeScene]?.[old.scenes.activeSlot]
  if (at) return { active: presets.findIndex((p) => p.id === at.presetId), openOn: at.scene }
  const loaded = old.bank?.active === undefined ? null : old.bank.slots[old.bank.active]
  const own = loaded ? alone.get(loaded) : undefined
  // Split, it opens on the one that has the scene it was on.
  const wasOn = old.presets.find((p) => p.id === loaded)?.activeScene ?? 0
  const place = own && own.place + (own.result.presetOf[wasOn] ?? 0)
  return { active: place ?? (presets.length > 0 ? 0 : null), openOn: null }
}

function moveMappings(
  old: OldRigData,
  moved: readonly MovedScene[],
  presets: readonly Preset[],
  aliases: readonly Alias[],
  report: MoveReport,
): MidiMapping[] {
  const present = new Set(presets.flatMap((p) => p.blocks.map((b) => b.id)))
  const lose = (knob: string, blockId: string, reached?: string) => {
    for (const a of aliases) {
      if (a.from === blockId && a.to !== reached) {
        report.lostKnobs.push({ knob, presetName: a.preset.name })
      }
    }
  }
  for (const t of old.cameraTargets ?? []) lose(t.paramLabel, t.blockId)

  return old.mappings.flatMap((m): MidiMapping[] => {
    const { action } = m
    if (action.kind === 'scene') {
      const slots = moved.find((s) => s.index === action.scene)?.slots
      const to = slots ? Math.min(...slots.map((s) => s.place)) : null
      report.sceneMappings.push({ from: action.scene, to })
      return to === null ? [] : [{ ...m, action: { kind: 'scene', scene: to } }]
    }
    if (action.kind === 'param') {
      // The block took another one's id. Follow it there if its own id is gone.
      const alias = present.has(action.blockId)
        ? undefined
        : aliases.find((a) => a.from === action.blockId)
      lose(action.paramKey, action.blockId, alias?.to)
      return [alias ? { ...m, action: { ...action, blockId: alias.to } } : m]
    }
    return [m]
  })
}

/** A song's links to an old scene and its slots, as links to presets and scenes. */
export function moveTone(
  tone: SongTone,
  slotMap: SlotMap,
): { tone: SongTone; gaps: boolean } | null {
  const slots = tone.scene === null ? undefined : slotMap[tone.scene]
  if (!slots) return null
  const rig: Record<string, RigTone> = {}
  let gaps = false
  for (const [key, slot] of Object.entries(tone.sections)) {
    const at = slots[slot]
    if (at) rig[key] = at
    else gaps = true
  }
  if (Object.keys(tone.sections).length === 0) {
    // Only the scene was chosen, which opened on its first filled slot.
    const first = slots.find((s) => s !== null)
    if (first) rig[START_KEY] = first
    else gaps = true
  }
  return { tone: { ...tone, rig }, gaps }
}
