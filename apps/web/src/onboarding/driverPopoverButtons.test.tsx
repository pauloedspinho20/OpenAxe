// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import type { PopoverDOM } from 'driver.js'
import {
  focusVisiblePopoverButton,
  syncPopoverHardwareButtons,
  unmountPopoverButtons,
} from './driverPopoverButtons'

function createMockPopoverDOM(opts?: {
  prevLabel?: string
  prevDisabled?: boolean
  prevHidden?: boolean
  nextLabel?: string
  nextDisabled?: boolean
  closeHidden?: boolean
}): PopoverDOM {
  const wrapper = document.createElement('div')
  wrapper.className = 'driver-popover openaxe-driver-popover'

  const closeButton = document.createElement('button')
  closeButton.type = 'button'
  closeButton.className = 'driver-popover-close-btn'
  closeButton.setAttribute('aria-label', 'Close')
  closeButton.innerHTML = '&times;'
  if (opts?.closeHidden) closeButton.style.display = 'none'

  const arrow = document.createElement('div')
  arrow.className = 'driver-popover-arrow'

  const title = document.createElement('div')
  title.className = 'driver-popover-title'

  const description = document.createElement('div')
  description.className = 'driver-popover-description'

  const footer = document.createElement('div')
  footer.className = 'driver-popover-footer'

  const progress = document.createElement('span')
  progress.className = 'driver-popover-progress-text'

  const footerButtons = document.createElement('span')
  footerButtons.className = 'driver-popover-navigation-btns'

  const previousButton = document.createElement('button')
  previousButton.type = 'button'
  previousButton.className = 'driver-popover-prev-btn driver-popover-footer-btn'
  previousButton.textContent = opts?.prevLabel ?? 'Back'
  if (opts?.prevDisabled) previousButton.disabled = true
  if (opts?.prevHidden) previousButton.style.display = 'none'

  const nextButton = document.createElement('button')
  nextButton.type = 'button'
  nextButton.className = 'driver-popover-next-btn driver-popover-footer-btn'
  nextButton.textContent = opts?.nextLabel ?? 'Next'
  if (opts?.nextDisabled) nextButton.disabled = true

  footerButtons.append(previousButton, nextButton)
  footer.append(progress, footerButtons)
  wrapper.append(closeButton, arrow, title, description, footer)
  document.body.appendChild(wrapper)

  return {
    wrapper,
    arrow,
    title,
    description,
    footer,
    progress,
    previousButton,
    nextButton,
    closeButton,
    footerButtons,
  }
}

describe('onboarding/driverPopoverButtons', () => {
  afterEach(() => {
    unmountPopoverButtons()
    document.body.innerHTML = ''
  })

  it('replaces Driver.js close, previous, and next buttons with HardwareButtons and updates across steps', () => {
    const popover = createMockPopoverDOM({
      prevLabel: 'Back',
      prevDisabled: true,
      nextLabel: 'Next',
    })
    syncPopoverHardwareButtons(popover)

    const closeSlot = popover.wrapper.querySelector('.openaxe-driver-close-slot')
    expect(closeSlot).not.toBeNull()
    expect(closeSlot?.classList.contains('driver-popover-close-btn')).toBe(true)

    const closeBtn = closeSlot?.querySelector('button')
    expect(closeBtn).not.toBeNull()
    expect(closeBtn?.dataset.variant).toBe('default')
    expect(closeBtn?.getAttribute('aria-label')).toBe('Close')
    expect(closeBtn?.querySelector('svg')).not.toBeNull()

    let prevBtn = popover.footerButtons.querySelector<HTMLButtonElement>('.driver-popover-prev-btn')
    let nextBtn = popover.footerButtons.querySelector<HTMLButtonElement>('.driver-popover-next-btn')
    expect(prevBtn).not.toBeNull()
    expect(nextBtn).not.toBeNull()
    expect(prevBtn?.dataset.variant).toBe('default')
    expect(prevBtn?.disabled).toBe(true)
    expect(nextBtn?.dataset.variant).toBe('accent')
    expect(nextBtn?.textContent).toBe('Next')

    // Simulate Driver.js mutating its own mirror buttons on transition to the final step
    popover.previousButton.disabled = false
    popover.nextButton.innerHTML = 'Done'
    syncPopoverHardwareButtons(popover)

    prevBtn = popover.footerButtons.querySelector<HTMLButtonElement>('.driver-popover-prev-btn')
    nextBtn = popover.footerButtons.querySelector<HTMLButtonElement>('.driver-popover-next-btn')
    expect(prevBtn?.disabled).toBe(false)
    expect(nextBtn?.textContent).toBe('Done')
    expect(nextBtn?.querySelector('span')).not.toBeNull()

    focusVisiblePopoverButton(popover)
    expect(document.activeElement).toBe(nextBtn)
  })

  it('propagates hidden states cleanly', () => {
    const popover = createMockPopoverDOM({
      prevHidden: true,
      closeHidden: true,
    })
    syncPopoverHardwareButtons(popover)

    expect(popover.wrapper.querySelector('.openaxe-driver-close-slot button')).toBeNull()
    expect(popover.footerButtons.querySelector('.driver-popover-prev-btn')).toBeNull()
    expect(popover.footerButtons.querySelector('.driver-popover-next-btn')).not.toBeNull()
  })
})
