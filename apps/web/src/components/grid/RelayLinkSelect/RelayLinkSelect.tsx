import { AllScenesLabel } from '../../scenes/AllScenesLabel/AllScenesLabel'
import { Select } from '@openaxe/ui'
import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import {
  RELAY_MULTIPLE,
  RELAY_NONE,
  channelsUsedBy,
  isRelayKind,
  isSendKind,
  keyedBy,
  parseRelayHardwareValue,
  relayLinkChoices,
  type RelayHardwareContext,
} from '../../../engine/blocks/relays'
import { isWebKitEngine } from '../../../hooks/destinationChannels'
import { getShellKind, shellOwnsAudioDevice } from '../../../native/openaxe'
import { useGraphStore } from '../../../state/graphStore'
import { useIOStore } from '../../../state/ioStore'
import { blockInstanceLabel } from '../blockOptions'
import styles from './RelayLinkSelect.module.css'
import { browserChannelHint } from './browserChannelHint'

function useBrowserChannelHint(send: boolean): string | null {
  const shell = getShellKind()
  const delivered = useIOStore((s) => (send ? s.maxOutputChannels : s.maxInputChannels))
  const deviceChannels = useIOStore((s) => s.deviceInputChannels)
  if (shell !== 'web') return null
  return browserChannelHint(send ? 'out' : 'in', delivered, deviceChannels, isWebKitEngine())
}

/**
 * The interface channels a relay select may offer (issue #566): device
 * outputs for a Send, inputs for a Return, with the channels the main
 * routing uses marked. None in a plugin - the host owns the interface there.
 */
function useRelayHardware(send: boolean): RelayHardwareContext | undefined {
  const shell = getShellKind()
  const channels = useIOStore((s) => {
    const known = send ? s.maxOutputChannels : s.maxInputChannels
    if (!shellOwnsAudioDevice()) return known
    // The shell knows the open device's real channel counts up front.
    const id = send ? s.outputDeviceId : s.inputDeviceId
    const list = send ? s.outputDevices : s.inputDevices
    const device = id ? list.find((d) => d.deviceId === id) : list[0]
    const reported = send ? device?.outputChannels : device?.inputChannels
    return Math.max(known, reported ?? 0)
  })
  const ports = useIOStore((s) => (send ? s.railOutputs : s.railInputs))
  return useMemo(() => {
    if (shell === 'plugin') return undefined
    const used = new Set<number>()
    for (const p of ports) {
      for (const ch of channelsUsedBy(p.channel)) used.add(ch)
    }
    return { channels, used }
  }, [shell, channels, ports])
}

/**
 * The Send/Return link picker shown in a relay's param panel (issue #566).
 * A Send picks the Return it feeds; a Return picks the Send it reads. On a
 * multichannel interface either can pick an interface channel instead, to
 * patch in outboard gear.
 */
export function RelayLinkSelect({ blockId }: { blockId: string }) {
  // Only relay blocks feed this, and the store replaces just the block that
  // changed, so knob drags on other blocks keep these references and never
  // re-render the select.
  const relays = useGraphStore(useShallow((s) => s.blocks.filter((b) => isRelayKind(b.kind))))
  const block = relays.find((b) => b.id === blockId)
  const send = block ? isSendKind(block.kind) : false
  const hardware = useRelayHardware(send)
  const hint = useBrowserChannelHint(send)
  // The gates and compressors that listen to this Send don't show in its select.
  const keys = useGraphStore((s) => {
    const self = s.blocks.find((b) => b.id === blockId)
    return self
      ? keyedBy(s.blocks, self)
          .map((b) => blockInstanceLabel(b, s.blocks))
          .join(', ')
      : ''
  })
  if (!block) return null
  const { value, options } = relayLinkChoices(block, relays, hardware)

  return (
    <div className={styles.root}>
      <Select
        label={send ? 'Sends to' : 'Receives from'}
        value={value}
        onChange={(e) => {
          const picked = e.target.value
          if (picked === RELAY_MULTIPLE) return
          const store = useGraphStore.getState()
          const code = parseRelayHardwareValue(picked)
          if (code !== null) {
            store.setRelayHardware(blockId, code)
            return
          }
          const target = picked === RELAY_NONE ? null : picked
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
      <AllScenesLabel />
      {keys && <p className={styles.hint}>Key for {keys}</p>}
      {hint && <p className={styles.hint}>{hint}</p>}
    </div>
  )
}
