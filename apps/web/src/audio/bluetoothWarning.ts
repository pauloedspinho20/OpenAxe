/**
 * Bluetooth audio output latency warning (issue #562).
 *
 * Bluetooth audio (A2DP, SCO, LE Audio) adds ~150 ms or more of round-trip
 * latency, making live guitar monitoring feel sluggish. This module spots a
 * Bluetooth output from device names so PowerGate and Audio Settings can warn
 * the player and recommend a USB audio interface or wired headphones.
 */
import type { IODevice } from '../state/ioStore'
import { normalizeDeviceLabel, resolveDevice } from './micFeedbackGuard'

const BLUETOOTH_PATTERN = /\bbluetooth\b|airpods|galaxy buds|\bbuds\b|hearing aid|\bbt\b/i

export function isBluetoothDeviceLabel(label: string): boolean {
  const name = normalizeDeviceLabel(label)
  return name !== '' && BLUETOOTH_PATTERN.test(name)
}

export interface BluetoothOutputState {
  outputDeviceId: string
  outputDevices: IODevice[]
}

/** Returns the active Bluetooth output label, or null when output is wired/built-in/unknown. */
export function bluetoothOutputLabel(state: BluetoothOutputState): string | null {
  const output = resolveDevice(state.outputDeviceId, state.outputDevices)
  if (!output || !isBluetoothDeviceLabel(output.label)) return null
  return normalizeDeviceLabel(output.label)
}
