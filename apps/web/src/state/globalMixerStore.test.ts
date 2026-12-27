// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { hasGlobalMixerAlert, playerEmbedGain, useGlobalMixerStore } from './globalMixerStore'
import { useIOStore } from './ioStore'
import { useTempoStore } from './tempoStore'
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

describe('metronome level and cue buses', () => {
  beforeEach(() => {
    useGlobalMixerStore.getState().reset()
  })

  const level = () => useGlobalMixerStore.getState().channels.metronome.level

  it('keeps the mixer fader and the tempo menu volume the same', () => {
    expect(level()).toBe(useTempoStore.getState().metronomeVolume)

    useTempoStore.getState().setMetronomeVolume(0.1)
    expect(level()).toBe(0.1)

    useGlobalMixerStore.getState().setChannelLevel('metronome', 1.3)
    expect(level()).toBe(1.3)
    expect(useTempoStore.getState().metronomeVolume).toBe(1)

    useGlobalMixerStore.getState().reset()
    expect(level()).toBe(0.5)
    expect(useTempoStore.getState().metronomeVolume).toBe(0.5)
  })

  it('applies the PLAYER and master strips to embed volume', () => {
    const s = () => useGlobalMixerStore.getState()
    expect(playerEmbedGain(s())).toBe(1)
    s().setChannelLevel('player', 0.5)
    s().setMasterLevel(0.5)
    expect(playerEmbedGain(s())).toBe(0.25)
    s().setChannelSolo('tabs', true)
    expect(playerEmbedGain(s())).toBe(0)
    s().setChannelSolo('player', true)
    expect(playerEmbedGain(s())).toBe(0.25)
    s().setMasterMute(true)
    expect(playerEmbedGain(s())).toBe(0)
  })

  it('moves a cue bus to OUT 1 when its output is removed', () => {
    useIOStore.getState().addRailOutput()
    useGlobalMixerStore.getState().setChannelOutputPort('metronome', 1)
    useIOStore.getState().removeRailOutput(1)
    expect(useGlobalMixerStore.getState().channels.metronome.outputPort).toBe(0)
  })

  it('keeps the limiter across a reload, and off for a mixer saved before it', async () => {
    const load = async (master: object) => {
      localStorage.setItem(
        'openaxe:global-mixer',
        JSON.stringify({ state: { master }, version: 0 }),
      )
      vi.resetModules()
      return (await import('./globalMixerStore')).useGlobalMixerStore.getState().master
    }
    expect(await load({ level: 0.5, mute: false, limiter: true })).toEqual({
      level: 0.5,
      mute: false,
      limiter: true,
    })
    expect((await load({ level: 0.5, mute: false })).limiter).toBe(false)
    localStorage.clear()
  })

  it('uses the saved tempo volume on first load', async () => {
    localStorage.clear()
    localStorage.setItem(
      'openaxe:tempo',
      JSON.stringify({ state: { metronomeVolume: 0.2 }, version: 0 }),
    )
    vi.resetModules()
    const fresh = await import('./globalMixerStore')
    expect(fresh.useGlobalMixerStore.getState().channels.metronome.level).toBe(0.2)
    localStorage.clear()
  })
})

describe('multi-I/O rail ports & validation (#697, 4x10)', () => {
  beforeEach(() => {
    useIOStore.setState({
      inputChannel: 'l',
      outputChannel: 'stereo',
      inputGain: 1,
      railInputs: [{ port: 0, channel: 'l', label: '', trim: 1, muted: false }],
      railOutputs: [
        { port: 0, channel: 'stereo', label: '', level: 1, muted: false, lowLatency: false },
      ],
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
