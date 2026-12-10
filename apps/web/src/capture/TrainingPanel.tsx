import { useEffect, useRef, useState } from 'react'
import { HardwareButton, Select, toast } from '@openaxe/ui'

import { getOpenAxe, shellOwnsAudioDevice } from '../native/openaxe'
import { blobToBase64 } from '../storage/base64'
import { useCaptureStore } from './captureStore'
import { applyCaptureAlignment, driftCorrectionFor } from './captureWasm'
import { computeEsrAndDcLoss, forwardWaveNetCpu } from './trainer/cpuTrainer'
import { splitTrainVal } from './trainer/dataSplit'
import { buildNamCliTrainArgs } from './trainer/namCliConfig'
import { loadNamLoudnessInput } from './trainer/namLoudness'
import { deserializeNamWeights } from './trainer/namSerializer'
import { runTrainingJob } from './trainer/trainerClient'
import {
  WAVENET_PRESETS,
  computeParameterCount,
  computeReceptiveField,
  type WaveNetPresetId,
} from './trainer/wavenetConfig'
import { decodeWavFile, encodeWavF32 } from './wavCodec'
import styles from './CaptureView.module.css'

function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  const m = Math.floor(s / 60)
  const rem = s % 60
  return m > 0 ? `${m}m ${rem}s` : `${rem}s`
}

function esrBadge(esr: number): { label: string; className: string } {
  if (esr < 0.01) return { label: 'Studio (< 0.01)', className: styles.metricGood! }
  if (esr < 0.03) return { label: 'Good (< 0.03)', className: styles.metricGood! }
  if (esr < 0.06) return { label: 'Fair (< 0.06)', className: styles.metricWarn! }
  return { label: 'High Error', className: styles.metricHot! }
}

