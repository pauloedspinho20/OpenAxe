import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { LogoKnob } from './LogoKnob'
import { AXE_ANGLE } from './logoGeometry'

function axeRotation(container: HTMLElement): number {
  const axe = Array.from(container.querySelectorAll('path')).at(-1)
  return Number(axe?.getAttribute('transform')?.match(/rotate\(([-\d.]+)\)/)?.[1])
}

describe('LogoKnob', () => {
  it.each(['cap', 'knob'] as const)('points the axe at the value (%s)', (variant) => {
    const knob = (value: number) => (
      <LogoKnob label="Logo" variant={variant} value={value} onChange={() => {}} />
    )
    const { container, rerender } = render(knob(0))
    expect(axeRotation(container)).toBeCloseTo(-135 - AXE_ANGLE)
    rerender(knob(0.5))
    expect(axeRotation(container)).toBeCloseTo(-AXE_ANGLE)
    rerender(knob(1))
    expect(axeRotation(container)).toBeCloseTo(135 - AXE_ANGLE)
  })

  it('is the bare cap by default and adds the skirt as a knob', () => {
    const { container, rerender } = render(<LogoKnob label="Logo" value={0} onChange={() => {}} />)
    expect(container.querySelectorAll('svg')).toHaveLength(1)
    rerender(<LogoKnob label="Logo" variant="knob" value={0} onChange={() => {}} />)
    expect(container.querySelectorAll('svg')).toHaveLength(2)
  })

  it('keeps the HardwareKnob interaction', () => {
    const onChange = vi.fn()
    render(<LogoKnob label="Logo" value={0.5} step={0.1} onChange={onChange} />)
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Logo' }), { key: 'ArrowUp' })
    expect(onChange).toHaveBeenCalledOnce()
    expect(onChange.mock.calls[0]?.[0]).toBeCloseTo(0.6)
  })
})
