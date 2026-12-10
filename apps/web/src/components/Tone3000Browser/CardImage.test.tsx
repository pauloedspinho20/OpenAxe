import { describe, expect, it } from 'vitest'
import { fireEvent, render } from '@testing-library/react'
import { CardImage } from './CardImage'

const skeleton = (c: HTMLElement) => c.querySelector('[aria-hidden="true"]')

describe('CardImage', () => {
  it('shows a skeleton until its own image loads', () => {
    const { container } = render(<CardImage src="https://example.test/a.jpg" />)
    expect(skeleton(container)).not.toBeNull()
    fireEvent.load(container.querySelector('img')!)
    expect(skeleton(container)).toBeNull()
  })

  it('drops the skeleton when the image fails', () => {
    const { container } = render(<CardImage src="https://example.test/b.jpg" />)
    fireEvent.error(container.querySelector('img')!)
    expect(skeleton(container)).toBeNull()
  })
})
