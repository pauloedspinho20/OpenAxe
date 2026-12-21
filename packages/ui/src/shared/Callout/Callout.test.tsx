import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Callout } from './Callout'

describe('Callout', () => {
  it('is a labelled complementary region with the default title', () => {
    render(<Callout>Body text</Callout>)
    expect(screen.getByRole('complementary', { name: 'Note' })).toHaveTextContent('Body text')
  })

  it('uses the variant and a custom title', () => {
    render(
      <Callout variant="warning" title="Unsigned build">
        Body
      </Callout>,
    )
    const region = screen.getByRole('complementary', { name: 'Unsigned build' })
    expect(region).toHaveAttribute('data-variant', 'warning')
  })
})
