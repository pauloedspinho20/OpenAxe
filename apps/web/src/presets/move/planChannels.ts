/**
 * Giving presets that already hold eight scenes channels as well (issue #732), and
 * what goes with it: the preset list, MIDI mappings and song links. Pure, and the same
 * input always gives the same output, so an interrupted conversion can run again.
 */
import type { BlockKind } from '../../engine/blocks/Block'
import type { RigTone, SongTone } from '../../media/mediaDb'
import type { MidiMapping } from '../../midi/midiConfigStore'
import type { PresetBank } from '../presetBank'
import { createEmptyPresetBank } from '../presetBankStore'
import { toChannels, type Converted } from '../toChannels'
import type { Preset } from '../types'
import type { LostKnob } from './planMove'

/** A block that has a second copy next to it now. */
export interface AddedReport {
  presetName: string
  kind: BlockKind
  /** 0-7, the scenes that use the second one. */
  scenes: number[]
}

/** A preset that had no room for a second copy. Places are 0-511, or null outside the list. */
export interface SplitReport {
  presetName: string
  place: number | null
  secondName: string
  secondPlace: number | null
  /** 0-7, the scenes that are in the second preset now, with the same number. */
  scenes: number[]
}

export interface ChannelReport {
  /** How many presets were converted. */
  presets: number
  added: AddedReport[]
  split: SplitReport[]
  lostKnobs: LostKnob[]
  /** MIDI mappings that chose a preset whose place changed; null when it left the list. */
  presetMappings: { from: number; to: number | null }[]
  /** Songs whose links changed. */
  songs: string[]
  unreadable: string[]
}

export interface ChannelPlan {
  /** Only those that changed. */
  presets: Preset[]
  bank: PresetBank
  mappings: MidiMapping[]
  /** Where the scenes of a split preset are now, by its id. */
  links: ReadonlyMap<string, readonly RigTone[]>
  report: ChannelReport
}

export interface Knob {
  blockId: string
  knob: string
}

export function reportAdded({ presets, added }: Converted): AddedReport[] {
  return added.map((a) => ({
    presetName: presets[a.preset]!.name,
    kind: a.kind,
    scenes: a.scenes,
  }))
}

/** A mapping turns a knob of one block, so it misses the scenes that use the second copy. */
export function knobsOnOneBlock({ presets, added }: Converted, knobs: readonly Knob[]): LostKnob[] {
  return added.flatMap((a) =>
    knobs
      .filter((k) => k.blockId === a.of)
      .map(({ knob }) => ({ knob, presetName: presets[a.preset]!.name, scenes: a.scenes })),
  )
}

/** Null for a record too damaged to read. */
function converted(preset: Preset): Converted | null {
  try {
    return toChannels(preset)
  } catch {
    return null
  }
}

export function planChannels(old: {
  presets: readonly Preset[]
  bank: PresetBank | null
  mappings: readonly MidiMapping[]
  knobs: readonly Knob[]
}): ChannelPlan {
  const bank = old.bank ?? createEmptyPresetBank()
  const ids = new Set(old.presets.map((p) => p.id))
  const report: ChannelReport = {
    presets: 0,
    added: [],
    split: [],
    lostKnobs: [],
    presetMappings: [],
    songs: [],
    unreadable: [],
  }
  const presets: Preset[] = []
  const links = new Map<string, RigTone[]>()
  /** Places with the one each came from, or null for a new preset. */
  let places = bank.slots.map((id, from): { id: string | null; from: number | null } => ({
    id,
    from,
  }))
  let onSecond = false

  // In list order, so that a full list pushes out the last presets.
  const byId = new Map(old.presets.map((p) => [p.id, p]))
  const order = new Set([...bank.slots.filter((id) => id !== null), ...byId.keys()])
  for (const id of order) {
    const preset = byId.get(id)
    if (!preset || preset.hasChannels) continue
    const result = converted(preset)
    if (!result) {
      report.unreadable.push(typeof preset.name === 'string' ? preset.name : 'Unnamed')
      continue
    }
    const [first, made] = result.presets
    report.presets++
    presets.push(first!)
    report.added.push(...reportAdded(result))
    report.lostKnobs.push(...knobsOnOneBlock(result, old.knobs))
    if (!made) continue

    let secondId = made.id
    for (let n = 3; ids.has(secondId); n++) secondId = `${id}~${n}`
    ids.add(secondId)
    presets.push({ ...made, id: secondId })
    const both = [id, secondId]
    links.set(
      id,
      result.presetOf.map((p, scene) => ({ presetId: both[p]!, scene })),
    )
    report.split.push({
      presetName: preset.name,
      place: null,
      secondName: made.name,
      secondPlace: null,
      scenes: result.presetOf.flatMap((p, scene) => (p === 1 ? [scene] : [])),
    })
    const at = places.findIndex((p) => p.id === id)
    if (at < 0) continue
    // Into the next place. The presets up to the first empty place move by one.
    const empty = places.findIndex((p, i) => i > at && p.id === null)
    const length = places.length
    if (empty >= 0) places.splice(empty, 1)
    places.splice(at + 1, 0, { id: secondId, from: null })
    places = places.slice(0, length)
    if (bank.active !== undefined && bank.slots[bank.active] === id) {
      onSecond = result.presetOf[preset.activeScene ?? 0] === 1
    }
  }

  const now = (from: number): number | null => {
    const to = places.findIndex((p) => p.from === from)
    // An empty place that was used up: there was nothing to choose there.
    return to >= 0 ? to : bank.slots[from] ? null : from
  }
  for (const s of report.split) {
    const id = [...links.keys()][report.split.indexOf(s)]!
    const place = (wanted: string) => {
      const at = places.findIndex((p) => p.id === wanted)
      return at < 0 ? null : at
    }
    s.place = place(id)
    s.secondPlace = place(links.get(id)!.find((l) => l.presetId !== id)!.presetId)
  }
  const { active: wasActive, ...rest } = bank
  const first = wasActive === undefined ? null : now(wasActive)
  const active = first !== null && onSecond ? first + 1 : first
  return {
    presets,
    bank: {
      ...rest,
      slots: places.map((p) => p.id),
      ...(active !== null && active < places.length && { active }),
    },
    mappings: old.mappings.flatMap((m): MidiMapping[] => {
      if (m.action.kind !== 'scene') return [m]
      const from = m.action.scene
      const to = now(from)
      if (to === from) return [m]
      report.presetMappings.push({ from, to })
      return to === null ? [] : [{ ...m, action: { kind: 'scene', scene: to } }]
    }),
    links,
    report,
  }
}

/**
 * A song's links with those to a split preset on the right one, or null when it has none
 * to the second half. Links that a run before this one has changed count too.
 */
export function relinkTone(tone: SongTone, links: ChannelPlan['links']): SongTone | null {
  const seconds = new Set(
    [...links].flatMap(([id, to]) => to.map((l) => l.presetId).filter((p) => p !== id)),
  )
  let changed = false
  const rig = Object.fromEntries(
    Object.entries(tone.rig ?? {}).map(([key, link]) => {
      const to = links.get(link.presetId)?.[link.scene] ?? link
      if (seconds.has(to.presetId)) changed = true
      return [key, to]
    }),
  )
  return changed ? { ...tone, rig } : null
}
