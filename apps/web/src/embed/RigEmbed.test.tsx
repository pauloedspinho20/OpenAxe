// @vitest-environment jsdom
import { createRef } from 'react'
import { act, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { AllScenesLabel } from '@/components/scenes/AllScenesLabel/AllScenesLabel'
import { useGraphStore } from '@/state/graphStore'
import { DI_SAMPLES } from '@/diSamples'
import { removeBlockFromPreset } from '@/components/grid/sceneBlockMessages'
import { DEMO_RIG } from './demoRig'
import { RigEmbed, type RigEmbedHandle } from './RigEmbed'

const engine = {
  status: 'off' as 'off' | 'starting' | 'ready' | 'error',
  error: null as string | null,
  powerOn: vi.fn(async () => {}),
  powerOff: vi.fn(async () => {}),
  playDI: vi.fn(async () => {}),
  stopDI: vi.fn(),
}

vi.mock('@/hooks/useAudioEngine', () => ({ useAudioEngine: () => engine }))
vi.mock('@/hooks/useAudioIO', () => ({ useAudioIO: () => ({ outputSelectionSupported: true }) }))
// The real grid is covered by its own tests; here only the embed's wiring matters.
vi.mock('@/components/grid/GridEditor/GridEditor', () => ({ GridEditor: () => null }))

describe('RigEmbed', () => {
  beforeEach(() => {
    engine.status = 'off'
    engine.error = null
    vi.clearAllMocks()
    useGraphStore.getState().loadGraph([], [], 1, false)
  })

  it('starts from the demo chain when the grid is empty', () => {
    render(<RigEmbed />)
    expect(useGraphStore.getState().blocks.map((b) => b.kind)).toEqual(
      DEMO_RIG.blocks.map((b) => b.kind),
    )
  })

  it('keeps a rig that is already on the grid', () => {
    useGraphStore.getState().addBlock('reverb', 2, 3)
    render(<RigEmbed />)
    expect(useGraphStore.getState().blocks).toHaveLength(1)
  })

  it('says nothing about scenes, which it cannot change', () => {
    render(<RigEmbed />)
    const { container } = render(<AllScenesLabel />)
    expect(container.innerHTML).toBe('')
    act(() => removeBlockFromPreset(useGraphStore.getState().blocks[0]!.id))
    expect(document.body.textContent).not.toMatch(/scene/i)
  })

  it('powers on with live input for Play', () => {
    const ref = createRef<RigEmbedHandle>()
    render(<RigEmbed ref={ref} />)
    act(() => ref.current!.start('live'))
    expect(engine.powerOn).toHaveBeenCalledWith(undefined)
    expect(engine.playDI).not.toHaveBeenCalled()
  })

  it('powers on silently for DI, then plays the first loop once ready', () => {
    const ref = createRef<RigEmbedHandle>()
    const { rerender } = render(<RigEmbed ref={ref} />)
    act(() => ref.current!.start('di'))
    expect(engine.powerOn).toHaveBeenCalledWith({ noSound: true })
    engine.status = 'ready'
    rerender(<RigEmbed ref={ref} />)
    expect(engine.playDI).toHaveBeenCalledWith(DI_SAMPLES[0]!.id)
  })

  it('reports status changes and resets to the demo chain', () => {
    const onStatus = vi.fn()
    const ref = createRef<RigEmbedHandle>()
    const { rerender } = render(<RigEmbed ref={ref} onStatusChange={onStatus} />)
    expect(onStatus).toHaveBeenLastCalledWith('off', null)
    engine.status = 'error'
    engine.error = 'no device'
    rerender(<RigEmbed ref={ref} onStatusChange={onStatus} />)
    expect(onStatus).toHaveBeenLastCalledWith('error', 'no device')

    useGraphStore.getState().loadGraph([], [], 1, false)
    act(() => ref.current!.reset())
    expect(useGraphStore.getState().blocks).toHaveLength(DEMO_RIG.blocks.length)
  })

  it('frees the audio device on unmount', () => {
    const { unmount } = render(<RigEmbed />)
    unmount()
    expect(engine.powerOff).toHaveBeenCalled()
  })
})
