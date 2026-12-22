import type { BlockKind } from './Block'
import type { Preset } from '../../presets/types'

/**
 * A rig holds one Looper (issue #715), so that a footswitch can simply mean
 * "the Looper". The core refuses a second one too (AudioEngine::AddBlock).
 */
export const isOnePerRig = (kind: BlockKind): boolean => kind === 'looper'

/** Why `kind` cannot be added next to `blocks`, or null when it can. */
export function whyNotAdd(kind: BlockKind, blocks: readonly { kind: BlockKind }[]): string | null {
  return isOnePerRig(kind) && blocks.some((b) => b.kind === kind)
    ? 'This rig already has a Looper. A rig can hold one.'
    : null
}

/**
 * The preset without the Loopers after its first (an imported or hand-edited
 * file). The cable that ran through one now runs past it.
 */
export function dropExtraLoopers(preset: Preset): Preset {
  const first = preset.blocks.find((b) => isOnePerRig(b.kind))
  const extra = preset.blocks.filter((b) => isOnePerRig(b.kind) && b !== first)
  if (extra.length === 0) return preset
  let edges = preset.edges
  for (const { id } of extra) {
    const into = edges.find((e) => e.to.blockId === id)
    edges = edges.flatMap((e) => {
      if (e.to.blockId === id) return []
      if (e.from.blockId !== id) return [e]
      return into ? [{ ...e, from: into.from }] : []
    })
  }
  return { ...preset, blocks: preset.blocks.filter((b) => !extra.includes(b)), edges }
}
