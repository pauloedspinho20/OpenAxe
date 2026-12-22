// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseLooperStatus, type LooperStatus } from '../../engine/looper'
import type { GraphRig } from '../../engine/GraphRig'
import { BlockCard } from '../grid/BlockCard/BlockCard'
import { LooperControls } from './LooperControls'
import { LooperReadout } from './LooperReadout'

const status = (over: Partial<LooperStatus> = {}): LooperStatus => ({
  state: 'playing',
  position: 1.5,
  length: 4,
  maxLength: 120,
  halfSpeed: false,
  reverse: false,
  once: false,
  canUndo: false,
  canRedo: false,
  unsaved: false,
  beatsLeft: 0,
  meter: null,
  offGrid: false,
  ...over,
})

function fakeRig(initial: LooperStatus | null) {
  const rig = {
    status: initial,
    getLooperStatus: vi.fn(async () => rig.status),
    looperPedal: vi.fn(),
    getBlock: () => ({ kind: 'looper' }),
  }
  return rig
}

const tick = () => act(() => vi.advanceTimersByTimeAsync(60))

describe('Looper readout and controls', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('reads the fields the core reports', () => {
    expect(parseLooperStatus([3, 24000, 96000, 5760000, 1, 0, 1, 0, 1, 1], 48000)).toEqual(
      status({
        state: 'overdubbing',
        position: 0.5,
        length: 2,
        halfSpeed: true,
        once: true,
        canRedo: true,
        unsaved: true,
      }),
    )
    const meter = { bars: 2, numerator: 7, denominator: 8 }
    expect(
      parseLooperStatus([5, 0, 96000, 5760000, 0, 0, 0, 1, 0, 0, 3, 2, 7, 8, 1], 48000),
    ).toMatchObject({ state: 'armed', beatsLeft: 3, meter, offGrid: true })
    expect(parseLooperStatus(null, 48000)).toBeNull()
  })

  it('says each state in a word and a shape of its own', () => {
    const shapes = new Set<string>()
    for (const [state, word] of [
      ['empty', 'Empty'],
      ['recording', 'Rec'],
      ['playing', 'Play'],
      ['overdubbing', 'Dub'],
      ['stopped', 'Stop'],
      ['armed', 'Armed'],
    ] as const) {
      const { container, unmount } = render(<LooperReadout status={status({ state })} />)
      expect(screen.getByText(word)).toBeInTheDocument()
      shapes.add(container.querySelector('svg')?.innerHTML ?? '')
      unmount()
    }
    expect(shapes.size).toBe(6)
  })

  it('shows the time left while recording, and the place in the loop after', () => {
    const { rerender } = render(
      <LooperReadout status={status({ state: 'recording', length: 35.2 })} />,
    )
    expect(screen.getByText('1:25 left')).toBeInTheDocument()
    rerender(<LooperReadout status={status()} />)
    expect(screen.getByText('1.5 / 4.0 s')).toBeInTheDocument()
    rerender(<LooperReadout status={status({ position: 61, length: 75 })} />)
    expect(screen.getByText('1:01 / 1:15')).toBeInTheDocument()
    rerender(<LooperReadout status={status()} muted />)
    expect(screen.getByText('Muted')).toBeInTheDocument()
  })

  it('shows the state on the card, and names it for a screen reader', async () => {
    const rig = fakeRig(status({ state: 'recording', length: 0 }))
    const instance = { id: 'l', kind: 'looper' as const, row: 0, col: 0, params: {} }
    const { unmount } = render(<BlockCard instance={instance} rig={rig as unknown as GraphRig} />)
    await tick()
    expect(screen.getByRole('button', { name: /^Looper block, recording - / })).toBeInTheDocument()
    expect(screen.getByText('2:00 left')).toBeInTheDocument()
    rig.status = status({ state: 'stopped' })
    await tick()
    expect(screen.getByRole('button', { name: /^Looper block, stopped - / })).toBeInTheDocument()
    unmount()
    rig.getLooperStatus.mockClear()
    await tick()
    await tick()
    expect(rig.getLooperStatus.mock.calls.length).toBeLessThanOrEqual(1)
  })

  it('counts down to the bar, and says when a loop is off tempo or not saved', () => {
    const { rerender } = render(<LooperReadout status={status({ state: 'armed', beatsLeft: 3 })} />)
    expect(screen.getByText('In 3')).toBeInTheDocument()
    rerender(<LooperReadout status={status({ state: 'recording', beatsLeft: 2, unsaved: true })} />)
    expect(screen.getByText('Ends in 2')).toBeInTheDocument()
    expect(screen.queryByText('Not saved')).toBeNull()
    rerender(<LooperReadout status={status({ unsaved: true })} />)
    expect(screen.getByText('Not saved')).toBeInTheDocument()
    rerender(<LooperReadout status={status({ unsaved: true, offGrid: true })} />)
    expect(screen.getByText('Off tempo')).toBeInTheDocument()
    rerender(<LooperReadout status={status({ unsaved: true, offGrid: true })} size="panel" />)
    expect(screen.getByText('Off tempo · Not saved')).toBeInTheDocument()
  })

  it('can be cancelled while it waits for the bar', async () => {
    const rig = fakeRig(status({ state: 'armed', length: 0, beatsLeft: 4, canUndo: true }))
    render(<LooperControls rig={rig} muted={false} />)
    await tick()
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(rig.looperPedal.mock.lastCall?.[0]).toMatchObject({ action: 'stop' })
    expect(
      screen.getByRole('button', {
        name: 'Record. Recording starts at the bar. Press Stop to cancel.',
      }),
    ).toBeInTheDocument()

    rig.status = status({ offGrid: true, meter: { bars: 2, numerator: 4, denominator: 4 } })
    await tick()
    // Two bars of 4/4 in 4 seconds.
    expect(screen.getByText(/^This loop is 120 BPM in 4\/4\./)).toBeInTheDocument()
  })

  it('has a button for each action, and says why one is unavailable', async () => {
    const rig = fakeRig(status())
    render(<LooperControls rig={rig} muted={false} />)
    await tick()
    const press = (name: string) => {
      rig.looperPedal.mockClear()
      fireEvent.click(screen.getByRole('button', { name }))
      return rig.looperPedal.mock.lastCall?.[0]
    }
    for (const [name, action] of [
      ['Play', 'play'],
      ['Overdub', 'overdub'],
      ['Stop', 'stop'],
      ['Clear', 'clear'],
      ['Half Speed', 'halfSpeed'],
      ['Reverse', 'reverse'],
      ['Once', 'once'],
    ] as const) {
      expect(press(name)).toMatchObject({ action, pressed: true, hasRelease: false })
    }
    expect(press('Undo. There is nothing to undo.')).toBeUndefined()

    rig.status = status({ halfSpeed: true, canRedo: true })
    await tick()
    expect(press('Overdub. Turn off Half Speed to overdub.')).toBeUndefined()
    expect(screen.getByText('Turn off Half Speed to overdub.')).toBeInTheDocument()
    expect(press('Redo')).toMatchObject({ action: 'undo' })

    rig.status = status({ state: 'empty', length: 0 })
    await tick()
    expect(press('Record')).toMatchObject({ action: 'record' })
    expect(screen.getByRole('status')).toHaveTextContent('Empty')
  })

  it('says so when there is no memory for a loop', async () => {
    render(<LooperControls rig={fakeRig(status({ maxLength: 0 }))} muted={false} />)
    await tick()
    expect(screen.getByRole('alert')).toHaveTextContent(/not enough free memory/)
    expect(screen.queryByRole('button')).toBeNull()
  })
})
