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

/**
 * Return `mode` if it fits a device exposing `channelCount` channels, else
 * `fallback`. Used so a persisted `chN` / `pairA-B` selection never silently
 * aliases onto channel 1 after switching to a narrower device.
 */
export function clampChannelMode<T extends string>(mode: T, channelCount: number, fallback: T): T {
  return minRequiredChannels(mode) <= Math.max(2, Math.floor(channelCount)) ? mode : fallback
}

/** Highest 0-based channel set in a send bitmask (-1 for an empty mask). */
export function highestMaskChannel(mask: number): number {
  let hi = -1
  for (let c = 0; c < MAX_EXPOSED_CHANNELS; c++) if ((mask >> c) & 1) hi = c
  return hi
}

const HW_PAIR_BASE = 100

/**
 * Convert a UI channel mode string into the core's relay/rail hardware code
 * (1..16 = mono 1-based channel, 100+N = stereo pair N,N+1, 0 = default).
 */
export function channelModeToHwCode(mode: string): number {
  const parsed = parseChannelSelection(mode)
  if (parsed.kind === 'mono') return parsed.ch + 1
  if (parsed.chR === parsed.chL + 1) return HW_PAIR_BASE + (parsed.chL + 1)
  return parsed.chL + 1
}

/** 1-based physical channel numbers claimed by a channel mode string. */
export function channelModeUsedChannels(mode: string): number[] {
  const parsed = parseChannelSelection(mode)
  if (parsed.kind === 'mono') return [parsed.ch + 1]
  return parsed.chL === parsed.chR ? [parsed.chL + 1] : [parsed.chL + 1, parsed.chR + 1]
}

/** Legacy capture send codes (0..5) -> output channel bitmask. */
export function legacySendMask(code: number): number {
  return [0x1, 0x2, 0x3, 0x4, 0x8, 0xc][code] ?? 0x1
}

/**
 * Hardware-capture send options for a device with `channelCount` outputs:
 * each channel on its own, plus every adjacent odd/even pair (Ch 1+2, 3+4...).
 * `value` is the output-channel bitmask.
 */
export function buildCaptureSendOptions(channelCount: number): ChannelOption[] {
  const n = Math.min(Math.max(2, Math.floor(channelCount)), MAX_EXPOSED_CHANNELS)
  const options: ChannelOption[] = []
  for (let c = 1; c <= n; c++) options.push({ value: String(1 << (c - 1)), label: `Out Ch ${c}` })
  for (let a = 1; a + 1 <= n; a += 2) {
    options.push({ value: String(0x3 << (a - 1)), label: `Out Ch ${a}+${a + 1}` })
  }
  return options
}

/** Hardware-capture return options; `value` is the 0-based input channel. */
export function buildCaptureReturnOptions(channelCount: number): ChannelOption[] {
  const n = Math.min(Math.max(2, Math.floor(channelCount)), MAX_EXPOSED_CHANNELS)
  return Array.from({ length: n }, (_, i) => ({ value: String(i), label: `In Ch ${i + 1}` }))
}
