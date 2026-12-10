import { useCallback, useEffect, useRef, useState } from 'react'
import { ButtonGroup, Led, toast } from '@openaxe/ui'

import type { GraphRig } from '../engine/GraphRig'
import { AlignmentPanel } from './AlignmentPanel'
import { AuditionSavePanel } from './AuditionSavePanel'
import { useCaptureStore } from './captureStore'
import { analyzeCapturePair } from './captureWasm'
import { HardwareCapturePanel } from './HardwareCapturePanel'
import { isWebGpuAvailable } from './trainer/webgpuTrainer'
import { TrainingPanel } from './TrainingPanel'
import { WavDropPanel } from './WavDropPanel'
import styles from './CaptureView.module.css'

export interface CaptureViewProps {
  active: boolean
  rig: GraphRig | null
  context: AudioContext | null
  onSwitchToRig: () => void
}

export function CaptureView({ active, rig, context, onSwitchToRig }: CaptureViewProps) {
  const inputWav = useCaptureStore((s) => s.inputWav)
  const outputWav = useCaptureStore((s) => s.outputWav)
  const analysis = useCaptureStore((s) => s.analysis)
  const trainingStatus = useCaptureStore((s) => s.trainingStatus)
  const webGpuSupported = useCaptureStore((s) => s.webGpuSupported)
  const setAnalysis = useCaptureStore((s) => s.setAnalysis)
  const setAnalyzing = useCaptureStore((s) => s.setAnalyzing)
  const setWebGpuSupported = useCaptureStore((s) => s.setWebGpuSupported)
  const [sourceMode, setSourceMode] = useState<'wav' | 'hardware'>('wav')

  useEffect(() => {
    if (!active && webGpuSupported !== null) return
    let cancelled = false
    void isWebGpuAvailable().then((supported) => {
      if (!cancelled) setWebGpuSupported(supported)
    })
    return () => {
      cancelled = true
    }
  }, [active, webGpuSupported, setWebGpuSupported])

  const analysisRunRef = useRef(0)
  const runAnalysis = useCallback(async () => {
    const state = useCaptureStore.getState()
    const { inputWav: inWav, outputWav: outWav } = state
    if (!inWav || !outWav) return
    // Only the latest run for the pair still loaded may write its result: a
    // slower earlier run (or one whose files were replaced meanwhile) would
    // otherwise overwrite a newer analysis with a stale one.
    const run = ++analysisRunRef.current
    const isCurrent = () => {
      const now = useCaptureStore.getState()
      return run === analysisRunRef.current && now.inputWav === inWav && now.outputWav === outWav
    }
    setAnalyzing(true)
    try {
      const res = await analyzeCapturePair(inWav.samples, outWav.samples, inWav.sampleRate)
      if (!isCurrent()) return
      setAnalysis(res)
      if (!res.valid) {
        toast.error('Could not align the audio pair — check that both files match')
      }
    } catch (err) {
      if (!isCurrent()) return
      toast.error(err instanceof Error ? err.message : 'Alignment analysis failed')
    } finally {
      if (run === analysisRunRef.current) setAnalyzing(false)
    }
  }, [setAnalysis, setAnalyzing])

  const step1Done = Boolean(inputWav && outputWav)
  const step2Done = Boolean(analysis?.valid)
  const step3Done = trainingStatus === 'done'

  return (
    <div className={styles.scrollContainer}>
      <div className={styles.root} data-testid="capture-view">
        <div className={styles.headerBar}>
          <div className={styles.titleGroup}>
            <h1 className={styles.title}>NAM Capture & Model Trainer</h1>
            <p className={styles.subtitle}>
              Align re-amped WAV pairs in OpenAxe Core and train `.nam` WaveNet models locally.
            </p>
          </div>

          <div className={styles.stepsBar} aria-label="Capture workflow stages">
            <span
              className={`${styles.stepPill} ${step1Done ? styles.stepPillDone : styles.stepPillActive}`}
            >
              1. Audio Pair
            </span>
            <span
              className={`${styles.stepPill} ${step2Done ? styles.stepPillDone : step1Done ? styles.stepPillActive : ''}`}
            >
              2. Alignment
            </span>
            <span
              className={`${styles.stepPill} ${step3Done ? styles.stepPillDone : step2Done ? styles.stepPillActive : ''}`}
            >
              3. Train
            </span>
            <span className={`${styles.stepPill} ${step3Done ? styles.stepPillActive : ''}`}>
              4. Audition & Save
            </span>
          </div>

          <div className={styles.hwBadge}>
            <Led
              on={webGpuSupported !== null}
              color={webGpuSupported ? 'statusGreen' : 'statusAmber'}
              label={
                webGpuSupported === null
                  ? 'Probing GPU…'
                  : webGpuSupported
                    ? 'WebGPU Ready'
                    : 'CPU Worker Fallback'
              }
            />
          </div>
        </div>

        <div className={styles.grid}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <ButtonGroup
              mode="radiogroup"
              label="Capture Source Mode"
              size="small"
              value={sourceMode}
              onChange={(v) => setSourceMode(v as 'wav' | 'hardware')}
              items={[
                { value: 'wav', label: 'Import WAV Pair' },
                { value: 'hardware', label: 'Hardware Re-Amp' },
              ]}
            />
            {sourceMode === 'wav' ? (
              <WavDropPanel onRunAnalysis={() => void runAnalysis()} />
            ) : (
              <section className={styles.card} aria-label="Hardware Re-Amp">
                <div className={styles.cardHeader}>
                  <h2 className={styles.cardTitle}>1. Hardware Re-Amp Capture</h2>
                </div>
                <HardwareCapturePanel onRunAnalysis={() => void runAnalysis()} />
              </section>
            )}
          </div>
          <AlignmentPanel onRunAnalysis={() => void runAnalysis()} />
          <TrainingPanel />
          <AuditionSavePanel rig={rig} context={context} onSwitchToRig={onSwitchToRig} />
        </div>
      </div>
    </div>
  )
}
