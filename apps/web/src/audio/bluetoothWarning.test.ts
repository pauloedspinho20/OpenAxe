import { describe, expect, it } from 'vitest'
import { bluetoothOutputLabel, isBluetoothDeviceLabel } from './bluetoothWarning'
import type { IODevice } from '../state/ioStore'

const dev = (deviceId: string, label: string, isDefault = false): IODevice => ({
  deviceId,
  label,
  groupId: 'AAudio',
  isDefault,
})

describe('bluetoothWarning', () => {
  it('recognizes Bluetooth output labels', () => {
    expect(isBluetoothDeviceLabel('Bluetooth — WH-1000XM5')).toBe(true)
    expect(isBluetoothDeviceLabel('Bluetooth LE — Pixel Buds')).toBe(true)
    expect(isBluetoothDeviceLabel('AirPods Pro')).toBe(true)
    expect(isBluetoothDeviceLabel('Bluetooth Hearing Aid')).toBe(true)
  })

  it('ignores wired, USB, and built-in outputs', () => {
    expect(isBluetoothDeviceLabel('USB Audio — Focusrite Scarlett 2i2')).toBe(false)
    expect(isBluetoothDeviceLabel('Wired Headphones')).toBe(false)
    expect(isBluetoothDeviceLabel('Built-in Speaker')).toBe(false)
    expect(isBluetoothDeviceLabel('')).toBe(false)
  })

  it('resolves the active output device and returns its label when Bluetooth', () => {
    const devices = [
      dev('1', 'Built-in Speaker', false),
      dev('2', 'Bluetooth — WH-1000XM5', true),
      dev('3', 'USB Audio — Scarlett 2i2', false),
    ]
    expect(bluetoothOutputLabel({ outputDeviceId: '', outputDevices: devices })).toBe(
      'Bluetooth — WH-1000XM5',
    )
    expect(bluetoothOutputLabel({ outputDeviceId: '3', outputDevices: devices })).toBeNull()
    expect(bluetoothOutputLabel({ outputDeviceId: '2', outputDevices: devices })).toBe(
      'Bluetooth — WH-1000XM5',
    )
  })
})
