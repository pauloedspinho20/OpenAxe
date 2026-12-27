import { memo, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import styles from './HardwareKnob.module.css'
import {
  buildKnurledSkirtPath,
  buildScallopedSkirtFacets,
  buildScallopedSkirtPath,
  facetFacing,
  type SkirtFacet,
} from './geometry'

export type BuiltinHardwareKnobVariant = 'default' | 'dark'
export type HardwareKnobVariant = BuiltinHardwareKnobVariant | (string & {})

export interface HardwareKnobVariantRenderProps {
  id: string
  angle: number
}

export type HardwareKnobVariantRenderer = (props: HardwareKnobVariantRenderProps) => ReactNode

const SCALLOPED_SKIRT_PATH = buildScallopedSkirtPath(1.05)
const SCALLOPED_RIDGE_PATH = buildScallopedSkirtPath(0.965)
const KNURLED_SKIRT_PATH = buildKnurledSkirtPath(28, 52.5, 56.5)
/** The outer edge (just inside the silhouette) and the top bevel, as faces. */
const SCALLOPED_RIM_FACETS = buildScallopedSkirtFacets(1.03)
const SCALLOPED_RIDGE_FACETS = buildScallopedSkirtFacets(0.965)

const GLINT = '#fff1dc'
const SPECULAR_POWER = 6

const SKIRT_CENTER = 64
const SKIRT_LIGHT_CX = 47
const SKIRT_LIGHT_CY = 42
const SKIRT_LIGHT_R = 84

function counterRotateGradient(angle: number): string {
  const counterAngle = angle === 0 ? 0 : -angle
  return `rotate(${counterAngle} ${SKIRT_CENTER} ${SKIRT_CENTER})`
}

const isDev = Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV)
const warnedVariants = new Set<string>()

interface FacetLight {
  facets: SkirtFacet[]
  glint: number
  shade: number
  width: number
}

const RIDGE_LIGHT: FacetLight = {
  facets: SCALLOPED_RIDGE_FACETS,
  glint: 0.55,
  shade: 0,
  width: 1.2,
}
const RIM_LIGHT: FacetLight = {
  facets: SCALLOPED_RIM_FACETS,
  glint: 0.85,
  shade: 0.35,
  width: 1.6,
}
const VINTAGE_LIGHTS = [RIDGE_LIGHT, RIM_LIGHT]
const NO_LIGHTS: FacetLight[] = []

/** In steps of 1/50, finer than the eye sees here, so a small turn repaints few faces. */
function facetPaint({ glint, shade }: FacetLight, facet: SkirtFacet, angle: number) {
  const facing = facetFacing(facet, angle)
  const lit = facing > 0 ? glint * facet.weight * facing ** SPECULAR_POWER : 0
  const dark = facing < 0 ? shade * -facing : 0
  return {
    stroke: lit >= dark ? GLINT : '#000',
    opacity: String(Math.round(Math.max(lit, dark) * 50) / 50),
  }
}

/**
 * The faces of the skirt's edge, lit from the fixed light: glints travel round
 * the edge as the knob turns, and the faces turned away darken. React draws them
 * once; useSkirtLight relights them.
 */
function LitFacets({ light, angle }: { light: FacetLight; angle: number }) {
  return (
    <g fill="none" strokeLinecap="round" strokeWidth={light.width}>
      {light.facets.map((facet, i) => (
        <path key={i} d={facet.d} {...facetPaint(light, facet, angle)} data-facet="" />
      ))}
    </g>
  )
}

function setIfChanged(el: Element, name: string, value: string) {
  if (el.getAttribute(name) !== value) el.setAttribute(name, value)
}

function relight(svg: SVGSVGElement, lights: FacetLight[], angle: number) {
  const gradient = svg.querySelector('radialGradient')
  if (gradient) setIfChanged(gradient, 'gradientTransform', counterRotateGradient(angle))
  const paths = svg.querySelectorAll('[data-facet]')
  let i = 0
  for (const light of lights) {
    for (const facet of light.facets) {
      const path = paths[i++]
      if (!path) return
      const { stroke, opacity } = facetPaint(light, facet, angle)
      setIfChanged(path, 'opacity', opacity)
      if (opacity !== '0') setIfChanged(path, 'stroke', stroke)
    }
  }
}

/**
 * Keeps a skirt's light still while the skirt turns. A drag moves the knob on
 * every pointer event, and rendering some 60 elements each time made it lag, so
 * this writes only the attributes that changed, straight to the SVG.
 *
 * `drawnAt` never changes: the drawing must be a memo that takes it instead of
 * the angle, or React would write over these attributes.
 */
function useSkirtLight(angle: number, lights: FacetLight[]) {
  const ref = useRef<SVGSVGElement>(null)
  const [drawnAt] = useState(angle)
  const litAt = useRef(drawnAt)
  useLayoutEffect(() => {
    if (!ref.current || litAt.current === angle) return
    litAt.current = angle
    relight(ref.current, lights, angle)
  }, [angle, lights])
  return { ref, drawnAt }
}

interface SkirtDrawingProps {
  id: string
  drawnAt: number
  svgRef: React.RefObject<SVGSVGElement | null>
}

