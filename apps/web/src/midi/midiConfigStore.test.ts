import { beforeEach, describe, expect, it } from 'vitest'
import { clearStore, STORE_RIG_MIDI } from '../storage/db'
import { kvPut } from '../storage/kv'
import {
  DEFAULT_MIDI_CONFIG,
  clearMidiConfig,
  loadMidiConfig,
  saveMidiConfig,
  type MidiConfig,
} from './midiConfigStore'

beforeEach(async () => {
  await clearStore(STORE_RIG_MIDI)
})

describe('midiConfigStore', () => {
  it('returns the default config when nothing has been saved', async () => {
    expect(await loadMidiConfig()).toEqual(DEFAULT_MIDI_CONFIG)
  })

  it('round-trips a v3 config', async () => {
    const config: MidiConfig = {
      id: 'midi-config',
      version: 3,
      selectedInputId: 'in-1',
      autoEnableNewDevices: false,
      devices: {
        'in-1': {
          id: 'in-1',
          name: 'Foot Pedal',
          enabled: true,
          channel: 0,
          role: 'rig',
        },
      },
      mappings: [
        {
          id: 'm1',
          match: { type: 'pc', channel: 0, number: 0, deviceId: 'in-1' },
          action: { kind: 'slot', slot: 0 },
        },
      ],
    }
    await saveMidiConfig(config)
    expect(await loadMidiConfig()).toEqual(config)
  })

  it('migrates a v1 row (predates knob mappings) to v3 on load', async () => {
    await kvPut(STORE_RIG_MIDI, {
      id: 'midi-config',
      version: 1,
      selectedInputId: null,
      mappings: [],
    })
    expect(await loadMidiConfig()).toEqual({ ...DEFAULT_MIDI_CONFIG })
  })

  it('migrates a v2 row with a specific selectedInputId to v3 without changing behavior', async () => {
    await kvPut(STORE_RIG_MIDI, {
      id: 'midi-config',
      version: 2,
      selectedInputId: 'pedal-1',
      mappings: [
        {
          id: 'm1',
          match: { type: 'cc', channel: 0, number: 20 },
          action: { kind: 'slot', slot: 1 },
        },
      ],
    })
    const loaded = await loadMidiConfig()
    expect(loaded.version).toBe(3)
    expect(loaded.autoEnableNewDevices).toBe(false)
    expect(loaded.devices['pedal-1']).toEqual({
      id: 'pedal-1',
      name: 'pedal-1',
      enabled: true,
      channel: null,
      role: 'both',
    })
    expect(loaded.mappings[0]?.match.deviceId).toBeUndefined()
  })

  it('clearMidiConfig restores the default on next load', async () => {
    await saveMidiConfig({ ...DEFAULT_MIDI_CONFIG, selectedInputId: 'in-1' })
    await clearMidiConfig()
    expect(await loadMidiConfig()).toEqual(DEFAULT_MIDI_CONFIG)
  })
})
