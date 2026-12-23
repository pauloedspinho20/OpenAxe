import { toast } from '@openaxe/ui'
import type { BlockKind } from '../../engine/blocks/Block'
import { otherScenesUsing } from '../../presets/scenes'
import { useGraphStore } from '../../state/graphStore'
import { sceneUi } from '../../state/sceneUi'
import { blockInstanceLabel } from './blockOptions'

/** Removes a block, naming the other scenes that lose it (issue #712). */
export function removeBlockFromPreset(id: string): void {
  const { blocks, scenes, activeScene, removeBlock } = useGraphStore.getState()
  const block = blocks.find((b) => b.id === id)
  removeBlock(id)
  if (!block || !sceneUi.visible) return
  const names = otherScenesUsing({ blocks, scenes, activeScene }, id).map(
    (i) => scenes[i]!.name || `Scene ${i + 1}`,
  )
  if (names.length === 0) return
  toast.info(`Removed ${blockInstanceLabel(block, blocks)} from all scenes`, {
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
