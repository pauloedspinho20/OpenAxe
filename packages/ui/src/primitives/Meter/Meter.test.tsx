import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import {
  HorizontalMeter,
  levelToPeakDb,
  MediumMeter,
  Meter,
  MiniMeter,
  StereoMeter,
  UltraLargeMeter,
} from './Meter'
import styles from './Meter.module.css'

/** The part of a single-bar meter that is out of view, 0..1. */
const unlit = (fill: Element) => Number((fill as HTMLElement).style.getPropertyValue('--unlit'))

describe('levelToPeakDb', () => {
  it('formats a level as dBFS, floored at −60', () => {
    expect(levelToPeakDb(1)).toBe('0.0')
    expect(levelToPeakDb(0.5)).toBe('−6.0')
    expect(levelToPeakDb(0.01)).toBe('−40.0')
    expect(levelToPeakDb(0.00001)).toBe('−60.0')
  })

  it('reads silence as −∞', () => {
    expect(levelToPeakDb(0)).toBe('−∞')
    expect(levelToPeakDb(-1)).toBe('−∞')
  })
})

describe('MiniMeter', () => {
  it('hides the unlit part of the gradient', () => {
    const { container } = render(<MiniMeter level={0.5} />)
    const fill = container.querySelector(`.${styles.miniFill}`) as HTMLElement
    expect(fill.firstElementChild).toHaveClass(styles.gradient)
    expect(unlit(fill)).toBe(0.5)
  })

  it('clamps level to [0, 1]', () => {
    const { container } = render(<MiniMeter level={2} />)
    const fill = container.querySelector(`.${styles.miniFill}`) as HTMLElement
    expect(unlit(fill)).toBe(0)
  })

  it('forwards title for a tooltip', () => {
    const { container } = render(<MiniMeter level={0.5} title="−6 dB" />)
    expect(container.querySelector(`.${styles.miniWrap}`)).toHaveAttribute('title', '−6 dB')
  })

  it('gainReduction variant always shows solid red', () => {
    for (const level of [0.1, 0.5, 0.95]) {
      const { container } = render(<MiniMeter level={level} variant="gainReduction" />)
      const fill = container.querySelector(`.${styles.miniFill}`) as HTMLElement
      expect(fill.firstElementChild).toHaveClass(styles.gainReduction)
      expect(fill.firstElementChild).not.toHaveClass(styles.gradient)
    }
  })

  it('never renders a peak-dB label', () => {
    const { container } = render(<MiniMeter level={0.5} valueLabel="−6.0 dB" />)
    expect(container.querySelector(`.${styles.peakLabel}`)).toBeNull()
  })
})

describe('MediumMeter', () => {
  it('hides the unlit part of the gradient', () => {
    const { container } = render(<MediumMeter level={0.5} />)
    const fill = container.querySelector(`.${styles.mediumFill}`) as HTMLElement
    expect(fill.firstElementChild).toHaveClass(styles.gradient)
    expect(unlit(fill)).toBe(0.5)
  })

  it('clamps level to [0, 1]', () => {
    const { container } = render(<MediumMeter level={2} />)
    const fill = container.querySelector(`.${styles.mediumFill}`) as HTMLElement
    expect(unlit(fill)).toBe(0)
  })

  it('gainReduction variant always shows solid red regardless of level', () => {
    for (const level of [0.1, 0.5, 0.95]) {
      const { container } = render(<MediumMeter level={level} variant="gainReduction" />)
      const fill = container.querySelector(`.${styles.mediumFill}`) as HTMLElement
      expect(fill.firstElementChild).toHaveClass(styles.gainReduction)
      expect(fill.firstElementChild).not.toHaveClass(styles.gradient)
    }
  })

  it('forwards title for a tooltip on the group', () => {
    const { container } = render(<MediumMeter level={0.5} title="GR: −6 dB" />)
    expect(container.querySelector(`.${styles.mediumGroup}`)).toHaveAttribute('title', 'GR: −6 dB')
  })

  it('renders the peak-dB label above the bar when given', () => {
    render(<MediumMeter level={0.5} valueLabel="−6.0 dB" />)
    expect(screen.getByText('−6.0 dB')).toBeInTheDocument()
  })

  it('renders no peak-dB label when not given', () => {
    render(<MediumMeter level={0.5} />)
    expect(screen.queryByText('−6.0 dB')).toBeNull()
  })

  it('renders the caption below the bar when given', () => {
    render(<MediumMeter level={0.5} label="IN" />)
    expect(screen.getByText('IN')).toBeInTheDocument()
  })

  it('renders no caption when not given', () => {
    const { container } = render(<MediumMeter level={0.5} />)
    expect(container.querySelector(`.${styles.meterLabel}`)).toBeNull()
  })
})

