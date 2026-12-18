import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ScreenshotFrame } from './ScreenshotFrame'

describe('ScreenshotFrame', () => {
  it('renders a lazy image with its size so the layout does not shift', () => {
    render(<ScreenshotFrame src="/rig.webp" alt="The rig" width={1600} height={1000} />)
    const img = screen.getByAltText('The rig')
    expect(img).toHaveAttribute('width', '1600')
    expect(img).toHaveAttribute('height', '1000')
    expect(img).toHaveAttribute('loading', 'lazy')
  })

  it('passes eager loading and high fetch priority for the hero image', () => {
    render(
      <ScreenshotFrame
        src="/rig.webp"
        alt="The rig"
        width={10}
        height={10}
        loading="eager"
        fetchPriority="high"
      />,
    )
    const img = screen.getByAltText('The rig')
    expect(img).toHaveAttribute('loading', 'eager')
    expect(img).toHaveAttribute('fetchpriority', 'high')
  })

  it('accepts a custom image element and a caption', () => {
    render(
      <ScreenshotFrame caption="Six rooms">
        <img alt="Custom" src="/c.webp" />
      </ScreenshotFrame>,
    )
    expect(screen.getByAltText('Custom')).toBeInTheDocument()
    expect(screen.getByRole('figure')).toHaveTextContent('Six rooms')
  })
})
