// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

const nav = vi.hoisted(() => ({
  selectPresetScene: vi.fn(),
  stepPresetScene: vi.fn(),
  goToPreset: vi.fn(),
  nextPreset: vi.fn(),
  prevPreset: vi.fn(),
}))
vi.mock('../scenes/sceneNavigator', () => ({ SceneNavigator: nav }))

const { executeMidiAction, executeMidiParamAction } = await import('./dispatch')
const { useGraphStore } = await import('../state/graphStore')

describe('executeMidiAction', () => {
  it('selects and steps scenes for the slot actions', () => {
    executeMidiAction({ kind: 'slot', slot: 3 })
    expect(nav.selectPresetScene.mock.lastCall?.[0]).toBe(3)
    executeMidiAction({ kind: 'nextSlot' })
    expect(nav.stepPresetScene.mock.lastCall?.[0]).toBe(1)
    executeMidiAction({ kind: 'prevSlot' })
    expect(nav.stepPresetScene.mock.lastCall?.[0]).toBe(-1)
  })

  it('selects and steps presets for the scene actions', () => {
    executeMidiAction({ kind: 'scene', scene: 12 })
    expect(nav.goToPreset.mock.lastCall?.[0]).toBe(12)
    executeMidiAction({ kind: 'nextScene' })
    expect(nav.nextPreset).toHaveBeenCalledTimes(1)
    executeMidiAction({ kind: 'prevScene' })
    expect(nav.prevPreset).toHaveBeenCalledTimes(1)
  })
})

describe('executeMidiParamAction', () => {
  it('writes the CC value through to the mapped param', () => {
    useGraphStore.setState({
      blocks: [{ id: 'b1', kind: 'chorus', row: 0, col: 0, params: {} }],
      edges: [],
    })
    expect(executeMidiParamAction('b1', 'mix', 127)).toBe(true)
    expect(useGraphStore.getState().blocks.find((b) => b.id === 'b1')?.params).toEqual({
      mix: 1,
    })
  })

  it('returns false for an orphaned target instead of throwing', () => {
    useGraphStore.setState({ blocks: [], edges: [] })
    expect(executeMidiParamAction('gone', 'mix', 64)).toBe(false)
  })
})
