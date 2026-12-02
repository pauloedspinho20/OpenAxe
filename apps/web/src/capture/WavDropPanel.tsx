import { useState, type ChangeEvent, type DragEvent } from 'react'
import { HardwareButton, toast } from '@openaxe/ui'

import { useCaptureStore, type LoadedCaptureWav } from './captureStore'
import { createSyntheticDemoPair, generateReferenceSweep } from './captureWasm'
import { decodeWavFile, encodeWavF32, resampleMono } from './wavCodec'
import styles from './CaptureView.module.css'

const TARGET_RATE = 48000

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

async function loadWavFromFile(file: File): Promise<LoadedCaptureWav> {
  const buf = await file.arrayBuffer()
  const decoded = decodeWavFile(buf)
  const samples =
    Math.abs(decoded.sampleRate - TARGET_RATE) >= 0.5
      ? resampleMono(decoded.samples, decoded.sampleRate, TARGET_RATE)
      : decoded.samples
  return {
    name: file.name,
    samples,
    sampleRate: TARGET_RATE,
    sourceChannels: decoded.sourceChannels,
    durationSec: samples.length / TARGET_RATE,
  }
}

export interface WavDropPanelProps {
  onRunAnalysis: () => void
}

export function WavDropPanel({ onRunAnalysis }: WavDropPanelProps) {
  const inputWav = useCaptureStore((s) => s.inputWav)
  const outputWav = useCaptureStore((s) => s.outputWav)
  const setInputWav = useCaptureStore((s) => s.setInputWav)
  const setOutputWav = useCaptureStore((s) => s.setOutputWav)
  const trainingStatus = useCaptureStore((s) => s.trainingStatus)

  const [dragSide, setDragSide] = useState<'input' | 'output' | null>(null)
  const [busyDemo, setBusyDemo] = useState(false)

  const isLocked = trainingStatus === 'training'

  const handleFile = async (side: 'input' | 'output', file: File | undefined) => {
    if (!file) return
    try {
      const loaded = await loadWavFromFile(file)
      if (side === 'input') setInputWav(loaded)
      else setOutputWav(loaded)
      const state = useCaptureStore.getState()
      if (state.inputWav && state.outputWav) {
        onRunAnalysis()
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to decode WAV file')
    }
  }

  const onDrop = (side: 'input' | 'output') => (e: DragEvent<HTMLLabelElement>) => {
    e.preventDefault()
    setDragSide(null)
    if (isLocked) return
    void handleFile(side, e.dataTransfer.files?.[0])
  }

  const onFileInput = (side: 'input' | 'output') => (e: ChangeEvent<HTMLInputElement>) => {
    void handleFile(side, e.target.files?.[0])
    e.target.value = ''
  }

  const handleDownloadSweep = async () => {
    const sweep = await generateReferenceSweep(TARGET_RATE, 18)
    const blob = encodeWavF32(sweep, TARGET_RATE)
    downloadBlob(blob, 'openaxe-reference-48k.wav')
    toast.success('Downloaded 48 kHz reference sweep WAV')
  }

  const handleLoadDemo = async () => {
    setBusyDemo(true)
    try {
      const pair = await createSyntheticDemoPair(TARGET_RATE, 3.0)
      setInputWav({
        name: 'demo-reference-48k.wav',
        samples: pair.input,
        sampleRate: pair.sampleRate,
        sourceChannels: 1,
        durationSec: pair.input.length / pair.sampleRate,
      })
      setOutputWav({
        name: 'demo-tube-amp-return.wav',
        samples: pair.output,
        sampleRate: pair.sampleRate,
        sourceChannels: 1,
        durationSec: pair.output.length / pair.sampleRate,
      })
      onRunAnalysis()
    } finally {
      setBusyDemo(false)
    }
  }

  return (
    <section className={styles.card} aria-label="Audio Pair">
      <div className={styles.cardHeader}>
        <h2 className={styles.cardTitle}>1. Audio Pair (WAV)</h2>
        <div className={styles.actionsRow}>
          <HardwareButton
            label="Download Reference WAV"
            size="small"
            onClick={() => void handleDownloadSweep()}
            title="Download a 48 kHz profiling sweep with calibration blips to re-amp in your DAW"
          />
          <HardwareButton
            label={busyDemo ? 'Loading…' : 'Load Demo Pair'}
            size="small"
            disabled={isLocked || busyDemo}
            onClick={() => void handleLoadDemo()}
            title="Load a synthetic tube-amp dry/wet pair (+96 sample delay) to try the full pipeline"
          />
        </div>
      </div>

      <p className={styles.cardHint}>
        Drop your dry re-amp reference WAV and the recorded amp/pedal return WAV (any sample rate is
        automatically resampled to 48 kHz mono).
      </p>

      <div className={styles.dropRow}>
        <label
          className={`${styles.dropZone} ${dragSide === 'input' ? styles.dropZoneActive : ''} ${inputWav ? styles.dropZoneLoaded : ''}`}
          onDragOver={(e) => {
            e.preventDefault()
            setDragSide('input')
          }}
          onDragLeave={() => setDragSide(null)}
          onDrop={onDrop('input')}
        >
          <span className={styles.dropLabel}>Input · Dry Reference</span>
          <span className={styles.dropFileName}>
            {inputWav ? inputWav.name : 'Drop WAV or click to browse'}
          </span>
          <span className={styles.dropMeta}>
            {inputWav
              ? `${inputWav.durationSec.toFixed(2)} s · ${inputWav.sampleRate} Hz · ${inputWav.samples.length.toLocaleString()} samples`
              : 'Mono or stereo PCM / Float32'}
          </span>
          <input
            type="file"
            accept=".wav,audio/wav"
            disabled={isLocked}
            className={styles.fileInput}
            aria-label="Upload input dry reference WAV"
            onChange={onFileInput('input')}
          />
        </label>

        <label
          className={`${styles.dropZone} ${dragSide === 'output' ? styles.dropZoneActive : ''} ${outputWav ? styles.dropZoneLoaded : ''}`}
          onDragOver={(e) => {
            e.preventDefault()
            setDragSide('output')
          }}
          onDragLeave={() => setDragSide(null)}
          onDrop={onDrop('output')}
        >
          <span className={styles.dropLabel}>Output · Recorded Gear</span>
          <span className={styles.dropFileName}>
            {outputWav ? outputWav.name : 'Drop WAV or click to browse'}
          </span>
          <span className={styles.dropMeta}>
            {outputWav
              ? `${outputWav.durationSec.toFixed(2)} s · ${outputWav.sampleRate} Hz · ${outputWav.samples.length.toLocaleString()} samples`
              : 'Re-amped amp, pedal, or rig return'}
          </span>
          <input
            type="file"
            accept=".wav,audio/wav"
            disabled={isLocked}
            className={styles.fileInput}
            aria-label="Upload output recorded WAV"
            onChange={onFileInput('output')}
          />
        </label>
      </div>
    </section>
  )
}
