import { memo, type ReactNode } from 'react'
import styles from './HardwareFader.module.css'
import {
  CAP_VB_H,
  CAP_VB_W,
  LARGE_CAP_VB_H,
  LARGE_CAP_VB_W,
  buildCapFacets,
  capFacetFacing,
  computeFaderLighting,
  type HardwareFaderOrientation,
  type HardwareFaderSize,
} from './geometry'

export type BuiltinHardwareFaderVariant = 'default' | 'dark'
export type HardwareFaderVariant = BuiltinHardwareFaderVariant | (string & {})

export interface HardwareFaderVariantRenderProps {
  id: string
  normalized: number
  orientation: HardwareFaderOrientation
  size: HardwareFaderSize
}

export type HardwareFaderVariantRenderer = (props: HardwareFaderVariantRenderProps) => ReactNode

interface FaderCapPalette {
  /** Outer chamfered metal body */
  bodyLight: string
  bodyMid: string
  bodyDark: string
  bodyStroke: string
  /** Concave finger saddle metallic sweep */
  saddleTop: string
  saddleHighlight: string
  saddleValley: string
  saddleLowerRidge: string
  saddleBottom: string
  /** Specular glint on lit bevels */
  glint: string
  /** Fine grip ribs */
  ribLight: string
  ribDark: string
  /** Center engraved position line */
  indicator: string
  indicatorGlow: string
}

const METALLIC_PALETTE: FaderCapPalette = {
  bodyLight: '#f0dec0',
  bodyMid: '#c4ae86',
  bodyDark: '#8a7550',
  bodyStroke: '#1c1812',
  saddleTop: '#e4cfa7',
  saddleHighlight: '#fff4dc',
  saddleValley: '#937d57',
  saddleLowerRidge: '#d8c39b',
  saddleBottom: '#786442',
  glint: '#fff6e0',
  ribLight: 'rgba(255, 248, 226, 0.42)',
  ribDark: 'rgba(42, 30, 12, 0.42)',
  indicator: '#232017',
  indicatorGlow: 'rgba(242, 223, 184, 0.45)',
}

const DARK_PALETTE: FaderCapPalette = {
  bodyLight: '#525864',
  bodyMid: '#2d313a',
  bodyDark: '#121418',
  bodyStroke: '#07080a',
  saddleTop: '#454b56',
  saddleHighlight: '#6f7786',
  saddleValley: '#1b1e24',
  saddleLowerRidge: '#3f4550',
  saddleBottom: '#101216',
  glint: '#d4deee',
  ribLight: 'rgba(215, 226, 244, 0.16)',
  ribDark: 'rgba(0, 0, 0, 0.55)',
  indicator: '#f5ba52',
  indicatorGlow: 'rgba(245, 186, 82, 0.45)',
}

const VERTICAL_FACETS = buildCapFacets(CAP_VB_W, CAP_VB_H, 2.5, 3)
const HORIZONTAL_FACETS = buildCapFacets(CAP_VB_H, CAP_VB_W, 2.5, 3)
const LARGE_VERTICAL_FACETS = buildCapFacets(LARGE_CAP_VB_W, LARGE_CAP_VB_H, 2.5, 3.5)
const LARGE_HORIZONTAL_FACETS = buildCapFacets(LARGE_CAP_VB_H, LARGE_CAP_VB_W, 2.5, 3.5)

/**
 * Tall studio-console fader cap with curved chrome crests, stepped machined
 * grip ribs descending into a concave saddle, and a deep center waist slot.
 */
