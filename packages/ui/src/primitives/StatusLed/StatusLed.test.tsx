import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import ledStyles from '../Led/Led.module.css'
import { StatusLed } from './StatusLed'

describe('StatusLed', () => {
  it('lights green for live and says so in text', () => {
    const { container } = render(<StatusLed status="live" label="macOS" />)
    const dot = container.querySelector(`.${ledStyles.dot}`)
    expect(dot).toHaveClass(ledStyles.on, ledStyles.statusGreen)
    expect(screen.getByText('macOS')).toBeInTheDocument()
    expect(screen.getByText('(available)')).toBeInTheDocument()
  })

  it('lights amber for beta', () => {
    const { container } = render(<StatusLed status="beta" label="VST3" />)
    expect(container.querySelector(`.${ledStyles.dot}`)).toHaveClass(
      ledStyles.on,
      ledStyles.statusAmber,
    )
  })

  it('stays unlit for planned and marks the status on the root', () => {
    const { container } = render(<StatusLed status="planned" label="iOS" />)
    expect(container.querySelector(`.${ledStyles.dot}`)).not.toHaveClass(ledStyles.on)
    expect(container.firstElementChild).toHaveAttribute('data-status', 'planned')
  })

  it('omits the spoken status when statusText is empty', () => {
    render(<StatusLed status="live" label="Live" statusText="" />)
    expect(screen.queryByText('(available)')).not.toBeInTheDocument()
  })
})