describe('Meter', () => {
  it('renders 12 segments and lights the bottom N proportional to level', () => {
    const { container } = render(<Meter level={0.5} />)
    const segments = container.querySelectorAll(`.${styles.segment}`)
    expect(segments).toHaveLength(12)
    const lit = container.querySelectorAll(`.${styles.segment}.${styles.lit}`)
    expect(lit).toHaveLength(6) // round(0.5 * 12)
  })

  it('lights zero segments at level 0 and all 12 at level 1', () => {
    const { container: zero } = render(<Meter level={0} />)
    expect(zero.querySelectorAll(`.${styles.segment}.${styles.lit}`)).toHaveLength(0)

    const { container: full } = render(<Meter level={1} />)
    expect(full.querySelectorAll(`.${styles.segment}.${styles.lit}`)).toHaveLength(12)
  })

  it('renders a label when given', () => {
    render(<Meter label="Master" level={0.5} />)
    expect(screen.getByText('Master')).toBeInTheDocument()
  })

  it('renders the peak-dB label above the segments when given', () => {
    render(<Meter level={0.5} valueLabel="−6.0 dB" />)
    expect(screen.getByText('−6.0 dB')).toBeInTheDocument()
  })

  it('renders no peak-dB label when not given', () => {
    render(<Meter level={0.5} />)
    expect(screen.queryByText('−6.0 dB')).toBeNull()
  })
})

describe('StereoMeter', () => {
  it('renders two 12-segment slim columns with L/R captions', () => {
    const { container } = render(<StereoMeter levelL={0.5} levelR={0.5} />)
    expect(container.querySelectorAll(`.${styles.slimSegment}`)).toHaveLength(24)
    expect(screen.getByText('L')).toBeInTheDocument()
    expect(screen.getByText('R')).toBeInTheDocument()
  })

  it('lights each side independently', () => {
    const { container } = render(<StereoMeter levelL={0.5} levelR={0} />)
    const columns = container.querySelectorAll(`.${styles.slimCol}`)
    expect(columns).toHaveLength(2)
    expect(columns[0]!.querySelectorAll(`.${styles.slimSegment}.${styles.lit}`)).toHaveLength(6)
    expect(columns[1]!.querySelectorAll(`.${styles.slimSegment}.${styles.lit}`)).toHaveLength(0)
  })

  it('clamps each level to [0, 1]', () => {
    const { container } = render(<StereoMeter levelL={2} levelR={-1} />)
    const columns = container.querySelectorAll(`.${styles.slimCol}`)
    expect(columns[0]!.querySelectorAll(`.${styles.slimSegment}.${styles.lit}`)).toHaveLength(12)
    expect(columns[1]!.querySelectorAll(`.${styles.slimSegment}.${styles.lit}`)).toHaveLength(0)
  })

  it('renders per-side peak-dB labels and the group label', () => {
    render(
      <StereoMeter
        levelL={0.5}
        levelR={0.25}
        valueLabelL="−6.0"
        valueLabelR="−12.0"
        label="Output"
      />,
    )
    expect(screen.getByText('−6.0')).toBeInTheDocument()
    expect(screen.getByText('−12.0')).toBeInTheDocument()
    expect(screen.getByText('Output')).toBeInTheDocument()
  })

  it('renders no peak labels when not given', () => {
    const { container } = render(<StereoMeter levelL={0.5} levelR={0.5} />)
    expect(container.querySelectorAll(`.${styles.peakLabel}`)).toHaveLength(0)
  })

  it('forwards title for a tooltip', () => {
    const { container } = render(<StereoMeter levelL={0.5} levelR={0.5} title="Output level" />)
    expect(container.querySelector(`.${styles.stereoWrap}`)).toHaveAttribute(
      'title',
      'Output level',
    )
  })

  it('renders compact single-bar meters when variant="medium"', () => {
    const { container } = render(
      <StereoMeter
        variant="medium"
        levelL={0.5}
        levelR={0.25}
        valueLabelL="−6.0"
        valueLabelR="−12.0"
        label="Output"
      />,
    )
    expect(container.querySelectorAll(`.${styles.slimSegment}`)).toHaveLength(0)
    const bars = container.querySelectorAll(`.${styles.stereoMediumBar} .${styles.mediumFill}`)
    expect(bars).toHaveLength(2)
    expect(unlit(bars[0]!)).toBe(0.5)
    expect(unlit(bars[1]!)).toBe(0.75)
    expect(screen.getByText('L')).toBeInTheDocument()
    expect(screen.getByText('R')).toBeInTheDocument()
    expect(screen.getByText('−6.0')).toBeInTheDocument()
    expect(screen.getByText('−12.0')).toBeInTheDocument()
    expect(screen.getByText('Output')).toBeInTheDocument()
  })
})

