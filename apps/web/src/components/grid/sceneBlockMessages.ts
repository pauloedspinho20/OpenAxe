import { toast } from '@openaxe/ui'
import type { BlockKind } from '../../engine/blocks/Block'
import { otherScenesUsing } from '../../presets/scenes'
import { useGraphStore } from '../../state/graphStore'
import { useHistoryStore } from '../../state/historyStore'
import { sceneUi } from '../../state/sceneUi'
import { blockInstanceLabel } from './blockOptions'

/** Undoes a removal from its message, unless the rig has changed since. */
function undoRemoval(after: readonly unknown[]): void {
  if (useGraphStore.getState().blocks === after) void useHistoryStore.getState().undo()
  else toast.info('The rig has changed since', { description: 'Use Undo to go back step by step.' })
}

/**
 * Removes a block, naming the other scenes that lose it (issue #712). `offerUndo` is for
 * a removal by gesture, which is easier to do by accident than a menu item.
 */
export function removeBlockFromPreset(id: string, { offerUndo = false } = {}): void {
  const { blocks, scenes, activeScene, removeBlock } = useGraphStore.getState()
  const block = blocks.find((b) => b.id === id)
  removeBlock(id)
  if (!block) return
  const after = useGraphStore.getState().blocks
  const undo = offerUndo && { action: { label: 'Undo', onClick: () => undoRemoval(after) } }
  const label = blockInstanceLabel(block, blocks)
  const names = !sceneUi.visible
    ? []
    : otherScenesUsing({ blocks, scenes, activeScene }, id).map(
        (i) => scenes[i]!.name || `Scene ${i + 1}`,
      )
  if (names.length === 0) {
    if (undo) toast.info(`Removed ${label}`, undo)
    return
  }
  toast.info(`Removed ${label} from all scenes`, {
    ...undo,
    description: `It was also on in ${new Intl.ListFormat('en').format(names)}.`,
    duration: 8000,
  })
}

const PARTS: Partial<Record<BlockKind, readonly string[]>> = {
  amp: ['amp'],
  cab: ['cab'],
  'amp-cab': ['amp', 'cab'],
}

/**
 * A new amp or cab is on in every scene. When the preset already had one, that
 * changes scenes the player is not hearing, so offer to undo it there (issue #712).
 */
export function offerBypassInOtherScenes(id: string, kind: BlockKind): void {
  const { blocks } = useGraphStore.getState()
  const parts = PARTS[kind]
  if (!parts || !sceneUi.visible) return
  const hadOne = blocks.some((b) => b.id !== id && PARTS[b.kind]?.some((p) => parts.includes(p)))
  if (!hadOne) return
  const block = blocks.find((b) => b.id === id)
  toast.info(`${block ? blockInstanceLabel(block, blocks) : 'The new block'} is on in all scenes`, {
    duration: 12000,
    action: {
      label: 'Bypass in other scenes',
      onClick: () => useGraphStore.getState().bypassBlockInOtherScenes(id),
    },
  })
}
