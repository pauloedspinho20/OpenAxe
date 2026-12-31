import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Panel } from './Panel'
import styles from './Panel.module.css'

describe('Panel', () => {
  it('renders children in the body', () => {
    render(
      <Panel>
        <p>content</p>
      </Panel>,
    )
    expect(screen.getByText('content')).toBeInTheDocument()
  })

  it('omits the header entirely when there is no label or corner', () => {
    const { container } = render(
      <Panel>
        <p>content</p>
      </Panel>,
    )
    expect(container.querySelector(`.${styles.header}`)).not.toBeInTheDocument()
  })

  it('can show its icon and label as switched off', () => {
    const { container, rerender } = render(<Panel label="Amp">content</Panel>)
    expect(container.querySelector(`.${styles.dimmed}`)).not.toBeInTheDocument()
    rerender(
      <Panel label="Amp" dimmed>
        content
      </Panel>,
    )
    expect(container.querySelector(`.${styles.dimmed}`)).toContainElement(screen.getByText('Amp'))
  })

  it('renders a header with the label when given', () => {
    render(
      <Panel label="Amp">
        <p>content</p>
      </Panel>,
    )
    expect(screen.getByText('Amp')).toBeInTheDocument()
  })

  it('renders the subtitle above the sublabel, beside the label', () => {
    render(
      <Panel label="Amp" subtitle="Twin Reverb" sublabel="twin-v5">
        <p>content</p>
      </Panel>,
    )
    const subtitle = screen.getByText('Twin Reverb')
    expect(subtitle.nextElementSibling).toBe(screen.getByText('twin-v5'))
    expect(subtitle.parentElement).toHaveClass(styles.captions!)
  })

  it('renders a header for corner content alone, with no label', () => {
    const { container } = render(
      <Panel corner={<span>gear</span>}>
        <p>content</p>
      </Panel>,
    )
    expect(container.querySelector(`.${styles.header}`)).toBeInTheDocument()
    expect(screen.getByText('gear')).toBeInTheDocument()
  })

  it('renders an attribution link only when both url and labelUrl are given', () => {
    const { rerender } = render(
      <Panel label="Amp" url="https://example.com/model" labelUrl="Some Model">
        <p>content</p>
      </Panel>,
    )
    const link = screen.getByRole('link', { name: 'Some Model' })
    expect(link).toHaveAttribute('href', 'https://example.com/model')

    rerender(
      <Panel label="Amp" url="https://example.com/model">
        <p>content</p>
      </Panel>,
    )
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('renders an optional icon above the label', () => {
    render(
      <Panel icon={<svg data-testid="block-icon" />} label="Mixer">
        <p>content</p>
      </Panel>,
    )
    const icon = screen.getByTestId('block-icon')
    const label = screen.getByText('Mixer')
    expect(icon.compareDocumentPosition(label) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('renders an optional sublabel after the label', () => {
    render(
      <Panel label="Amp" sublabel="MRSH SL68">
        <p>content</p>
      </Panel>,
    )
    const label = screen.getByText('Amp')
    const sublabel = screen.getByText('MRSH SL68')
    expect(label.compareDocumentPosition(sublabel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})
