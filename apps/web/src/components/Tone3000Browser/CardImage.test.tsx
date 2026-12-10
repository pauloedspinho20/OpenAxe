import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { CardImage } from './CardImage'

describe('CardImage', () => {
  it('shows a spinner until its own image loads', () => {
    const { container } = render(<CardImage src="https://example.test/a.jpg" />)
    expect(screen.getByRole('status', { name: 'Loading image' })).toBeTruthy()
    fireEvent.load(container.querySelector('img')!)
    expect(screen.queryByRole('status', { name: 'Loading image' })).toBeNull()
  })

  it('drops the spinner when the image fails', () => {
    const { container } = render(<CardImage src="https://example.test/b.jpg" />)
    fireEvent.error(container.querySelector('img')!)
    expect(screen.queryByRole('status', { name: 'Loading image' })).toBeNull()
  })
})
