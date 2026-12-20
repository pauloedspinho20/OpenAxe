/**
 * One brand mark as inline SVG. A React component so it can go straight into
 * `HardwareButton`/`ButtonGroup` icon props; rendered without a client
 * directive it is plain static HTML.
 *
 * Monochrome (the text colour) by default; `colored` shows the brand's own
 * colour, and `.brand-icon--hover` (see global.css) shows it only on hover of
 * the nearest `.brand-hover` ancestor.
 */
import type { CSSProperties } from 'react'

import { BRANDS, brandTint, type BrandId } from '../../data/brands'

export interface BrandIconProps {
  id: BrandId
  size?: number
  /** Accessible name. Leave out when a visible label already names the brand. */
  title?: string | undefined
  colored?: boolean
  /** Colour only while a `.brand-hover` ancestor is hovered. */
  colorOnHover?: boolean
  className?: string | undefined
}

export function BrandIcon({
  id,
  size = 20,
  title,
  colored = false,
  colorOnHover = false,
  className,
}: BrandIconProps) {
  const brand = BRANDS[id]
  const style = { '--brand': brandTint(brand) } as CSSProperties
  const classes = [
    'brand-icon',
    colored && 'brand-icon--colored',
    colorOnHover && 'brand-icon--hover',
    className,
  ]
    .filter(Boolean)
    .join(' ')
  const a11y = title ? { role: 'img', 'aria-label': title } : { 'aria-hidden': true }

  if (!brand.path) {
    // Text mark (CLAP has no published logo).
    return (
      <svg
        className={classes}
        style={style}
        width={size * 1.9}
        height={size}
        viewBox="0 0 46 24"
        {...a11y}
      >
        {title && <title>{title}</title>}
        <rect
          x="1"
          y="3"
          width="44"
          height="18"
          rx="4"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
        />
        <text
          x="23"
          y="16.5"
          textAnchor="middle"
          fontFamily="var(--font-display), monospace"
          fontSize="11"
          fontWeight="700"
          fill="currentColor"
        >
          {brand.title}
        </text>
      </svg>
    )
  }

  return (
    <svg className={classes} style={style} width={size} height={size} viewBox="0 0 24 24" {...a11y}>
      {title && <title>{title}</title>}
      <path d={brand.path} fill="currentColor" />
    </svg>
  )
}
