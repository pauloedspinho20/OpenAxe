/**
 * Shared input/output channel routing helpers for multi-channel interfaces
 * across Web Audio and the Desktop miniaudio shell.
 */

export const MAX_EXPOSED_CHANNELS = 16

export type InputChannelMode =
  'l' | 'r' | 'stereo' | 'sum' | `ch${number}` | `pair${number}-${number}`

export type OutputChannelMode =
  'stereo' | 'l' | 'r' | 'sum' | `ch${number}` | `pair${number}-${number}`

export interface ChannelOption<T extends string = string> {
  value: T
  label: string
}

export type ParsedChannelRoute =
  | { kind: 'mono'; ch: number }
  | { kind: 'stereo'; chL: number; chR: number }
  | { kind: 'sum'; chL: number; chR: number }

export function parseChannelSelection(mode: string): ParsedChannelRoute {
  if (mode === 'l') return { kind: 'mono', ch: 0 }
  if (mode === 'r') return { kind: 'mono', ch: 1 }
  if (mode === 'sum') return { kind: 'sum', chL: 0, chR: 1 }
  if (mode === 'stereo') return { kind: 'stereo', chL: 0, chR: 1 }

  const chMatch = /^ch(\d+)$/.exec(mode)
  if (chMatch) {
    const n = Number(chMatch[1])
    if (Number.isInteger(n) && n >= 1 && n <= MAX_EXPOSED_CHANNELS) {
      return { kind: 'mono', ch: n - 1 }
    }
  }

  const pairMatch = /^pair(\d+)-(\d+)$/.exec(mode)
  if (pairMatch) {
    const a = Number(pairMatch[1])
    const b = Number(pairMatch[2])
    if (
      Number.isInteger(a) &&
      Number.isInteger(b) &&
      a >= 1 &&
      a <= MAX_EXPOSED_CHANNELS &&
      b >= 1 &&
      b <= MAX_EXPOSED_CHANNELS
    ) {
      return { kind: 'stereo', chL: a - 1, chR: b - 1 }
    }
  }

  return { kind: 'stereo', chL: 0, chR: 1 }
}

export function minRequiredChannels(mode: string): number {
  const parsed = parseChannelSelection(mode)
  if (parsed.kind === 'mono') return Math.max(2, parsed.ch + 1)
  return Math.max(2, parsed.chL + 1, parsed.chR + 1)
}

export function buildInputChannelOptions(channelCount: number): ChannelOption<InputChannelMode>[] {
  const options: ChannelOption<InputChannelMode>[] = [
    { value: 'l', label: 'Ch 1' },
    { value: 'r', label: 'Ch 2' },
    { value: 'stereo', label: 'Stereo' },
    { value: 'sum', label: 'Ch 1+2' },
  ]

  const n = Math.min(Math.max(2, Math.floor(channelCount)), MAX_EXPOSED_CHANNELS)
  if (n >= 3) {
    for (let c = 3; c <= n; c++) {
      options.push({ value: `ch${c}`, label: `Ch ${c}` })
    }
    for (let a = 3; a + 1 <= n; a += 2) {
      const b = a + 1
      options.push({ value: `pair${a}-${b}`, label: `Stereo (Ch ${a}+${b})` })
    }
  }
  return options
}

export function buildOutputChannelOptions(
  channelCount: number,
): ChannelOption<OutputChannelMode>[] {
  const options: ChannelOption<OutputChannelMode>[] = [
    { value: 'stereo', label: 'Stereo (Ch 1+2)' },
    { value: 'l', label: 'Ch 1 (Mono)' },
    { value: 'r', label: 'Ch 2 (Mono)' },
    { value: 'sum', label: 'Ch 1+2 (Mono)' },
  ]

  const n = Math.min(Math.max(2, Math.floor(channelCount)), MAX_EXPOSED_CHANNELS)
  if (n >= 3) {
    for (let a = 3; a + 1 <= n; a += 2) {
      const b = a + 1
      options.push({ value: `pair${a}-${b}`, label: `Stereo (Ch ${a}+${b})` })
    }
    for (let c = 3; c <= n; c++) {
      options.push({ value: `ch${c}`, label: `Ch ${c} (Mono)` })
    }
  }
  return options
}
