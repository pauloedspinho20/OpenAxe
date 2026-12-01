import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { TempoControl } from './TempoControl'
import { resetTapsForTest, useTempoStore } from '../../../state/tempoStore'

vi.mock('../../../audio/metronome', () => ({
  Metronome: class {
    start = vi.fn()
    stop = vi.fn()
    dispose = vi.fn()
  },
}))

const openMetronomeMenu = () => {
  fireEvent.contextMenu(screen.getByRole('button', { name: 'Metro' }), {
    clientX: 120,
    clientY: 40,
  })
}

describe('TempoControl', () => {
  beforeEach(() => {
    resetTapsForTest()
    useTempoStore.setState({
      bpm: 120,
      metronomeOn: false,
      metronomeVolume: 0.5,
      timeSignatureNumerator: 4,
      timeSignatureDenominator: 4,
    })
  })

  it('steps the shared bpm inside the metronome context menu', () => {
    render(<TempoControl />)
    openMetronomeMenu()
    fireEvent.click(screen.getByRole('button', { name: 'Increase tempo' }))
    expect(useTempoStore.getState().bpm).toBe(121)
    fireEvent.click(screen.getByRole('button', { name: 'Decrease tempo' }))
    expect(useTempoStore.getState().bpm).toBe(120)
  })

  it('reflects bpm changed elsewhere (other screens share the store)', () => {
    render(<TempoControl />)
    openMetronomeMenu()
    act(() => useTempoStore.getState().setBpm(90))
    expect((screen.getByRole('textbox', { name: 'BPM' }) as HTMLInputElement).value).toBe('90')
  })

  it('commits a typed bpm on Enter, clamps it, and discards on Escape without closing the menu', () => {
    render(<TempoControl />)
    openMetronomeMenu()
    const input = screen.getByRole('textbox', { name: 'BPM' })
    fireEvent.change(input, { target: { value: '93' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(useTempoStore.getState().bpm).toBe(93)
    fireEvent.change(input, { target: { value: '999' } })
    fireEvent.blur(input)
    expect(useTempoStore.getState().bpm).toBe(300)
    fireEvent.change(input, { target: { value: '50' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(useTempoStore.getState().bpm).toBe(300)
    expect(screen.getByRole('dialog', { name: 'Metronome options' })).toBeInTheDocument()

    // Pressing Escape when there is no active draft closes the menu
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Metronome options' })).not.toBeInTheDocument()
  })

  it('toggles the metronome', () => {
    render(<TempoControl />)
    fireEvent.click(screen.getByRole('button', { name: /metro/i }))
    expect(useTempoStore.getState().metronomeOn).toBe(true)
  })

  it('keeps tempo stepper, tap, volume, and time signature out of the main row and inside the Metronome menu', () => {
    const nowSpy = vi.spyOn(performance, 'now')
    render(<TempoControl />)

    expect(screen.queryByRole('textbox', { name: 'BPM' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Increase tempo' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Decrease tempo' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Tap' })).not.toBeInTheDocument()
    expect(screen.queryByRole('slider', { name: 'Metronome volume' })).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Metronome options' })).not.toBeInTheDocument()

    // Right-click on the Metro button opens the Metronome options menu
    openMetronomeMenu()

    const menu = screen.getByRole('dialog', { name: 'Metronome options' })
    expect(menu).toBeInTheDocument()
    expect(screen.getByText('Tempo')).toBeInTheDocument()
    expect(screen.getByText('Volume')).toBeInTheDocument()
    expect(screen.getByText('Time signature')).toBeInTheDocument()
    expect(screen.getByLabelText('Beats')).toHaveValue('4')
    expect(screen.getByLabelText('Note')).toHaveValue('4')

    // Tap tempo inside the menu updates BPM (600ms apart -> 100 BPM)
    nowSpy.mockReturnValueOnce(1000).mockReturnValueOnce(1600)
    const tapButton = screen.getByRole('button', { name: 'Tap' })
    fireEvent.click(tapButton)
    fireEvent.click(tapButton)
    expect(useTempoStore.getState().bpm).toBe(100)
    nowSpy.mockRestore()

    // Volume slider updates store
    const slider = screen.getByRole('slider', { name: 'Metronome volume' })
    fireEvent.change(slider, { target: { value: '0.8' } })
    expect(useTempoStore.getState().metronomeVolume).toBeCloseTo(0.8, 2)

    // Typing arbitrary time signatures (e.g. 7/8, 11/16, 5/6)
    const beatsInput = screen.getByLabelText('Beats') as HTMLInputElement
    const noteInput = screen.getByLabelText('Note') as HTMLInputElement

    fireEvent.change(beatsInput, { target: { value: '7' } })
    fireEvent.blur(beatsInput)
    fireEvent.change(noteInput, { target: { value: '8' } })
    fireEvent.blur(noteInput)
    expect(useTempoStore.getState().timeSignatureNumerator).toBe(7)
    expect(useTempoStore.getState().timeSignatureDenominator).toBe(8)

    fireEvent.change(beatsInput, { target: { value: '11' } })
    fireEvent.keyDown(beatsInput, { key: 'Enter' })
    fireEvent.change(noteInput, { target: { value: '6' } })
    fireEvent.keyDown(noteInput, { key: 'Enter' })
    expect(useTempoStore.getState().timeSignatureNumerator).toBe(11)
    expect(useTempoStore.getState().timeSignatureDenominator).toBe(6)

    // ArrowUp / ArrowDown nudge and out-of-range clamping
    fireEvent.keyDown(beatsInput, { key: 'ArrowUp' })
    expect(useTempoStore.getState().timeSignatureNumerator).toBe(12)
    fireEvent.change(noteInput, { target: { value: '99' } })
    fireEvent.blur(noteInput)
    expect(useTempoStore.getState().timeSignatureDenominator).toBe(64)

    // Escape closes the menu
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Metronome options' })).not.toBeInTheDocument()

    // Reopening via context menu and clicking outside closes it
    openMetronomeMenu()
    expect(screen.getByRole('dialog', { name: 'Metronome options' })).toBeInTheDocument()
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('dialog', { name: 'Metronome options' })).not.toBeInTheDocument()
  })
})
