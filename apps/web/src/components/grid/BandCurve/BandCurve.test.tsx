import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EffectParams } from '../../../engine/blocks/Block'
import { BandCurve } from './BandCurve'

/** 1000 px wide is three decades. 480 px tall is 10 px per dB of gain, 16/3 per dB of level. */
const BOX = { x: 0, y: 0, left: 0, top: 0, width: 1000, height: 480, right: 1000, bottom: 480 }

function setup(values: EffectParams = {}, reductions: readonly number[] = []) {
  const setParam = vi.fn()
  const view = render(
    <BandCurve values={values} setParam={setParam} reductions={() => reductions} />,
  )
  return { setParam, ...view }
}

describe('BandCurve', () => {
  let frame: FrameRequestCallback | null = null
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(BOX as DOMRect)
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frame = cb
      return 1
    })
    vi.stubGlobal('cancelAnimationFrame', () => {})
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const drag = (name: string, dx: number, dy: number) => {
    const node = screen.getByRole('slider', { name })
    fireEvent.pointerDown(node, { button: 0, clientX: 300, clientY: 200 })
    fireEvent.pointerMove(node, { clientX: 300 + dx, clientY: 200 + dy })
    fireEvent.pointerUp(node)
    fireEvent.pointerMove(node, { clientX: 900, clientY: 10 })
  }

  it('has a handle for each split, threshold and gain', () => {
    setup()
    expect(screen.getAllByRole('slider')).toHaveLength(8)
    expect(screen.getByRole('slider', { name: 'High split' })).toHaveAttribute(
      'aria-valuetext',
      '2 kHz',
    )
  })

  it('drags a split sideways only, and stops at its range', () => {
    const { setParam } = setup()
    drag('Low split', (1000 * Math.log10(2)) / 3, -90)
    expect(setParam.mock.calls).toEqual([['low_split', 400]])
    drag('Low split', 900, 0)
    expect(setParam).toHaveBeenLastCalledWith('low_split', 800)
  })

  it('drags a threshold on the spectrum’s scale and a gain on its own', () => {
    const { setParam } = setup()
    drag('Mid threshold', 50, 32)
    drag('Mid gain', 50, 32)
    expect(setParam.mock.calls).toEqual([
      ['mid_threshold', -30],
      ['mid_gain', -3.2],
    ])
  })

  it('works from the keyboard and resets', () => {
    const { setParam } = setup({ high_gain: 3 })
    const gain = screen.getByRole('slider', { name: 'High gain' })
    fireEvent.keyDown(gain, { key: 'ArrowUp' })
    fireEvent.keyDown(gain, { key: 'Delete' })
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Low split' }), { key: 'ArrowRight' })
    expect(setParam.mock.calls).toEqual([
      ['high_gain', 3.5],
      ['high_gain', 0],
      ['low_split', 212],
    ])
  })

  it('shows how much each band is turned down', () => {
    const { container } = setup({}, [-9, 0, -3])
    act(() => {
      for (let i = 0; i < 60; i++) {
        vi.spyOn(performance, 'now').mockReturnValue(1e6 + i * 20)
        frame!(0)
      }
    })
    const readings = [...container.querySelectorAll('[class*="reading"]')].map((e) => e.textContent)
    expect(readings).toEqual(['−9.0', '0.0', '−3.0'])
  })

  it('says so when a band is off', () => {
    setup({ low_on: 0 })
    expect(screen.getByText(/Low off/)).toBeInTheDocument()
    expect(screen.getByRole('slider', { name: 'Low threshold' })).toHaveAttribute(
      'aria-valuetext',
      '-24.0 dB, band off',
    )
  })
})