const TallConsoleFaderCapSvg = memo(function TallConsoleFaderCapSvg({
  id,
  normalized,
  orientation,
  palette,
}: {
  id: string
  normalized: number
  orientation: HardwareFaderOrientation
  palette: FaderCapPalette
}) {
  const horizontal = orientation === 'horizontal'
  const w = horizontal ? LARGE_CAP_VB_H : LARGE_CAP_VB_W
  const h = horizontal ? LARGE_CAP_VB_W : LARGE_CAP_VB_H
  const facets = horizontal ? LARGE_HORIZONTAL_FACETS : LARGE_VERTICAL_FACETS
  const light = computeFaderLighting(normalized, orientation)

  // Specular highlights glide across the curved upper & lower crests as cap moves
  const topCrestStop = Math.max(8, Math.min(24, 15 + light.specularShift * 0.7))
  const valleyStop = Math.max(44, Math.min(56, 50 + light.specularShift * 0.35))
  const bottomCrestStop = Math.max(76, Math.min(92, 85 + light.specularShift * 0.6))

  // Three stepped machined ribs on each side of the center waist slot
  const stepPositions = [15.5, 21.0, 26.5, 41.5, 47.0, 52.5]

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className={styles.capSvg} aria-hidden="true">
      <defs>
        {/* Outer machined aluminum/chrome casing */}
        <linearGradient
          id={`${id}-tall-body`}
          gradientUnits="userSpaceOnUse"
          x1="0"
          y1="0"
          x2={w}
          y2={h}
        >
          <stop offset="0%" stopColor={palette.bodyLight} />
          <stop offset="48%" stopColor={palette.bodyMid} />
          <stop offset="100%" stopColor={palette.bodyDark} />
        </linearGradient>

        {/* Deep concave saddle sweep across the tall cap */}
        <linearGradient
          id={`${id}-tall-saddle`}
          gradientUnits="userSpaceOnUse"
          x1={horizontal ? 2 : 0}
          y1={horizontal ? 0 : 2}
          x2={horizontal ? w - 2 : 0}
          y2={horizontal ? 0 : h - 2}
        >
          <stop offset="0%" stopColor={palette.saddleTop} />
          <stop offset={`${topCrestStop.toFixed(1)}%`} stopColor={palette.saddleHighlight} />
          <stop offset="32%" stopColor={palette.bodyMid} />
          <stop offset={`${valleyStop.toFixed(1)}%`} stopColor={palette.saddleValley} />
          <stop offset="68%" stopColor={palette.bodyMid} />
          <stop offset={`${bottomCrestStop.toFixed(1)}%`} stopColor={palette.saddleLowerRidge} />
          <stop offset="100%" stopColor={palette.saddleBottom} />
        </linearGradient>

        {/* Lateral cylindrical sheen across the width of the cap */}
        <linearGradient
          id={`${id}-tall-cross`}
          gradientUnits="userSpaceOnUse"
          x1={horizontal ? 0 : 2}
          y1={horizontal ? 2 : 0}
          x2={horizontal ? 0 : w - 2}
          y2={horizontal ? h - 2 : 0}
        >
          <stop
            offset="0%"
            stopColor={palette.glint}
            stopOpacity={(0.36 * light.lightExposure).toFixed(3)}
          />
          <stop offset="28%" stopColor={palette.glint} stopOpacity="0.06" />
          <stop offset="65%" stopColor="#000" stopOpacity="0.04" />
          <stop
            offset="100%"
            stopColor="#000"
            stopOpacity={(0.3 * (1 - light.lightExposure * 0.45)).toFixed(3)}
          />
        </linearGradient>

        <filter id={`${id}-tall-shadow`} x="-40%" y="-30%" width="180%" height="160%">
          <feGaussianBlur stdDeviation="2.5" />
        </filter>
      </defs>

      {/* Position-dependent cast drop shadow */}
      <rect
        x={2 + light.shadowDx}
        y={2 + light.shadowDy}
        width={w - 4}
        height={h - 4}
        rx="4"
        fill="#000"
        opacity={light.shadowOpacity}
        filter={`url(#${id}-tall-shadow)`}
      />

      {/* Outer machined cap shell */}
      <rect
        x="2"
        y="2"
        width={w - 4}
        height={h - 4}
        rx="3.8"
        fill={`url(#${id}-tall-body)`}
        stroke={palette.bodyStroke}
        strokeWidth="1.25"
      />

      {/* Curved concave metallic saddle */}
      <rect
        x="4"
        y="4"
        width={w - 8}
        height={h - 8}
        rx="2.4"
        fill={`url(#${id}-tall-saddle)`}
        stroke="rgba(0, 0, 0, 0.28)"
        strokeWidth="0.65"
      />

      {/* Side-to-side cylindrical lighting sheen */}
      <rect x="4" y="4" width={w - 8} height={h - 8} rx="2.4" fill={`url(#${id}-tall-cross)`} />

      {/* Bright curved crest specular bands near top & bottom shoulders */}
      {horizontal ? (
        <>
          <rect
            x="6.5"
            y="5.5"
            width="4.5"
            height={h - 11}
            rx="1.5"
            fill={palette.glint}
            opacity={(0.34 + light.lightExposure * 0.22).toFixed(3)}
          />
          <rect
            x={w - 11}
            y="5.5"
            width="4.5"
            height={h - 11}
            rx="1.5"
            fill={palette.glint}
            opacity={(0.18 + light.lightExposure * 0.14).toFixed(3)}
          />
        </>
      ) : (
        <>
          <rect
            x="5.5"
            y="6.5"
            width={w - 11}
            height="4.5"
            rx="1.5"
            fill={palette.glint}
            opacity={(0.34 + light.lightExposure * 0.22).toFixed(3)}
          />
          <rect
            x="5.5"
            y={h - 11}
            width={w - 11}
            height="4.5"
            rx="1.5"
            fill={palette.glint}
            opacity={(0.18 + light.lightExposure * 0.14).toFixed(3)}
          />
        </>
      )}

      {/* Stepped machined grip ribs descending toward the center waist */}
      {horizontal ? (
        <g strokeLinecap="round">
          {stepPositions.map((pos) => {
            const upperHalf = pos < w / 2
            return (
              <g key={pos}>
                <line
                  x1={pos}
                  y1="5.2"
                  x2={pos}
                  y2={h - 5.2}
                  stroke={palette.ribDark}
                  strokeWidth="1.35"
                />
                <line
                  x1={pos + (upperHalf ? -1.1 : 1.1)}
                  y1="5.2"
                  x2={pos + (upperHalf ? -1.1 : 1.1)}
                  y2={h - 5.2}
                  stroke={palette.glint}
                  strokeOpacity={upperHalf ? 0.62 : 0.45}
                  strokeWidth="0.95"
                />
              </g>
            )
          })}
        </g>
      ) : (
        <g strokeLinecap="round">
          {stepPositions.map((pos) => {
            const upperHalf = pos < h / 2
            return (
              <g key={pos}>
                <line
                  x1="5.2"
                  y1={pos}
                  x2={w - 5.2}
                  y2={pos}
                  stroke={palette.ribDark}
                  strokeWidth="1.35"
                />
                <line
                  x1="5.2"
                  y1={pos + (upperHalf ? -1.1 : 1.1)}
                  x2={w - 5.2}
                  y2={pos + (upperHalf ? -1.1 : 1.1)}
                  stroke={palette.glint}
                  strokeOpacity={upperHalf ? 0.62 : 0.45}
                  strokeWidth="0.95"
                />
              </g>
            )
          })}
        </g>
      )}

      {/* Deep crisp center waist slot cutting across the cap */}
      {horizontal ? (
        <>
          <rect x={w / 2 - 2} y="2.2" width="4" height={h - 4.4} fill={palette.indicator} />
          <line
            x1={w / 2 + 2.4}
            y1="3.5"
            x2={w / 2 + 2.4}
            y2={h - 3.5}
            stroke={palette.indicatorGlow}
            strokeWidth="0.9"
          />
        </>
      ) : (
        <>
          <rect x="2.2" y={h / 2 - 2} width={w - 4.4} height="4" fill={palette.indicator} />
          <line
            x1="3.5"
            y1={h / 2 + 2.4}
            x2={w - 3.5}
            y2={h / 2 + 2.4}
            stroke={palette.indicatorGlow}
            strokeWidth="0.9"
          />
        </>
      )}

      {/* Directional bevel lighting on the four outer edges */}
      <g fill="none" strokeLinecap="round" strokeWidth="1.3">
        {facets.map((facet, i) => {
          const facing = capFacetFacing(facet)
          const lit = facing > 0 ? light.glintIntensity * facing : 0
          const dark = facing < 0 ? light.shadeIntensity * -facing : 0
          if (lit < 0.02 && dark < 0.02) return null
          return (
            <path
              key={i}
              d={facet.d}
              stroke={lit >= dark ? palette.glint : '#000'}
              opacity={Math.max(lit, dark)}
            />
          )
        })}
      </g>
    </svg>
  )
})

