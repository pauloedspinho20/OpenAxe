import { fireEvent, render, screen } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { Drawer } from './Drawer'

beforeAll(() => {
  Element.prototype.setPointerCapture = vi.fn()
  Element.prototype.releasePointerCapture = vi.fn()
})

describe('Drawer', () => {
  it('renders nothing when closed', () => {
    const { container } = render(
      <Drawer open={false} onClose={() => {}} title="Inspector">
        <p>Body</p>
      </Drawer>,
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('closes on backdrop click, Close button, and Escape when overlay is true', () => {
    const onClose = vi.fn()
    render(
      <Drawer open side="right" overlay title="Inspector" onClose={onClose}>
        <p>Inspector body</p>
      </Drawer>,
    )

    fireEvent.click(screen.getByText('Inspector body'))
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Close Inspector' }))
    expect(onClose).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('presentation'))
    expect(onClose).toHaveBeenCalledTimes(2)

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(3)
  })

  it('renders inline without backdrop when overlay is false', () => {
    const onClose = vi.fn()
    render(
      <Drawer open overlay={false} showHeader={false} title="Library" onClose={onClose}>
        <p>Library body</p>
      </Drawer>,
    )
    expect(screen.queryByRole('presentation')).not.toBeInTheDocument()
    expect(screen.getByRole('complementary', { name: 'Library' })).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
  })

  it('suppresses Escape dismissal when active is false', () => {
    const onClose = vi.fn()
    render(
      <Drawer open overlay active={false} title="Inspector" onClose={onClose}>
        <p>Inspector body</p>
      </Drawer>,
    )
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
  })

  it('dismisses when swiped toward its anchor edge', () => {
    const onClose = vi.fn()
    const { rerender } = render(
      <Drawer open side="left" overlay title="Library" onClose={onClose}>
        <p>Library body</p>
      </Drawer>,
    )

    const leftAside = screen.getByRole('complementary', { name: 'Library' })
    const leftHost = leftAside.parentElement!
    fireEvent.pointerDown(leftHost, { clientX: 200, clientY: 100 })
    fireEvent.pointerMove(leftHost, { clientX: 90, clientY: 102 })
    fireEvent.pointerUp(leftHost, { clientX: 90, clientY: 102 })
    expect(onClose).toHaveBeenCalledTimes(1)

    rerender(
      <Drawer open side="right" overlay title="Inspector" onClose={onClose}>
        <p>Inspector body</p>
      </Drawer>,
    )
    const rightAside = screen.getByRole('complementary', { name: 'Inspector' })
    const rightHost = rightAside.parentElement!
    fireEvent.pointerDown(rightHost, { clientX: 100, clientY: 100 })
    fireEvent.pointerMove(rightHost, { clientX: 210, clientY: 102 })
    fireEvent.pointerUp(rightHost, { clientX: 210, clientY: 102 })
    expect(onClose).toHaveBeenCalledTimes(2)
  })
})
