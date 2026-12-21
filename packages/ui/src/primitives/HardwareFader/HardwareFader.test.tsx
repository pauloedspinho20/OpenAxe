import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { HardwareFader } from './HardwareFader'

describe('HardwareFader', () => {
  it('renders a range input with the value, label, and positioned metallic cap', () => {
    render(<HardwareFader label="Output" value={0.75} min={0} max={1.5} onChange={() => {}} />)
    const input = screen.getByRole('slider', { name: 'Output' })
    expect(input).toHaveValue('0.75')
    expect(screen.getByText('Output')).toBeInTheDocument()
    expect(screen.getByTestId('hardware-fader-cap')).toHaveStyle({ bottom: '50%' })
  })

  it('positions the cap horizontally when orientation is horizontal', () => {
    render(
      <HardwareFader
        label="Volume"
        orientation="horizontal"
        value={0.25}
        min={0}
        max={1}
        onChange={() => {}}
      />,
    )
    expect(screen.getByTestId('hardware-fader-cap')).toHaveStyle({ left: '25%' })
  })

  it('defaults to a 0-1.5 range', () => {
    render(<HardwareFader label="Level" value={1} onChange={() => {}} />)
    const input = screen.getByRole('slider', { name: 'Level' })
    expect(input).toHaveAttribute('min', '0')
    expect(input).toHaveAttribute('max', '1.5')
  })

  it('calls onChange with a number when moved', () => {
    const onChange = vi.fn()
    render(<HardwareFader label="Output" value={0.5} onChange={onChange} />)
    fireEvent.change(screen.getByRole('slider', { name: 'Output' }), { target: { value: '1.2' } })
    expect(onChange).toHaveBeenCalledWith(1.2)
  })

  it('shows the formatted value above the track when formatValue is given', () => {
    const { container } = render(
      <HardwareFader
        label="Output"
        value={0.5}
        onChange={() => {}}
        formatValue={(v) => `${v}dB`}
      />,
    )
    const valueEl = screen.getByText('0.5dB')
    const trackEl = container.querySelector('[data-size]')!
    expect(valueEl.compareDocumentPosition(trackEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('is disabled when disabled is set', () => {
    render(<HardwareFader label="Output" value={0.5} onChange={() => {}} disabled />)
    expect(screen.getByRole('slider', { name: 'Output' })).toBeDisabled()
  })

  describe('snapTo detent', () => {
    const setup = (onChange = vi.fn()) => {
      render(
        <HardwareFader
          label="Band"
          value={3}
          min={-12}
          max={12}
          step={0.5}
          snapTo={0}
          onChange={onChange}
        />,
      )
      return { onChange, input: screen.getByRole('slider', { name: 'Band' }) }
    }

    it('snaps a pointer drag that lands near the detent', () => {
      const { onChange, input } = setup()
      fireEvent.pointerDown(input)
      fireEvent.change(input, { target: { value: '0.5' } })
      expect(onChange).toHaveBeenLastCalledWith(0)
      fireEvent.change(input, { target: { value: '5' } })
      expect(onChange).toHaveBeenLastCalledWith(5)
    })

    it('does not snap keyboard steps, so fine adjustment stays reachable', () => {
      const { onChange, input } = setup()
      fireEvent.keyDown(input, { key: 'ArrowUp' })
      fireEvent.change(input, { target: { value: '0.5' } })
      expect(onChange).toHaveBeenLastCalledWith(0.5)
    })

    it('resets to the detent on double-click', () => {
      const { onChange, input } = setup()
      fireEvent.doubleClick(input)
      expect(onChange).toHaveBeenCalledWith(0)
    })
  })

  it('shows the value in a tooltip instead of a label when valueDisplay is tooltip', () => {
    const { container } = render(
      <HardwareFader
        label="Band"
        value={2}
        onChange={() => {}}
        formatValue={(v) => `${v}dB`}
        valueDisplay="tooltip"
      />,
    )
    expect(screen.getByRole('status')).toHaveTextContent('2dB')
    expect(container.querySelectorAll('[class*="value"]')).toHaveLength(0)
  })

  it('supports size prop including tall console cap for large', () => {
    const { container, rerender } = render(
      <HardwareFader label="Gain" value={0.5} onChange={() => {}} size="small" />,
    )
    expect(container.querySelector('[data-size="small"]')).toBeInTheDocument()

    rerender(<HardwareFader label="Gain" value={0.5} onChange={() => {}} size="large" />)
    expect(container.querySelector('[data-size="large"]')).toBeInTheDocument()
    const svg = container.querySelector('svg')
    expect(svg).toHaveAttribute('viewBox', '0 0 40 68')
  })

  it('supports built-in dark variant and custom variantMap renderers', () => {
    const { container, rerender } = render(
      <HardwareFader label="Gain" value={0.5} onChange={() => {}} variant="dark" />,
    )
    expect(container.querySelector('[data-variant="dark"]')).toBeInTheDocument()

    rerender(
      <HardwareFader
        label="Gain"
        value={0.75}
        min={0}
        max={1}
        onChange={() => {}}
        variant="brass"
        variantMap={{
          brass: ({ normalized }) => (
            <span data-testid="custom-fader">{Math.round(normalized * 100)}</span>
          ),
        }}
      />,
    )
    expect(screen.getByTestId('custom-fader')).toHaveTextContent('75')
  })
})
