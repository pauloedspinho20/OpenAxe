// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Toaster } from '@openaxe/ui'
import { setPresetScenesForTests } from '../../../config/presetScenes'
import { useGraphStore } from '../../../state/graphStore'
import { offerBypassInOtherScenes, removeBlockFromPreset } from '../sceneBlockMessages'
import { CopyToScenesDialog, useCopyToScenes } from './CopyToScenesDialog'

const store = () => useGraphStore.getState()
const button = (name: string) => screen.getByRole('button', { name })

beforeEach(() => {
  setPresetScenesForTests(true)
  store().loadGraph([], [], 1, false)
})
afterEach(() => {
  cleanup()
  setPresetScenesForTests(false)
  store().loadGraph([], [], 1, false)
})

describe('CopyToScenesDialog', () => {
  it('copies to the chosen scenes and leaves their bypass alone', () => {
    const id = store().addBlock('compressor', 0, 0)
    store().setBlockParams(id, { threshold: -30 })
    render(<CopyToScenesDialog />)
    act(() => useCopyToScenes.setState({ blockId: id }))
    expect(screen.queryByRole('button', { name: 'Scene 1' })).toBeNull()
    expect((button('Copy') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(button('Scene 3'))
    fireEvent.click(button('Copy'))
    expect(store().scenes![2]!.blocks[id]).toMatchObject({
      bypass: true,
      params: { threshold: -30 },
    })
    expect(store().scenes![3]!.blocks[id]!.params.threshold).toBeUndefined()
    expect(useCopyToScenes.getState().blockId).toBeNull()
  })

  it('copies bypass too when asked, to all scenes', () => {
    const id = store().addBlock('compressor', 0, 0)
    render(<CopyToScenesDialog />)
    act(() => useCopyToScenes.setState({ blockId: id }))
    fireEvent.click(button('All'))
    fireEvent.click(button('Include bypass'))
    fireEvent.click(button('Copy'))
    expect(
      store()
        .scenes!.slice(1)
        .every((s) => s.blocks[id]!.bypass === false),
    ).toBe(true)
  })
})

describe('messages about other scenes', () => {
  it('names the other scenes a removed block was on in', () => {
    const id = store().addBlock('compressor', 0, 0)
    store().updateScene(4, { name: 'Solo' })
    store().copyBlockToScenes(id, [1, 4], true)
    render(<Toaster />)
    act(() => removeBlockFromPreset(id))
    expect(store().blocks).toEqual([])
    expect(screen.getByText('It was also on in Scene 2 and Solo.')).toBeTruthy()
  })

  it('offers to bypass a second amp elsewhere, but not a first one or its cab', () => {
    render(<Toaster />)
    const offer = () => screen.queryByRole('button', { name: 'Bypass in other scenes' })
    const add = (kind: 'amp' | 'cab', col: number) => {
      const id = store().addBlock(kind, 0, col)
      act(() => offerBypassInOtherScenes(id, kind))
      return id
    }
    add('amp', 0)
    add('cab', 1)
    expect(offer()).toBeNull()
    const id = add('amp', 2)
    fireEvent.click(offer()!)
    expect(store().blocks.find((b) => b.id === id)!.bypass ?? false).toBe(false)
    expect(
      store()
        .scenes!.slice(1)
        .every((s) => s.blocks[id]!.bypass),
    ).toBe(true)
  })
})
