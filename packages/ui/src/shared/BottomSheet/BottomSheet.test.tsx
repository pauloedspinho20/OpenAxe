import { fireEvent, render, screen } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { BottomSheet } from './BottomSheet'

beforeAll(() => {
  Element.prototype.setPointerCapture = vi.fn()
  Element.prototype.releasePointerCapture = vi.fn()
})

describe('BottomSheet', () => {
  it('renders nothing when closed', () => {
    render(
      <BottomSheet open={false} onClose={vi.fn()} title="Tools">
        <p>Body</p>
      </BottomSheet>,
    )
    expect(screen.queryByRole('dialog', { name: 'Tools' })).not.toBeInTheDocument()
  })

  it('closes on Escape, backdrop click, and Close button unless closeDisabled is set', () => {
    const onClose = vi.fn()
    const { rerender } = render(
      <BottomSheet open onClose={onClose} title="Tools">
        <p>Sheet content</p>
      </BottomSheet>,
    )

    const dialog = screen.getByRole('dialog', { name: 'Tools' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')

    fireEvent.click(screen.getByText('Sheet content'))
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('presentation'))
    expect(onClose).toHaveBeenCalledTimes(1)

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(2)

    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledTimes(3)

    rerender(
      <BottomSheet open onClose={onClose} closeDisabled title="Tools">
        <p>Sheet content</p>
      </BottomSheet>,
    )
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()
    fireEvent.click(screen.getByRole('presentation'))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(3)
  })

  it('dismisses when swiped down past threshold', () => {
    const onClose = vi.fn()
    render(
      <BottomSheet open onClose={onClose} title="Tools">
        <p>Body</p>
      </BottomSheet>,
    )

    const handle = screen.getByTestId('bottom-sheet-handle')
    fireEvent.pointerDown(handle, { clientY: 100 })
    fireEvent.pointerMove(handle, { clientY: 200 })
    fireEvent.pointerUp(handle, { clientY: 200 })

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('supports non-modal docked mode with detent cycling and drag transitions', () => {
    const onClose = vi.fn()
    const onDetentChange = vi.fn()
    const { rerender } = render(
      <BottomSheet
        open
        modal={false}
        detent="peek"
        detents={['peek', 'half', 'full']}
        onDetentChange={onDetentChange}
        onClose={onClose}
        title="Inspector"
      >
        <p>Params</p>
      </BottomSheet>,
    )

    expect(screen.queryByRole('presentation')).not.toBeInTheDocument()
    const dialog = screen.getByRole('dialog', { name: 'Inspector' })
    expect(dialog).not.toHaveAttribute('aria-modal')

    const handle = screen.getByTestId('bottom-sheet-handle')
    fireEvent.pointerDown(handle, { clientY: 400 })
    fireEvent.pointerUp(handle, { clientY: 400 })
    expect(onDetentChange).toHaveBeenLastCalledWith('half')

    fireEvent.pointerDown(handle, { clientY: 400 })
    fireEvent.pointerMove(handle, { clientY: 300 })
    fireEvent.pointerUp(handle, { clientY: 300 })
    expect(onDetentChange).toHaveBeenLastCalledWith('half')

    rerender(
      <BottomSheet
        open
        modal={false}
        detent="half"
        detents={['peek', 'half', 'full']}
        onDetentChange={onDetentChange}
        onClose={onClose}
        title="Inspector"
      >
        <p>Params</p>
      </BottomSheet>,
    )
    fireEvent.pointerDown(handle, { clientY: 300 })
    fireEvent.pointerMove(handle, { clientY: 420 })
    fireEvent.pointerUp(handle, { clientY: 420 })
    expect(onDetentChange).toHaveBeenLastCalledWith('peek')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('does not capture pointer when pressing the Close button inside the header', () => {
    const onClose = vi.fn()
    render(
      <BottomSheet open onClose={onClose} title="Tools">
        <p>Body</p>
      </BottomSheet>,
    )

    const captureSpy = vi.mocked(Element.prototype.setPointerCapture)
    captureSpy.mockClear()

    const closeBtn = screen.getByRole('button', { name: 'Close' })
    fireEvent.pointerDown(closeBtn, { pointerId: 1, clientY: 100 })
    expect(captureSpy).not.toHaveBeenCalled()

    fireEvent.click(closeBtn)
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
