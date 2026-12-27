import { memo, type ReactNode } from 'react'
import styles from './HardwareSwitch.module.css'
import {
  SWITCH_CX,
  SWITCH_CY,
  SWITCH_VIEWBOX_HEIGHT,
  SWITCH_VIEWBOX_WIDTH,
  buildHexNutFacets,
  buildHexNutPath,
  computeSwitchLighting,
  hexFacetFacing,
} from './geometry'

export type BuiltinHardwareSwitchVariant = 'default' | 'dark'
export type HardwareSwitchVariant = BuiltinHardwareSwitchVariant | (string & {})

export interface HardwareSwitchVariantRenderProps {
  id: string
  checked: boolean
}

export type HardwareSwitchVariantRenderer = (props: HardwareSwitchVariantRenderProps) => ReactNode

interface SwitchPalette {
  /** Hex nut face gradient (lit top-left -> mid -> shadow bottom-right) */
  nutTop: string
  nutMid: string
  nutBottom: string
  nutStroke: string
  /** Hex bevel glint color */
  glint: string
  /** Threaded collar bevel gradient */
  collarTop: string
  collarMid: string
  collarBottom: string
  /** Dark recessed cavity */
  cavityCenter: string
  cavityEdge: string
  /** Lever shaft cylindrical gradient (top lit -> mid -> core shadow -> bounce) */
  shaftTop: string
  shaftHighlight: string
  shaftMid: string
  shaftCore: string
  shaftBounce: string
  shaftStroke: string
  /** Lever shaft longitudinal shift when leaning left (toward light) vs right (away) */
  shaftLeftTint: string
  shaftRightShade: string
  /** Tip dome metallic gradient */
  tipBright: string
  tipMid: string
  tipCore: string
  tipRim: string
  tipCenterDark: string
}

const BRASS_PALETTE: SwitchPalette = {
  nutTop: '#f0dec0',
  nutMid: '#c4ae86',
  nutBottom: '#7a6745',
  nutStroke: '#1c1812',
  glint: '#fff6e0',
  collarTop: '#e4cfa7',
  collarMid: '#9c8660',
  collarBottom: '#433824',
  cavityCenter: '#080705',
  cavityEdge: '#1c1812',
  shaftTop: '#ebd7b4',
  shaftHighlight: '#fff5de',
  shaftMid: '#a28c66',
  shaftCore: '#2b2418',
  shaftBounce: '#7c6a4a',
  shaftStroke: '#1c1812',
  shaftLeftTint: 'rgba(255, 246, 224, 0.24)',
  shaftRightShade: 'rgba(24, 18, 8, 0.3)',
  tipBright: '#fff8e6',
  tipMid: '#c4ae86',
  tipCore: '#3a301f',
  tipRim: '#8a7550',
  tipCenterDark: 'rgba(22, 17, 10, 0.72)',
}

const DARK_PALETTE: SwitchPalette = {
  nutTop: '#4e5460',
  nutMid: '#2d3139',
  nutBottom: '#14161b',
  nutStroke: '#07080a',
  glint: '#d4deee',
  collarTop: '#424752',
  collarMid: '#24272e',
  collarBottom: '#0f1115',
  cavityCenter: '#040507',
  cavityEdge: '#0e1014',
  shaftTop: '#6c7380',
  shaftHighlight: '#adb6c4',
  shaftMid: '#373b44',
  shaftCore: '#111317',
  shaftBounce: '#2a2e36',
  shaftStroke: '#07080a',
  shaftLeftTint: 'rgba(215, 226, 244, 0.18)',
  shaftRightShade: 'rgba(4, 5, 8, 0.36)',
  tipBright: '#d7e0ee',
  tipMid: '#515763',
  tipCore: '#14171c',
  tipRim: '#383d46',
  tipCenterDark: 'rgba(5, 6, 9, 0.82)',
}

const HEX_NUT_PATH = buildHexNutPath(35.5, 0.15)
const HEX_INNER_BEVEL_PATH = buildHexNutPath(32.5, 0.14)
const HEX_FACETS = buildHexNutFacets(34.3, 0.15)

const isDev = Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV)
const warnedVariants = new Set<string>()

