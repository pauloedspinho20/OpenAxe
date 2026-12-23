/**
 * A preset from before channels, as one with them (issue #732). The rig document has
 * the same rules in packages/core/src/serialization/channel_convert.cpp, and
 * packages/core/tests/data/channel_conversion.json tests both.
 *
 * The different settings a block has in its scenes become channels A to D, in scene
 * order. Settings 5 to 8 go into a second copy of the block in series with it, and a
 * scene switches on one of the two. Without room for that the preset splits in two.
 *
 * A bypassed block still applies its input and output levels. So a scene where it is
 * bypassed takes a channel with the same level, and the copy a scene does not use has to
 * be on one that leaves the level as it is. Making one of those can take a third copy.
 */
import { GRID_COLS, GRID_ROWS, IN_RAIL } from '../engine/gridConfig'
import type { BlockKind } from '../engine/blocks/Block'
import { CHANNEL_COUNT, hasChannelsKind } from './channels'
import {
  currentScenes,
  defaultParams,
  expandPreset,
  type PresetWithScenes,
  showScenes,
} from './scenes'
import type {
  Preset,
  PresetBlockChannel,
  PresetBlockData,
  PresetEdgeData,
  PresetScene,
} from './types'

export interface AddedBlock {
  /** The block it holds settings 5 to 8 of. */
  of: string
  id: string
  kind: BlockKind
  /** 0-7, the scenes that use it instead. */
  scenes: number[]
  /** Which of the presets it is in. */
  preset: number
}

export interface Converted {
  /** One, or two if it had to split. */
  presets: PresetWithScenes[]
  /** For each scene, which of them has it now. It keeps its number. */
  presetOf: number[]
  added: AddedBlock[]
}

/** What a block has in a scene; by default its params there and its own model or IR. */
type ContentOf = (scene: number, block: PresetBlockData) => PresetBlockChannel

interface Rig {
  blocks: PresetBlockData[]
  edges: PresetEdgeData[]
}

/** Equal for settings that sound the same. A missing param is at its default. */
export function settingKey(kind: BlockKind, { params, modelId, irId }: PresetBlockChannel): string {
  const all = Object.entries({ ...defaultParams(kind, params), ...params })
  return JSON.stringify([modelId ?? null, irId ?? null, all.sort(([a], [b]) => (a < b ? -1 : 1))])
}

/** What a bypassed block does to the level. */
const gainOf = (kind: BlockKind, { params }: PresetBlockChannel): number => {
  const all = { ...defaultParams(kind, params), ...params }
  return Number(all.input_level) * Number(all.output_level)
}

const sameGain = (a: number, b: number) => Math.abs(a - b) <= 1e-6

export interface SceneSetting {
  content: PresetBlockChannel
  bypassed: boolean
}

/** The different settings scenes need of a block, and the one that each scene uses. */
export function settingsFor(kind: BlockKind, scenes: readonly SceneSetting[]) {
  const settings: PresetBlockChannel[] = []
  const found: string[] = []
  const add = (content: PresetBlockChannel, key: string) => {
    found.push(key)
    return settings.push(content) - 1
  }
  const keys = scenes.map((s) => settingKey(kind, s.content))
  scenes.forEach((s, i) => {
    if (!s.bypassed && !found.includes(keys[i]!)) add(s.content, keys[i]!)
  })
  // Off in every scene: keep what it has.
  if (settings.length === 0) add(scenes[0]!.content, keys[0]!)
  const uses = scenes.map((s, i) => {
    const same = found.indexOf(keys[i]!)
    if (same >= 0) return same
    const level = settings.findIndex((c) => sameGain(gainOf(kind, c), gainOf(kind, s.content)))
    return level >= 0 ? level : add(s.content, keys[i]!)
  })
  return { settings, uses }
}

/** Channels for one of several copies, with the one it is on while another plays; null if they do not fit. */
function copyChannels(kind: BlockKind, settings: readonly PresetBlockChannel[]) {
  const channels = [...settings]
  let idle = channels.findIndex((c) => sameGain(gainOf(kind, c), 1))
  if (idle < 0) {
    const [first] = channels
    idle =
      channels.push({ ...first!, params: { ...first!.params, input_level: 1, output_level: 1 } }) -
      1
  }
  return channels.length <= CHANNEL_COUNT ? { channels, idle } : null
}

