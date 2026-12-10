/**
 * Hardware latency ping (issue #566): the core plays a probe tone out of one
 * interface output and records an interface input, then measures the round
 * trip through the outboard gear. Codes are relay hardware codes (see
 * `relays.ts`). States mirror `OPENAXE_RELAY_PING_*` in the core's api.h.
 */
export type RelayPingState = 'idle' | 'running' | 'measured' | 'failed'

export interface RelayPingStatus {
  state: RelayPingState
  /** Round trip, when measured. */
  latencySamples?: number
  latencyMs?: number
  /** Peak normalised cross-correlation, 0..1. */
  correlation: number
}

/** The rig side of a ping - GraphRig (web) and NativeGraphRig (desktop) both provide it. */
export interface RelayPingRig {
  startRelayPing(outCode: number, inCode: number): Promise<boolean>
  pollRelayPing(): Promise<RelayPingStatus>
}

const STATES: RelayPingState[] = ['idle', 'running', 'measured', 'failed']

/** The core's numeric ping state as a name (unknown values read as failed). */
export function relayPingStateName(code: number): RelayPingState {
  return STATES[code] ?? 'failed'
}

/**
 * Start a ping and poll it until it ends: about 1.2 s of recording plus the
 * analysis. Resolves with the final status; `failed` when the rig refuses
 * to start or nothing settles within `timeoutMs`.
 */
export async function measureRelayLatency(
  rig: RelayPingRig,
  outCode: number,
  inCode: number,
  { intervalMs = 100, timeoutMs = 5000 }: { intervalMs?: number; timeoutMs?: number } = {},
): Promise<RelayPingStatus> {
  if (!(await rig.startRelayPing(outCode, inCode))) return { state: 'failed', correlation: 0 }
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const status = await rig.pollRelayPing()
    if (status.state !== 'running') return status
    if (Date.now() >= deadline) return { state: 'failed', correlation: 0 }
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}
