import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { HardwareSwitch } from './HardwareSwitch'
import { HARDWARE_SWITCH_SIZES } from './geometry'

describe('HardwareSwitch', () => {
  it('renders as a switch reflecting checked state, lever position, and LED state', () => {
    const { rerender } = render(
      <HardwareSwitch label="Bypass" checked={false} onChange={() => {}} />,
    )
    const sw = screen.getByRole('switch', { name: 'Bypass' })
    expect(sw).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByTestId('hardware-switch-lever')).toHaveAttribute('data-position', 'left')
    expect(screen.getByTestId('hardware-switch-led')).toHaveAttribute('data-state', 'off')

    rerender(<HardwareSwitch label="Bypass" checked onChange={() => {}} />)
    expect(sw).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByTestId('hardware-switch-lever')).toHaveAttribute('data-position', 'right')
    expect(screen.getByTestId('hardware-switch-led')).toHaveAttribute('data-state', 'on')

    rerender(<HardwareSwitch label="Bypass" checked onChange={() => {}} led={false} />)
    expect(screen.queryByTestId('hardware-switch-led')).not.toBeInTheDocument()
  })

  it('calls onChange with the inverted state on click', () => {
    const onChange = vi.fn()
    render(<HardwareSwitch label="Bypass" checked={false} onChange={onChange} />)
    screen.getByRole('switch', { name: 'Bypass' }).click()
    expect(onChange).toHaveBeenCalledWith(true)
  })

  it('does not call onChange when disabled', () => {
    const onChange = vi.fn()
    render(<HardwareSwitch label="Bypass" checked={false} onChange={onChange} disabled />)
    const sw = screen.getByRole('switch', { name: 'Bypass' })
    expect(sw).toBeDisabled()
    sw.click()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('renders the label text and supports named and numeric sizes', () => {
    const { rerender } = render(
      <HardwareSwitch label="Tuner Mute" checked={false} onChange={() => {}} size="small" />,
    )
    expect(screen.getByText('Tuner Mute')).toBeInTheDocument()
    const viewport = screen.getByTestId('hardware-switch-viewport')
    expect(viewport).toHaveStyle({ width: `${HARDWARE_SWITCH_SIZES.small}px` })

    rerender(<HardwareSwitch label="Tuner Mute" checked={false} onChange={() => {}} size={64} />)
    expect(viewport).toHaveStyle({ width: '64px' })
  })

  it('supports built-in dark variant and custom variantMap renderers', () => {
    const { rerender } = render(
      <HardwareSwitch label="Bright" checked={false} onChange={() => {}} variant="dark" />,
    )
    expect(screen.getByRole('switch', { name: 'Bright' })).toHaveAttribute('data-variant', 'dark')

    rerender(
      <HardwareSwitch
        label="Bright"
        checked
        onChange={() => {}}
        variant="brass"
        variantMap={{
          brass: ({ checked }) => <span data-testid="custom-brass">{checked ? 'ON' : 'OFF'}</span>,
        }}
      />,
    )
    expect(screen.getByTestId('custom-brass')).toHaveTextContent('ON')
  })

  it('wires description to title and aria-describedby and forwards onContextMenu', () => {
    const onContextMenu = vi.fn()
    render(
      <HardwareSwitch
        label="Gate"
        checked={false}
        onChange={() => {}}
        description="Enable noise gate"
        onContextMenu={onContextMenu}
      />,
    )
    const sw = screen.getByRole('switch', { name: 'Gate' })
    expect(sw).toHaveAccessibleDescription('Enable noise gate')
    fireEvent.contextMenu(sw)
    expect(onContextMenu).toHaveBeenCalledTimes(1)
  })
})
