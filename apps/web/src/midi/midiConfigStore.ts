/**
 * Persistence for the MIDI mapping & device config - a single row (the
 * whole config is at most ~80 tiny objects, always read/written as a unit),
 * mirroring presetStore.ts's thin-CRUD style.
 */
import { STORE_RIG_MIDI } from '../storage/db'
import { kvDelete, kvGet, kvPut } from '../storage/kv'
import type { MidiAction } from './actions'
import type { MidiDeviceConfig, MidiMatch } from './types'

export interface MidiMapping {
  id: string
  match: MidiMatch
  action: MidiAction
  /**
   * The switch has been seen to send a message when let go. Only noted for Looper
   * actions, where holding one can mean something.
   */
  hasRelease?: boolean
}

export interface MidiConfig {
  id: 'midi-config'
  version: typeof MIDI_CONFIG_VERSION
  /**
   * Legacy single-device mirror kept for backwards compatibility with older
   * backups/tests; authoritative device settings live in `devices`.
   */
  selectedInputId: string | null
  /**
   * Whether newly connected hardware MIDI devices are enabled by default.
   * True for fresh installs and migrated v1/v2 configs that listened to all inputs;
   * false when migrating a v1/v2 config that restricted listening to one specific device.
   */
  autoEnableNewDevices?: boolean
  /** Per-device settings keyed by device id (persisted even when disconnected). */
  devices: Record<string, MidiDeviceConfig>
  mappings: MidiMapping[]
}

const MIDI_CONFIG_ID = 'midi-config'

/**
 * 2 = param (knob) mappings exist alongside the original discrete slot/scene triggers.
 * 3 = multi-device MIDI settings (enabled set, per-device channel/role/customName)
 *     and optional per-mapping deviceId (PRD §9 A7).
 */
export const MIDI_CONFIG_VERSION = 3 as const

export const DEFAULT_MIDI_CONFIG: MidiConfig = {
  id: MIDI_CONFIG_ID,
  version: MIDI_CONFIG_VERSION,
  selectedInputId: null,
  autoEnableNewDevices: true,
  devices: {},
  mappings: [],
}

/** v1/v2 rows predate per-device settings. */
interface LegacyMidiConfig {
  id: 'midi-config'
  version: 1 | 2
  selectedInputId: string | null
  mappings: MidiMapping[]
}

export type StoredMidiConfig = MidiConfig | LegacyMidiConfig

/**
 * Migrates any v1/v2/v3 stored MIDI config into a valid v3 MidiConfig.
 * Existing mappings keep `deviceId` unset ("any hardware device", never matching Camera).
 */
export function migrateMidiConfig(raw: StoredMidiConfig | null | undefined): MidiConfig {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_MIDI_CONFIG, devices: {}, mappings: [] }
  const mappings = Array.isArray(raw.mappings) ? raw.mappings : []
  if (raw.version === 3) {
    return {
      id: MIDI_CONFIG_ID,
      version: MIDI_CONFIG_VERSION,
      selectedInputId: raw.selectedInputId ?? null,
      autoEnableNewDevices: raw.autoEnableNewDevices ?? true,
      devices: raw.devices && typeof raw.devices === 'object' ? { ...raw.devices } : {},
      mappings,
    }
  }
  const selectedInputId = raw.selectedInputId ?? null
  const devices: Record<string, MidiDeviceConfig> = {}
  if (selectedInputId) {
    devices[selectedInputId] = {
      id: selectedInputId,
      name: selectedInputId,
      enabled: true,
      channel: null,
      role: 'both',
    }
  }
  return {
    id: MIDI_CONFIG_ID,
    version: MIDI_CONFIG_VERSION,
    selectedInputId,
    autoEnableNewDevices: selectedInputId === null,
    devices,
    mappings,
  }
}

export async function loadMidiConfig(): Promise<MidiConfig> {
  const result = await kvGet<StoredMidiConfig>(STORE_RIG_MIDI, MIDI_CONFIG_ID)
  if (!result) return { ...DEFAULT_MIDI_CONFIG, devices: {}, mappings: [] }
  return migrateMidiConfig(result)
}

export async function saveMidiConfig(config: MidiConfig): Promise<void> {
  await kvPut(STORE_RIG_MIDI, config)
}

export async function clearMidiConfig(): Promise<void> {
  await kvDelete(STORE_RIG_MIDI, MIDI_CONFIG_ID)
}
