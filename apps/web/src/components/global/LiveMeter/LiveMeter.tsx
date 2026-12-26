import { useEffect, useState } from 'react'
import {
  HorizontalMeter,
  Meter,
  MiniMeter,
  MediumMeter,
  StereoMeter,
  UltraLargeMeter,
  levelToPeakDb,
} from '@openaxe/ui'
import { onFrame } from '../../../hooks/frameLoop'
import { useViewActive } from '../../../hooks/viewActive'
import { createMeterBallistics } from './meterBallistics'

/**
 * The narrow analyser surface the meters actually read. Both the Web Audio
 * `AnalyserNode` and the desktop shell's `NativeAnalyser` shim satisfy it
 * (declared with method syntax so the two remain mutually assignable), so the
 * same components work on both engines without casting at the call site.
 */
export interface MeterAnalyser {
  readonly fftSize: number
  getByteTimeDomainData(array: Uint8Array): void
}

export interface LiveMeterProps {
  label?: string
  analyser: MeterAnalyser | null
  /**
   * 'segments' (default) is the full VU-style meter; 'mini' is a single bar for tight
   * spaces; 'horizontal' takes the width of its row.
   */
  variant?: 'segments' | 'medium' | 'mini' | 'horizontal'
  /** With 'horizontal': also show the label and the peak, before and after the bar. */
  showText?: boolean
}

/**
 * Room for all the audio since the last frame. A desktop tap returns everything it has,
 * up to this; an AnalyserNode returns its own `fftSize` and leaves the rest alone.
 */
const METER_FRAMES = 4096

/** Peak of a time-domain byte buffer in [0, 1] - the same calc everywhere. */
function readPeak(analyser: MeterAnalyser, buffer: Uint8Array): number {
  buffer.fill(128) // silence, for the samples the analyser leaves unwritten
  analyser.getByteTimeDomainData(buffer)
  let peak = 0
  for (let i = 0; i < buffer.length; i++) {
    peak = Math.max(peak, Math.abs(buffer[i]! - 128) / 128)
  }
  return peak
}

/** To half a percent, finer than a bar or its segments can show: a steady level renders nothing. */
const shown = (level: number): number => Math.round(level * 200) / 200

/**
 * Drives the presentational Meter from a live AnalyserNode with local state, on
 * the shared frame loop, so the ~60fps updates don't re-render anything outside
 * this component. It rests while its view is hidden. The bar's release and the 1-second
 * peak in dB above it come from createMeterBallistics; the presentational
 * Meter/MediumMeter stay passive.
 */
export function LiveMeter({
  label,
  analyser,
  variant = 'segments',
  showText = false,
}: LiveMeterProps) {
  const [level, setLevel] = useState(0)
  const [valueLabel, setValueLabel] = useState<string | undefined>(undefined)
  const active = useViewActive()

  useEffect(() => {
    if (!analyser) {
      setLevel(0)
      setValueLabel(undefined)
      return
    }
    if (!active) return
    const buffer = new Uint8Array(METER_FRAMES)
    const next = createMeterBallistics()
    return onFrame((now) => {
      const { level, held } = next(readPeak(analyser, buffer), now)
      setLevel(shown(level))
      setValueLabel(levelToPeakDb(held))
    })
  }, [analyser, active])

  if (variant === 'horizontal') {
    return (
      <HorizontalMeter
        level={level}
        title={label}
        {...(showText && { label, valueLabel: valueLabel ?? levelToPeakDb(0) })}
      />
    )
  }
  if (variant === 'mini') return <MiniMeter level={level} title={label} />
  if (variant === 'medium') {
    return (
      <MediumMeter
        level={level}
        title={label}
        {...(label !== undefined ? { label } : {})}
        {...(valueLabel !== undefined ? { valueLabel } : {})}
      />
    )
  }
  const meterProps = {
    level,
    ...(label !== undefined ? { label } : {}),
    ...(valueLabel !== undefined ? { valueLabel } : {}),
  }
  return <Meter {...meterProps} />
}

export interface LiveStereoMeterProps {
  /** Group label rendered below the pair (e.g. "Output"). */
  label?: string
  /** Left-channel tap; null reads as silence. */
  analyserL: MeterAnalyser | null
  /** Right-channel tap; null reads as silence. */
  analyserR: MeterAnalyser | null
  /**
   * 'segments' (default) renders slim 12-segment columns; 'medium' renders compact single-bar
   * meters; 'ultraLarge' takes the height of its row and 'horizontal' its width, both
   * without text.
   */
  variant?: 'segments' | 'medium' | 'ultraLarge' | 'horizontal'
  /** Segments per side, for 'ultraLarge'. */
  segments?: number
}

/**
 * Stereo sibling of `LiveMeter`: drives the slim L/R `StereoMeter` pair from
 * two per-channel analysers on the shared frame loop, with an independent rolling 1-second peak-hold readout per side.
 * A missing side renders as silence (same as `LiveMeter` with no analyser).
 */
export function LiveStereoMeter({
  label,
  analyserL,
  analyserR,
  variant = 'segments',
  segments,
}: LiveStereoMeterProps) {
  const [levelL, setLevelL] = useState(0)
  const [levelR, setLevelR] = useState(0)
  const [valueLabelL, setValueLabelL] = useState<string | undefined>(undefined)
  const [valueLabelR, setValueLabelR] = useState<string | undefined>(undefined)
  const active = useViewActive()

  useEffect(() => {
    if (!analyserL && !analyserR) {
      setLevelL(0)
      setLevelR(0)
      setValueLabelL(undefined)
      setValueLabelR(undefined)
      return
    }
    if (!active) return
    const buffer = new Uint8Array(METER_FRAMES)
    const nextL = createMeterBallistics()
    const nextR = createMeterBallistics()
    return onFrame((now) => {
      if (analyserL) {
        const { level, held } = nextL(readPeak(analyserL, buffer), now)
        setLevelL(shown(level))
        setValueLabelL(levelToPeakDb(held))
      }
      if (analyserR) {
        const { level, held } = nextR(readPeak(analyserR, buffer), now)
        setLevelR(shown(level))
        setValueLabelR(levelToPeakDb(held))
      }
    })
  }, [analyserL, analyserR, active])

  if (variant === 'horizontal') {
    return <HorizontalMeter level={levelL} levelR={levelR} title={label} />
  }
  if (variant === 'ultraLarge') {
    return <UltraLargeMeter level={levelL} levelR={levelR} segments={segments} title={label} />
  }
  return (
    <StereoMeter
      levelL={levelL}
      levelR={levelR}
      variant={variant}
      title={label}
      {...(label !== undefined ? { label } : {})}
      {...(valueLabelL !== undefined ? { valueLabelL } : {})}
      {...(valueLabelR !== undefined ? { valueLabelR } : {})}
    />
  )
}
