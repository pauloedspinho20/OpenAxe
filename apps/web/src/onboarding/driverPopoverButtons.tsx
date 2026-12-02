import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { CloseIcon, HardwareButton } from '@openaxe/ui'
import type { PopoverDOM } from 'driver.js'

interface PopoverButtonBinding {
  wrapper: HTMLElement
  origClose: HTMLButtonElement
  origPrev: HTMLButtonElement
  origNext: HTMLButtonElement
  closeSlot: HTMLDivElement
  navSlot: HTMLSpanElement
  closeRoot: Root
  navRoot: Root
}

let activeBinding: PopoverButtonBinding | null = null

export function unmountPopoverButtons(): void {
  const binding = activeBinding
  if (!binding) return
  activeBinding = null
  queueMicrotask(() => {
    binding.closeRoot.unmount()
    binding.navRoot.unmount()
  })
}

function isHidden(el: HTMLElement): boolean {
  return el.style.display === 'none'
}

function isDisabled(el: HTMLButtonElement): boolean {
  return (
    el.disabled ||
    el.classList.contains('driver-popover-btn-disabled') ||
    el.getAttribute('aria-disabled') === 'true'
  )
}

function renderFromMirror(binding: PopoverButtonBinding): void {
  const { origClose, origPrev, origNext, closeSlot, closeRoot, navRoot } = binding

  const showClose = !isHidden(origClose)
  const closeDisabled = isDisabled(origClose)
  const closeLabel = origClose.getAttribute('aria-label') || 'Close'

  const showPrev = !isHidden(origPrev)
  const prevDisabled = isDisabled(origPrev)
  const prevLabel = origPrev.textContent?.trim() || 'Back'

  const showNext = !isHidden(origNext)
  const nextDisabled = isDisabled(origNext)
  const nextLabel = origNext.textContent?.trim() || 'Next'

  closeSlot.style.display = showClose ? '' : 'none'

  flushSync(() => {
    closeRoot.render(
      showClose ? (
        <HardwareButton
          size="small"
          icon={<CloseIcon size={12} />}
          iconOnly
          label={closeLabel}
          ariaLabel={closeLabel}
          disabled={closeDisabled}
        />
      ) : null,
    )

    navRoot.render(
      <>
        {showPrev && (
          <HardwareButton
            size="small"
            label={prevLabel}
            disabled={prevDisabled}
            className="driver-popover-prev-btn"
          />
        )}
        {showNext && (
          <HardwareButton
            size="small"
            variant="accent"
            label={nextLabel}
            disabled={nextDisabled}
            className="driver-popover-next-btn"
          />
        )}
      </>,
    )
  })
}

/**
 * Keeps Driver.js's raw buttons in a hidden mirror container so Driver.js's
 * internal DOM updates (`innerHTML`, `disabled`, `style.display`) never corrupt
 * React-owned `<HardwareButton>` trees, and renders/syncs real `@openaxe/ui`
 * `HardwareButton` instances on render and every step transition.
 */
export function syncPopoverHardwareButtons(popover: PopoverDOM): void {
  if (!activeBinding || activeBinding.wrapper !== popover.wrapper) {
    unmountPopoverButtons()

    const mirror = document.createElement('span')
    mirror.className = 'openaxe-driver-mirror'
    mirror.hidden = true
    mirror.setAttribute('aria-hidden', 'true')

    const origClose = popover.closeButton
    const origPrev = popover.previousButton
    const origNext = popover.nextButton

    // Strip Driver.js click-delegation classes from hidden mirror buttons so only
    // the visible HardwareButton elements match `.driver-popover-*-btn`.
    origClose.classList.remove('driver-popover-close-btn')
    origPrev.classList.remove('driver-popover-prev-btn', 'driver-popover-footer-btn')
    origNext.classList.remove('driver-popover-next-btn', 'driver-popover-footer-btn')

    const closeSlot = document.createElement('div')
    closeSlot.className = 'driver-popover-close-btn openaxe-driver-close-slot'
    if (origClose.parentElement) {
      origClose.parentElement.replaceChild(closeSlot, origClose)
    }

    const navSlot = document.createElement('span')
    navSlot.className = 'openaxe-driver-nav-slot'
    popover.footerButtons.replaceChildren(navSlot)

    mirror.append(origClose, origPrev, origNext)
    popover.wrapper.appendChild(mirror)

    activeBinding = {
      wrapper: popover.wrapper,
      origClose,
      origPrev,
      origNext,
      closeSlot,
      navSlot,
      closeRoot: createRoot(closeSlot),
      navRoot: createRoot(navSlot),
    }
  }

  renderFromMirror(activeBinding)
}

/**
 * Moves focus to the visible HardwareButton Next button when Driver.js focused
 * the hidden mirror button during initial highlight.
 */
export function focusVisiblePopoverButton(popover: PopoverDOM): void {
  if (!activeBinding || activeBinding.wrapper !== popover.wrapper) return
  const nextBtn = activeBinding.navSlot.querySelector<HTMLButtonElement>('.driver-popover-next-btn')
  if (nextBtn && !nextBtn.disabled) {
    nextBtn.focus({ preventScroll: true })
  }
}