const VintageSkirtDrawing = memo(function VintageSkirtDrawing({
  id,
  drawnAt,
  svgRef,
}: SkirtDrawingProps) {
  return (
    <svg ref={svgRef} viewBox="0 0 128 128" className={styles.skirtSvg} aria-hidden="true">
      <defs>
        <radialGradient
          id={`${id}-skirt-grad`}
          gradientUnits="userSpaceOnUse"
          cx={SKIRT_LIGHT_CX}
          cy={SKIRT_LIGHT_CY}
          r={SKIRT_LIGHT_R}
          gradientTransform={counterRotateGradient(drawnAt)}
        >
          <stop offset="0%" stopColor="#3d3936" />
          <stop offset="55%" stopColor="#272321" />
          <stop offset="100%" stopColor="#161413" />
        </radialGradient>
      </defs>
      <path
        d={SCALLOPED_SKIRT_PATH}
        fill={`url(#${id}-skirt-grad)`}
        stroke="#0b0a09"
        strokeWidth="2"
      />
      <path
        d={SCALLOPED_RIDGE_PATH}
        fill="none"
        stroke="rgba(122, 116, 111, 0.22)"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      {VINTAGE_LIGHTS.map((light, i) => (
        <LitFacets key={i} light={light} angle={drawnAt} />
      ))}
    </svg>
  )
})

export function VintageSkirtSvg({ id, angle }: { id: string; angle: number }) {
  const { ref, drawnAt } = useSkirtLight(angle, VINTAGE_LIGHTS)
  return <VintageSkirtDrawing id={id} drawnAt={drawnAt} svgRef={ref} />
}

const DarkSkirtDrawing = memo(function DarkSkirtDrawing({
  id,
  drawnAt,
  svgRef,
}: SkirtDrawingProps) {
  return (
    <svg ref={svgRef} viewBox="0 0 128 128" className={styles.skirtSvg} aria-hidden="true">
      <defs>
        <radialGradient
          id={`${id}-dark-grad`}
          gradientUnits="userSpaceOnUse"
          cx={SKIRT_LIGHT_CX}
          cy={SKIRT_LIGHT_CY}
          r={SKIRT_LIGHT_R}
          gradientTransform={counterRotateGradient(drawnAt)}
        >
          <stop offset="0%" stopColor="#3c414a" />
          <stop offset="55%" stopColor="#23262c" />
          <stop offset="100%" stopColor="#0e1014" />
        </radialGradient>
      </defs>
      <path
        d={KNURLED_SKIRT_PATH}
        fill={`url(#${id}-dark-grad)`}
        stroke="#07080a"
        strokeWidth="1.1"
      />
      <circle
        cx="64"
        cy="64"
        r="51.5"
        fill="none"
        stroke="rgba(154, 163, 176, 0.28)"
        strokeWidth="1"
      />
    </svg>
  )
})

function DarkSkirtSvg({ id, angle }: { id: string; angle: number }) {
  const { ref, drawnAt } = useSkirtLight(angle, NO_LIGHTS)
  return <DarkSkirtDrawing id={id} drawnAt={drawnAt} svgRef={ref} />
}

function renderVintageDefault({ id, angle }: HardwareKnobVariantRenderProps): ReactNode {
  return (
    <>
      <div className={styles.skirtShadow} aria-hidden="true" />
      <div
        className={styles.skirtLayer}
        data-testid="hardware-knob-skirt"
        aria-hidden="true"
        style={{ transform: `rotate(${angle}deg)` }}
      >
        <VintageSkirtSvg id={id} angle={angle} />
      </div>
      <div className={styles.cap} aria-hidden="true" />
      <div
        className={styles.pointerLayer}
        aria-hidden="true"
        style={{ transform: `rotate(${angle}deg)` }}
      >
        <div className={styles.pointer} />
      </div>
    </>
  )
}

function renderDarkKnurled({ id, angle }: HardwareKnobVariantRenderProps): ReactNode {
  return (
    <>
      <div className={styles.darkSkirtShadow} aria-hidden="true" />
      <div
        className={styles.skirtLayer}
        data-testid="hardware-knob-skirt"
        aria-hidden="true"
        style={{ transform: `rotate(${angle}deg)` }}
      >
        <DarkSkirtSvg id={id} angle={angle} />
      </div>
      <div className={styles.darkCap} aria-hidden="true" />
      <div
        className={styles.pointerLayer}
        aria-hidden="true"
        style={{ transform: `rotate(${angle}deg)` }}
      >
        <div className={styles.darkPointer} />
      </div>
    </>
  )
}

export const HARDWARE_KNOB_VARIANTS: Record<
  BuiltinHardwareKnobVariant,
  HardwareKnobVariantRenderer
> = {
  default: renderVintageDefault,
  dark: renderDarkKnurled,
}

export function resolveVariant(
  variant: string,
  variantMap?: Partial<Record<string, HardwareKnobVariantRenderer>> | undefined,
): HardwareKnobVariantRenderer {
  const custom = variantMap?.[variant]
  if (custom) return custom

  if (Object.hasOwn(HARDWARE_KNOB_VARIANTS, variant)) {
    return HARDWARE_KNOB_VARIANTS[variant as BuiltinHardwareKnobVariant]
  }

  if (isDev && !warnedVariants.has(variant)) {
    warnedVariants.add(variant)
    console.warn(`HardwareKnob: unknown variant "${variant}", falling back to "default".`)
  }
  return HARDWARE_KNOB_VARIANTS.default
}
