import type { CSSProperties, MouseEvent, ReactNode, Ref } from 'react'
import { Spinner } from '../Spinner/Spinner'
import styles from './HardwareButton.module.css'

export interface HardwareButtonProps {
  label: string
  active?: boolean | undefined
  onClick?: ((e: MouseEvent<HTMLButtonElement>) => void) | undefined
  onContextMenu?: ((e: MouseEvent<HTMLButtonElement>) => void) | undefined
  type?: 'button' | 'submit' | 'reset' | undefined
  variant?: 'default' | 'accent' | 'danger' | 'success' | undefined
  /**
   * Semantic tone for pressed/active `default` buttons:
   * - `'selected'` (default): neutral raised (selected segment, tab, chosen option)
   * - `'on'`: orange active toggle state (`--accent`)
   * - `'led-on'`: green active toggle state (`--led-on`)
   */
  tone?: 'selected' | 'on' | 'led-on' | undefined
  disabled?: boolean | undefined
  /**
   * Its action is running: shows a spinner at the same width and ignores clicks. It keeps
   * focus and its name, so keyboard users don't lose their place. Buttons only, not links.
   */
  loading?: boolean | undefined
  /** Keep the button in roving-toolbar arrow navigation with `aria-disabled` instead of `disabled`. */
  focusableWhenDisabled?: boolean | undefined
  title?: string | undefined
  fullWidth?: boolean | undefined
  icon?: ReactNode
  trailingIcon?: ReactNode
  badge?: string | number | undefined
  size?: 'small' | 'medium' | 'large' | undefined
  iconOnly?: boolean | undefined
  hideLabelBelow?: 'sm' | 'md' | 'never' | undefined
  /** Accessible name when the visible label is only a short tag (e.g. "1" for "Loop 1 bar"). */
  ariaLabel?: string | undefined
  ariaExpanded?: boolean | undefined
  ariaControls?: string | undefined
  ariaCurrent?: 'page' | 'step' | 'location' | 'date' | 'time' | true | false | undefined
  popoverTarget?: string | undefined
  role?: 'button' | 'radio' | 'tab' | undefined
  tabIndex?: number | undefined
  className?: string | undefined
  style?: CSSProperties | undefined
  ref?: Ref<HTMLButtonElement> | undefined
  uppercase?: boolean
  round?: boolean
  /**
   * Link mode: render an `<a>` with the same look, for navigation (crawlable, opens in a new
   * tab on middle-click, works without JS). `onClick`, `onContextMenu`, `type`, `role`,
   * `popoverTarget` and `ref` apply to buttons only. `active` draws the selected look without `aria-pressed`; use
   * `ariaCurrent="page"` for the current nav item. A disabled link renders without `href`.
   */
  href?: string | undefined
  target?: string | undefined
  /** Defaults to `noopener noreferrer` when `target="_blank"`. */
  rel?: string | undefined
  download?: string | boolean | undefined
}

/**
 * A tactile rack button. Pass `active` for toggles (`aria-pressed`); omit it on one-shot actions.
 * Use `tone="on"` for active hardware/practice toggles (orange); leave default `tone="selected"`
 * (neutral raised) for selected tabs, segments, and chosen options.
 */
