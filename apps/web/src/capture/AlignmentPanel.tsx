import { useEffect, useRef } from 'react'
import { HardwareButton, HardwareSwitch, toast } from '@openaxe/ui'

import { useCaptureStore } from './captureStore'
import { applyCaptureAlignment, autoDelaySamples, driftCorrectionFor } from './captureWasm'
import { encodeWavF32 } from './wavCodec'
import styles from './CaptureView.module.css'

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

export interface AlignmentPanelProps {
  onRunAnalysis: () => void
}

/**
 * Head-to-tail clock drift (samples) above which we warn. Two free-running
 * converters (or a browser resampler) routinely show 2-4 samples over an
 * 18 s sweep, which is harmless for NAM training; >4 starts smearing the
 * alignment.
 */
const CLOCK_DRIFT_WARN_SAMPLES = 4

export function AlignmentPanel({ onRunAnalysis }: AlignmentPanelProps) {
  const inputWav = useCaptureStore((s) => s.inputWav)
  const outputWav = useCaptureStore((s) => s.outputWav)
  const analysis = useCaptureStore((s) => s.analysis)
  const analyzing = useCaptureStore((s) => s.analyzing)
  const manualDelay = useCaptureStore((s) => s.manualDelaySamples)
  const invertPolarity = useCaptureStore((s) => s.invertPolarity)
  const setManualDelaySamples = useCaptureStore((s) => s.setManualDelaySamples)
  const setInvertPolarity = useCaptureStore((s) => s.setInvertPolarity)
  const correctClockDrift = useCaptureStore((s) => s.correctClockDrift)
  const setCorrectClockDrift = useCaptureStore((s) => s.setCorrectClockDrift)
  const trainingStatus = useCaptureStore((s) => s.trainingStatus)

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const isLocked = trainingStatus === 'training'

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext?.('2d')
    if (!ctx) return

    const w = canvas.width
    const h = canvas.height
    ctx.clearRect(0, 0, w, h)

    // Baseline grid
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)'
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(0, h / 2)
    ctx.lineTo(w, h / 2)
    ctx.stroke()

    if (!inputWav || !outputWav) return

    const aligned = applyCaptureAlignment(
      inputWav.samples,
      outputWav.samples,
      manualDelay,
      invertPolarity,
      correctClockDrift ? driftCorrectionFor(analysis) : null,
    )
    const len = aligned.input.length
    if (len === 0) return

    const drawWave = (samples: Float32Array, color: string) => {
      ctx.strokeStyle = color
      ctx.lineWidth = 1.2
      ctx.beginPath()
      const step = Math.max(1, Math.floor(len / w))
      for (let px = 0; px < w; px++) {
        const start = Math.floor((px * len) / w)
        const end = Math.min(len, start + step)
        let lo = 1
        let hi = -1
        for (let i = start; i < end; i++) {
          const v = samples[i]!
          if (v < lo) lo = v
          if (v > hi) hi = v
        }
        const y1 = h / 2 - hi * (h * 0.44)
        const y2 = h / 2 - lo * (h * 0.44)
        ctx.moveTo(px + 0.5, y1)
        ctx.lineTo(px + 0.5, y2)
      }
      ctx.stroke()
    }

    drawWave(aligned.input, 'rgba(95, 220, 122, 0.55)')
    drawWave(aligned.output, 'rgba(255, 90, 31, 0.8)')
  }, [inputWav, outputWav, manualDelay, invertPolarity, correctClockDrift, analysis])

  const handleExportAligned = () => {
    if (!inputWav || !outputWav) return
    const aligned = applyCaptureAlignment(
      inputWav.samples,
      outputWav.samples,
      manualDelay,
      invertPolarity,
      correctClockDrift ? driftCorrectionFor(analysis) : null,
    )
    if (aligned.input.length === 0) {
      toast.error('Aligned overlap is empty')
      return
    }
    downloadBlob(encodeWavF32(aligned.input, inputWav.sampleRate), 'input_aligned_48k.wav')
    downloadBlob(encodeWavF32(aligned.output, outputWav.sampleRate), 'output_aligned_48k.wav')
    toast.success('Exported aligned WAV pair')
  }

  const hasPair = Boolean(inputWav && outputWav)
  const delayMs = inputWav ? ((manualDelay * 1000) / inputWav.sampleRate).toFixed(2) : '0.00'
  const clippedTotal = (analysis?.inputClippedSamples ?? 0) + (analysis?.outputClippedSamples ?? 0)
  const driftAbs = Math.abs(analysis?.clockDriftSamples ?? 0)

  return (
    <section className={styles.card} aria-label="Alignment & Diagnostics">
      <div className={styles.cardHeader}>
        <h2 className={styles.cardTitle}>2. Alignment & Diagnostics</h2>
        <div className={styles.actionsRow}>
          <HardwareButton
            label={analyzing ? 'Analyzing…' : 'Re-Analyze'}
            size="small"
            disabled={!hasPair || analyzing || isLocked}
            onClick={onRunAnalysis}
          />
          <HardwareButton
            label="Export Aligned WAVs"
            size="small"
            disabled={!hasPair || !analysis?.valid}
            onClick={handleExportAligned}
          />
        </div>
      </div>

      <div className={styles.lcdScreen}>
        <canvas ref={canvasRef} width={640} height={150} className={styles.lcdCanvas} />
        {!hasPair && (
          <div className={styles.lcdEmpty}>
            Load both Input and Output WAVs to inspect alignment
          </div>
        )}
      </div>

      {analysis && (
        <>
          <div className={styles.metricsGrid}>
            <div className={styles.metricBox}>
              <span className={styles.metricLabel}>Latency</span>
              <span className={styles.metricValue}>
                {manualDelay >= 0 ? `+${manualDelay}` : manualDelay} smp ({delayMs} ms)
              </span>
            </div>
            <div className={styles.metricBox}>
              <span className={styles.metricLabel}>Correlation</span>
              <span
                className={`${styles.metricValue} ${analysis.peakCorrelation >= 0.4 ? styles.metricGood : styles.metricWarn}`}
              >
                {(analysis.peakCorrelation * 100).toFixed(1)}%
              </span>
            </div>
            <div className={styles.metricBox}>
              <span className={styles.metricLabel}>Clock Drift</span>
              <span
                className={`${styles.metricValue} ${driftAbs > CLOCK_DRIFT_WARN_SAMPLES ? styles.metricWarn : styles.metricGood}`}
              >
                {analysis.clockDriftSamples} smp
              </span>
            </div>
            <div className={styles.metricBox}>
              <span className={styles.metricLabel}>Peaks (In / Out)</span>
              <span className={`${styles.metricValue} ${clippedTotal > 0 ? styles.metricHot : ''}`}>
                {analysis.inputPeakDb.toFixed(1)} / {analysis.outputPeakDb.toFixed(1)} dB
              </span>
            </div>
            <div className={styles.metricBox}>
              <span className={styles.metricLabel}>Output SNR</span>
              <span className={styles.metricValue}>{analysis.snrDb.toFixed(1)} dB</span>
            </div>
            <div className={styles.metricBox}>
              <span className={styles.metricLabel}>Loudness</span>
              <span className={styles.metricValue}>{analysis.loudnessDb.toFixed(1)} LUFS</span>
            </div>
          </div>

          <div className={styles.controlsRow}>
            <div className={styles.stepperGroup}>
              <HardwareButton
                label="-1 smp"
                size="small"
                disabled={isLocked}
                onClick={() => setManualDelaySamples(manualDelay - 1)}
              />
              <HardwareButton
                label="+1 smp"
                size="small"
                disabled={isLocked}
                onClick={() => setManualDelaySamples(manualDelay + 1)}
              />
              <HardwareButton
                label="Auto"
                size="small"
                disabled={isLocked || manualDelay === autoDelaySamples(analysis)}
                onClick={() => setManualDelaySamples(autoDelaySamples(analysis))}
              />
            </div>

            <HardwareSwitch
              label={
                analysis.polarityInverted
                  ? 'Invert Polarity (detected inverted)'
                  : 'Invert Polarity'
              }
              checked={invertPolarity}
              disabled={isLocked}
              onChange={setInvertPolarity}
            />
            {driftCorrectionFor(analysis) && (
              <HardwareSwitch
                label={`Correct Clock Drift (${analysis.clockDriftSamples} smp)`}
                checked={correctClockDrift}
                disabled={isLocked}
                onChange={setCorrectClockDrift}
              />
            )}
          </div>

          {clippedTotal > 0 && (
            <div className={styles.errorBox}>
              Detected {clippedTotal} clipped sample{clippedTotal === 1 ? '' : 's'} (≥ -0.01 dBFS).
              Reduce send/interface gain and re-record for best accuracy.
            </div>
          )}
          {!analysis.referenceDetected && (
            <div className={styles.noticeBox}>
              This pair wasn't recorded with the reference WAV, so the latency is left in and the
              model learns it. Cross-correlation suggests {analysis.delaySamples >= 0 ? '+' : ''}
              {analysis.delaySamples} smp, but through distortion or a cab that lands after the
              sound starts, and removing it can make the model predict ahead of its input. Only dial
              it in if the recording has a large known interface delay.
            </div>
          )}
          {driftAbs > CLOCK_DRIFT_WARN_SAMPLES && (
            <div className={styles.noticeBox}>
              Head-to-tail clock drift of {analysis.clockDriftSamples} samples detected.{' '}
              {correctClockDrift
                ? 'The output is stretched to cancel it before training.'
                : 'Turn on Correct Clock Drift, or the model trains on a sliding alignment.'}{' '}
              Using one audio interface for both playback and capture avoids it.
            </div>
          )}
        </>
      )}
    </section>
  )
}
