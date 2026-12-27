import {
  CAMERA_MIDI_DEVICE_ID,
  type MidiMatch,
  type MidiMessage,
  type MidiMessageType,
} from './types'

/**
 * Decodes a raw Web MIDI message into a discrete-trigger shape, or null for
 * anything not usable as one. System messages (clock 0xF8, active sensing
 * 0xFE, sysex 0xF0+) are filtered first and deliberately - hardware streams
 * these continuously, so filtering them before anything else is what stops
 * Learn mode from capturing a clock byte the instant it's armed. Note-off
 * (0x8n) and velocity-0 note-on (the running-status note-off convention)
 * are dropped too, along with pitch bend/aftertouch (0xAn/0xDn/0xEn).
 */
export function parseMidiMessage(data: Uint8Array | null | undefined): MidiMessage | null {
  if (!data || data.length < 2) return null
  const status = data[0]
  if (status === undefined || status < 0x80) return null
  if (status >= 0xf0) return null // system messages: clock, active sensing, sysex, etc.

  const kind = status & 0xf0
  const channel = status & 0x0f
  const number = data[1]
  if (number === undefined) return null

  if (kind === 0x90) {
    const value = data[2] ?? 0
    if (value === 0) return null // note-on velocity 0 == note-off, by convention
    return { type: 'noteon', channel, number, value }
  }
  if (kind === 0xb0) {
    return { type: 'cc', channel, number, value: data[2] ?? 0 }
  }
  if (kind === 0xc0) {
    return { type: 'pc', channel, number, value: 0 }
  }
  return null // note-off (0x80), aftertouch (0xA0/0xD0), pitch bend (0xE0)
}

/**
 * The switch that was let go: a note-off, a velocity-0 note-on, or a CC below 64.
 * A program change has no such message. Only a mapping that can be held uses it.
 */
export function parseMidiRelease(data: Uint8Array | null | undefined): MidiMatch | null {
  if (!data || data.length < 3) return null
  const [status = 0, number = 0, value = 0] = data
  const kind = status & 0xf0
  const channel = status & 0x0f
  if (kind === 0x80 || (kind === 0x90 && value === 0)) return { type: 'noteon', channel, number }
  if (kind === 0xb0 && value < 64) return { type: 'cc', channel, number }
  return null
}

/**
 * Whether this message counts as a "press" for learn/dispatch purposes.
 * PC and note-on always do (their `number` alone identifies the control).
 * CC only counts above the halfway point - a momentary-footswitch CC sends
 * 127 on press and 0 on release, and without this gate every press would
 * fire twice.
 */
export function isTriggerEdge(message: MidiMessage): boolean {
  if (message.type === 'cc') return message.value >= 64
  return true
}

/** Stable string identity for a match - dedup key and React key. */
export function matchKey(match: MidiMatch): string {
  const scope = match.deviceId ? `${match.deviceId}:` : ''
  return `${scope}${match.type}:${match.channel}:${match.number}`
}

/**
 * The mapping a message is for. One learned for its device comes before one for any
 * hardware.
 */
export function findMapping<M extends { match: MidiMatch }>(
  mappings: readonly M[],
  message: MidiMatch & { deviceId?: string },
): M | undefined {
  return (
    mappings.find((m) => Boolean(m.match.deviceId) && messageMatches(message, m.match)) ??
    mappings.find((m) => !m.match.deviceId && messageMatches(message, m.match))
  )
}

/**
 * Matching deliberately ignores value/velocity - see the module doc comment above.
 * Device scoping (PRD §6.2 I4):
 * - When `match.deviceId` is set, only messages from that device match.
 * - When `match.deviceId` is unset/null ("any hardware device"), any hardware
 *   device matches, and the virtual Camera device never matches.
 */
export function messageMatches(message: MidiMatch | MidiMessage, match: MidiMatch): boolean {
  if (
    message.type !== match.type ||
    message.channel !== match.channel ||
    message.number !== match.number
  ) {
    return false
  }
  if (match.deviceId) {
    return message.deviceId === match.deviceId
  }
  return message.deviceId !== CAMERA_MIDI_DEVICE_ID
}

const TYPE_LABEL: Record<MidiMessageType, string> = { noteon: 'Note', cc: 'CC', pc: 'PC' }

/** 1-based channel display, e.g. "PC 0 (ch 1)" / "CC 20 (ch 1)" / "Camera · CC 20 (ch 1)". */
export function formatMidiMatch(match: MidiMatch, deviceLabel?: string): string {
  const base = `${TYPE_LABEL[match.type]} ${match.number} (ch ${match.channel + 1})`
  return deviceLabel ? `${deviceLabel} · ${base}` : base
}
