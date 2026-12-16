import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EffectParams } from '../../../engine/blocks/Block'
import { EqCurve } from './EqCurve'

vi.mock('../../../tuner/openAxeWasm', () => ({ ensureWasm: () => Promise.resolve(null) }))

/** 1000 px wide is three decades, so 100 px is 2x in frequency; 360 px tall is 10 px per dB. */
const BOX = { x: 0, y: 0, left: 0, top: 0, width: 1000, height: 360, right: 1000, bottom: 360 }

function setup(values: EffectParams = {}) {
  const setParam = vi.fn()
  render(<EqCurve values={values} setParam={setParam} sampleRate={48000} />)
  return setParam
}

describe('EqCurve', () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(BOX as DOMRect)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const drag = (name: string, dx: number, dy: number) => {
    const node = screen.getByRole('slider', { name })
    fireEvent.pointerDown(node, { button: 0, clientX: 300, clientY: 180 })
    fireEvent.pointerMove(node, { clientX: 300 + dx, clientY: 180 + dy })
    fireEvent.pointerUp(node)
    fireEvent.pointerMove(node, { clientX: 900, clientY: 10 })
  }

  it('drags a parametric band in frequency and gain, then lets go', () => {
    const setParam = setup()
    drag('Band 2', (1000 * Math.log10(2)) / 3, -45)
    expect(setParam.mock.calls).toEqual([
      ['band1_frequency', 1000],
      ['band1_gain', 4.5],
    ])
  })

  it('lands on 0 dB when dragged close to it, and stops at the band limits', () => {
    const setParam = setup({ band1_gain: 3 })
    drag('Band 2', 0, 32)
    expect(setParam).toHaveBeenLastCalledWith('band1_gain', 0)
    drag('Band 2', 0, -400)
    expect(setParam).toHaveBeenLastCalledWith('band1_gain', 15)
  })

  it('moves a cut sideways only', () => {
    const setParam = setup()
    drag('High-pass filter', 1000 / 3, -90)
    expect(setParam.mock.calls).toEqual([['low_cut', 200]])
  })

  it('moves a notch sideways only: it has no gain', () => {
    const setParam = setup({ band1_type: 'notch', band1_gain: 9 })
    expect(screen.getByRole('slider', { name: 'Band 2' })).toHaveAttribute(
      'aria-valuetext',
      '500 Hz, Q 0.71',
    )
    drag('Band 2', (1000 * Math.log10(2)) / 3, -45)
    expect(setParam.mock.calls).toEqual([['band1_frequency', 1000]])
  })

  it('offers the ten fixed bands in graphic mode, gain only', () => {
    const setParam = setup({ mode: 'graphic' })
    expect(screen.getAllByRole('slider')).toHaveLength(12)
    drag('1 kHz band', 200, -60)
    expect(setParam.mock.calls).toEqual([['graphic5_gain', 6]])
  })

  it('changes Q on scroll without scrolling the dialog, and only over a band', () => {
    const setParam = setup({ band2_q: 2 })
    const band = screen.getByRole('slider', { name: 'Band 3' })
    expect(fireEvent.wheel(band, { deltaY: -200 })).toBe(false)
    expect(setParam.mock.calls).toEqual([['band2_q', 2.828]])
    expect(fireEvent.wheel(screen.getByRole('group'), { deltaY: -200 })).toBe(true)
    expect(setParam).toHaveBeenCalledTimes(1)
  })

  it('works from the keyboard and resets on double-click', () => {
    const setParam = setup({ band0_gain: 2, high_cut: 5000 })
    const band = screen.getByRole('slider', { name: 'Band 1' })
    expect(band).toHaveAttribute('aria-valuetext', '100 Hz, +2.0 dB, Q 0.71')
    fireEvent.keyDown(band, { key: 'ArrowUp' })
    expect(setParam).toHaveBeenLastCalledWith('band0_gain', 2.5)
    fireEvent.keyDown(band, { key: 'ArrowRight' })
    expect(setParam).toHaveBeenLastCalledWith('band0_frequency', 106)
    fireEvent.doubleClick(band)
    expect(setParam).toHaveBeenLastCalledWith('band0_gain', 0)
    fireEvent.doubleClick(screen.getByRole('slider', { name: 'Low-pass filter' }))
    expect(setParam).toHaveBeenLastCalledWith('high_cut', 20000)
  })

  it('can leave the bottom of the range one key at a time', () => {
    const setParam = setup({ low_cut: 20 })
    fireEvent.keyDown(screen.getByRole('slider', { name: 'High-pass filter' }), {
      key: 'ArrowRight',
    })
    expect(setParam).toHaveBeenLastCalledWith('low_cut', 21)
  })
})