describe('UltraLargeMeter', () => {
  const litPerColumn = (container: HTMLElement) =>
    Array.from(
      container.querySelectorAll(`.${styles.ultraColumn}`),
      (column) => column.querySelectorAll(`.${styles.lit}`).length,
    )

  it('is one column for a mono level', () => {
    const { container } = render(<UltraLargeMeter level={0.5} valueLabel="−6.0" />)
    expect(litPerColumn(container)).toEqual([14])
    expect(container.querySelectorAll(`.${styles.ultraSegment}`)).toHaveLength(28)
    expect(screen.getByText('−6.0')).toBeInTheDocument()
  })

  it('is two columns, left then right, for a stereo level', () => {
    const { container } = render(<UltraLargeMeter level={1} levelR={0} />)
    expect(litPerColumn(container)).toEqual([28, 0])
  })

  it('takes a segment count for shorter meters and clamps the levels', () => {
    const { container } = render(<UltraLargeMeter level={2} levelR={-1} segments={18} />)
    expect(litPerColumn(container)).toEqual([18, 0])
  })
})

describe('HorizontalMeter', () => {
  const lit = (container: HTMLElement) =>
    Array.from(
      container.querySelectorAll(`.${styles.horizontalBar}`),
      (bar) => bar.querySelectorAll(`.${styles.lit}`).length,
    )

  it('has one bar for a mono level and two for a stereo one, clamped', () => {
    expect(lit(render(<HorizontalMeter level={0.5} />).container)).toEqual([12])
    expect(lit(render(<HorizontalMeter level={2} levelR={-1} segments={10} />).container)).toEqual([
      10, 0,
    ])
  })

  it('shows its caption and value when given', () => {
    render(<HorizontalMeter level={0.5} label="IN" valueLabel="−6.0" />)
    expect(screen.getByText('IN')).toBeInTheDocument()
    expect(screen.getByText('−6.0')).toBeInTheDocument()
  })

  it('lights only red for gain reduction', () => {
    const { container } = render(<HorizontalMeter level={0.2} variant="gainReduction" />)
    expect(container.querySelectorAll(`.${styles.statusGreen}`)).toHaveLength(0)
    expect(container.querySelectorAll(`.${styles.lit}.${styles.statusRed}`)).toHaveLength(5)
  })
})