const four = (channels: readonly PresetBlockChannel[]) =>
  Array.from({ length: CHANNEL_COUNT }, (_, i) => channels[i] ?? null)

/** Room for a copy of a block after it, or before it, with any blocks moved for it. */
function makeRoom({ blocks, edges }: Rig, block: PresetBlockData) {
  const colOf = (id: string) =>
    id === IN_RAIL ? -1 : (blocks.find((b) => b.id === id)?.col ?? GRID_COLS)
  const free = (row: number, col: number) => !blocks.some((b) => b.row === row && b.col === col)
  const rows = Array.from({ length: GRID_ROWS }, (_, i) => i).sort(
    (a, b) => Math.abs(a - block.row) - Math.abs(b - block.row) || a - b,
  )
  const rowIn = (col: number) => rows.find((row) => free(row, col))
  const { row, col } = block

  const end = Math.min(
    GRID_COLS,
    ...edges.filter((e) => e.from.blockId === block.id).map((e) => colOf(e.to.blockId)),
  )
  for (let c = col + 1; c < end; c++) {
    const r = rowIn(c)
    if (r !== undefined) return { blocks, row: r, col: c, after: true }
  }
  const start = Math.max(
    -1,
    ...edges.filter((e) => e.to.blockId === block.id).map((e) => colOf(e.from.blockId)),
  )
  for (let c = col - 1; c > start; c--) {
    const r = rowIn(c)
    if (r !== undefined) return { blocks, row: r, col: c, after: false }
  }

  // Move the blocks between here and the nearest empty column by one.
  const empty = (c: number) => !blocks.some((b) => b.col === c)
  for (let c = col + 1; c < GRID_COLS; c++) {
    if (!empty(c)) continue
    const moved = blocks.map((b) => (b.col > col && b.col < c ? { ...b, col: b.col + 1 } : b))
    return { blocks: moved, row, col: col + 1, after: true }
  }
  for (let c = col - 1; c >= 0; c--) {
    if (!empty(c)) continue
    const moved = blocks.map((b) => (b.col > c && b.col <= col ? { ...b, col: b.col - 1 } : b))
    return { blocks: moved, row, col, after: true }
  }
  return null
}

/** Put a copy of a block in series with it; null when there is no room. */
function addCopy(rig: Rig, block: PresetBlockData, channels: PresetBlockData['channels']) {
  const room = makeRoom(rig, block)
  if (!room) return null
  let n = 2
  while (rig.blocks.some((b) => b.id === `${block.id}~${n}`)) n++
  const id = `${block.id}~${n}`
  const { row, col, after } = room
  const copy: PresetBlockData = { id, kind: block.kind, row, col, params: {}, channel: 0 }
  if (channels) copy.channels = channels
  const edges = rig.edges.map((e) => {
    if (after && e.from.blockId === block.id) return { ...e, from: { ...e.from, blockId: id } }
    if (!after && e.to.blockId === block.id) return { ...e, to: { ...e.to, blockId: id } }
    return e
  })
  const [first, second] = after ? [block.id, id] : [id, block.id]
  edges.push({
    id: `${id}-cable`,
    from: { blockId: first, port: 0 },
    to: { blockId: second, port: 0 },
  })
  return { id, rig: { blocks: [...room.blocks, copy], edges } }
}

/**
 * The preset with channels. `from` names the scene each of the eight is taken from.
 * Null when a second copy of a block does not fit.
 */
