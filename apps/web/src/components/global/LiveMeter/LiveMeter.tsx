import { useEffect, useState } from 'react'
import {
  Meter,
  MiniMeter,
  MediumMeter,
  StereoMeter,
  UltraLargeMeter,
  levelToPeakDb,
} from '@openaxe/ui'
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
  /** 'segments' (default) is the full VU-style meter; 'mini' is a single bar for tight spaces. */
  variant?: 'segments' | 'medium' | 'mini'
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

/**
 * Drives the presentational Meter from a live AnalyserNode via its own
 * requestAnimationFrame loop and local state, so the ~60fps updates don't
 * re-render anything outside this component. The bar's release and the 1-second
 * peak in dB above it come from createMeterBallistics; the presentational
 * Meter/MediumMeter stay passive.
 */
export function LiveMeter({ label, analyser, variant = 'segments' }: LiveMeterProps) {
  const [level, setLevel] = useState(0)
  const [valueLabel, setValueLabel] = useState<string | undefined>(undefined)

  useEffect(() => {
    if (!analyser) {
      setLevel(0)
      setValueLabel(undefined)
      return
    }
    const buffer = new Uint8Array(METER_FRAMES)
    const next = createMeterBallistics()
    let frame: number

    const tick = () => {
      const { level, held } = next(readPeak(analyser, buffer), performance.now())
      setLevel(level)
      setValueLabel(levelToPeakDb(held))
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [analyser])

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
   * meters; 'ultraLarge' takes the height of its row and shows no text.
   */
  variant?: 'segments' | 'medium' | 'ultraLarge'
  /** Segments per side, for 'ultraLarge'. */
  segments?: number
}

/**
 * Stereo sibling of `LiveMeter`: drives the slim L/R `StereoMeter` pair from
 * two per-channel analysers through a single shared requestAnimationFrame
 * loop, with an independent rolling 1-second peak-hold readout per side.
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

  useEffect(() => {
    if (!analyserL && !analyserR) {
      setLevelL(0)
      setLevelR(0)
      setValueLabelL(undefined)
      setValueLabelR(undefined)
      return
    }
    const buffer = new Uint8Array(METER_FRAMES)
    const nextL = createMeterBallistics()
    const nextR = createMeterBallistics()
    let frame: number

    const tick = () => {
      const now = performance.now()
      if (analyserL) {
        const { level, held } = nextL(readPeak(analyserL, buffer), now)
        setLevelL(level)
        setValueLabelL(levelToPeakDb(held))
      }
      if (analyserR) {
        const { level, held } = nextR(readPeak(analyserR, buffer), now)
        setLevelR(level)
        setValueLabelR(levelToPeakDb(held))
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [analyserL, analyserR])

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
