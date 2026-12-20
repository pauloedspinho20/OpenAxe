import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Kbd } from './Kbd'

describe('Kbd', () => {
  it('renders one keycap for a single key', () => {
    const { container } = render(<Kbd keys="Space" />)
    expect(container.querySelectorAll('kbd')).toHaveLength(1)
    expect(container.textContent).toBe('Space')
  })

  it('nests one keycap per key in a combination, joined by +', () => {
    const { container } = render(<Kbd keys={['⌘', 'K']} />)
    const outer = container.firstElementChild
    expect(outer?.tagName).toBe('KBD')
    expect(outer?.querySelectorAll('kbd')).toHaveLength(2)
    expect(container.textContent).toBe('⌘+K')
  })
})
