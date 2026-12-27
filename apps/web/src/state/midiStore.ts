import { create } from 'zustand'
import type { MidiAction } from '../midi/actions'
import { actionKey as computeActionKey } from '../midi/actions'
import { matchKey } from '../midi/message'
import {
  loadMidiConfig,
  saveMidiConfig,
  MIDI_CONFIG_VERSION,
  type MidiMapping,
} from '../midi/midiConfigStore'
import {
  CAMERA_MIDI_DEVICE_ID,
  type MidiDeviceConfig,
  type MidiDeviceRole,
  type MidiInputInfo,
  type MidiMatch,
  type MidiMessage,
  type MidiMonitorEntry,
} from '../midi/types'

export type MidiPermission = 'unknown' | 'granted' | 'denied'

export interface MidiLearnTarget {
  actionKey: string
  action: MidiAction
}

const MAX_MONITOR_ENTRIES = 100
let nextMonitorId = 1

export function defaultCameraDeviceConfig(): MidiDeviceConfig {
  return {
    id: CAMERA_MIDI_DEVICE_ID,
    name: 'Camera',
    enabled: true,
    channel: null,
    role: 'rig',
    virtual: true,
  }
}

export function getDeviceDisplayName(
  devices: Record<string, MidiDeviceConfig>,
  inputs: MidiInputInfo[],
  deviceId: string | null | undefined,
): string {
  if (!deviceId) return 'Any hardware'
  const cfg = devices[deviceId]
  if (cfg?.customName?.trim()) return cfg.customName.trim()
  if (cfg?.name) return cfg.name
  const input = inputs.find((i) => i.id === deviceId)
  if (input) return input.name
  if (deviceId === CAMERA_MIDI_DEVICE_ID) return 'Camera'
  return deviceId
}

export interface MidiState {
  supported: boolean
  permission: MidiPermission
  error: string | null
  inputs: MidiInputInfo[]
  /** Legacy single-selection mirror kept for backwards compatibility. */
  selectedInputId: string | null
  /** Whether newly discovered hardware devices start enabled. */
  autoEnableNewDevices: boolean
  /** Per-device settings keyed by device id (disconnected hardware stays listed). */
  devices: Record<string, MidiDeviceConfig>
  mappings: MidiMapping[]
  learning: MidiLearnTarget | null
  lastMessage: MidiMessage | null
  /** Timestamp (ms) of last received message per device id, for activity lights. */
  deviceActivity: Record<string, number>
  /** Live MIDI monitor ring buffer (Settings → MIDI). */
  monitorEntries: MidiMonitorEntry[]
  monitorPaused: boolean
  /** Gates persistence until loadConfig() has run, so hydration can never clobber a fresh config with defaults. */
  loaded: boolean

  loadConfig: () => Promise<void>
  setSupported: (supported: boolean) => void
  setPermission: (permission: MidiPermission, error?: string | null) => void
  setInputs: (inputs: MidiInputInfo[]) => void
  /** Legacy single-device selector: null enables all hardware devices; an id enables only that hardware device. */
  selectInput: (id: string | null) => void
  setDeviceEnabled: (id: string, enabled: boolean) => void
  setDeviceChannel: (id: string, channel: number | null) => void
  setDeviceRole: (id: string, role: MidiDeviceRole) => void
  setDeviceCustomName: (id: string, customName: string) => void
  removeDisconnectedDevice: (id: string) => void
  ensureCameraDevice: () => void
  setMappingDevice: (mappingId: string, deviceId: string | null) => void
  startLearn: (action: MidiAction) => MidiLearnTarget | null
  cancelLearn: (actionKey?: string) => void
  /** Completes active learn and returns any existing mapping that was displaced by match collision (#397). */
  completeLearn: (match: MidiMatch) => MidiMapping | null
  /** A mapped Looper switch was let go, so it is one that can be held. */
  noteRelease: (mappingId: string) => void
  clearMapping: (id: string) => void
  clearMappingForAction: (actionKey: string) => void
  setLastMessage: (message: MidiMessage) => void
  recordMonitorEntry: (message: MidiMessage) => void
  setMonitorPaused: (paused: boolean) => void
  clearMonitor: () => void
  resetAll: () => void
}

function deriveSelectedInputId(
  devices: Record<string, MidiDeviceConfig>,
  autoEnableNewDevices: boolean,
): string | null {
  const hardware = Object.values(devices).filter((d) => !d.virtual)
  const enabled = hardware.filter((d) => d.enabled)
  if (!autoEnableNewDevices && enabled.length === 1) return enabled[0]!.id
  return null
}