const isDev = Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV)
const warnedVariants = new Set<string>()

const MetallicFaderCapSvg = memo(function MetallicFaderCapSvg({
  id,
  normalized,
  orientation,
  palette,
}: {
  id: string
  normalized: number
  orientation: HardwareFaderOrientation
  palette: FaderCapPalette
}) {
  const horizontal = orientation === 'horizontal'
  const w = horizontal ? CAP_VB_H : CAP_VB_W
  const h = horizontal ? CAP_VB_W : CAP_VB_H
  const facets = horizontal ? HORIZONTAL_FACETS : VERTICAL_FACETS
  const light = computeFaderLighting(normalized, orientation)

  // Shift the metallic highlight stops smoothly along the concave saddle
  const hiStop = Math.max(10, Math.min(34, 22 + light.specularShift))
  const valleyStop = Math.max(42, Math.min(58, 50 + light.specularShift * 0.4))
  const lowerRidgeStop = Math.max(66, Math.min(86, 76 + light.specularShift * 0.6))

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className={styles.capSvg} aria-hidden="true">
      <defs>
        {/* Outer metallic housing lit from top-left */}
        <linearGradient
          id={`${id}-body`}
          gradientUnits="userSpaceOnUse"
          x1="0"
          y1="0"
          x2={w}
          y2={h}
        >
          <stop offset="0%" stopColor={palette.bodyLight} />
          <stop offset="50%" stopColor={palette.bodyMid} />
          <stop offset="100%" stopColor={palette.bodyDark} />
        </linearGradient>

        {/* Contoured concave finger-saddle metallic reflection (perpendicular to grip) */}
        <linearGradient
          id={`${id}-saddle`}
          gradientUnits="userSpaceOnUse"
          x1={horizontal ? 2 : 0}
          y1={horizontal ? 0 : 2}
          x2={horizontal ? w - 2 : 0}
          y2={horizontal ? 0 : h - 2}
        >
          <stop offset="0%" stopColor={palette.saddleTop} />
          <stop offset={`${hiStop.toFixed(1)}%`} stopColor={palette.saddleHighlight} />
          <stop offset={`${valleyStop.toFixed(1)}%`} stopColor={palette.saddleValley} />
          <stop offset={`${lowerRidgeStop.toFixed(1)}%`} stopColor={palette.saddleLowerRidge} />
          <stop offset="100%" stopColor={palette.saddleBottom} />
        </linearGradient>

        {/* Subtle cross-sheen simulating brushed aluminum from top-left */}
        <linearGradient
          id={`${id}-sheen`}
          gradientUnits="userSpaceOnUse"
          x1="0"
          y1="0"
          x2={w}
          y2={h}
        >
          <stop
            offset="0%"
            stopColor={palette.glint}
            stopOpacity={(0.22 * light.lightExposure).toFixed(3)}
          />
          <stop offset="55%" stopColor={palette.glint} stopOpacity="0" />
          <stop
            offset="100%"
            stopColor="#000"
            stopOpacity={(0.26 * (1 - light.lightExposure * 0.6)).toFixed(3)}
          />
        </linearGradient>

        <filter id={`${id}-cap-shadow`} x="-40%" y="-40%" width="180%" height="180%">
          <feGaussianBlur stdDeviation="2.2" />
        </filter>
      </defs>

      {/* Position-dependent cast drop shadow */}
      <rect
        x={2 + light.shadowDx}
        y={2 + light.shadowDy}
        width={w - 4}
        height={h - 4}
        rx="3.5"
        fill="#000"
        opacity={light.shadowOpacity}
        filter={`url(#${id}-cap-shadow)`}
      />

      {/* Outer machined metallic cap body */}
      <rect
        x="2"
        y="2"
        width={w - 4}
        height={h - 4}
        rx="3.2"
        fill={`url(#${id}-body)`}
        stroke={palette.bodyStroke}
        strokeWidth="1.2"
      />

      {/* Recessed concave metallic finger saddle */}
      <rect
        x="4.2"
        y="4.2"
        width={w - 8.4}
        height={h - 8.4}
        rx="2"
        fill={`url(#${id}-saddle)`}
        stroke="rgba(0, 0, 0, 0.25)"
        strokeWidth="0.6"
      />

      {/* Position-modulated directional sheen */}
      <rect x="4.2" y="4.2" width={w - 8.4} height={h - 8.4} rx="2" fill={`url(#${id}-sheen)`} />

      {/* Machined grip ridges on both shoulders of the concave saddle */}
      {horizontal ? (
        <g strokeWidth="0.8" strokeLinecap="round">
          {[7.5, 10.5, w - 10.5, w - 7.5].map((x) => (
            <g key={x}>
              <line x1={x} y1="6.5" x2={x} y2={h - 6.5} stroke={palette.ribDark} />
              <line x1={x + 0.8} y1="6.5" x2={x + 0.8} y2={h - 6.5} stroke={palette.ribLight} />
            </g>
          ))}
        </g>
      ) : (
        <g strokeWidth="0.8" strokeLinecap="round">
          {[7.5, 10.5, h - 10.5, h - 7.5].map((y) => (
            <g key={y}>
              <line x1="6.5" y1={y} x2={w - 6.5} y2={y} stroke={palette.ribDark} />
              <line x1="6.5" y1={y + 0.8} x2={w - 6.5} y2={y + 0.8} stroke={palette.ribLight} />
            </g>
          ))}
        </g>
      )}

      {/* Center engraved indicator line */}
      {horizontal ? (
        <>
          <line
            x1={w / 2 + 0.9}
            y1="5"
            x2={w / 2 + 0.9}
            y2={h - 5}
            stroke={palette.indicatorGlow}
            strokeWidth="1"
          />
          <line
            x1={w / 2}
            y1="4.5"
            x2={w / 2}
            y2={h - 4.5}
            stroke={palette.indicator}
            strokeWidth="2.1"
            strokeLinecap="round"
          />
        </>
      ) : (
        <>
          <line
            x1="5"
            y1={h / 2 + 0.9}
            x2={w - 5}
            y2={h / 2 + 0.9}
            stroke={palette.indicatorGlow}
            strokeWidth="1"
          />
          <line
            x1="4.5"
            y1={h / 2}
            x2={w - 4.5}
            y2={h / 2}
            stroke={palette.indicator}
            strokeWidth="2.1"
            strokeLinecap="round"
          />
        </>
      )}

      {/* Directional bevel lighting on the four outer edges (like HardwareKnob LitFacets) */}
      <g fill="none" strokeLinecap="round" strokeWidth="1.25">
        {facets.map((facet, i) => {
          const facing = capFacetFacing(facet)
          const lit = facing > 0 ? light.glintIntensity * facing : 0
          const dark = facing < 0 ? light.shadeIntensity * -facing : 0
          if (lit < 0.02 && dark < 0.02) return null
          return (
            <path
              key={i}
              d={facet.d}
              stroke={lit >= dark ? palette.glint : '#000'}
              opacity={Math.max(lit, dark)}
            />
          )
        })}
      </g>
    </svg>
  )
})

