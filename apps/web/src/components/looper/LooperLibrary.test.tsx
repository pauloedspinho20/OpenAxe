// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LooperStatus } from '../../engine/looper'
import { LoopFileError } from '../../looper/loopFiles'
import { putLoop } from '../../looper/loopLibrary'
import { openLinkedLoop, resetLoopStore } from '../../looper/loopStore'
import { savePreset } from '../../presets/presetStore'
import { STORE_LOOPS, STORE_RIGS } from '../../storage/db'
import { kvClear } from '../../storage/kv'
import { useGraphStore } from '../../state/graphStore'
import { LooperControls } from './LooperControls'
import { LooperLibrary } from './LooperLibrary'
import { LiveLooperReadout } from './LooperReadout'

const riff = { id: 'r', name: 'Riff', createdAt: 1, frames: 96_000, sampleRate: 48_000 }

function fakeRig(status: Partial<LooperStatus>) {
  const now: LooperStatus = {
    state: 'playing',
    position: 0,
    length: 2,
    maxLength: 120,
    halfSpeed: false,
    reverse: false,
    once: false,
    canUndo: false,
    canRedo: false,
    unsaved: true,
    beatsLeft: 0,
    meter: null,
    offGrid: false,
    ...status,
  }
  const loopFiles = {
    save: vi.fn(async () => ({ frames: 96_000, sampleRate: 48_000 })),
    load: vi.fn(async (..._args: unknown[]) => {}),
    export: vi.fn(async () => null),
  }
  return { getLooperStatus: vi.fn(async () => now), looperPedal: vi.fn(), loopFiles }
}

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const link = () => useGraphStore.getState().blocks[0]?.loop

describe('LooperLibrary', () => {
  beforeEach(async () => {
    await kvClear(STORE_LOOPS)
    await kvClear(STORE_RIGS)
    const block = { id: 'l', kind: 'looper' as const, row: 0, col: 0, params: {} }
    useGraphStore.getState().loadGraph([block], [], 1, false)
  })
  afterEach(resetLoopStore)

  it('saves the loop under a name and lists it', async () => {
    const rig = fakeRig({})
    render(<LooperLibrary blockId="l" rig={rig} />)
    expect(await screen.findByText('No saved loops yet.')).toBeInTheDocument()
    await waitFor(() => click('Save Loop'))
    const name = screen.getByRole('textbox', { name: 'Loop name' })
    expect(name).toHaveValue('Loop 1')
    fireEvent.change(name, { target: { value: ' Verse ' } })
    click('Save')
    const row = await screen.findByRole('listitem')
    expect(within(row).getByText('Verse')).toBeInTheDocument()
    expect(within(row).getByText(/^2\.0 s · 48 kHz · /)).toBeInTheDocument()
    expect(rig.loopFiles.save).toHaveBeenCalledTimes(1)
  })

  it('keeps the bars and the tempo of a loop recorded with Sync', async () => {
    const meter = { bars: 1, numerator: 4, denominator: 4 }
    const rig = fakeRig({ meter })
    render(<LooperLibrary blockId="l" rig={rig} />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save Loop' })).toBeEnabled())
    click('Save Loop')
    click('Save')
    const row = await screen.findByRole('listitem')
    expect(
      within(row).getByText(/^2\.0 s · 1 bar · 120 BPM · 4\/4 · 48 kHz · /),
    ).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Load Loop 1' })).toBeEnabled())
    click('Load Loop 1')
    await screen.findByRole('alertdialog')
    click('Load')
    await waitFor(() => expect(rig.loopFiles.load).toHaveBeenCalledTimes(1))
    expect(rig.loopFiles.load.mock.lastCall?.slice(1, 2)).toEqual([meter])
  })

  it('says why a loop cannot be saved', async () => {
    render(<LooperLibrary blockId="l" rig={fakeRig({ state: 'recording' })} />)
    expect(await screen.findByText('Finish recording to save the loop.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save Loop' })).toBeDisabled()
  })

  it('asks before it loads over a loop that is not saved, and only then', async () => {
    await putLoop(riff)
    const rig = fakeRig({})
    const { unmount } = render(<LooperLibrary blockId="l" rig={rig} />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Load Riff' })).toBeEnabled())
    click('Load Riff')
    expect(await screen.findByRole('alertdialog')).toHaveTextContent(/is not saved/)
    expect(rig.loopFiles.load).not.toHaveBeenCalled()
    click('Load')
    await waitFor(() => expect(rig.loopFiles.load).toHaveBeenCalledTimes(1))
    unmount()

    const saved = fakeRig({ unsaved: false })
    render(<LooperLibrary blockId="l" rig={saved} />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Load Riff' })).toBeEnabled())
    click('Load Riff')
    await waitFor(() => expect(saved.loopFiles.load).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('names the presets that use a loop before it deletes it', async () => {
    await putLoop(riff)
    await savePreset({
      id: 'p',
      name: 'Lead',
      tags: [],
      favorite: false,
      createdAt: 0,
      updatedAt: 0,
      blocks: [{ id: 'l', kind: 'looper', row: 0, col: 0, params: {}, loop: riff }],
      edges: [],
      masterLevel: 1,
      masterMuted: false,
    })
    render(<LooperLibrary blockId="l" rig={null} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Riff' }))
    expect(await screen.findByRole('alertdialog')).toHaveTextContent(
      /1 preset opens with it: “Lead”/,
    )
    click('Delete')
    expect(await screen.findByText('No saved loops yet.')).toBeInTheDocument()
  })

  it('links a loop to the preset, and shows one that is not on this device', async () => {
    await putLoop(riff)
    render(<LooperLibrary blockId="l" rig={null} />)
    await screen.findByRole('listitem')
    const choose = (name: string) => {
      fireEvent.click(screen.getByRole('combobox', { name: 'Loop that opens with this preset' }))
      fireEvent.click(screen.getByRole('option', { name }))
    }
    choose('Riff')
    expect(link()).toEqual({ id: 'r', name: 'Riff' })
    choose('No loop')
    expect(link()).toBeUndefined()
    useGraphStore.getState().setBlockLoop('l', { id: 'gone', name: 'Solo' })
    expect((await screen.findAllByText('Solo (not on this device)')).length).toBeGreaterThan(0)
  })

  it('says on the block when the linked loop is loading or missing', async () => {
    const rig = fakeRig({ state: 'empty' })
    let fail = () => {}
    rig.loopFiles.load.mockImplementation(
      () => new Promise((_, reject) => (fail = () => reject(new LoopFileError('missing')))),
    )
    render(
      <>
        <LiveLooperReadout rig={rig} />
        <LooperControls rig={rig} muted={false} />
      </>,
    )
    openLinkedLoop(rig, riff)
    expect(await screen.findByText('Loading')).toBeInTheDocument()
    expect(screen.getByText(/Loading “Riff”/)).toBeInTheDocument()
    await waitFor(() => expect(rig.loopFiles.load).toHaveBeenCalled())
    fail()
    expect(await screen.findByText('Loop missing')).toBeInTheDocument()
    expect(screen.getByText(/“Riff”, is not on this device/)).toBeInTheDocument()
  })
})
