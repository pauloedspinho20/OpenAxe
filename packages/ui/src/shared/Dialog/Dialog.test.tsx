import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LoadingStateProps } from '../LoadingState/LoadingState'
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

  describe('loading', () => {
    beforeEach(() => vi.useFakeTimers())
    afterEach(() => vi.useRealTimers())

    const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms))
    const dialog = (loading?: LoadingStateProps) => (
      <Dialog open onClose={vi.fn()} title="Builder" loading={loading}>
        <input aria-label="Prompt" defaultValue="" />
      </Dialog>
    )

    it('replaces the content, keeps what was typed, and gives focus back', () => {
      const { rerender } = render(dialog())
      const field = screen.getByLabelText('Prompt') as HTMLInputElement
      fireEvent.change(field, { target: { value: 'bass rig' } })
      field.focus()

      rerender(dialog({ message: 'Reading' }))
      pass(200)
      expect(screen.getByRole('group', { name: 'Reading' })).toHaveFocus()
      expect(field.closest('[inert]')).not.toBeNull()
      expect(screen.getByRole('button', { name: 'Close' })).toBeEnabled()

      rerender(dialog({ message: 'Designing' }))
      expect(screen.getByRole('status')).toHaveTextContent('Designing')

      rerender(dialog())
      pass(400)
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
      expect(field.closest('[inert]')).toBeNull()
      expect(field).toHaveValue('bass rig')
      expect(field).toHaveFocus()
    })

    it('shows nothing for short work, and does not flash once shown', () => {
      const { rerender } = render(dialog())
      rerender(dialog({ message: 'Quick' }))
      pass(150)
      rerender(dialog())
      pass(1000)
      expect(screen.queryByText('Quick')).not.toBeInTheDocument()

      rerender(dialog({ message: 'Slow' }))
      pass(210)
      rerender(dialog())
      pass(300)
      expect(screen.getByText('Slow')).toBeInTheDocument()
      pass(100)
      expect(screen.queryByText('Slow')).not.toBeInTheDocument()
    })

    it('shows at once when it opens on work already running', () => {
      render(dialog({ message: 'Still going' }))
      expect(screen.getByText('Still going')).toBeInTheDocument()
    })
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
