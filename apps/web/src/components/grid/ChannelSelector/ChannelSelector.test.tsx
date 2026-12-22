import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BlockAssets } from '../../../engine/BlockAssets'
import type { PresetRig } from '../../../presets/types'
import { useGraphStore } from '../../../state/graphStore'
import { sceneUi } from '../../../state/sceneUi'
import { CopyToScenesDialog } from '../CopyToScenesDialog/CopyToScenesDialog'
import { ChannelSelector } from './ChannelSelector'
import { cardLetter, scenesText } from './channelText'

const store = useGraphStore.getState
let id = ''
let assets: BlockAssets
let rig: PresetRig

beforeEach(() => {
  store().loadGraph([], [], 1, false, { hasChannels: true })
  id = store().addBlock('amp', 0, 0)
  assets = new BlockAssets()
  assets.set({ id: 'one', name: 'Clean Amp', state: 'loaded' }, 0)
  const block = { id, kind: 'amp', assets, unloadModel: () => Promise.resolve() }
  rig = {
    getBlock: () => block,
    listBlockIds: () => [id],
    scenes: { setChannelLoading: vi.fn() },
  } as unknown as PresetRig
})
afterEach(() => {
  cleanup()
  sceneUi.visible = true
})

const context = {} as AudioContext
const show = (variant: 'letters' | 'list' = 'list') =>
  render(
    <>
      <ChannelSelector blockId={id} rig={rig} context={context} variant={variant} />
      <CopyToScenesDialog />
    </>,
  )
const button = (name: RegExp) => screen.getByRole('button', { name })

describe('ChannelSelector', () => {
  it('names each channel, its model and its scenes, for a screen reader too', () => {
    show()
    expect(button(/^Channel A, Clean Amp, All scenes$/)).toHaveAttribute('aria-pressed', 'true')
    for (const letter of ['B', 'C', 'D']) {
      expect(button(new RegExp(`^Channel ${letter}, empty$`))).toBeInTheDocument()
    }
    expect(screen.getAllByText('Empty')).toHaveLength(3)
  })

  it('puts the current scene on another channel, and leaves the rest', () => {
    show('letters')
    fireEvent.click(button(/^Channel B, empty$/))
    expect(store().blocks[0]!.channel).toBe(1)
    expect(button(/^Channel B, .*Scene 1$/)).toHaveAttribute('aria-pressed', 'true')
    expect(button(/^Channel A, .*Scenes 2, 3, 4, 5, 6, 7, 8$/)).toBeInTheDocument()
  })

  it('says when a model is missing or still loading', () => {
    assets.set({ id: 'x', name: 'Gone Amp', state: 'missing' }, 0)
    store().selectChannel(id, 1)
    assets.set({ id: 'y', name: 'Late Amp', state: 'waiting' }, 1)
    show()
    expect(screen.getByText('Gone Amp (not on this device)')).toBeInTheDocument()
    expect(screen.getByText('Late Amp (loading)')).toBeInTheDocument()
  })

  it('will not clear a channel in use, and clears one that is not', () => {
    store().selectChannel(id, 1)
    store().selectChannel(id, 0)
    show()
    fireEvent.click(button(/^Channel A actions$/))
    expect(screen.getByRole('menuitem', { name: 'Clear A (in use)' })).toBeDisabled()
    expect(screen.getByRole('menuitem', { name: 'Clear A (in use)' })).toHaveAttribute(
      'title',
      'Used by all scenes',
    )
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.click(button(/^Channel B actions$/))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Clear B' }))
    expect(store().blocks[0]!.channels![1]).toBeNull()
    expect(button(/^Channel B, empty$/)).toBeInTheDocument()
  })

  it('pastes only into the block it was copied from', () => {
    store().setBlockParams(id, { input_level: 0.4 })
    const { rerender } = show()
    fireEvent.click(button(/^Channel A actions$/))
    expect(screen.getByRole('menuitem', { name: 'Paste' })).toBeDisabled()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy A' }))
    fireEvent.click(button(/^Channel C actions$/))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Paste A into C' }))
    expect(store().blocks[0]!.channels![2]!.params.input_level).toBe(0.4)
    expect(store().blocks[0]!.channel).toBe(0)

    const other = store().addBlock('amp', 0, 1)
    rerender(<ChannelSelector blockId={other} rig={rig} context={context} variant="list" />)
    fireEvent.click(button(/^Channel A actions$/))
    expect(screen.getByRole('menuitem', { name: 'Paste' })).toBeDisabled()
  })

  it('uses the channel in other scenes', () => {
    store().selectChannel(id, 1)
    show()
    fireEvent.click(button(/^Channel B actions$/))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Use B in scenes' }))
    const dialog = screen.getByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Scene 3' }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Use B' }))
    expect(store().scenes.map((s) => s.blocks[id]!.channel)).toEqual(expect.arrayContaining([0, 1]))
    expect(store().scenes[2]!.blocks[id]!.channel).toBe(1)
    expect(store().scenes[3]!.blocks[id]!.channel).toBe(0)
  })

  it('keeps the old label on a block without channels, and is gone where there are no scenes', () => {
    store().loadGraph([], [], 1, false)
    id = store().addBlock('amp', 0, 0)
    const { container, unmount } = show('letters')
    expect(container).toHaveTextContent('All scenes')
    expect(screen.queryByRole('button')).toBeNull()
    unmount()
    sceneUi.visible = false
    expect(show('letters').container).toBeEmptyDOMElement()
  })

  it('writes scenes as a player counts them, and a letter only when there is a choice', () => {
    expect(scenesText([0, 2, 3], 8)).toBe('Scenes 1, 3, 4')
    expect(scenesText([1], 8)).toBe('Scene 2')
    expect(scenesText([], 8)).toBe('No scenes')
    expect(cardLetter({ channel: 0, channels: [{}, null, null, null] })).toBeNull()
    expect(cardLetter({ channel: 1, channels: [{}, {}, null, null] })).toBe('B')
    expect(cardLetter({})).toBeNull()
  })
})