export function HardwareButton({
  label,
  active,
  onClick,
  onContextMenu,
  type = 'button',
  variant = 'default',
  tone = 'selected',
  disabled = false,
  loading = false,
  focusableWhenDisabled = false,
  title,
  fullWidth = false,
  icon,
  trailingIcon,
  badge,
  size = 'medium',
  iconOnly = false,
  hideLabelBelow = 'never',
  ariaLabel,
  ariaExpanded,
  ariaControls,
  ariaCurrent,
  popoverTarget,
  role,
  tabIndex,
  className,
  style,
  ref,
  uppercase = true,
  round = true,
  href,
  target,
  rel,
  download,
}: HardwareButtonProps) {
  const isAriaDisabled = Boolean(loading || (disabled && focusableWhenDisabled))
  const nativeDisabled = Boolean(disabled && !focusableWhenDisabled && !loading)
  const isActive = Boolean(active) || (ariaCurrent !== undefined && ariaCurrent !== false)
  const hasVisibleContent = Boolean(icon || trailingIcon || (badge !== undefined && badge !== ''))
  const accessibleLabel = ariaLabel ?? (iconOnly || hideLabelBelow !== 'never' ? label : undefined)
  const tooltip = title ?? (ariaLabel ? ariaLabel : iconOnly ? label : undefined)
  const hasBadge = badge !== undefined && badge !== ''

  const hideLabelClass =
    hideLabelBelow === 'sm' ? styles.hideLabelSm : hideLabelBelow === 'md' ? styles.hideLabelMd : ''
  const collapseClass =
    !trailingIcon && !hasBadge && icon
      ? hideLabelBelow === 'sm'
        ? styles.compactBelowSm
        : hideLabelBelow === 'md'
          ? styles.compactBelowMd
          : ''
      : ''

  const cls = [
    styles.button,
    isActive ? styles.active : '',
    styles[variant],
    fullWidth ? styles.fullWidth : '',
    hasVisibleContent ? styles.withIcon : '',
    styles[size],
    iconOnly ? styles.iconOnly : '',
    collapseClass,
    uppercase ? styles.uppercase : '',
    round ? styles.round : '',
    loading ? styles.loading : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ')

  const roleProp = role === 'radio' || role === 'tab' ? { role } : {}
  const ariaStateProps =
    role === 'radio'
      ? { 'aria-checked': Boolean(active) }
      : role === 'tab'
        ? { 'aria-selected': Boolean(active) }
        : ariaCurrent !== undefined
          ? { 'aria-current': ariaCurrent || undefined }
          : active !== undefined
            ? { 'aria-pressed': active }
            : {}

  const handleClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (disabled || loading) {
      e.preventDefault()
      return
    }
    onClick?.(e)
  }

  const content = (
    <>
      {icon ? (
        <span className={styles.icon} aria-hidden="true">
          {icon}
        </span>
      ) : null}
      {iconOnly ? (
        <span className={styles.visuallyHidden}>{label}</span>
      ) : (
        <span className={[styles.label, hideLabelClass].filter(Boolean).join(' ')}>{label}</span>
      )}
      {hasBadge ? (
        <span className={styles.badge} aria-hidden={Boolean(accessibleLabel) || undefined}>
          {badge}
        </span>
      ) : null}
      {trailingIcon ? (
        <span className={styles.trailingIcon} aria-hidden="true">
          {trailingIcon}
        </span>
      ) : null}
    </>
  )

  if (href !== undefined) {
    const linkRel = rel ?? (target === '_blank' ? 'noopener noreferrer' : undefined)
    return (
      <a
        href={disabled ? undefined : href}
        className={cls}
        aria-disabled={disabled ? 'true' : undefined}
        data-variant={variant}
        data-tone={tone}
        data-disabled={disabled ? 'true' : undefined}
        {...(ariaCurrent !== undefined ? { 'aria-current': ariaCurrent || undefined } : {})}
        aria-expanded={ariaExpanded}
        aria-controls={ariaControls}
        aria-label={accessibleLabel}
        {...(target !== undefined ? { target } : {})}
        {...(linkRel !== undefined ? { rel: linkRel } : {})}
        {...(download !== undefined && download !== false
          ? { download: download === true ? '' : download }
          : {})}
        {...(tabIndex !== undefined ? { tabIndex } : {})}
        {...(style !== undefined ? { style } : {})}
        title={tooltip}
      >
        {content}
      </a>
    )
  }

  return (
    <button
      ref={ref}
      type={type}
      className={cls}
      onClick={handleClick}
      onContextMenu={onContextMenu}
      disabled={nativeDisabled}
      aria-disabled={isAriaDisabled ? 'true' : undefined}
      aria-busy={loading || undefined}
      data-variant={variant}
      data-tone={tone}
      data-disabled={disabled || loading ? 'true' : undefined}
      {...roleProp}
      {...ariaStateProps}
      aria-expanded={ariaExpanded}
      aria-controls={ariaControls}
      aria-label={accessibleLabel}
      {...(popoverTarget !== undefined ? { popoverTarget } : {})}
      {...(tabIndex !== undefined ? { tabIndex } : {})}
      {...(style !== undefined ? { style } : {})}
      title={tooltip}
    >
      {content}
      {loading && (
        <span className={styles.spinner}>
          <Spinner size="small" />
        </span>
      )}
    </button>
  )
}