const MetallicToggleSvg = memo(function MetallicToggleSvg({
  id,
  checked,
  palette,
}: {
  id: string
  checked: boolean
  palette: SwitchPalette
}) {
  const light = computeSwitchLighting(checked)

  return (
    <svg
      viewBox={`0 0 ${SWITCH_VIEWBOX_WIDTH} ${SWITCH_VIEWBOX_HEIGHT}`}
      className={styles.svg}
      aria-hidden="true"
    >
      <defs>
        {/* Hex nut face lit from top-left */}
        <linearGradient
          id={`${id}-nut`}
          gradientUnits="userSpaceOnUse"
          x1="34"
          y1="10"
          x2="94"
          y2="74"
        >
          <stop offset="0%" stopColor={palette.nutTop} />
          <stop offset="52%" stopColor={palette.nutMid} />
          <stop offset="100%" stopColor={palette.nutBottom} />
        </linearGradient>

        {/* Circular bushing collar */}
        <linearGradient
          id={`${id}-collar`}
          gradientUnits="userSpaceOnUse"
          x1="44"
          y1="22"
          x2="84"
          y2="62"
        >
          <stop offset="0%" stopColor={palette.collarTop} />
          <stop offset="50%" stopColor={palette.collarMid} />
          <stop offset="100%" stopColor={palette.collarBottom} />
        </linearGradient>

        {/* Recessed pivot cavity */}
        <radialGradient
          id={`${id}-cavity`}
          gradientUnits="userSpaceOnUse"
          cx={SWITCH_CX + 2}
          cy={SWITCH_CY + 2}
          r="15"
        >
          <stop offset="0%" stopColor={palette.cavityCenter} />
          <stop offset="78%" stopColor={palette.cavityCenter} />
          <stop offset="100%" stopColor={palette.cavityEdge} />
        </radialGradient>

        {/* Cylindrical cross-section shading across the horizontal bat shaft */}
        <linearGradient
          id={`${id}-shaft-cyl`}
          gradientUnits="userSpaceOnUse"
          x1="0"
          y1={SWITCH_CY - 15.5}
          x2="0"
          y2={SWITCH_CY + 15.5}
        >
          <stop offset="0%" stopColor={palette.shaftTop} />
          <stop offset="22%" stopColor={palette.shaftHighlight} />
          <stop offset="48%" stopColor={palette.shaftMid} />
          <stop offset="78%" stopColor={palette.shaftCore} />
          <stop offset="100%" stopColor={palette.shaftBounce} />
        </linearGradient>

        {/* Position-dependent longitudinal light falloff along the bat shaft */}
        <linearGradient
          id={`${id}-shaft-pos`}
          gradientUnits="userSpaceOnUse"
          x1={SWITCH_CX}
          y1={SWITCH_CY}
          x2={light.tipX}
          y2={light.tipY}
        >
          <stop offset="0%" stopColor="rgba(0, 0, 0, 0.42)" />
          <stop
            offset="48%"
            stopColor={checked ? 'rgba(0, 0, 0, 0.04)' : 'rgba(255, 255, 255, 0.04)'}
          />
          <stop
            offset="100%"
            stopColor={checked ? palette.shaftRightShade : palette.shaftLeftTint}
          />
        </linearGradient>

        {/* Rounded chrome bat tip dome with position-shifted focal point */}
        <radialGradient
          id={`${id}-tip`}
          gradientUnits="userSpaceOnUse"
          cx={light.tipX}
          cy={light.tipY}
          r={light.tipRy * 1.15}
          fx={light.tipGradFx}
          fy={light.tipGradFy}
        >
          <stop offset="0%" stopColor={palette.tipBright} />
          <stop offset="34%" stopColor={palette.tipMid} />
          <stop offset="72%" stopColor={palette.tipCore} />
          <stop offset="100%" stopColor={palette.tipRim} />
        </radialGradient>

        {/* Soft blur for ground + cast shadows */}
        <filter id={`${id}-shadow`} x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="2.6" />
        </filter>
        <filter id={`${id}-lever-shadow`} x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="2.1" />
        </filter>
      </defs>

      {/* Nut ambient drop shadow (bottom-right, opposite top-left light) */}
      <path
        d={HEX_NUT_PATH}
        transform="translate(2.5 3.5)"
        fill="rgba(0, 0, 0, 0.55)"
        filter={`url(#${id}-shadow)`}
      />

      {/* Hexagonal nut body */}
      <path
        d={HEX_NUT_PATH}
        fill={`url(#${id}-nut)`}
        stroke={palette.nutStroke}
        strokeWidth="1.4"
        strokeLinejoin="round"
      />

      {/* Inner hex chamfer highlight */}
      <path
        d={HEX_INNER_BEVEL_PATH}
        fill="none"
        stroke={palette.glint}
        strokeOpacity="0.18"
        strokeWidth="1"
        strokeLinejoin="round"
      />

      {/* Directional edge lighting on the six hex facets */}
      <g fill="none" strokeLinecap="round" strokeWidth="1.5">
        {HEX_FACETS.map((facet, i) => {
          const facing = hexFacetFacing(facet)
          const lit = facing > 0 ? 0.65 * facing ** 2 : 0
          const dark = facing < 0 ? 0.45 * -facing : 0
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

      {/* Dark groove separating nut and circular bushing */}
      <circle
        cx={SWITCH_CX}
        cy={SWITCH_CY}
        r="22.5"
        fill="none"
        stroke="#0b0c0e"
        strokeWidth="2.4"
      />

      {/* Circular bushing collar */}
      <circle
        cx={SWITCH_CX}
        cy={SWITCH_CY}
        r="20.6"
        fill={`url(#${id}-collar)`}
        stroke="rgba(255, 255, 255, 0.22)"
        strokeWidth="0.9"
      />

      {/* Dark recessed pivot well */}
      <circle
        cx={SWITCH_CX}
        cy={SWITCH_CY}
        r="14.5"
        fill={`url(#${id}-cavity)`}
        stroke="#060709"
        strokeWidth="1.2"
      />

      {/* Position-dependent cast shadow thrown by the lever */}
      <path
        d={light.castShadowPath}
        fill="#000"
        opacity={light.castShadowOpacity}
        filter={`url(#${id}-lever-shadow)`}
      />

      {/* Bat-handle lever assembly */}
      <g data-testid="hardware-switch-lever" data-position={checked ? 'right' : 'left'}>
        {/* Base cylindrical shadow cap inside cavity */}
        <circle cx={SWITCH_CX - light.tilt * 2} cy={SWITCH_CY} r="6.2" fill={palette.shaftCore} />

        {/* Tapered metallic shaft */}
        <path
          d={light.shaftPath}
          fill={`url(#${id}-shaft-cyl)`}
          stroke={palette.shaftStroke}
          strokeWidth="1.2"
          strokeLinejoin="round"
        />

        {/* Longitudinal light/shadow modulation based on lever tilt */}
        <path d={light.shaftPath} fill={`url(#${id}-shaft-pos)`} />

        {/* Grazing specular highlight along the upper shaft ridge */}
        <path
          d={light.shaftHighlightPath}
          fill={palette.glint}
          opacity={light.shaftSpecularOpacity}
        />

        {/* Rounded bat tip dome */}
        <ellipse
          cx={light.tipX}
          cy={light.tipY}
          rx={light.tipRx}
          ry={light.tipRy}
          fill={`url(#${id}-tip)`}
          stroke={palette.shaftStroke}
          strokeWidth="1.25"
        />

        {/* Classic chrome dome dark center reflection */}
        <ellipse
          cx={light.tipX + light.tilt * 0.8}
          cy={light.tipY + 1.0}
          rx={light.tipRx * 0.37}
          ry={light.tipRy * 0.37}
          fill={palette.tipCenterDark}
        />

        {/* Top-left specular highlight crescent on the dome */}
        <ellipse
          cx={light.tipSpecularCx}
          cy={light.tipSpecularCy}
          rx={4.8}
          ry={3.1}
          transform={`rotate(-28 ${light.tipSpecularCx.toFixed(2)} ${light.tipSpecularCy.toFixed(2)})`}
          fill={palette.glint}
          opacity={light.tipSpecularOpacity}
        />
      </g>
    </svg>
  )
})

function renderBrassDefault({ id, checked }: HardwareSwitchVariantRenderProps): ReactNode {
  return <MetallicToggleSvg id={id} checked={checked} palette={BRASS_PALETTE} />
}

function renderDarkAnodized({ id, checked }: HardwareSwitchVariantRenderProps): ReactNode {
  return <MetallicToggleSvg id={id} checked={checked} palette={DARK_PALETTE} />
}

export const HARDWARE_SWITCH_VARIANTS: Record<
  BuiltinHardwareSwitchVariant,
  HardwareSwitchVariantRenderer
> = {
  default: renderBrassDefault,
  dark: renderDarkAnodized,
}

export function resolveVariant(
  variant: string,
  variantMap?: Partial<Record<string, HardwareSwitchVariantRenderer>> | undefined,
): HardwareSwitchVariantRenderer {
  const custom = variantMap?.[variant]
  if (custom) return custom

  if (Object.hasOwn(HARDWARE_SWITCH_VARIANTS, variant)) {
    return HARDWARE_SWITCH_VARIANTS[variant as BuiltinHardwareSwitchVariant]
  }

  if (isDev && !warnedVariants.has(variant)) {
    warnedVariants.add(variant)
    console.warn(`HardwareSwitch: unknown variant "${variant}", falling back to "default".`)
  }
  return HARDWARE_SWITCH_VARIANTS.default
}
