import { HardwareButton, Select } from '@openaxe/ui'
import { useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import {
  RELAY_COMPENSATION_KEY,
  RELAY_LATENCY_KEY,
  isRelayKind,
  isReturnKind,
  isSendKind,
  relayHardwareLabel,
  relayHardwareOf,
  relayLabel,
  relayMutedOf,
} from '../../../engine/blocks/relays'
import { measureRelayLatency, type RelayPingRig } from '../../../engine/relayPing'
import { useGraphStore } from '../../../state/graphStore'
import styles from './RelayHardwareControls.module.css'

/**
 * Outboard-loop controls for a Return on an interface input (issue #566):
 * the feedback guard (it starts muted; the IN meter shows what arrives) and
 * a round-trip latency ping from one of the hardware Sends. Renders nothing
 * for a Send or for a Return reading a bus.
 */
export function RelayHardwareControls({
  blockId,
  rig,
}: {
  blockId: string
  rig: RelayPingRig | null
}) {
  const relays = useGraphStore(useShallow((s) => s.blocks.filter((b) => isRelayKind(b.kind))))
  const block = relays.find((b) => b.id === blockId)
  const hardwareSends = relays.filter((b) => isSendKind(b.kind) && relayHardwareOf(b) !== 0)
  const [pingFrom, setPingFrom] = useState<string | null>(null)
  const [pinging, setPinging] = useState(false)
  const [failed, setFailed] = useState(false)
  if (!block || !isReturnKind(block.kind)) return null
  const inCode = relayHardwareOf(block)
  if (inCode === 0) return null

  const muted = relayMutedOf(block)
  const store = useGraphStore.getState()
  const source = hardwareSends.find((s) => s.id === pingFrom) ?? hardwareSends[0]
  const latency = block.params[RELAY_LATENCY_KEY]
  const compensation = block.params[RELAY_COMPENSATION_KEY]
  const aligned = typeof compensation === 'number' && compensation > 0
  const sendName = (s: (typeof relays)[number]) =>
    `${relayLabel(s, relays) ?? 'Send'} (${relayHardwareLabel(relayHardwareOf(s), s.kind)})`

  const measure = async () => {
    if (!rig || !source) return
    setPinging(true)
    setFailed(false)
    try {
      const result = await measureRelayLatency(rig, relayHardwareOf(source), inCode)
      if (result.state === 'measured' && result.latencyMs !== undefined) {
        const ms = Math.round(result.latencyMs * 100) / 100
        // Alignment follows a new measurement while it's on.
        store.setBlockParams(blockId, {
          [RELAY_LATENCY_KEY]: ms,
          ...(aligned ? { [RELAY_COMPENSATION_KEY]: ms } : {}),
        })
      } else {
        setFailed(true)
      }
    } finally {
      setPinging(false)
    }
  }

  // One short status line; the long explanations live in the tooltips, so
  // the controls fit the inspector row beside the select and the knob.
  const status = pinging
    ? 'Measuring…'
    : failed
      ? 'No echo came back: check the cables and the gear’s levels.'
      : !source
        ? 'Put a Send on an interface output to measure latency.'
        : typeof latency === 'number'
          ? `Round trip ${latency.toFixed(2)} ms${aligned ? `, dry delayed ${compensation.toFixed(2)} ms` : ''}`
          : 'Round trip not measured yet.'

  return (
    <div className={styles.root} data-tour="relay-controls">
      <div className={styles.buttons}>
        <HardwareButton
          size="small"
          label={muted ? 'Unmute' : 'Mute'}
          variant={muted ? 'default' : 'danger'}
          title={
            muted
              ? 'Muted because an outboard loop can feed back. Check the IN meter and the gear’s level, then unmute.'
              : 'Silence what comes back from the interface'
          }
          onClick={() => store.setRelayMuted(blockId, !muted)}
        />
        <HardwareButton
          size="small"
          label="Measure"
          ariaLabel="Measure latency"
          disabled={!rig || !source || pinging}
          title={
            source
              ? `Plays a short tone at -12 dBFS out of ${sendName(source)} and listens on this input`
              : 'Put a Send on an interface output first'
          }
          onClick={() => void measure()}
        />
        <HardwareButton
          size="small"
          label="Align dry"
          tone="on"
          active={aligned}
          disabled={typeof latency !== 'number'}
          title={
            typeof latency === 'number'
              ? 'Delay every other path that meets this Return (a Mixer’s other inputs) by the measured round trip'
              : 'Measure the latency first'
          }
          onClick={() => store.setRelayCompensation(blockId, !aligned)}
        />
      </div>
      {hardwareSends.length > 1 && (
        <Select
          aria-label="Ping from"
          value={source?.id ?? ''}
          onChange={(e) => setPingFrom(e.target.value)}
        >
          {hardwareSends.map((s) => (
            <option key={s.id} value={s.id}>
              {`Ping from ${sendName(s)}`}
            </option>
          ))}
        </Select>
      )}
      {muted && (
        <p className={styles.warning} role="status">
          Muted to avoid feedback. Check IN, then unmute.
        </p>
      )}
      <p className={styles.note} role="status">
        {status}
      </p>
    </div>
  )
}
