import { toast } from '@openaxe/ui'
import { MIXER_INPUT_COUNT } from '../../engine/blocks/MixerBlock'
import { IN_RAIL, OUT_RAIL, jack, jackKey, type Jack } from '../../engine/gridConfig'
import { useGraphStore, type GraphState } from '../../state/graphStore'

type Graph = Pick<GraphState, 'blocks' | 'edges'>

/** Whether a cable from `from` can end at a block: it has an input, and comes later in the chain. */
export function canCableTo({ blocks }: Graph, from: Jack, blockId: string): boolean {
  const target = blocks.find((b) => b.id === blockId)
  if (!target || target.kind === 'return') return false
  if (from.blockId === IN_RAIL) return true
  const source = blocks.find((b) => b.id === from.blockId)
  return source !== undefined && source.kind !== 'send' && source.col < target.col
}

/**
 * Cabling by tap, on a phone: connects `from` to a block or an output, or disconnects
 * them when they are connected. An input holds one cable, so a new one takes the place
 * of the old; a Mixer uses its next free input instead.
 */
export function toggleCable(from: Jack, to: Jack): void {
  const { blocks, edges, connect, disconnect } = useGraphStore.getState()
  const existing = edges.filter(
    (e) =>
      jackKey(e.from) === jackKey(from) &&
      e.to.blockId === to.blockId &&
      (to.blockId !== OUT_RAIL || e.to.port === to.port),
  )
  if (existing.length > 0) {
    existing.forEach((e) => disconnect(e.id))
    return
  }
  if (to.blockId !== OUT_RAIL && !canCableTo({ blocks, edges }, from, to.blockId)) {
    toast.warning("Can't connect those", { description: 'Cables only run down the grid.' })
    return
  }
  let target = to
  if (blocks.find((b) => b.id === to.blockId)?.kind === 'mixer') {
    const free = Array.from({ length: MIXER_INPUT_COUNT }, (_, port) =>
      jack(to.blockId, port),
    ).find((input) => !edges.some((e) => jackKey(e.to) === jackKey(input)))
    if (!free) {
      toast.warning("Can't connect those", { description: 'All of its inputs are in use.' })
      return
    }
    target = free
  } else {
    edges.filter((e) => jackKey(e.to) === jackKey(to)).forEach((e) => disconnect(e.id))
  }
  const result = connect(from, target)
  if (!result.ok) toast.warning("Can't connect those", { description: result.reason })
}
