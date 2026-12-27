// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useGlobalMixerStore } from '../state/globalMixerStore'
import { useIOStore } from '../state/ioStore'
import { useGlobalMixerSync } from './useGlobalMixerSync'

const device = (label: string) => ({ deviceId: label, label, groupId: '' })

describe('useGlobalMixerSync mixer', () => {
  it('sends everything once, then only the value that changed, without a render', () => {
    useGlobalMixerStore.getState().reset()
    const rig = { setGlobalMixerChannelLevel: vi.fn(), setGlobalMixerChannelPan: vi.fn() }
    let renders = 0
    renderHook(() => {
      renders++
      useGlobalMixerSync(rig)
    })
    expect(rig.setGlobalMixerChannelLevel).toHaveBeenCalledTimes(4)
    const before = renders
    act(() => useGlobalMixerStore.getState().setChannelLevel('player', 0.3))
    expect(rig.setGlobalMixerChannelLevel).toHaveBeenCalledTimes(5)
    expect(rig.setGlobalMixerChannelLevel).toHaveBeenLastCalledWith(2, 0.3)
    expect(rig.setGlobalMixerChannelPan).toHaveBeenCalledTimes(4)
    expect(renders).toBe(before)
  })

  it('sends the limiter off at first, then each time it is switched', () => {
    useGlobalMixerStore.getState().reset()
    const rig = { setGlobalMixerLimiter: vi.fn(), setGlobalMixerMasterMute: vi.fn() }
    renderHook(() => useGlobalMixerSync(rig))
    act(() => useGlobalMixerStore.getState().setLimiter(true))
    act(() => useGlobalMixerStore.getState().setMasterLevel(0.5))
    act(() => useGlobalMixerStore.getState().reset())
    expect(rig.setGlobalMixerLimiter.mock.calls).toEqual([[false], [true], [false]])
    expect(rig.setGlobalMixerMasterMute).toHaveBeenCalledTimes(1)
  })
})

describe('useGlobalMixerSync rails', () => {
  it('sends every port once, then only a changed one, and nothing for the Trim knob', () => {
    useIOStore.setState({
      inputGain: 1,
      railInputs: [
        { port: 0, channel: 'l', label: '', trim: 1, muted: false },
        { port: 1, channel: 'l', label: '', trim: 1, muted: false },
      ],
    })
    const rig = { setRailInputConfig: vi.fn(), setRailOutputConfig: vi.fn() }
    let renders = 0
    const { unmount } = renderHook(() => {
      renders++
      useGlobalMixerSync(rig)
    })
    expect(rig.setRailInputConfig).toHaveBeenCalledTimes(4)
    expect(rig.setRailOutputConfig).toHaveBeenCalledTimes(4)
    act(() => useIOStore.getState().setInputGain(0.4))
    expect(rig.setRailInputConfig).toHaveBeenCalledTimes(4)
    act(() => useIOStore.getState().updateRailInput(1, { trim: 0.5 }))
    expect(rig.setRailInputConfig).toHaveBeenCalledTimes(5)
    expect(rig.setRailInputConfig).toHaveBeenLastCalledWith(1, expect.any(Number), 0.5, false)
    act(() => useIOStore.getState().removeRailInput(1))
    expect(rig.setRailInputConfig).toHaveBeenLastCalledWith(1, 0, 1, false)
    expect(rig.setRailOutputConfig).toHaveBeenCalledTimes(4)
    act(() => useIOStore.getState().updateRailOutput(0, { lowLatency: true }))
    expect(rig.setRailOutputConfig).toHaveBeenCalledTimes(5)
    expect(rig.setRailOutputConfig).toHaveBeenLastCalledWith(0, 0, 1, false, true)
    act(() => useIOStore.getState().updateRailOutput(0, { lowLatency: false }))
    expect(renders).toBe(1)
    unmount()
  })
})

describe('useGlobalMixerSync live state', () => {
  beforeEach(() => {
    useIOStore.setState({
      tunerInputPort: 0,
      inputDeviceId: '',
      outputDeviceId: '',
      inputDevices: [],
      outputDevices: [],
      micFeedbackAckedPairs: [],
    })
  })

  it('sends the DI target only while a DI take plays', () => {
    const rig = { setRailLiveState: vi.fn() }
    useIOStore.setState({ tunerInputPort: 1 })
    const { rerender } = renderHook(({ di }) => useGlobalMixerSync(rig, di), {
      initialProps: { di: false },
    })
    expect(rig.setRailLiveState).toHaveBeenLastCalledWith(-1, false, 1)
    rerender({ di: true })
    expect(rig.setRailLiveState).toHaveBeenLastCalledWith(1, false, 1)
  })

  it('mutes IN 2-4 while the built-in mic guard holds', () => {
    const rig = { setRailLiveState: vi.fn() }
    renderHook(() => useGlobalMixerSync(rig))
    act(() =>
      useIOStore.setState({
        inputDevices: [device('MacBook Pro Microphone')],
        outputDevices: [device('MacBook Pro Speakers')],
      }),
    )
    expect(rig.setRailLiveState).toHaveBeenLastCalledWith(-1, true, 0)
  })
})
