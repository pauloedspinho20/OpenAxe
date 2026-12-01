import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { Dialog } from './Dialog'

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
})
