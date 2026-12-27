/**
 * 0-based everywhere in here (channel 0-15, slot 0-7, scene 0-63) - the one
 * place 1-based conversion happens is message.ts's formatMidiMatch and
 * actions.ts's actionLabel, at the render boundary.
 */
export type MidiMessageType = 'noteon' | 'cc' | 'pc'

/** Reserved device id for the virtual Camera MIDI controller (PRD §6.2 I3). */
export const CAMERA_MIDI_DEVICE_ID = 'openaxe:camera' as const

/** Which destinations a MIDI input device is allowed to drive (PRD §6.2 I2). */
export type MidiDeviceRole = 'both' | 'rig' | 'synth'

/** Persisted per-device MIDI configuration (PRD §6.2 I1–I3, config v3). */
export interface MidiDeviceConfig {
  id: string
  /** Last known hardware or virtual port name. */
  name: string
  /** Optional user-chosen display label. */
  customName?: string
  /** Whether messages from this device are processed. */
  enabled: boolean
  /** 0-based MIDI channel filter (0..15), or null for Omni (all channels). */
  channel: number | null
  /** Whether this device controls the rig, plays synth blocks, or both. */
  role: MidiDeviceRole
  /** True for virtual in-app devices such as the Camera controller. */
  virtual?: boolean
}

/** A decoded incoming message - includes velocity/value, which matching ignores (see message.ts). */
export interface MidiMessage {
  type: MidiMessageType
  channel: number
  number: number
  value: number
  /** Source device id when known (hardware port id or CAMERA_MIDI_DEVICE_ID). */
  deviceId?: string
  /** Human-readable device name when known. */
  deviceName?: string
  /**
   * Optional high-precision 0..1 value for internal/virtual sources (PRD §9 A5),
   * avoiding 7-bit quantization on continuous sweeps.
   */
  normalizedValue?: number
  /** Wall-clock ms timestamp when received. */
  timestamp?: number
  /** When it was played, on performance.now()'s clock. */
  eventTime?: number
}

/**
 * What a mapping matches on - value/velocity deliberately excluded, see message.ts.
 * `deviceId` omitted or null means "any hardware device" (never matches the virtual Camera).
 */
export interface MidiMatch {
  type: MidiMessageType
  channel: number
  number: number
  deviceId?: string | null
}

export interface MidiInputInfo {
  id: string
  name: string
  connected?: boolean
  virtual?: boolean
}

/** One entry in the Settings → MIDI live activity monitor (PRD §6.2 I5). */
export interface MidiMonitorEntry {
  id: number
  timestamp: number
  deviceId: string
  deviceName: string
  type: MidiMessageType
  channel: number
  number: number
  value: number
}