function persist(state: MidiState): void {
  if (!state.loaded) return
  void saveMidiConfig({
    id: 'midi-config',
    version: MIDI_CONFIG_VERSION,
    selectedInputId: state.selectedInputId,
    autoEnableNewDevices: state.autoEnableNewDevices,
    devices: state.devices,
    mappings: state.mappings,
  })
}

export const useMidiStore = create<MidiState>()((set, get) => ({
  supported: false,
  permission: 'unknown',
  error: null,
  inputs: [],
  selectedInputId: null,
  autoEnableNewDevices: true,
  devices: {},
  mappings: [],
  learning: null,
  lastMessage: null,
  deviceActivity: {},
  monitorEntries: [],
  monitorPaused: false,
  loaded: false,

  loadConfig: async () => {
    if (get().loaded) return
    const config = await loadMidiConfig()
    set((state) => {
      const devices: Record<string, MidiDeviceConfig> = { ...config.devices }
      // Merge any inputs already discovered before config finished loading.
      const autoEnable = config.autoEnableNewDevices ?? true
      for (const input of state.inputs) {
        const existing = devices[input.id]
        if (existing) {
          devices[input.id] = { ...existing, name: input.name }
        } else {
          devices[input.id] = {
            id: input.id,
            name: input.name,
            enabled: autoEnable,
            channel: null,
            role: 'both',
          }
        }
      }
      return {
        selectedInputId: config.selectedInputId,
        autoEnableNewDevices: autoEnable,
        devices,
        mappings: config.mappings,
        loaded: true,
      }
    })
  },

  setSupported: (supported) => set({ supported }),
  setPermission: (permission, error = null) => set({ permission, error }),

  setInputs: (inputs) => {
    let devicesChanged = false
    set((state) => {
      const nextDevices: Record<string, MidiDeviceConfig> = { ...state.devices }
      for (const input of inputs) {
        const existing = nextDevices[input.id]
        if (!existing) {
          nextDevices[input.id] = {
            id: input.id,
            name: input.name,
            enabled: state.autoEnableNewDevices,
            channel: null,
            role: 'both',
            ...(input.virtual !== undefined ? { virtual: input.virtual } : {}),
          }
          devicesChanged = true
        } else if (existing.name !== input.name) {
          nextDevices[input.id] = { ...existing, name: input.name }
          devicesChanged = true
        }
      }
      return {
        inputs,
        devices: devicesChanged ? nextDevices : state.devices,
      }
    })
    if (devicesChanged) persist(get())
  },

  selectInput: (id) => {
    set((state) => {
      const nextDevices: Record<string, MidiDeviceConfig> = { ...state.devices }
      if (id === null) {
        for (const [devId, cfg] of Object.entries(nextDevices)) {
          if (!cfg.virtual) nextDevices[devId] = { ...cfg, enabled: true }
        }
        return {
          selectedInputId: null,
          autoEnableNewDevices: true,
          devices: nextDevices,
        }
      }
      for (const [devId, cfg] of Object.entries(nextDevices)) {
        if (!cfg.virtual) nextDevices[devId] = { ...cfg, enabled: devId === id }
      }
      if (!nextDevices[id]) {
        const match = state.inputs.find((i) => i.id === id)
        nextDevices[id] = {
          id,
          name: match?.name ?? id,
          enabled: true,
          channel: null,
          role: 'both',
        }
      }
      return {
        selectedInputId: id,
        autoEnableNewDevices: false,
        devices: nextDevices,
      }
    })
    persist(get())
  },

  setDeviceEnabled: (id, enabled) => {
    set((state) => {
      const existing =
        state.devices[id] ??
        (id === CAMERA_MIDI_DEVICE_ID
          ? defaultCameraDeviceConfig()
          : {
              id,
              name: state.inputs.find((i) => i.id === id)?.name ?? id,
              enabled,
              channel: null,
              role: 'both' as MidiDeviceRole,
            })
      const devices = { ...state.devices, [id]: { ...existing, enabled } }
      return {
        devices,
        selectedInputId: deriveSelectedInputId(devices, state.autoEnableNewDevices),
      }
    })
    persist(get())
  },

  setDeviceChannel: (id, channel) => {
    set((state) => {
      const existing = state.devices[id]
      if (!existing) return state
      const normalized = channel === null ? null : Math.min(15, Math.max(0, Math.trunc(channel)))
      return {
        devices: { ...state.devices, [id]: { ...existing, channel: normalized } },
      }
    })
    persist(get())
  },

  setDeviceRole: (id, role) => {
    set((state) => {
      const existing = state.devices[id]
      if (!existing) return state
      return {
        devices: { ...state.devices, [id]: { ...existing, role } },
      }
    })
    persist(get())
  },

  setDeviceCustomName: (id, customName) => {
    set((state) => {
      const existing = state.devices[id]
      if (!existing) return state
      const trimmed = customName.trim()
      const updated: MidiDeviceConfig = { ...existing }
      if (trimmed) {
        updated.customName = trimmed
      } else {
        delete updated.customName
      }
      return {
        devices: {
          ...state.devices,
          [id]: updated,
        },
      }
    })
    persist(get())
  },

  removeDisconnectedDevice: (id) => {
    set((state) => {
      if (id === CAMERA_MIDI_DEVICE_ID) return state
      if (state.inputs.some((i) => i.id === id)) return state
      const { [id]: _removed, ...rest } = state.devices
      return {
        devices: rest,
        selectedInputId: deriveSelectedInputId(rest, state.autoEnableNewDevices),
      }
    })
    persist(get())
  },

  ensureCameraDevice: () => {
    if (get().devices[CAMERA_MIDI_DEVICE_ID]) return
    set((state) => ({
      devices: {
        ...state.devices,
        [CAMERA_MIDI_DEVICE_ID]: defaultCameraDeviceConfig(),
      },
    }))
    persist(get())
  },

  setMappingDevice: (mappingId, deviceId) => {
    set((state) => ({
      mappings: state.mappings.map((m) => {
        if (m.id !== mappingId) return m
        const nextMatch: MidiMatch = {
          type: m.match.type,
          channel: m.match.channel,
          number: m.match.number,
          ...(deviceId ? { deviceId } : {}),
        }
        return { ...m, match: nextMatch }
      }),
    }))
    persist(get())
  },

  startLearn: (action) => {
    const previous = get().learning
    const next: MidiLearnTarget = { actionKey: computeActionKey(action), action }
    set({ learning: next })
    return previous && previous.actionKey !== next.actionKey ? previous : null
  },

  cancelLearn: (targetActionKey) => {
    const learning = get().learning
    if (!learning) return
    if (targetActionKey !== undefined && targetActionKey !== learning.actionKey) return
    set({ learning: null })
  },

  completeLearn: (match) => {
    const learning = get().learning
    if (!learning) return null
    const key = matchKey(match)
    let displaced: MidiMapping | null = null
    set((state) => {
      displaced =
        state.mappings.find(
          (m) => matchKey(m.match) === key && computeActionKey(m.action) !== learning.actionKey,
        ) ?? null
      const mappings = state.mappings
        .filter((m) => computeActionKey(m.action) !== learning.actionKey)
        .filter((m) => matchKey(m.match) !== key)
      mappings.push({ id: crypto.randomUUID(), match, action: learning.action })
      return { mappings, learning: null }
    })
    persist(get())
    return displaced
  },

  noteRelease: (mappingId) => {
    set((state) => ({
      mappings: state.mappings.map((m) => (m.id === mappingId ? { ...m, hasRelease: true } : m)),
    }))
    persist(get())
  },

  clearMapping: (id) => {
    set((state) => ({ mappings: state.mappings.filter((m) => m.id !== id) }))
    persist(get())
  },

  clearMappingForAction: (targetActionKey) => {
    set((state) => ({
      mappings: state.mappings.filter((m) => computeActionKey(m.action) !== targetActionKey),
    }))
    persist(get())
  },

  setLastMessage: (message) =>
    set((state) => ({
      lastMessage: message,
      deviceActivity: message.deviceId
        ? { ...state.deviceActivity, [message.deviceId]: message.timestamp ?? Date.now() }
        : state.deviceActivity,
    })),

  recordMonitorEntry: (message) =>
    set((state) => {
      if (state.monitorPaused) return state
      const deviceId = message.deviceId ?? 'unknown'
      const deviceName =
        message.deviceName ?? getDeviceDisplayName(state.devices, state.inputs, message.deviceId)
      const entry: MidiMonitorEntry = {
        id: nextMonitorId++,
        timestamp: message.timestamp ?? Date.now(),
        deviceId,
        deviceName,
        type: message.type,
        channel: message.channel,
        number: message.number,
        value: message.value,
      }
      const next = [entry, ...state.monitorEntries]
      if (next.length > MAX_MONITOR_ENTRIES) next.length = MAX_MONITOR_ENTRIES
      return { monitorEntries: next }
    }),

  setMonitorPaused: (monitorPaused) => set({ monitorPaused }),
  clearMonitor: () => set({ monitorEntries: [] }),

  resetAll: () => {
    set({ mappings: [] })
    persist(get())
  },
}))
