import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useMediaStore } from './mediaStore'
import { useMediaShortcuts } from './useMediaShortcuts'

function press(init: KeyboardEventInit, target: EventTarget = window) {
  const e = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(e)
  return e
}

describe('useMediaShortcuts', () => {
  afterEach(() => {
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  it('ignores keys a control already handled, key repeats of toggles, and keys behind a dialog', () => {
    const skip = vi.fn().mockResolvedValue(undefined)
    const toggle = vi.fn().mockResolvedValue(undefined)
    useMediaStore.setState({ skip, toggle } as never)
    renderHook(() => useMediaShortcuts(true))

    press({ key: 'ArrowRight' })
    expect(skip).toHaveBeenCalledTimes(1)

    // A roving toolbar preventDefault()s its arrow keys first.
    const handled = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      cancelable: true,
    })
    window.addEventListener('keydown', (e) => e.preventDefault(), { capture: true, once: true })
    window.dispatchEvent(handled)
    expect(skip).toHaveBeenCalledTimes(1)

    press({ key: ' ' })
    press({ key: ' ', repeat: true })
    expect(toggle).toHaveBeenCalledTimes(1)

    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    document.body.append(dialog)
    press({ key: ' ' })
    press({ key: 'ArrowLeft' })
    expect(toggle).toHaveBeenCalledTimes(1)
    expect(skip).toHaveBeenCalledTimes(1)
  })
})
