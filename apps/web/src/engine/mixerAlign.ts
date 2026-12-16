/**
 * Lining up a Mixer's inputs (#644): the core listens to them while the player plays,
 * then suggests a delay and a polarity for each. States and the four values per input
 * mirror `openaxe_mixer_align_poll` in the core's api.h.
 */
export type MixerAlignState =
  'idle' | 'listening' | 'measuring' | 'done' | 'silent' | 'no-match' | 'cancelled'

export interface MixerAlignInput {
  /** The input's index. Inputs the core could not line up are left out. */
  input: number
  delayMs: number
  invert: boolean
}

export interface MixerAlignStatus {
  state: MixerAlignState
  inputs: MixerAlignInput[]
}

/** GraphRig (web) and NativeGraphRig (desktop, plugin) both provide it. */
export interface MixerAlignRig {
  startMixerAlign(blockId: string): Promise<boolean>
  pollMixerAlign(): Promise<MixerAlignStatus>
}

const STATES: MixerAlignState[] = ['idle', 'listening', 'measuring', 'done', 'silent', 'no-match']
const VALUES_PER_INPUT = 4

/** The core's raw answer, decoded. */
export function mixerAlignStatus(state: number, values: readonly number[]): MixerAlignStatus {
  const inputs: MixerAlignInput[] = []
  for (let i = 0; (i + 1) * VALUES_PER_INPUT <= values.length; i++) {
    const [aligned, delayMs, invert] = values.slice(i * VALUES_PER_INPUT)
    if (aligned) inputs.push({ input: i, delayMs: delayMs ?? 0, invert: invert === 1 })
  }
  return { state: STATES[state] ?? 'idle', inputs }
}

/**
 * Runs one measurement to its end. The core gives up after ten seconds of silence; the
 * longer deadline here, for each stage, covers an engine that has stopped or cannot keep
 * up, whose clock does not run on time.
 */
export async function measureMixerAlign(
  rig: MixerAlignRig,
  blockId: string,
  {
    signal,
    onState,
    intervalMs = 30,
    timeoutMs = 15000,
  }: {
    signal?: AbortSignal
    onState?: (state: MixerAlignState) => void
    intervalMs?: number
    timeoutMs?: number
  } = {},
): Promise<MixerAlignStatus> {
  if (!(await rig.startMixerAlign(blockId))) return { state: 'idle', inputs: [] }
  let deadline = Date.now() + timeoutMs
  let stage: MixerAlignState = 'listening'
  for (;;) {
    if (signal?.aborted) return { state: 'cancelled', inputs: [] }
    const status = await rig.pollMixerAlign()
    if (signal?.aborted) return { state: 'cancelled', inputs: [] }
    if (status.state !== 'listening' && status.state !== 'measuring') return status
    if (status.state !== stage) {
      stage = status.state
      deadline = Date.now() + timeoutMs
    }
    onState?.(stage)
    if (Date.now() >= deadline) return { state: 'idle', inputs: [] }
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}
