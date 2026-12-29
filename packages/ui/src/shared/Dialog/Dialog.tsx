import { useEffect, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import styles from './Dialog.module.css'
import { HardwareButton } from '../../primitives'
import { CloseIcon } from '../../icons/GeneraIcons'
import { LoadingState, type LoadingStateProps } from '../LoadingState/LoadingState'
import { useSettledLoading } from '../LoadingState/useSettledLoading'
import { useAnimatedPresence } from '../useAnimatedPresence'

export type DialogMobilePresentation = 'centered' | 'sheet' | 'fullscreen'

export interface DialogProps {
  className?: string | undefined
  open: boolean
  onClose: () => void
  closeDisabled?: boolean | undefined
  title: string
  children: ReactNode
  /**
   * For work that blocks the whole dialog: replaces the content with a spinner and text saying
   * what is happening. The header stays, and the content stays mounted, so nothing typed is lost.
   */
  loading?: LoadingStateProps | null | undefined
  /** Extra header content (tabs, filters), laid out between the title and the close button. */
  headerContent?: ReactNode
  /**
   * Small actions pinned to the right of the header, just before the close
   * button - e.g. the "Tour this dialog" help button.
   */
  headerActions?: ReactNode
  width?: string | undefined
  zIndex?: number | undefined
  maxHeight?: string | undefined
  ariaLabel?: string | undefined
  /** Fill the viewport edge-to-edge on narrow mobile screens (<=920px). */
  fullScreenMobile?: boolean | undefined
  /** How the dialog adapts on mobile screens (<=920px). Overrides `fullScreenMobile`. */
  mobilePresentation?: DialogMobilePresentation | undefined
  /** Optional onboarding tour target attribute attached to the dialog panel. */
  'data-tour'?: string | undefined
}

function DialogMain({ loading, children }: Pick<DialogProps, 'loading' | 'children'>) {
  const shown = useSettledLoading(loading)
  const busy = Boolean(loading) || shown !== null
  const mainRef = useRef<HTMLDivElement>(null)
  const loadingRef = useRef<HTMLDivElement>(null)
  const returnFocusTo = useRef<HTMLElement | null>(null)

  // Before the browser moves focus out of the content that just became inert.
  useLayoutEffect(() => {
    const focused = document.activeElement
    if (busy && focused instanceof HTMLElement && mainRef.current?.contains(focused)) {
      returnFocusTo.current = focused
    }
  }, [busy])

  const visible = shown !== null
  useEffect(() => {
    if (visible) loadingRef.current?.focus({ preventScroll: true })
  }, [visible])

  useEffect(() => {
    if (busy) return
    const target = returnFocusTo.current
    returnFocusTo.current = null
    const focused = document.activeElement
    // Only if focus went nowhere: the user may have moved it, e.g. to Close.
    if (target?.isConnected && (!focused || focused === document.body)) {
      target.focus({ preventScroll: true })
      // It can be disabled by now; stay in the dialog all the same.
      if (document.activeElement !== target) mainRef.current?.focus({ preventScroll: true })
    }
  }, [busy])

  return (
    <div ref={mainRef} tabIndex={-1} className={styles.main} data-loading={visible || undefined}>
      <div className={styles.body} inert={busy}>
        {children}
      </div>
      {shown && <LoadingState {...shown} ref={loadingRef} />}
    </div>
  )
}

export function Dialog({
  className,
  open,
  onClose,
  closeDisabled = false,
  title,
  children,
  loading,
  headerContent,
  headerActions,
  width,
  zIndex,
  maxHeight,
  ariaLabel,
  fullScreenMobile = false,
  mobilePresentation,
  'data-tour': dataTour,
}: DialogProps) {
  const { hostRef, panelRef, rendered, closing } = useAnimatedPresence(open)

  useEffect(() => {
    if (!open || closeDisabled) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, closeDisabled, onClose])

  if (!rendered) return null

  const presentation: DialogMobilePresentation =
    mobilePresentation ?? (fullScreenMobile ? 'fullscreen' : 'centered')

  const style = {
    ...(width && { '--dialog-w': width }),
    ...(zIndex && { '--dialog-z': zIndex }),
    ...(maxHeight && { '--dialog-max-h': maxHeight }),
  } as CSSProperties

  return (
    <div
      ref={hostRef}
      className={[
        styles.overlay,
        presentation === 'fullscreen' ? styles.overlayFullMobile : '',
        presentation === 'sheet' ? styles.overlaySheetMobile : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={style}
      data-closing={closing ? 'true' : undefined}
      aria-hidden={closing || undefined}
      onClick={closeDisabled || closing ? undefined : onClose}
      role="dialog"
      aria-label={ariaLabel ?? title}
    >
      <div
        ref={panelRef}
        className={[
          styles.dialog,
          presentation === 'fullscreen' ? styles.dialogFullMobile : '',
          presentation === 'sheet' ? styles.dialogSheetMobile : '',
          className,
        ]
          .filter(Boolean)
          .join(' ')}
        data-tour={dataTour}
        onClick={(e) => e.stopPropagation()}
      >
        {presentation === 'sheet' && <div className={styles.sheetHandle} aria-hidden="true" />}
        <div className={styles.header}>
          <span className={styles.title}>{title}</span>
          {headerContent && <div className={styles.headerExtra}>{headerContent}</div>}
          <div className={styles.headerEnd}>
            {headerActions}
            <HardwareButton
              size="small"
              icon={<CloseIcon size={12} />}
              onClick={closing ? undefined : onClose}
              disabled={closeDisabled || closing}
              ariaLabel="Close"
              label="Close"
              iconOnly
            />
          </div>
        </div>
        <DialogMain loading={loading}>{children}</DialogMain>
      </div>
    </div>
  )
}