export function TrainingPanel() {
  const inputWav = useCaptureStore((s) => s.inputWav)
  const outputWav = useCaptureStore((s) => s.outputWav)
  const analysis = useCaptureStore((s) => s.analysis)
  const manualDelay = useCaptureStore((s) => s.manualDelaySamples)
  const invertPolarity = useCaptureStore((s) => s.invertPolarity)
  const correctClockDrift = useCaptureStore((s) => s.correctClockDrift)

  const preset = useCaptureStore((s) => s.preset)
  const epochs = useCaptureStore((s) => s.epochs)
  const backend = useCaptureStore((s) => s.backend)
  const webGpuSupported = useCaptureStore((s) => s.webGpuSupported)
  const trainingStatus = useCaptureStore((s) => s.trainingStatus)
  const progress = useCaptureStore((s) => s.progress)
  const history = useCaptureStore((s) => s.history)
  const trainingError = useCaptureStore((s) => s.trainingError)
  const validationOverlapsTraining = useCaptureStore((s) => s.validationOverlapsTraining)

  const setPreset = useCaptureStore((s) => s.setPreset)
  const setEpochs = useCaptureStore((s) => s.setEpochs)
  const setBackend = useCaptureStore((s) => s.setBackend)
  const beginTraining = useCaptureStore((s) => s.beginTraining)
  const pushProgress = useCaptureStore((s) => s.pushProgress)
  const completeTraining = useCaptureStore((s) => s.completeTraining)
  const completeCliTraining = useCaptureStore((s) => s.completeCliTraining)
  const failTraining = useCaptureStore((s) => s.failTraining)

  const [cliAvailable, setCliAvailable] = useState(false)
  const [cliUnavailableReason, setCliUnavailableReason] = useState<string | null>(null)
  const [cliLogTail, setCliLogTail] = useState('')
  const abortRef = useRef<AbortController | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    const bridge = getOpenAxe()
    if (!bridge || !shellOwnsAudioDevice()) return
    let cancelled = false
    void bridge
      .capture({ op: 'cliInfo' })
      .then((res) => {
        if (cancelled || !res.ok) return
        if (res.available) setCliAvailable(true)
        else if (res.reason) setCliUnavailableReason(res.reason)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
    }
  }, [])

  // Draw live log-scale train & validation ESR chart
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext?.('2d')
    if (!ctx) return

    const w = canvas.width
    const h = canvas.height
    ctx.clearRect(0, 0, w, h)

    const padL = 8
    const padR = 8
    const padT = 12
    const padB = 12
    const plotW = w - padL - padR
    const plotH = h - padT - padB

    const logMin = -3 // 0.001
    const logMax = 0 // 1.0
    const yForEsr = (esr: number) => {
      const clamped = Math.max(1e-3, Math.min(1.0, esr))
      const t = (Math.log10(clamped) - logMin) / (logMax - logMin)
      return padT + (1 - t) * plotH
    }

    // Quality threshold guides
    for (const guide of [0.01, 0.03, 0.1]) {
      const y = yForEsr(guide)
      ctx.strokeStyle = guide === 0.01 ? 'rgba(95, 220, 122, 0.28)' : 'rgba(255, 255, 255, 0.12)'
      ctx.setLineDash([4, 4])
      ctx.beginPath()
      ctx.moveTo(padL, y)
      ctx.lineTo(w - padR, y)
      ctx.stroke()
    }
    ctx.setLineDash([])

    if (history.length === 0) return

    const totalEpochs = Math.max(epochs, history.length)
    const drawCurve = (getter: (pt: (typeof history)[number]) => number, color: string) => {
      ctx.strokeStyle = color
      ctx.lineWidth = 2
      ctx.beginPath()
      history.forEach((pt, idx) => {
        const x = padL + ((pt.epoch - 1) / Math.max(1, totalEpochs - 1)) * plotW
        const y = yForEsr(getter(pt))
        if (idx === 0) ctx.moveTo(x, y)
        else ctx.lineTo(x, y)
      })
      ctx.stroke()
    }

    drawCurve((pt) => pt.trainEsr, 'rgba(95, 220, 122, 0.7)')
    drawCurve((pt) => pt.valEsr, '#ff5a1f')
  }, [history, epochs])

  const handleStart = async () => {
    if (!inputWav || !outputWav) return
    const aligned = applyCaptureAlignment(
      inputWav.samples,
      outputWav.samples,
      manualDelay,
      invertPolarity,
      correctClockDrift ? driftCorrectionFor(analysis) : null,
    )
    if (aligned.input.length < 2048) {
      toast.error('Aligned audio is too short to train (need at least 2048 samples)')
      return
    }

    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller

    const config = WAVENET_PRESETS[preset].config
    beginTraining()
    setCliLogTail('')

    try {
      if (backend === 'cli') {
        const bridge = getOpenAxe()
        if (!bridge) throw new Error('Desktop bridge unavailable for local CLI training')
        const inB64 = await blobToBase64(encodeWavF32(aligned.input, inputWav.sampleRate))
        const outB64 = await blobToBase64(encodeWavF32(aligned.output, outputWav.sampleRate))
        // Same network and held-out stretch as the in-app trainers.
        const split = splitTrainVal(aligned.input, aligned.output, computeReceptiveField(config))
        const cliArgs = buildNamCliTrainArgs(
          config,
          split,
          epochs,
          useCaptureStore.getState().learningRate,
        )
        const startRes = await bridge.capture({
          op: 'cliTrain',
          inputWavBase64: inB64,
          outputWavBase64: outB64,
          ...cliArgs,
        })
        if (!startRes.ok) throw new Error(startRes.error ?? 'Failed to start local nam CLI')

        const namJson = await new Promise<string>((resolve, reject) => {
          const poll = setInterval(() => {
            if (controller.signal.aborted) {
              clearInterval(poll)
              void bridge.capture({ op: 'cliCancel' })
              reject(new DOMException('Training cancelled', 'AbortError'))
              return
            }
            void bridge
              .capture({ op: 'cliStatus' })
              .then((st) => {
                if (st.logTail) setCliLogTail(st.logTail)
                if (st.done && !st.running) {
                  clearInterval(poll)
                  if (st.namJson) resolve(st.namJson)
                  else reject(new Error(st.error || 'Local nam CLI failed'))
                }
              })
              .catch((e) => {
                clearInterval(poll)
                reject(e)
              })
          }, 500)
        })

        try {
          const parsed = deserializeNamWeights(namJson)
          // Same held-out stretch the in-app trainers use (silence and
          // calibration clicks trimmed), scored after the receptive field.
          const rf = computeReceptiveField(parsed.config)
          const split = splitTrainVal(aligned.input, aligned.output, rf)
          const valIn = split.valIn
          const valTarget = split.valOut
          const valPred = forwardWaveNetCpu(parsed.config, parsed.flatWeights, valIn)
          const startIdx = Math.min(rf - 1, valIn.length - 1)
          const { esr } = computeEsrAndDcLoss(valTarget, valPred, startIdx)
          completeCliTraining({
            namJson,
            sampleRate: inputWav.sampleRate,
            weights: parsed.flatWeights,
            config: parsed.config,
            validationEsr: esr,
            validationInput: valIn.slice(startIdx),
            validationTarget: valTarget.slice(startIdx),
            validationPred: valPred.slice(startIdx),
            validationOverlapsTraining: split.validationOverlapsTraining,
          })
          toast.success(`CLI training complete — Validation ESR ${esr.toFixed(4)}`)
        } catch (e) {
          // The model still plays (the native engine loads any .nam up to
          // v0.7); only the in-app validation score and preview are missing.
          completeCliTraining({ namJson, sampleRate: inputWav.sampleRate })
          const why = e instanceof Error ? e.message : String(e)
          toast.warning(`Local NAM CLI training complete, but it can't be scored in-app: ${why}`)
        }
        return
      }

      // NAM's standard input, to give the model NAM-compatible loudness/gain.
      const loudnessInput = await loadNamLoudnessInput((buf) => decodeWavFile(buf).samples)
      const result = await runTrainingJob({
        config,
        input: aligned.input,
        target: aligned.output,
        loudnessInput,
        epochs,
        learningRate: useCaptureStore.getState().learningRate,
        backend,
        signal: controller.signal,
        onProgress: (p) => pushProgress(p),
      })
      completeTraining({
        weights: result.weights,
        config,
        sampleRate: inputWav.sampleRate,
        bestValEsr: result.bestValEsr,
        validationInput: result.validationInput,
        validationTarget: result.validationTarget,
        validationPred: result.validationPred,
        validationOverlapsTraining: result.validationOverlapsTraining,
        namLoudness: result.namLoudness ?? null,
      })
      if (result.divergedAtEpoch != null) {
        toast.warning(
          `Training diverged at epoch ${result.divergedAtEpoch} and stopped; kept the best earlier epoch (Validation ESR ${result.bestValEsr.toFixed(4)}). A lower learning rate may train further.`,
        )
      } else {
        toast.success(`Training complete — Validation ESR ${result.bestValEsr.toFixed(4)}`)
      }
    } catch (err) {
      const aborted =
        controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')
      failTraining(err instanceof Error ? err.message : String(err), aborted)
      if (!aborted) {
        toast.error(err instanceof Error ? err.message : 'Training failed')
      }
    }
  }

  const handleCancel = () => {
    abortRef.current?.abort()
  }

  const isTraining = trainingStatus === 'training'
  const canStart = Boolean(inputWav && outputWav && analysis?.valid && !isTraining)
  const presetInfo = WAVENET_PRESETS[preset]
  const paramCount = computeParameterCount(presetInfo.config)
  const pct =
    progress && progress.totalEpochs > 0
      ? Math.min(100, Math.round((progress.epoch / progress.totalEpochs) * 100))
      : 0

  const etaMs =
    progress && progress.epoch > 0
      ? (progress.elapsedMs / progress.epoch) * (progress.totalEpochs - progress.epoch)
      : 0

  const badge = progress ? esrBadge(progress.bestValEsr) : null

  return (
    <section className={styles.card} aria-label="WaveNet Training">
      <div className={styles.cardHeader}>
        <h2 className={styles.cardTitle}>3. WaveNet Training</h2>
        <div className={styles.actionsRow}>
          {isTraining ? (
            <HardwareButton label="Cancel" variant="danger" size="small" onClick={handleCancel} />
          ) : (
            <HardwareButton
              label={trainingStatus === 'done' ? 'Re-Train Model' : 'Start Training'}
              variant="accent"
              size="small"
              disabled={!canStart}
              onClick={() => void handleStart()}
            />
          )}
        </div>
      </div>

      <p className={styles.cardHint}>
        {presetInfo.description} ({paramCount.toLocaleString()} params).
      </p>

      <div className={styles.controlsRow}>
        <Select
          label="Architecture"
          value={preset}
          disabled={isTraining}
          onChange={(e) => setPreset(e.target.value as WaveNetPresetId)}
        >
          {Object.values(WAVENET_PRESETS).map((p) => (
            <option key={p.id} value={p.id}>
              {p.label} ({(computeParameterCount(p.config) / 1000).toFixed(1)}k params)
            </option>
          ))}
        </Select>

        <Select
          label="Epochs"
          value={String(epochs)}
          disabled={isTraining}
          onChange={(e) => setEpochs(Number(e.target.value))}
        >
          <option value="20">20 (Quick preview)</option>
          <option value="50">50 (Balanced)</option>
          <option value="80">80 (Standard)</option>
          <option value="150">150 (Deep fit)</option>
          <option value="200">200 (Tone3000 default)</option>
          <option value="400">400 (Max, slow)</option>
        </Select>

        <Select
          label="Compute Backend"
          value={backend}
          disabled={isTraining}
          onChange={(e) => setBackend(e.target.value as 'auto' | 'webgpu' | 'cpu' | 'cli')}
        >
          <option value="auto">{webGpuSupported ? 'Auto (WebGPU)' : 'Auto (CPU Worker)'}</option>
          <option value="webgpu" disabled={webGpuSupported === false}>
            WebGPU (GPU)
          </option>
          <option value="cpu">CPU (Web Worker)</option>
          {cliAvailable && <option value="cli">Local Python NAM CLI</option>}
        </Select>
      </div>

      <div
        className={styles.progressTrack}
        role="progressbar"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div className={styles.progressFill} style={{ width: `${pct}%` }} />
      </div>

      <div className={styles.lcdScreen}>
        <canvas ref={canvasRef} width={640} height={150} className={styles.lcdCanvas} />
        {history.length === 0 && (
          <div className={styles.lcdEmpty}>
            Green: Train ESR · Orange: Validation ESR · Dashed: 0.01 / 0.03 / 0.1
          </div>
        )}
      </div>

      {progress && (
        <div className={styles.metricsGrid}>
          <div className={styles.metricBox}>
            <span className={styles.metricLabel}>Epoch</span>
            <span className={styles.metricValue}>
              {progress.epoch} / {progress.totalEpochs} ({progress.backend.toUpperCase()})
            </span>
          </div>
          <div className={styles.metricBox}>
            <span className={styles.metricLabel}>Train ESR</span>
            <span className={styles.metricValue}>{progress.trainEsr.toFixed(4)}</span>
          </div>
          <div className={styles.metricBox}>
            <span className={styles.metricLabel}>Best Val ESR</span>
            <span className={`${styles.metricValue} ${badge?.className ?? ''}`}>
              {progress.bestValEsr.toFixed(4)}
            </span>
          </div>
          <div className={styles.metricBox}>
            <span className={styles.metricLabel}>Fit Quality</span>
            <span className={`${styles.metricValue} ${badge?.className ?? ''}`}>
              {badge?.label}
            </span>
          </div>
          <div className={styles.metricBox}>
            <span className={styles.metricLabel}>Elapsed</span>
            <span className={styles.metricValue}>{formatDuration(progress.elapsedMs)}</span>
          </div>
          <div className={styles.metricBox}>
            <span className={styles.metricLabel}>ETA</span>
            <span className={styles.metricValue}>
              {isTraining ? formatDuration(etaMs) : 'Done'}
            </span>
          </div>
        </div>
      )}

      {cliUnavailableReason && !isTraining && (
        <p className={styles.cardHint}>Local Python NAM CLI unavailable: {cliUnavailableReason}</p>
      )}
      {trainingError && <div className={styles.errorBox}>{trainingError}</div>}
      {validationOverlapsTraining && trainingStatus === 'done' && (
        <div className={styles.noticeBox}>
          This capture is too short to hold any audio out for validation, so Validation ESR was
          measured on training audio and will look better than the model really is. Record a longer
          sweep for a trustworthy score.
        </div>
      )}
      {cliLogTail && (
        <pre
          style={{
            margin: 0,
            padding: '8px 10px',
            borderRadius: '6px',
            background: 'var(--screen-bg)',
            color: 'var(--screen-text)',
            fontSize: '11px',
            maxHeight: '110px',
            overflow: 'auto',
          }}
        >
          {cliLogTail}
        </pre>
      )}
    </section>
  )
}
