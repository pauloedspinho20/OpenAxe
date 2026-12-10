import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Dialog } from './Dialog'

const originalGetAnimations = Element.prototype.getAnimations

afterEach(() => {
  Element.prototype.getAnimations = originalGetAnimations
})

describe('Dialog', () => {
  it('closes on Escape and backdrop click unless closeDisabled is set', () => {
    const onClose = vi.fn()
    const { rerender } = render(
      <Dialog open onClose={onClose} title="Shortcuts">
        <p>Help body</p>
      </Dialog>,
    )

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('dialog', { name: 'Shortcuts' }))
    expect(onClose).toHaveBeenCalledTimes(2)

    rerender(
      <Dialog open onClose={onClose} closeDisabled title="Shortcuts">
        <p>Help body</p>
      </Dialog>,
    )

    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled()
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.click(screen.getByRole('dialog', { name: 'Shortcuts' }))
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('applies mobilePresentation classes without mutating body overflow', () => {
    document.body.style.overflow = ''
    const { rerender } = render(
      <Dialog open onClose={vi.fn()} title="Sheet" mobilePresentation="sheet">
        <p>Sheet body</p>
      </Dialog>,
    )

    const overlay = screen.getByRole('dialog', { name: 'Sheet' })
    expect(overlay.className).toMatch(/overlaySheetMobile/)
    expect(overlay.firstElementChild?.className).toMatch(/dialogSheetMobile/)
    expect(document.body.style.overflow).toBe('')

    rerender(
      <Dialog open onClose={vi.fn()} title="Full" mobilePresentation="fullscreen">
        <p>Full body</p>
      </Dialog>,
    )
    const fullOverlay = screen.getByRole('dialog', { name: 'Full' })
    expect(fullOverlay.className).toMatch(/overlayFullMobile/)
    expect(fullOverlay.firstElementChild?.className).toMatch(/dialogFullMobile/)
    expect(document.body.style.overflow).toBe('')
  })

  it('stays mounted with data-closing during sheet exit and unmounts when finished', async () => {
    let resolveExit!: () => void
    const exitPromise = new Promise<void>((resolve) => {
      resolveExit = resolve
    })
    Element.prototype.getAnimations = vi.fn(() => [
      { finished: exitPromise } as unknown as Animation,
    ])

    const onClose = vi.fn()
    const { rerender } = render(
      <Dialog open onClose={onClose} title="Sheet" mobilePresentation="sheet">
        <p>Sheet body</p>
      </Dialog>,
    )

    rerender(
      <Dialog open={false} onClose={onClose} title="Sheet" mobilePresentation="sheet">
        <p>Sheet body</p>
      </Dialog>,
    )

    const overlay = screen.getByRole('dialog', { hidden: true })
    expect(overlay).toHaveAttribute('aria-label', 'Sheet')
    expect(overlay).toHaveAttribute('data-closing', 'true')
    expect(overlay).toHaveAttribute('aria-hidden', 'true')

    fireEvent.click(overlay)
    fireEvent.click(screen.getByRole('button', { hidden: true }))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()

    await act(async () => {
      resolveExit()
      await exitPromise
    })

    expect(screen.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument()
  })

  it('clears data-closing and stays open if reopened mid-exit', async () => {
    let resolveExit!: () => void
    const exitPromise = new Promise<void>((resolve) => {
      resolveExit = resolve
    })
    Element.prototype.getAnimations = vi.fn(() => [
      { finished: exitPromise } as unknown as Animation,
    ])

    const onClose = vi.fn()
    const { rerender } = render(
      <Dialog open onClose={onClose} title="Sheet" mobilePresentation="sheet">
        <p>Sheet body</p>
      </Dialog>,
    )

    rerender(
      <Dialog open={false} onClose={onClose} title="Sheet" mobilePresentation="sheet">
        <p>Sheet body</p>
      </Dialog>,
    )
    expect(screen.getByRole('dialog', { hidden: true })).toHaveAttribute('data-closing', 'true')

    rerender(
      <Dialog open onClose={onClose} title="Sheet" mobilePresentation="sheet">
        <p>Sheet body</p>
      </Dialog>,
    )
    expect(screen.getByRole('dialog', { name: 'Sheet' })).not.toHaveAttribute('data-closing')

    await act(async () => {
      resolveExit()
      await exitPromise
    })

    expect(screen.getByRole('dialog', { name: 'Sheet' })).toBeInTheDocument()
  })

  it('puts header actions right before the close button, after any header content', () => {
    render(
      <Dialog
        open
        onClose={vi.fn()}
        title="Settings"
        headerContent={<span>Filters</span>}
        headerActions={<button type="button">Help</button>}
      >
        body
      </Dialog>,
    )
    const help = screen.getByRole('button', { name: 'Help' })
    const close = screen.getByRole('button', { name: 'Close' })
    // Same right-hand group, help first.
    expect(help.parentElement).toBe(close.parentElement)
    expect(help.compareDocumentPosition(close) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByText('Filters').parentElement).not.toBe(close.parentElement)
  })
})
