// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useGraphStore } from '../../../state/graphStore'
import { PresetSceneBar } from './PresetSceneBar'

const store = () => useGraphStore.getState()

describe('PresetSceneBar', () => {
  beforeEach(() => {
    store().loadGraph([], [], 1, false)
  })
  afterEach(() => {
    cleanup()
    store().loadGraph([], [], 1, false)
  })

  it('selects a scene and marks it for assistive technology', () => {
    render(<PresetSceneBar />)
    fireEvent.click(screen.getByRole('button', { name: '3 Scene 3' }))
    expect(store().activeScene).toBe(2)
    expect(screen.getByRole('button', { name: '3 Scene 3' }).getAttribute('aria-pressed')).toBe(
      'true',
    )
  })

  it("shows numbers on the buttons and the current scene's name beside them", () => {
    render(<PresetSceneBar />)
    fireEvent.contextMenu(screen.getByRole('button', { name: '2 Scene 2' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Name and level' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Scene name' }), {
      target: { value: 'Lead' },
    })
    const level = screen.getByRole('slider', { name: 'Level' })
    expect(level.getAttribute('aria-valuenow')).toBe('0')
    fireEvent.keyDown(level, { key: 'End' })
    expect(store().scenes![1]!.level).toBeCloseTo(10 ** (12 / 20))
    fireEvent.doubleClick(level)
    expect(store().scenes![1]!.level).toBe(1)
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(store().scenes![1]).toMatchObject({ name: 'Lead' })
    const button = screen.getByRole('button', { name: '2 Lead' })
    expect(button.textContent).toBe('2')
    expect(screen.getByLabelText('Current scene: Scene 1')).toBeTruthy()
    fireEvent.click(button)
    expect(screen.getByLabelText('Current scene: Lead').textContent).toBe('Lead')
  })

  it('copies one scene over another', () => {
    const id = store().addBlock('compressor', 0, 0)
    store().setBlockParams(id, { threshold: -30 })
    render(<PresetSceneBar />)
    fireEvent.contextMenu(screen.getByRole('button', { name: '1 Scene 1' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy scene' }))
    fireEvent.contextMenu(screen.getByRole('button', { name: '5 Scene 5' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Paste scene' }))
    fireEvent.click(screen.getByRole('button', { name: '5 Scene 5' }))
    expect(store().blocks[0]).toMatchObject({ bypass: false, params: { threshold: -30 } })
  })
})
