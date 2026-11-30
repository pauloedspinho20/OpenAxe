import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  COALESCE_MS,
  redoVisuals,
  resetVisualsHistoryForTests,
  undoVisuals,
  useVisualsHistory,
} from './visualsHistory'
import { useVisualsStore } from './visualsStore'

const fov = () => useVisualsStore.getState().scenes.s?.params.fov

describe('visuals undo/redo', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    useVisualsStore.setState({ scenes: {}, presets: {}, activePreset: {}, midi: [] })
    resetVisualsHistoryForTests()
  })
  afterEach(() => vi.useRealTimers())

  it('coalesces a burst of edits into one step and restores the prior value', () => {
    const { setParam } = useVisualsStore.getState()
    setParam('s', 'fov', 10)
    vi.advanceTimersByTime(COALESCE_MS + 1)
    setParam('s', 'fov', 20)
    setParam('s', 'fov', 30)
    expect(useVisualsHistory.getState().canUndo).toBe(true)

    undoVisuals()
    expect(fov()).toBe(10)
    expect(useVisualsHistory.getState().canRedo).toBe(true)
    undoVisuals()
    expect(fov()).toBeUndefined()
    expect(useVisualsHistory.getState().canUndo).toBe(false)

    redoVisuals()
    redoVisuals()
    expect(fov()).toBe(30)
  })

  it('does not record its own restores and clears redo on a new edit', () => {
    const { setParam } = useVisualsStore.getState()
    setParam('s', 'fov', 10)
    vi.advanceTimersByTime(COALESCE_MS + 1)
    undoVisuals()
    vi.advanceTimersByTime(COALESCE_MS + 1)
    expect(useVisualsHistory.getState().canUndo).toBe(false)
    setParam('s', 'fov', 5)
    vi.advanceTimersByTime(COALESCE_MS + 1)
    expect(useVisualsHistory.getState().canRedo).toBe(false)
  })

  it('ignores view-state changes such as panel visibility', () => {
    useVisualsStore.getState().setPanelOpen(false)
    expect(useVisualsHistory.getState().canUndo).toBe(false)
  })
})
