import { memo, type CSSProperties } from 'react'
import styles from './Meter.module.css'

const SEGMENT_COUNT = 12
/** Segments in the top ~25%/~8% turn amber/red - the classic VU "danger zone" near clipping. */
const AMBER_FROM = 0.75
const RED_FROM = 0.92

/** Silence floor for the peak-dB readout: nothing quieter than this is worth printing. */
const PEAK_FLOOR_DB = -60

/**
 * A peak level (0..1) rendered as dBFS for the peak-hold readout: 1 → "0.0 dB",
 * floored at `PEAK_FLOOR_DB` so silence reads as a number rather than -inf.
 * Pure and exported so callers can compute the same string the meter shows.
 */
export function levelToPeakDb(level: number): string {
  if (level <= 0) return '−∞'
  const floored = Math.max(20 * Math.log10(level), PEAK_FLOOR_DB)
  return `${floored.toFixed(1).replace('-', '−')}`
}

export type MeterVariant = 'level' | 'gainReduction'

export interface MiniMeterProps {
  /** Signal level in [0, 1], 1 = clipping. */
  level: number
  title?: string | undefined
  /** When 'gainReduction', the fill is always red regardless of level. */
  variant?: MeterVariant
  /** Optional value readout (e.g. a peak in dB, or a live gain-reduction value) rendered above a vertical meter. MiniMeter ignores it. */
  valueLabel?: string
  /** Optional caption rendered below a vertical meter (e.g. "IN"/"OUT"). MiniMeter ignores it. */
  label?: string
}

/**
 * The bar itself: a window over a fixed gradient. The window slides by the unlit part and
 * the gradient slides back by as much, so only the edge between them moves. Transforms,
 * because the browser can animate those without repainting the page.
 */
function BarFill({
  className,
  level,
  variant = 'level',
}: {
  className: string | undefined
  level: number
  variant?: MeterVariant
}) {
  const unlit = 1 - Math.min(1, Math.max(0, level))
  return (
    <span className={className} style={{ '--unlit': unlit } as CSSProperties}>
      <span className={variant === 'gainReduction' ? styles.gainReduction : styles.gradient} />
    </span>
  )
}

/** A single-bar meter for tight spaces (e.g. a grid block card). The bar shows a fixed green→amber→red gradient, revealed by the level. */
export function MiniMeter({ level, title, variant = 'level' }: MiniMeterProps) {
  return (
    <span className={styles.miniWrap} title={title}>
      <BarFill className={styles.miniFill} level={level} variant={variant} />
    </span>
  )
}

/** A single-bar medium meter for tight spaces (e.g. the Block Inspector). The bar shows a fixed green→amber→red gradient, revealed by the level. */
export function MediumMeter({
  level,
  title,
  variant = 'level',
  valueLabel,
  label,
}: MiniMeterProps) {
  return (
    <span className={styles.mediumGroup} title={title}>
      {valueLabel !== undefined && <span className={styles.peakLabel}>{valueLabel}</span>}
      <span className={styles.mediumWrap}>
        <BarFill className={styles.mediumFill} level={level} variant={variant} />
      </span>
      {label !== undefined && <span className={styles.meterLabel}>{label}</span>}
    </span>
  )
}

export interface MeterProps {
  label?: string
  /** Signal level in [0, 1], 1 = clipping. */
  level: number
  /** Optional value readout (e.g. a peak in dB) rendered above the segments. */
  valueLabel?: string
}

/** A segmented VU-style level meter. Presentational - the caller supplies the level. */
export function Meter({ label, level, valueLabel }: MeterProps) {
  return (
    <div className={styles.wrap}>
      {valueLabel !== undefined && <span className={styles.peakLabel}>{valueLabel}</span>}
      <div className={styles.segments}>
        <Segments litCount={litSegments(level)} />
      </div>
      {label && <span className="label">{label}</span>}
    </div>
  )
}

export interface StereoMeterProps {
  /** Group label rendered below the pair (e.g. "Output"). Each side always shows its own L/R caption. */
  label?: string
  /** Left signal level in [0, 1], 1 = clipping. */
  levelL: number
  /** Right signal level in [0, 1], 1 = clipping. */
  levelR: number
  /** Optional peak readouts rendered above each side. */
  valueLabelL?: string
  valueLabelR?: string
  title?: string | undefined
  /** 'segments' (default) renders slim 12-segment columns; 'medium' renders compact single-bar meters. */
  variant?: 'segments' | 'medium'
}

/**
 * A slim stereo variant of the segmented VU meter: two narrow 12-segment
 * columns side by side (L/R), fitting roughly the width of one large `Meter`
 * so a rail can show true per-channel levels without growing. Presentational -
 * the caller supplies both levels.
 */
