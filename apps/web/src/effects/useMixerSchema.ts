import { useMemo } from 'react'
import { useGraphStore } from '@/state/graphStore'
import {
  getMixerInputs,
  getMixerParamSchema,
  type MixerInput,
  type ParamFieldSchema,
} from './paramSchema'

/**
 * A Mixer's controls, labelled by (and enabled for) whatever is wired into each
 * input (issue #428). Follows the wiring only, not param edits. Null when
 * `blockId` is - pass null for any other kind of block.
 */
export function useMixerSchema(
  blockId: string | null,
): { schema: ParamFieldSchema[]; inputs: MixerInput[] } | null {
  const topologyKey = useGraphStore((s) => {
    if (blockId === null) return ''
    return s.edges
      .filter((e) => e.to.blockId === blockId)
      .map((e) => {
        const srcKind = s.blocks.find((b) => b.id === e.from.blockId)?.kind ?? ''
        return `${e.to.port}:${e.from.blockId}:${srcKind}`
      })
      .sort()
      .join('|')
  })
  return useMemo(() => {
    if (blockId === null) return null
    const { blocks, edges } = useGraphStore.getState()
    return {
      schema: getMixerParamSchema(blockId, blocks, edges),
      inputs: getMixerInputs(blockId, blocks, edges),
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blockId, topologyKey])
}