function convert(preset: PresetWithScenes, from: readonly number[], contentOf: ContentOf) {
  let rig: Rig = { blocks: preset.blocks, edges: preset.edges }
  const scenes: PresetScene[] = from.map((source, i) => ({
    ...preset.scenes[source]!,
    ...(source !== i && { name: '' }),
    blocks: { ...preset.scenes[source]!.blocks },
  }))
  const added: Omit<AddedBlock, 'preset'>[] = []

  for (const block of preset.blocks) {
    if (!hasChannelsKind(block.kind)) continue
    const { settings, uses } = settingsFor(
      block.kind,
      from.map((source, i) => ({
        content: contentOf(source, block),
        bypassed: scenes[i]!.blocks[block.id]?.bypass ?? false,
      })),
    )
    const put = (channels: readonly PresetBlockChannel[]) => {
      rig.blocks = rig.blocks.map((b) =>
        b.id === block.id ? { ...b, channel: 0, channels: four(channels) } : b,
      )
    }
    if (settings.length <= CHANNEL_COUNT) {
      put(settings)
      scenes.forEach((scene, i) => {
        scene.blocks[block.id] = { ...scene.blocks[block.id], params: {}, channel: uses[i]! }
      })
      continue
    }

    // Four each, or three and a channel to be on while another copy plays.
    const copies: { id: string; start: number; end: number; idle: number }[] = []
    for (let start = 0; start < settings.length; start = copies.at(-1)!.end) {
      const all = copyChannels(block.kind, settings.slice(start, start + CHANNEL_COUNT))
      const end = Math.min(settings.length, start + (all ? CHANNEL_COUNT : CHANNEL_COUNT - 1))
      const { channels, idle } = all ?? copyChannels(block.kind, settings.slice(start, end))!
      if (start === 0) {
        put(channels)
        copies.push({ id: block.id, start, end, idle })
        continue
      }
      const now = rig.blocks.find((b) => b.id === block.id)!
      const result = addCopy(rig, now, four(channels))
      if (!result) return null
      rig = result.rig
      copies.push({ id: result.id, start, end, idle })
    }
    const bypassed = scenes.map((s) => s.blocks[block.id]?.bypass ?? false)
    for (const { id, start, end, idle } of copies) {
      const own = uses.map((use) => use >= start && use < end)
      scenes.forEach((scene, i) => {
        scene.blocks[id] = {
          params: {},
          channel: own[i] ? uses[i]! - start : idle,
          bypass: bypassed[i]! || !own[i],
        }
      })
      if (id === block.id) continue
      const used = own.flatMap((o, i) => (o && !bypassed[i] ? [i] : []))
      added.push({ of: block.id, id, kind: block.kind, scenes: used })
    }
  }
  return { rig, scenes, added }
}

const ALL = [0, 1, 2, 3, 4, 5, 6, 7]

/** Give a preset channels; one that has them comes back as it is. */
export function toChannels(preset: Preset, contentOf?: ContentOf): Converted {
  const old = expandPreset(preset)
  if (preset.hasChannels) return { presets: [old], presetOf: ALL.map(() => 0), added: [] }
  const full = { ...old, scenes: currentScenes(old) }
  const content: ContentOf =
    contentOf ??
    ((scene, block) => {
      const { params, modelId, modelName, irId, irName } = block
      return {
        params: full.scenes[scene]!.blocks[block.id]?.params ?? params,
        ...(modelId !== undefined && { modelId }),
        ...(modelName !== undefined && { modelName }),
        ...(irId !== undefined && { irId }),
        ...(irName !== undefined && { irName }),
      }
    })

  // The first `size` scenes stay and the rest move to a second preset. Four always fit.
  for (let size = ALL.length; size > 0; size--) {
    const parts = [ALL.slice(0, size), ALL.slice(size)].filter((p) => p.length > 0)
    const results = parts.map((own) =>
      convert(
        full,
        ALL.map((s) => (own.includes(s) ? s : own[0]!)),
        content,
      ),
    )
    if (results.some((r) => r === null)) continue
    const presets = results.map((r, i) => {
      const { rig, scenes } = r!
      const active = parts[i]!.includes(full.activeScene) ? full.activeScene : parts[i]![0]!
      return {
        ...full,
        ...(i > 0 && { id: `${full.id}~2`, name: `${full.name} 2` }),
        ...showScenes(rig.blocks.map(settled), scenes, active),
        edges: rig.edges,
        hasChannels: true,
      }
    })
    return {
      presets,
      presetOf: ALL.map((s) => (s < size ? 0 : 1)),
      added: results.flatMap((r, preset) =>
        r!.added.map((a) => ({
          ...a,
          scenes: a.scenes.filter((s) => parts[preset]!.includes(s)),
          preset,
        })),
      ),
    }
  }
  throw new Error('Four scenes always fit')
}

/** A block showing its channel A, with nothing left of what it had before. */
function settled(block: PresetBlockData): PresetBlockData {
  if (!block.channels) return block
  const { modelId: _m, modelName: _n, irId: _i, irName: _r, ...rest } = block
  void [_m, _n, _i, _r]
  return { ...rest, ...block.channels[0]! }
}
