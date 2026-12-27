import { useEffect, type CSSProperties, type ReactNode } from 'react'
import styles from './Dialog.module.css'
import { HardwareButton } from '../../primitives'
import { CloseIcon } from '../../icons/GeneraIcons'
import { useAnimatedPresence } from '../useAnimatedPresence'

export type DialogMobilePresentation = 'centered' | 'sheet' | 'fullscreen'

export interface DialogProps {
  className?: string | undefined
  open: boolean
  onClose: () => void
  closeDisabled?: boolean | undefined
  title: string
  children: ReactNode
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

export function Dialog({
  className,
  open,
  onClose,
  closeDisabled = false,
  title,
  children,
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
        <div className={styles.body}>{children}</div>
      </div>
    </div>
  )
}
