import { Select } from '@openaxe/ui'
import { hasKeyInput, keyChoices } from '../../../engine/blocks/relays'
import { useGraphStore } from '../../../state/graphStore'
import { AllScenesLabel } from '../../scenes/AllScenesLabel/AllScenesLabel'
import styles from './KeySelect.module.css'

/**
 * What a gate or compressor listens to (issue #723): its own input, or a Send
 * placed anywhere in the rig. Nothing for the other kinds.
 */
export function KeySelect({ blockId }: { blockId: string }) {
  const block = useGraphStore((s) => s.blocks.find((b) => b.id === blockId))
  return block && hasKeyInput(block.kind) ? <Picker blockId={blockId} /> : null
}

function Picker({ blockId }: { blockId: string }) {
  const blocks = useGraphStore((s) => s.blocks)
  const edges = useGraphStore((s) => s.edges)
  const block = blocks.find((b) => b.id === blockId)
  if (!block) return null
  const { value, options } = keyChoices(block, blocks, edges)
  return (
    <div className={styles.root}>
      <Select
        label="Key"
        value={value}
        onChange={(e) => useGraphStore.getState().setKeySource(blockId, e.target.value || null)}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value} disabled={o.disabled}>
            {o.label}
          </option>
        ))}
      </Select>
      <AllScenesLabel />
    </div>
  )
}