export function StereoMeter({
  label,
  levelL,
  levelR,
  valueLabelL,
  valueLabelR,
  title,
  variant = 'segments',
}: StereoMeterProps) {
  if (variant === 'medium') {
    return (
      <div className={styles.stereoWrap} title={title}>
        {(valueLabelL !== undefined || valueLabelR !== undefined) && (
          <div className={styles.peakLabels}>
            {valueLabelL !== undefined && <span className={styles.peakLabel}>{valueLabelL}</span>}
            {valueLabelR !== undefined && <span className={styles.peakLabel}>{valueLabelR}</span>}
          </div>
        )}
        <div className={styles.stereoMediumPair}>
          <div className={styles.slimCol}>
            <span className={styles.stereoMediumBar}>
              <BarFill className={styles.mediumFill} level={levelL} />
            </span>
            <span className={styles.slimCaption}>L</span>
          </div>
          <div className={styles.slimCol}>
            <span className={styles.stereoMediumBar}>
              <BarFill className={styles.mediumFill} level={levelR} />
            </span>
            <span className={styles.slimCaption}>R</span>
          </div>
        </div>
        {label && <span className="label">{label}</span>}
      </div>
    )
  }

  return (
    <div className={styles.stereoWrap} title={title}>
      <div className={styles.peakLabels}>
        {valueLabelL !== undefined && <span className={styles.peakLabel}>{valueLabelL}</span>}
        {valueLabelR !== undefined && <span className={styles.peakLabel}>{valueLabelR}</span>}
      </div>
      <div className={styles.stereoPair}>
        <div className={styles.slimCol}>
          <div className={styles.slimSegments}>
            <Segments litCount={litSegments(levelL)} className={styles.slimSegment} />
          </div>
          <span className={styles.slimCaption}>L</span>
        </div>
        <div className={styles.slimCol}>
          <div className={styles.slimSegments}>
            <Segments litCount={litSegments(levelR)} className={styles.slimSegment} />
          </div>
          <span className={styles.slimCaption}>R</span>
        </div>
      </div>
      {label && <span className="label">{label}</span>}
    </div>
  )
}

export interface UltraLargeMeterProps {
  /** Signal level in [0, 1], 1 = clipping. The left side when `levelR` is given. */
  level: number
  /** Right level. Given, the meter splits into two columns, left and right. */
  levelR?: number | undefined
  /** Optional value readout (e.g. a peak in dB) rendered above the segments. */
  valueLabel?: string | undefined
  /** Segments per column. 28 suits the large fader's height; use fewer for a shorter meter. */
  segments?: number | undefined
  title?: string | undefined
}

/**
 * The tallest segmented meter, to stand beside a large `HardwareFader` or a plot. It has
 * no height of its own: put it in a flex row that stretches its items, and it takes the
 * row's height. One and two columns are equally wide, so nothing moves when a channel
 * turns stereo.
 */
export function UltraLargeMeter({
  level,
  levelR,
  valueLabel,
  segments = 28,
  title,
}: UltraLargeMeterProps) {
  return (
    <div className={styles.ultraWrap} title={title}>
      {valueLabel !== undefined && <span className={styles.ultraValue}>{valueLabel}</span>}
      <div className={styles.ultraColumns}>
        {(levelR === undefined ? [level] : [level, levelR]).map((l, side) => (
          <div key={side} className={styles.ultraColumn}>
            <Segments
              litCount={litSegments(l, segments)}
              count={segments}
              className={styles.ultraSegment}
            />
          </div>
        ))}
      </div>
    </div>
  )
}

export interface HorizontalMeterProps {
  /** Signal level in [0, 1], 1 = clipping. The left side when `levelR` is given. */
  level: number
  /** Right level. Given, the meter splits into two bars, left over right. */
  levelR?: number | undefined
  /** Caption before the bar (e.g. "IN"). */
  label?: string | undefined
  /** Value after the bar (e.g. a peak in dB). */
  valueLabel?: string | undefined
  /** Segments per bar. */
  segments?: number | undefined
  /** When 'gainReduction', every lit segment is red. */
  variant?: MeterVariant | undefined
  title?: string | undefined
}

/**
 * A segmented meter that lies down, for rows too low for the others. It takes the width
 * it is given, and one bar is as high as two, so nothing moves when a channel turns stereo.
 */
export function HorizontalMeter({
  level,
  levelR,
  label,
  valueLabel,
  segments = 24,
  variant = 'level',
  title,
}: HorizontalMeterProps) {
  return (
    <div className={styles.horizontalWrap} title={title}>
      {label !== undefined && <span className={styles.horizontalLabel}>{label}</span>}
      <div className={styles.horizontalBars}>
        {(levelR === undefined ? [level] : [level, levelR]).map((l, side) => (
          <div key={side} className={styles.horizontalBar}>
            <Segments
              litCount={litSegments(l, segments)}
              count={segments}
              className={styles.horizontalSegment}
              variant={variant}
            />
          </div>
        ))}
      </div>
      {valueLabel !== undefined && <span className={styles.horizontalValue}>{valueLabel}</span>}
    </div>
  )
}

/** How many VU segments a level in [0, 1] lights. */
function litSegments(level: number, count = SEGMENT_COUNT): number {
  return Math.round(Math.min(1, Math.max(0, level)) * count)
}

/** The VU segments of one bar, highest first. Memoized on the lit count: meters poll far faster than it changes. */
const Segments = memo(function Segments({
  litCount,
  count = SEGMENT_COUNT,
  className = styles.segment,
  variant = 'level',
}: {
  litCount: number
  count?: number
  className?: string | undefined
  variant?: MeterVariant
}) {
  return Array.from({ length: count }, (_, i) => {
    const index = count - 1 - i
    const threshold = (index + 1) / count
    const lit = index < litCount
    const color =
      variant === 'gainReduction' || threshold > RED_FROM
        ? 'statusRed'
        : threshold > AMBER_FROM
          ? 'statusAmber'
          : 'statusGreen'
    return <span key={index} className={`${className} ${lit ? styles.lit : ''} ${styles[color]}`} />
  })
})
