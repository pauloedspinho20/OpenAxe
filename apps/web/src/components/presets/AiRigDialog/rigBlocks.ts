import type { CompileBlueprintResult } from '../../../ai/blueprintToPreset'
import type { PresetBlockData, PresetEdgeData } from '../../../presets/types'
import { blockHasBypass } from '../../grid/BlockCard/BlockFace'
import { blockInstanceLabel } from '../../grid/blockOptions'
import { cardLetter } from '../../grid/ChannelSelector/channelText'

/** A block of a generated rig, as it is in one scene. */
export interface RigBlock {
  block: PresetBlockData
  /** The name the grid gives it. */
  label: string
  /** The gear it stands for, for an amp, pedal or cab. */
  gear?: string | undefined
  /** From 1, for a block on one of several paths. */
  path?: number | undefined
  bypassed: boolean
  /** Its path is muted in this scene. */
  muted: boolean
  channel: string | null
  needsCapture: boolean
}

/** Whether a scene mutes each path at the Mixer. */
export function mutedPaths({ preset, paths }: CompileBlueprintResult, scene: number): boolean[] {
  const mixer = paths && preset.scenes?.[scene]?.blocks[paths.mixerId]?.params
  return (paths?.paths ?? []).map((_, i) => Number(mixer?.[`in${i}_mute`] ?? 0) >= 0.5)
}

export function rigBlocks(compiled: CompileBlueprintResult, scene: number): RigBlock[] {
  const { preset, paths, resolutions } = compiled
  const muted = mutedPaths(compiled, scene)
  return preset.blocks.map((block) => {
    const now = preset.scenes?.[scene]?.blocks[block.id]
    const captures = resolutions.filter((r) => r.blockId === block.id)
    const capture = captures.find((r) => 'ABCD'[now?.channel ?? 0] === r.channel) ?? captures[0]
    const path = paths?.paths.findIndex((p) => p.blocks.includes(block.id)) ?? -1
    return {
      block,
      label: blockInstanceLabel(block, preset.blocks),
      gear:
        capture &&
        ((capture.match.source !== 'local' && capture.match.query) || capture.match.name),
      path: path >= 0 ? path + 1 : undefined,
      bypassed: now?.bypass ?? false,
      muted: muted[path] ?? false,
      channel: cardLetter({ ...block, channel: now?.channel ?? block.channel ?? 0 }),
      needsCapture: captures.some((r) => r.match.source !== 'local'),
    }
  })
}

/** Whether a scene plays the block, or null for one that is always on. */
export function rigBlockState({ block, bypassed, muted }: RigBlock): 'Muted' | 'Off' | 'On' | null {
  if (muted) return 'Muted'
  if (!blockHasBypass(block.kind)) return null
  return bypassed ? 'Off' : 'On'
}

/** "Pedal, Boss MT-2, path 3, on, needs a capture" */
export function describeRigBlock(rig: RigBlock, downloading = false): string {
  return [
    rig.label,
    rig.gear,
    rig.channel && `channel ${rig.channel}`,
    rig.path && `path ${rig.path}`,
    rigBlockState(rig)?.toLowerCase(),
    downloading ? 'downloading a capture' : rig.needsCapture && 'needs a capture',
  ]
    .filter(Boolean)
    .join(', ')
}

/** The jack id of a path without blocks. It has no block on the grid, so the preview marks it. */
export const dryPathId = (path: number): string => `dry-path-${path}`

/** The rig's cables, with the one of a path without blocks led through its mark. */
export function rigCables({ preset, paths }: CompileBlueprintResult): {
  edges: PresetEdgeData[]
  /** Those that change rows, and the end they do it at. */
  bends: Map<string, 'start' | 'end'>
} {
  const bends = new Map<string, 'start' | 'end'>()
  const edges = preset.edges.flatMap((edge) => {
    const path = edge.to.blockId === paths?.mixerId ? edge.to.port : -1
    if (path < 0) {
      if (paths?.paths.some((p) => p.blocks[0] === edge.to.blockId)) bends.set(edge.id, 'start')
      return [edge]
    }
    bends.set(edge.id, 'end')
    if (paths!.paths[path]!.blocks.length > 0) return [edge]
    const mark = { blockId: dryPathId(path), port: 0 }
    const lead = { id: `${edge.id}-dry`, from: edge.from, to: mark }
    bends.set(lead.id, 'start')
    return [lead, { ...edge, from: mark }]
  })
  return { edges, bends }
}

/** The cables that carry a muted path, by edge id. */
export function mutedCables(
  compiled: CompileBlueprintResult,
  scene: number,
  edges: readonly PresetEdgeData[],
): Set<string> {
  const { paths } = compiled
  const muted = mutedPaths(compiled, scene)
  const blocks = new Set(
    paths?.paths.flatMap((p, i) => (muted[i] ? [...p.blocks, dryPathId(i)] : [])),
  )
  return new Set(
    edges
      .filter(({ from, to }) => blocks.has(from.blockId) || blocks.has(to.blockId))
      .map((edge) => edge.id),
  )
}
