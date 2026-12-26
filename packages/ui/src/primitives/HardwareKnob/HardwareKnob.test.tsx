import { fireEvent, render, screen } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { HardwareKnob } from './HardwareKnob'
import { HARDWARE_KNOB_SIZES, valueToAngle } from './geometry'

beforeAll(() => {
  Element.prototype.setPointerCapture = vi.fn()
  Element.prototype.releasePointerCapture = vi.fn()
})

describe('HardwareKnob', () => {
  it('maps values to rotation angles clamped between -135deg and +135deg', () => {
    expect(valueToAngle(0, 0, 1)).toBe(-135)
    expect(valueToAngle(0.5, 0, 1)).toBe(0)
    expect(valueToAngle(1, 0, 1)).toBe(135)
    expect(valueToAngle(-3, 0, 1)).toBe(-135)
    expect(valueToAngle(9, 0, 1)).toBe(135)
    expect(valueToAngle(5, 5, 5)).toBe(-135)
  })

  it('renders as a slider with ARIA attributes, zero raster images, and matching rotation', () => {
    const { container, rerender } = render(
      <HardwareKnob label="Drive" value={0} min={0} max={1} onChange={() => {}} />,
    )
    const slider = screen.getByRole('slider', { name: 'Drive' })
    expect(slider).toHaveAttribute('aria-valuemin', '0')
    expect(slider).toHaveAttribute('aria-valuemax', '1')
    expect(slider).toHaveAttribute('aria-valuenow', '0')
    expect(slider).toHaveAttribute('tabindex', '0')
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('filter')).toBeNull()

    const skirtLayer = screen.getByTestId('hardware-knob-skirt')
    const pointerLayer = Array.from(slider.children)
      .filter((el) => (el as HTMLElement).style.transform.includes('rotate'))
      .at(-1) as HTMLElement
    expect(skirtLayer.style.transform).toBe('rotate(-135deg)')
    expect(pointerLayer.style.transform).toBe('rotate(-135deg)')

    rerender(<HardwareKnob label="Drive" value={0.5} min={0} max={1} onChange={() => {}} />)
    expect(skirtLayer.style.transform).toBe('rotate(0deg)')
    expect(pointerLayer.style.transform).toBe('rotate(0deg)')

    rerender(<HardwareKnob label="Drive" value={1} min={0} max={1} onChange={() => {}} />)
    expect(skirtLayer.style.transform).toBe('rotate(135deg)')
    expect(pointerLayer.style.transform).toBe('rotate(135deg)')

    // Out-of-range value clamps to +135deg
    rerender(<HardwareKnob label="Drive" value={2.5} min={0} max={1} onChange={() => {}} />)
    expect(skirtLayer.style.transform).toBe('rotate(135deg)')
    expect(pointerLayer.style.transform).toBe('rotate(135deg)')
  })

  it('draws lines from exactly where the knob points at min to where it points at max', () => {
    const { container, rerender } = render(
      <HardwareKnob label="Pan" value={0} min={-1} max={1} onChange={() => {}} />,
    )
    const angles = Array.from(container.querySelectorAll('line'), (line) =>
      Number(/rotate\((.+)\)/.exec(line.getAttribute('transform') ?? '')?.[1]),
    )
    expect(angles).toHaveLength(11)
    expect(angles[0]).toBe(valueToAngle(-1, -1, 1))
    expect(angles[5]).toBe(valueToAngle(0, -1, 1))
    expect(angles[10]).toBe(valueToAngle(1, -1, 1))

    rerender(<HardwareKnob label="Pan" value={0} ticks={false} onChange={() => {}} />)
    expect(container.querySelector('line')).toBeNull()
  })

  it('varies size presets and built-in variants independently', () => {
    const { container, rerender } = render(
      <HardwareKnob label="Gain" value={0.5} size="small" variant="default" onChange={() => {}} />,
    )
    const slider = screen.getByRole('slider', { name: 'Gain' })
    expect(slider.style.width).toBe(`${HARDWARE_KNOB_SIZES.small}px`)
    expect(slider.style.height).toBe(`${HARDWARE_KNOB_SIZES.small}px`)
    const defaultPathD = container.querySelector('svg path')?.getAttribute('d')

    rerender(
      <HardwareKnob label="Gain" value={0.5} size="big" variant="dark" onChange={() => {}} />,
    )
    expect(slider.style.width).toBe(`${HARDWARE_KNOB_SIZES.big}px`)
    expect(slider.style.height).toBe(`${HARDWARE_KNOB_SIZES.big}px`)
    const darkPathD = container.querySelector('svg path')?.getAttribute('d')
    expect(defaultPathD).toBeTruthy()
    expect(darkPathD).toBeTruthy()
    expect(darkPathD).not.toBe(defaultPathD)

    rerender(<HardwareKnob label="Gain" value={0.5} size={46} onChange={() => {}} />)
    expect(slider.style.width).toBe('46px')
    expect(slider.style.height).toBe('46px')
  })

  it('omits cap lathe rings on small and medium sizes and enables them on big and larger sizes', () => {
    const { rerender } = render(
      <HardwareKnob label="Time" value={0.5} size="small" onChange={() => {}} />,
    )
    const slider = screen.getByRole('slider', { name: 'Time' })
    expect(slider.getAttribute('class')).not.toMatch(/latheRings/)

    rerender(<HardwareKnob label="Time" value={0.5} size="medium" onChange={() => {}} />)
    expect(slider.getAttribute('class')).not.toMatch(/latheRings/)

    rerender(<HardwareKnob label="Time" value={0.5} size="big" onChange={() => {}} />)
    expect(slider.getAttribute('class')).toMatch(/latheRings/)

    rerender(<HardwareKnob label="Time" value={0.5} size={120} onChange={() => {}} />)
    expect(slider.getAttribute('class')).toMatch(/latheRings/)
  })

  it('supports extensible variantMap renderers and warns in dev on unknown variants', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { rerender } = render(
      <HardwareKnob
        label="Custom"
        value={0.25}
        variant="chrome"
        variantMap={{
          chrome: ({ angle }) => <div data-testid="custom-skin" data-angle={angle} />,
        }}
        onChange={() => {}}
      />,
    )
    expect(screen.getByTestId('custom-skin')).toHaveAttribute('data-angle', '-67.5')
    expect(warnSpy).not.toHaveBeenCalled()

    rerender(<HardwareKnob label="Custom" value={0.5} variant="missing-skin" onChange={() => {}} />)
    expect(warnSpy).toHaveBeenCalledTimes(1)
    warnSpy.mockRestore()
  })

  it('shows the formatted value and wires description to title and aria-describedby', () => {
    render(
      <HardwareKnob
        label="Time"
        value={250}
        min={0}
        max={1000}
        description="Delay time in milliseconds"
        onChange={() => {}}
        formatValue={(v) => `${v}ms`}
      />,
    )
    expect(screen.getByText('250ms')).toBeInTheDocument()
    const slider = screen.getByRole('slider', { name: 'Time' })
    const descId = slider.getAttribute('aria-describedby')
    expect(descId).toBeTruthy()
    expect(document.getElementById(descId!)).toHaveTextContent('Delay time in milliseconds')
  })

  it('steps up/down on arrow keys, PageUp/PageDown, Home/End, clamped to [min, max]', () => {
    const onChange = vi.fn()
    render(
      <HardwareKnob label="Rate" value={0.98} min={0} max={1} step={0.05} onChange={onChange} />,
    )
    const slider = screen.getByRole('slider', { name: 'Rate' })

    fireEvent.keyDown(slider, { key: 'ArrowUp' })
    expect(onChange).toHaveBeenLastCalledWith(1)

    fireEvent.keyDown(slider, { key: 'ArrowDown' })
    expect(onChange.mock.calls.at(-1)?.[0]).toBeCloseTo(0.95)

    fireEvent.keyDown(slider, { key: 'Home' })
    expect(onChange).toHaveBeenLastCalledWith(0)

    fireEvent.keyDown(slider, { key: 'End' })
    expect(onChange).toHaveBeenLastCalledWith(1)
  })

  it('PageUp/PageDown move by (max-min)/20, independent of step', () => {
    const onChange = vi.fn()
    render(<HardwareKnob label="Depth" value={10} min={0} max={200} step={1} onChange={onChange} />)
    const slider = screen.getByRole('slider', { name: 'Depth' })

    fireEvent.keyDown(slider, { key: 'PageUp' })
    expect(onChange).toHaveBeenLastCalledWith(20)

    fireEvent.keyDown(slider, { key: 'PageDown' })
    expect(onChange).toHaveBeenLastCalledWith(0)
  })

  it('double-click resets to defaultValue or is a no-op when omitted', () => {
    const onChange = vi.fn()
    const { rerender } = render(
      <HardwareKnob label="Feedback" value={0.9} defaultValue={0.3} onChange={onChange} />,
    )
    fireEvent.doubleClick(screen.getByRole('slider', { name: 'Feedback' }))
    expect(onChange).toHaveBeenCalledWith(0.3)

    onChange.mockClear()
    rerender(<HardwareKnob label="Feedback" value={0.9} onChange={onChange} />)
    fireEvent.doubleClick(screen.getByRole('slider', { name: 'Feedback' }))
    expect(onChange).not.toHaveBeenCalled()
  })

  it('drags vertically (with Shift fine control) and ignores drag when disabled', () => {
    const onChange = vi.fn()
    const { rerender } = render(
      <HardwareKnob label="Level" value={0.5} min={0} max={1} step={0.001} onChange={onChange} />,
    )
    const slider = screen.getByRole('slider', { name: 'Level' })

    fireEvent.pointerDown(slider, { clientY: 100 })
    fireEvent.pointerMove(slider, { clientY: 70 })
    const coarseValue = onChange.mock.calls.at(-1)![0]
    expect(coarseValue).toBeGreaterThan(0.5)

    fireEvent.pointerMove(slider, { clientY: 70, shiftKey: true })
    const fineValue = onChange.mock.calls.at(-1)![0]
    expect(fineValue - 0.5).toBeLessThan((coarseValue - 0.5) * 0.5)
    fireEvent.pointerUp(slider)

    onChange.mockClear()
    rerender(
      <HardwareKnob label="Level" value={0.5} min={0} max={1} onChange={onChange} disabled />,
    )
    fireEvent.pointerDown(screen.getByRole('slider', { name: 'Level' }), { clientY: 100 })
    fireEvent.pointerMove(screen.getByRole('slider', { name: 'Level' }), { clientY: 50 })
    expect(onChange).not.toHaveBeenCalled()
  })

  it('is keyboard-inert and untabbable when disabled', () => {
    const onChange = vi.fn()
    render(<HardwareKnob label="Tone" value={0.5} onChange={onChange} disabled />)
    const slider = screen.getByRole('slider', { name: 'Tone' })
    expect(slider).toHaveAttribute('tabindex', '-1')
    expect(slider).toHaveAttribute('aria-disabled', 'true')
    fireEvent.keyDown(slider, { key: 'ArrowUp' })
    expect(onChange).not.toHaveBeenCalled()
  })

  it('forwards right-clicks via onContextMenu and applies highlighted class', () => {
    const onChange = vi.fn()
    const onContextMenu = vi.fn()
    const { rerender } = render(
      <HardwareKnob label="Drive" value={0.5} onChange={onChange} onContextMenu={onContextMenu} />,
    )
    const slider = screen.getByRole('slider', { name: 'Drive' })
    expect(slider.getAttribute('class')).not.toMatch(/highlighted/)
    fireEvent.contextMenu(slider, { clientX: 10, clientY: 20 })
    expect(onContextMenu).toHaveBeenCalledTimes(1)
    expect(onChange).not.toHaveBeenCalled()

    rerender(
      <HardwareKnob
        label="Drive"
        value={0.5}
        onChange={onChange}
        onContextMenu={onContextMenu}
        highlighted
      />,
    )
    expect(screen.getByRole('slider', { name: 'Drive' }).getAttribute('class')).toMatch(
      /highlighted/,
    )
  })

  it('suppresses pointerFocus ring on pointer drag and restores keyboard focus on blur or keyDown', () => {
    render(<HardwareKnob label="Gain" value={0.5} onChange={() => {}} />)
    const slider = screen.getByRole('slider', { name: 'Gain' })

    // Keyboard focus alone does not set pointerFocus
    fireEvent.focus(slider)
    expect(slider.getAttribute('class')).not.toMatch(/pointerFocus/)

    // Pointer interaction marks pointerFocus through drag end, cleared on blur or navigation key
    fireEvent.pointerDown(slider, { clientY: 100 })
    expect(slider.getAttribute('class')).toMatch(/pointerFocus/)
    fireEvent.pointerUp(slider)
    expect(slider.getAttribute('class')).toMatch(/pointerFocus/)

    fireEvent.keyDown(slider, { key: 'ArrowUp' })
    expect(slider.getAttribute('class')).not.toMatch(/pointerFocus/)

    fireEvent.pointerDown(slider, { clientY: 100 })
    fireEvent.pointerUp(slider)
    expect(slider.getAttribute('class')).toMatch(/pointerFocus/)

    fireEvent.blur(slider)
    expect(slider.getAttribute('class')).not.toMatch(/pointerFocus/)
  })

  it('deduplicates no-op drag ticks and ignores non-primary mouse buttons', () => {
    const onChange = vi.fn()
    render(
      <HardwareKnob label="Level" value={0.5} min={0} max={1} step={0.1} onChange={onChange} />,
    )
    const slider = screen.getByRole('slider', { name: 'Level' })

    // Right-click pointerDown must not initiate a drag
    fireEvent.pointerDown(slider, { pointerType: 'mouse', button: 2, clientY: 100 })
    fireEvent.pointerMove(slider, { clientY: 50 })
    fireEvent.pointerUp(slider)
    expect(onChange).not.toHaveBeenCalled()

    // Horizontal/sub-step moves and repeated clamped moves do not emit duplicate values
    fireEvent.pointerDown(slider, { pointerType: 'mouse', button: 0, clientY: 100 })
    fireEvent.pointerMove(slider, { clientY: 100 })
    fireEvent.pointerMove(slider, { clientY: 99 })
    expect(onChange).not.toHaveBeenCalled()

    // Drag past max emits 1 once, not on subsequent pegged moves
    fireEvent.pointerMove(slider, { clientY: -200 })
    fireEvent.pointerMove(slider, { clientY: -250 })
    fireEvent.pointerMove(slider, { clientY: -300 })
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(1)
    fireEvent.pointerUp(slider)
  })

  it.each(['default', 'dark'] as const)(
    'counter-rotates %s skirt radialGradient in screen space across rotation sweep',
    (variant) => {
      const { container, rerender } = render(
        <HardwareKnob
          label="Drive"
          value={0}
          min={0}
          max={1}
          variant={variant}
          onChange={() => {}}
        />,
      )

      const grad = container.querySelector('radialGradient')
      expect(grad).not.toBeNull()
      expect(grad).toHaveAttribute('gradientUnits', 'userSpaceOnUse')
      expect(grad).toHaveAttribute('gradientTransform', 'rotate(135 64 64)')

      rerender(
        <HardwareKnob
          label="Drive"
          value={0.5}
          min={0}
          max={1}
          variant={variant}
          onChange={() => {}}
        />,
      )
      expect(container.querySelector('radialGradient')).toHaveAttribute(
        'gradientTransform',
        'rotate(0 64 64)',
      )

      rerender(
        <HardwareKnob
          label="Drive"
          value={1}
          min={0}
          max={1}
          variant={variant}
          onChange={() => {}}
        />,
      )
      expect(container.querySelector('radialGradient')).toHaveAttribute(
        'gradientTransform',
        'rotate(-135 64 64)',
      )
    },
  )

  it('relights the same skirt faces as it turns, as if drawn at the new angle', () => {
    const knob = (value: number) => <HardwareKnob label="Drive" value={value} onChange={() => {}} />
    const faces = (root: HTMLElement) =>
      Array.from(root.querySelectorAll('[data-facet]'), (path) => ({
        opacity: path.getAttribute('opacity'),
        // An unlit face keeps its last colour.
        stroke: path.getAttribute('opacity') === '0' ? null : path.getAttribute('stroke'),
      }))
    const turned = render(knob(0))
    const before = faces(turned.container)
    const first = turned.container.querySelector('[data-facet]')
    turned.rerender(knob(0.37))
    const drawn = render(knob(0.37))
    expect(faces(turned.container)).toEqual(faces(drawn.container))
    expect(faces(turned.container)).not.toEqual(before)
    expect(turned.container.querySelector('[data-facet]')).toBe(first)
  })

  it('can put its label and value beside it, with the same accessible name', () => {
    const { container } = render(
      <HardwareKnob
        label="Trim"
        value={1}
        labelPlacement="side"
        formatValue={(v) => `${v * 100}%`}
        onChange={() => {}}
      />,
    )
    expect(screen.getByRole('slider', { name: 'Trim' })).toBeInTheDocument()
    expect(screen.getByText('100%')).toBeInTheDocument()
    expect((container.firstChild as HTMLElement).className).toContain('side')
  })
})
