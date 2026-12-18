import { useCallback, useEffect, useRef, useState } from 'react'
import { ButtonGroup, HardwareButton, Led, toast } from '@openaxe/ui'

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

const CAPTURE_STEPS = ['pair', 'align', 'train', 'save'] as const
type CaptureStep = (typeof CAPTURE_STEPS)[number]

const STEP_LABELS: Record<CaptureStep, string> = {
  pair: 'CAPTURE',
  align: 'ALIGNMENT',
  train: 'TRAIN',
  save: 'SAVE',
}

/** Why a step can't be opened yet. */
const NEXT_HINT: Record<CaptureStep, string> = {
  pair: '',
  align: 'Load both the input and output WAVs first',
  train: 'Needs a valid alignment of the pair',
  save: 'Train a model first',
}

function reachableFor(
  step: CaptureStep,
  pairLoaded: boolean,
  aligned: boolean,
  trained: boolean,
): boolean {
  if (step === 'align') return pairLoaded
  if (step === 'train') return aligned
  if (step === 'save') return trained
  return true
}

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
  const [step, setStep] = useState<CaptureStep>('pair')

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
  const reachable: Record<CaptureStep, boolean> = {
    pair: true,
    align: step1Done,
    train: step2Done,
    save: step3Done,
  }
  const done: Record<CaptureStep, boolean> = {
    pair: step1Done,
    align: step2Done,
    train: step3Done,
    save: false,
  }

  // Move on by itself when a step finishes while the user is on it: a fresh
  // valid analysis opens Alignment, a finished training opens Audition.
  // Losing a prerequisite (new files, a reset) falls back to the last step
  // that is still reachable.
  const prevAnalysisRef = useRef(analysis)
  const prevStatusRef = useRef(trainingStatus)
  useEffect(() => {
    const prevAnalysis = prevAnalysisRef.current
    const prevStatus = prevStatusRef.current
    prevAnalysisRef.current = analysis
    prevStatusRef.current = trainingStatus
    setStep((current) => {
      if (analysis?.valid && analysis !== prevAnalysis && current === 'pair') return 'align'
      if (trainingStatus === 'done' && prevStatus !== 'done' && current === 'train') return 'save'
      if (!reachableFor(current, step1Done, step2Done, step3Done)) {
        return [...CAPTURE_STEPS]
          .reverse()
          .find((st) => reachableFor(st, step1Done, step2Done, step3Done))!
      }
      return current
    })
  }, [analysis, trainingStatus, step1Done, step2Done, step3Done])

  const stepIndex = CAPTURE_STEPS.indexOf(step)
  const prevStep = CAPTURE_STEPS[stepIndex - 1]
  const nextStep = CAPTURE_STEPS[stepIndex + 1]
  const stepNav = (
    <div className={styles.stepNav}>
      {prevStep ? (
        <HardwareButton
          label={`← ${STEP_LABELS[prevStep]}`}
          size="small"
          onClick={() => setStep(prevStep)}
        />
      ) : (
        <span />
      )}
      {nextStep && (
        <HardwareButton
          label={`${STEP_LABELS[nextStep]} →`}
          variant="accent"
          disabled={!reachable[nextStep]}
          title={reachable[nextStep] ? undefined : NEXT_HINT[nextStep]}
          onClick={() => setStep(nextStep)}
        />
      )}
    </div>
  )

  return (
    <div className={styles.scrollContainer}>
      <div className={styles.root} data-testid="capture-view" data-tour="capture-view">
        <div className={styles.headerBar}>
          <div className={styles.titleGroup}>
            <h1 className={styles.title}>NAM Capture & Model Trainer</h1>
            <p className={styles.subtitle}>Train `.nam` WaveNet models locally.</p>
          </div>

          <div className={styles.stepsBar} data-tour="capture-steps">
            <ButtonGroup
              mode="tablist"
              label="Capture steps"
              size="small"
              scrollable
              value={step}
              onChange={(v) => setStep(v as CaptureStep)}
              items={CAPTURE_STEPS.map((id, i) => ({
                value: id,
                label: `${i + 1}. ${STEP_LABELS[id]}${done[id] ? ' ✓' : ''}`,
                disabled: !reachable[id],
                title: reachable[id] ? undefined : NEXT_HINT[id],
              }))}
            />
          </div>

          <div className={styles.hwBadge} data-tour="capture-gpu">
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

        {/* Every step stays mounted and only the current one is shown, so a
            running training, a playing A/B or typed metadata survive a look
            at another step. */}
        <div
          role="tabpanel"
          aria-label="Audio Pair"
          hidden={step !== 'pair'}
          className={styles.stepPanel}
          data-tour="capture-pair"
        >
          <div data-tour="capture-source">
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
          </div>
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
          {step === 'pair' && stepNav}
        </div>
        <div
          role="tabpanel"
          aria-label="Alignment"
          hidden={step !== 'align'}
          className={styles.stepPanel}
        >
          <AlignmentPanel onRunAnalysis={() => void runAnalysis()} />
          {step === 'align' && stepNav}
        </div>
        <div
          role="tabpanel"
          aria-label="Train"
          hidden={step !== 'train'}
          className={styles.stepPanel}
        >
          <TrainingPanel />
          {step === 'train' && stepNav}
        </div>
        <div
          role="tabpanel"
          aria-label="Audition & Save"
          hidden={step !== 'save'}
          className={styles.stepPanel}
        >
          <AuditionSavePanel rig={rig} context={context} onSwitchToRig={onSwitchToRig} />
          {step === 'save' && stepNav}
        </div>
      </div>
    </div>
  )
}
