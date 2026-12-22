// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { setPresetScenesForTests } from '../../../config/presetScenes'
import { useGraphStore } from '../../../state/graphStore'
import { PresetSceneBar } from './PresetSceneBar'

const store = () => useGraphStore.getState()

describe('PresetSceneBar', () => {
  beforeEach(() => {
    setPresetScenesForTests(true)
    store().loadGraph([], [], 1, false)
  })
  afterEach(() => {
    cleanup()
    setPresetScenesForTests(false)
    store().loadGraph([], [], 1, false)
  })

  it('shows nothing while scenes are off', () => {
    setPresetScenesForTests(false)
    store().loadGraph([], [], 1, false)
    const { container } = render(<PresetSceneBar />)
    expect(container.innerHTML).toBe('')
  })

  it('selects a scene and marks it for assistive technology', () => {
    render(<PresetSceneBar />)
    fireEvent.click(screen.getByRole('button', { name: '3 Scene 3' }))
    expect(store().activeScene).toBe(2)
    expect(screen.getByRole('button', { name: '3 Scene 3' }).getAttribute('aria-pressed')).toBe(
      'true',
    )
  })

  it('renames and colours a scene', () => {
    render(<PresetSceneBar />)
    fireEvent.contextMenu(screen.getByRole('button', { name: '2 Scene 2' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Name, colour and level' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Scene name' }), {
      target: { value: 'Lead' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'blue' }))
    expect(store().scenes![1]).toMatchObject({ name: 'Lead', color: 'blue' })
    expect(screen.getByText('2 Lead')).toBeTruthy()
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
