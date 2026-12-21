import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { RackCard } from './RackCard'

describe('RackCard', () => {
  it('renders the title at the requested heading level with its body', () => {
    render(
      <RackCard title="Rig" headingLevel={2}>
        <p>Amps and cabs.</p>
      </RackCard>,
    )
    expect(screen.getByRole('heading', { level: 2, name: 'Rig' })).toBeInTheDocument()
    expect(screen.getByText('Amps and cabs.')).toBeInTheDocument()
  })

  it('makes the title the card link when href is set', () => {
    render(<RackCard title="Capture" href="/features/capture" />)
    expect(screen.getByRole('link', { name: 'Capture' })).toHaveAttribute(
      'href',
      '/features/capture',
    )
  })

  it('has no link without href', () => {
    render(<RackCard title="Theory" />)
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('shows the status light with its default label', () => {
    render(<RackCard title="Mobile" status="planned" />)
    expect(screen.getByText('Planned')).toBeInTheDocument()
  })

  it('renders media, eyebrow and footer', () => {
    render(
      <RackCard
        title="Tabs"
        eyebrow="Tabs"
        media={<img alt="Tabs view" src="/x.webp" />}
        footer={<a href="/docs">Docs</a>}
      />,
    )
    expect(screen.getByAltText('Tabs view')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Docs' })).toBeInTheDocument()
  })
})
