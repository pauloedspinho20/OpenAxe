// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useMediaStore } from '../mediaStore'
import { GeneratedCleanup } from './GeneratedCleanup'

const gen = (id: string, addedAt: number, extra: object = {}) =>
  ({ id, addedAt, tags: ['theory'], ...extra }) as never

describe('GeneratedCleanup (issue #522)', () => {
  const initial = useMediaStore.getState()
  afterEach(() => {
    useMediaStore.setState(initial, true)
    vi.restoreAllMocks()
  })

  it('is hidden with no generated items', () => {
    useMediaStore.setState({ items: [] })
    render(<GeneratedCleanup />)
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  it('deletes all but the starred ones after confirming', async () => {
    const removeItem = vi.fn(async () => {})
    useMediaStore.setState({
      items: [gen('a', 1), gen('b', 2, { favorite: true }), gen('c', 3)],
      removeItem,
    })
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<GeneratedCleanup />)
    fireEvent.click(screen.getByRole('combobox', { name: 'Clean up generated exercises' }))
    fireEvent.click(screen.getByRole('option', { name: 'Delete all generated' }))
    await waitFor(() => expect(removeItem).toHaveBeenCalledTimes(2))
    expect(removeItem.mock.calls.map((c) => (c as unknown[])[0])).toEqual(['c', 'a'])
    expect(window.confirm).toHaveBeenCalledWith(
      'Delete 2 generated exercises? Starred, tracked and practised ones are kept.',
    )
  })

  it('does nothing when the confirm is declined', async () => {
    const removeItem = vi.fn(async () => {})
    useMediaStore.setState({ items: [gen('a', 1)], removeItem })
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<GeneratedCleanup />)
    fireEvent.click(screen.getByRole('combobox', { name: 'Clean up generated exercises' }))
    fireEvent.click(screen.getByRole('option', { name: 'Delete all generated' }))
    await new Promise((r) => setTimeout(r, 20))
    expect(removeItem).not.toHaveBeenCalled()
  })
})
