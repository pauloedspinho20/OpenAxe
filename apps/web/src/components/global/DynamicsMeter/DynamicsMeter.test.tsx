// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render } from '@testing-library/react'
import { DynamicsMeter } from './DynamicsMeter'

// A minimal rig: DynamicsMeter only reads the two metering getters.
type TestRig = { getGainReduction: () => number; getGateGain: () => number }

function makeRig(): TestRig {
  return {
    getGainReduction: vi.fn(() => 0),
    getGateGain: vi.fn(() => 0),
  }
}

/** How much of the red bar shows, in percent. */
function shownPercent(container: HTMLElement): number {
  const fill = container.querySelector('[class*="mediumFill"]') as HTMLElement
  return Math.round(100 - Number(fill.style.getPropertyValue('--unlit')) * 100)
}

// The live value label above the bar.
function valueLabel(container: HTMLElement): string | null {
  const label = container.querySelector('[class*="peakLabel"]') as HTMLElement | null
  return label?.textContent ?? null
}

describe('DynamicsMeter', () => {
  let rafCb: FrameRequestCallback | null = null

  beforeEach(() => {
    rafCb = null
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafCb = cb
      return 1
    })
    vi.stubGlobal('cancelAnimationFrame', () => {})
  })

  afterEach(() => {
    rafCb = null
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const tick = () => act(() => rafCb!(0))

  it('renders no meter for non-dynamics kinds', () => {
    const { container } = render(<DynamicsMeter rig={makeRig() as never} blockId="x1" kind="eq" />)
    expect(container.querySelector('[class*="mediumFill"]')).toBeNull()
  })

  it('maps compressor gain reduction to a fill height', () => {
    const rig = makeRig()
    ;(rig.getGainReduction as ReturnType<typeof vi.fn>).mockReturnValue(-10)
    const { container } = render(
      <DynamicsMeter rig={rig as never} blockId="c1" kind="compressor" />,
    )
    tick()
    expect(shownPercent(container)).toBe(50) // -10 dB of the -20..0 range
  })

  it('compressor at zero reduction shows an empty bar', () => {
    const rig = makeRig()
    const { container } = render(
      <DynamicsMeter rig={rig as never} blockId="c1" kind="compressor" />,
    )
    tick()
    expect(shownPercent(container)).toBe(0)
  })

  it('gate is inverted: a closed gate fills the bar', () => {
    const rig = makeRig()
    ;(rig.getGateGain as ReturnType<typeof vi.fn>).mockReturnValue(0) // fully closed
    const { container } = render(
      <DynamicsMeter rig={rig as never} blockId="g1" kind="noise-gate" />,
    )
    tick()
    expect(shownPercent(container)).toBe(100)
  })

  it('gate is inverted: an open gate shows an empty bar', () => {
    const rig = makeRig()
    ;(rig.getGateGain as ReturnType<typeof vi.fn>).mockReturnValue(1) // fully open
    const { container } = render(
      <DynamicsMeter rig={rig as never} blockId="g1" kind="noise-gate" />,
    )
    tick()
    expect(shownPercent(container)).toBe(0)
  })

  it('gate inverts partial openness into the gated amount', () => {
    const rig = makeRig()
    ;(rig.getGateGain as ReturnType<typeof vi.fn>).mockReturnValue(0.7) // 30% gated
    const { container } = render(
      <DynamicsMeter rig={rig as never} blockId="g1" kind="noise-gate" />,
    )
    tick()
    expect(shownPercent(container)).toBe(30)
  })

  it('renders a GR caption under the meter', () => {
    const rig = makeRig()
    const { container } = render(
      <DynamicsMeter rig={rig as never} blockId="c1" kind="compressor" />,
    )
    tick()
    expect(container.textContent).toContain('GR')
    expect(container.textContent).not.toContain('Gate')
  })

  it('labels the compressor with the peak gain reduction in dB', () => {
    const rig = makeRig()
    ;(rig.getGainReduction as ReturnType<typeof vi.fn>).mockReturnValue(-6.2)
    const { container } = render(
      <DynamicsMeter rig={rig as never} blockId="c1" kind="compressor" />,
    )
    tick()
    expect(valueLabel(container)).toBe('−6.2')
  })

  it('labels the gate with the attenuation: 0 dB when open, deep when closed', () => {
    const open = makeRig()
    ;(open.getGateGain as ReturnType<typeof vi.fn>).mockReturnValue(1)
    const { container: openC } = render(
      <DynamicsMeter rig={open as never} blockId="g1" kind="noise-gate" />,
    )
    tick()
    expect(valueLabel(openC)).toBe('0.0 dB')

    const closed = makeRig()
    ;(closed.getGateGain as ReturnType<typeof vi.fn>).mockReturnValue(0)
    const { container: closedC } = render(
      <DynamicsMeter rig={closed as never} blockId="g1" kind="noise-gate" />,
    )
    tick()
    expect(valueLabel(closedC)).toBe('−100.0')
  })

  it('holds the peak gain reduction on the label for 1 second', () => {
    let now = 0
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => now)
    const rig = makeRig()
    ;(rig.getGainReduction as ReturnType<typeof vi.fn>).mockReturnValue(-12)
    const { container } = render(
      <DynamicsMeter rig={rig as never} blockId="c1" kind="compressor" />,
    )
    tick() // t=0: -12 dB enters the window
    expect(valueLabel(container)).toBe('−12.0')

    ;(rig.getGainReduction as ReturnType<typeof vi.fn>).mockReturnValue(-2)
    now = 500
    tick() // t=500: shallower now, but -12 is still inside the trailing 1 s
    expect(valueLabel(container)).toBe('−12.0')

    now = 1500
    tick() // t=1500: the t=0 sample aged out, so the peak rolls back to -2
    expect(valueLabel(container)).toBe('−2.0')

    nowSpy.mockRestore()
  })
})
