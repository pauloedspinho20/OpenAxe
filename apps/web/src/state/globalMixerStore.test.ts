import { beforeEach, describe, expect, it } from 'vitest'
import { hasGlobalMixerAlert, useGlobalMixerStore } from './globalMixerStore'
import { useIOStore } from './ioStore'
import { canConnect } from '../engine/graphValidation'
import { IN_RAIL, OUT_RAIL, jack } from '../engine/gridConfig'
import { channelModeToHwCode, channelModeUsedChannels } from './channelRouting'

describe('globalMixerStore (#700)', () => {
  beforeEach(() => {
    useGlobalMixerStore.getState().reset()
    useGlobalMixerStore.getState().close()
  })

  it('toggles open state and updates channel & master controls with clamping', () => {
    const store = useGlobalMixerStore.getState()
    expect(store.isOpen).toBe(false)
    store.toggle()
    expect(useGlobalMixerStore.getState().isOpen).toBe(true)

    store.setChannelLevel('rig', 2.5)
    expect(useGlobalMixerStore.getState().channels.rig.level).toBe(1.5)

    store.setChannelPan('metronome', -2)
    expect(useGlobalMixerStore.getState().channels.metronome.pan).toBe(-1)

    store.setChannelOutputPort('metronome', 2)
    expect(useGlobalMixerStore.getState().channels.metronome.outputPort).toBe(2)

    store.setChannelOutputPort('player', 99)
    expect(useGlobalMixerStore.getState().channels.player.outputPort).toBe(3)

    expect(hasGlobalMixerAlert(useGlobalMixerStore.getState())).toBe(false)
    store.setChannelSolo('metronome', true)
    expect(hasGlobalMixerAlert(useGlobalMixerStore.getState())).toBe(true)

    store.reset()
    expect(useGlobalMixerStore.getState().channels.metronome.solo).toBe(false)
    expect(useGlobalMixerStore.getState().channels.metronome.outputPort).toBe(0)
    expect(hasGlobalMixerAlert(useGlobalMixerStore.getState())).toBe(false)
  })
})

describe('multi-I/O rail ports & validation (#697, 4x10)', () => {
  beforeEach(() => {
    useIOStore.setState({
      inputChannel: 'l',
      outputChannel: 'stereo',
      inputGain: 1,
      railInputs: [{ port: 0, channel: 'l', label: '', trim: 1, muted: false }],
      railOutputs: [{ port: 0, channel: 'stereo', label: '', level: 1, muted: false }],
      tunerInputPort: 0,
      maxInputChannels: 4,
      maxOutputChannels: 4,
    })
  })

  it('allows IN:0..3 and OUT:0..3 and rejects port 4', () => {
    const blocks = new Map([['b1', { id: 'b1', kind: 'cab' as const, col: 1 }]])
    expect(canConnect(blocks, [], jack(IN_RAIL, 0), jack('b1', 0)).ok).toBe(true)
    expect(canConnect(blocks, [], jack(IN_RAIL, 3), jack('b1', 0)).ok).toBe(true)
    expect(canConnect(blocks, [], jack(IN_RAIL, 4), jack('b1', 0)).ok).toBe(false)
    expect(canConnect(blocks, [], jack('b1', 0), jack(OUT_RAIL, 0)).ok).toBe(true)
    expect(canConnect(blocks, [], jack('b1', 0), jack(OUT_RAIL, 3)).ok).toBe(true)
    expect(canConnect(blocks, [], jack('b1', 0), jack(OUT_RAIL, 4)).ok).toBe(false)
  })

  it('adds up to 4 rail inputs/outputs and keeps port 0 synced', () => {
    const io = useIOStore.getState()
    io.addRailInput()
    io.addRailInput()
    io.addRailInput()
    io.addRailInput() // capped at 4
    expect(useIOStore.getState().railInputs.length).toBe(4)

    io.addRailOutput()
    io.addRailOutput()
    io.addRailOutput()
    io.addRailOutput() // capped at 4
    expect(useIOStore.getState().railOutputs.length).toBe(4)

    io.updateRailInput(0, { channel: 'r', trim: 0.75 })
    expect(useIOStore.getState().inputChannel).toBe('r')
    expect(useIOStore.getState().inputGain).toBe(0.75)

    io.removeRailInput(0) // port 0 cannot be removed
    expect(useIOStore.getState().railInputs.some((p) => p.port === 0)).toBe(true)

    expect(channelModeToHwCode('l')).toBe(1)
    expect(channelModeToHwCode('ch3')).toBe(3)
    expect(channelModeToHwCode('pair3-4')).toBe(103)
    expect(channelModeUsedChannels('pair3-4')).toEqual([3, 4])
  })
})
