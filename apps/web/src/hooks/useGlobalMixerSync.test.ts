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