/**
 * The cap's lighting changes by a few percent over the whole travel, so step it.
 * Between steps the memoized SVG is reused, and a fast drag only moves the cap.
 */
const LIGHT_STEPS = 16
function stepLight(props: HardwareFaderVariantRenderProps): HardwareFaderVariantRenderProps {
  return { ...props, normalized: Math.round(props.normalized * LIGHT_STEPS) / LIGHT_STEPS }
}

function renderMetallicDefault(raw: HardwareFaderVariantRenderProps): ReactNode {
  const props = stepLight(raw)
  return props.size === 'large' ? (
    <TallConsoleFaderCapSvg {...props} palette={METALLIC_PALETTE} />
  ) : (
    <MetallicFaderCapSvg {...props} palette={METALLIC_PALETTE} />
  )
}

function renderDarkAnodized(raw: HardwareFaderVariantRenderProps): ReactNode {
  const props = stepLight(raw)
  return props.size === 'large' ? (
    <TallConsoleFaderCapSvg {...props} palette={DARK_PALETTE} />
  ) : (
    <MetallicFaderCapSvg {...props} palette={DARK_PALETTE} />
  )
}

export const HARDWARE_FADER_VARIANTS: Record<
  BuiltinHardwareFaderVariant,
  HardwareFaderVariantRenderer
> = {
  default: renderMetallicDefault,
  dark: renderDarkAnodized,
}

export function resolveVariant(
  variant: string,
  variantMap?: Partial<Record<string, HardwareFaderVariantRenderer>> | undefined,
): HardwareFaderVariantRenderer {
  const custom = variantMap?.[variant]
  if (custom) return custom

  if (Object.hasOwn(HARDWARE_FADER_VARIANTS, variant)) {
    return HARDWARE_FADER_VARIANTS[variant as BuiltinHardwareFaderVariant]
  }

  if (isDev && !warnedVariants.has(variant)) {
    warnedVariants.add(variant)
    console.warn(`HardwareFader: unknown variant "${variant}", falling back to "default".`)
  }
  return HARDWARE_FADER_VARIANTS.default
}
