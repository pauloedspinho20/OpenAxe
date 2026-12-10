import { Select } from '@openaxe/ui'
import { useShallow } from 'zustand/react/shallow'
import {
  RELAY_MULTIPLE,
  RELAY_NONE,
  isRelayKind,
  isSendKind,
  relayLinkChoices,
} from '../../../engine/blocks/relays'
import { useGraphStore } from '../../../state/graphStore'

/**
 * The Send/Return link picker shown in a relay's param panel (issue #566).
 * A Send picks the Return it feeds; a Return picks the Send it reads.
 */
export function RelayLinkSelect({ blockId }: { blockId: string }) {
  // Only relay blocks feed this, and the store replaces just the block that
  // changed, so knob drags on other blocks keep these references and never
  // re-render the select.
  const relays = useGraphStore(useShallow((s) => s.blocks.filter((b) => isRelayKind(b.kind))))
  const block = relays.find((b) => b.id === blockId)
  if (!block) return null
  const { value, options } = relayLinkChoices(block, relays)
  const send = isSendKind(block.kind)

  return (
    <Select
      label={send ? 'Sends to' : 'Receives from'}
      value={value}
      onChange={(e) => {
        const picked = e.target.value
        if (picked === RELAY_MULTIPLE) return
        const target = picked === RELAY_NONE ? null : picked
        const store = useGraphStore.getState()
        if (send) store.setSendDestination(blockId, target)
        else store.setReturnSource(blockId, target)
      }}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value} disabled={o.disabled}>
          {o.label}
        </option>
      ))}
    </Select>
  )
}
