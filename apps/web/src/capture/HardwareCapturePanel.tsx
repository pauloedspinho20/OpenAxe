import { useEffect, useRef, useState } from 'react'
import { HardwareButton, Led, Select, toast } from '@openaxe/ui'

import { getOpenAxe, getShellKind, shellOwnsAudioDevice } from '../native/openaxe'
import { useIOStore } from '../state/ioStore'
import { base64ToBlob } from '../storage/base64'
import { useCaptureStore } from './captureStore'
import { generateReferenceSweep } from './captureWasm'
import {
  type CaptureReturnChannel,
  type CaptureSendChannel,
  runWebHardwareCapture,
} from './hardwareCapture'
import { decodeWavFile } from './wavCodec'
import styles from './CaptureView.module.css'

const TARGET_RATE = 48000

function ampToDb(amp: number): string {
  if (amp <= 1e-5) return '-100.0 dBFS'
  return `${(20 * Math.log10(amp)).toFixed(1)} dBFS`
}

export interface HardwareCapturePanelProps {
  onRunAnalysis: () => void
}

export function HardwareCapturePanel({ onRunAnalysis }: HardwareCapturePanelProps) {
  const trainingStatus = useCaptureStore((s) => s.trainingStatus)
  const setInputWav = useCaptureStore((s) => s.setInputWav)
  const setOutputWav = useCaptureStore((s) => s.setOutputWav)
  const setAnalysis = useCaptureStore((s) => s.setAnalysis)

  const shellKind = getShellKind()
  const isPlugin = shellKind === 'plugin'
  const isDesktop = shellOwnsAudioDevice()
  const inputDeviceId = useIOStore((s) => s.inputDeviceId)
  const outputDeviceId = useIOStore((s) => s.outputDeviceId)
  const inputDevices = useIOStore((s) => s.inputDevices)
  const outputDevices = useIOStore((s) => s.outputDevices)

  const [sendChannel, setSendChannel] = useState<CaptureSendChannel>(0)
  const [returnChannel, setReturnChannel] = useState<CaptureReturnChannel>(0)
  const [durationSec, setDurationSec] = useState<number>(18)
  const [capturing, setCapturing] = useState(false)
  const [probing, setProbing] = useState(false)
  const [progress, setProgress] = useState(0)
  const [livePeak, setLivePeak] = useState(0)
  const [clipCount, setClipCount] = useState(0)
  const [probeSummary, setProbeSummary] = useState<{
    peak: number
    status: 'safe' | 'silent' | 'hot'
    message: string
  } | null>(null)

  const abortRef = useRef<AbortController | null>(null)
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const clearPoll = () => {
    if (pollTimerRef.current !== null) {
      clearInterval(pollTimerRef.current)
      pollTimerRef.current = null
    }
  }

  useEffect(() => {
    return () => {
      clearPoll()
      abortRef.current?.abort()
    }
  }, [])

  const isLocked = trainingStatus === 'training' || capturing || probing

  const evaluateProbe = (peak: number, clips: number) => {
    if (clips > 0 || peak >= 0.7) {
      setProbeSummary({
        peak,
        status: 'hot',
        message: `Return is hot (${ampToDb(peak)}) — check for an acoustic/routing feedback loop or lower re-amp send gain.`,
      })
    } else if (peak < 0.001) {
      setProbeSummary({
        peak,
        status: 'silent',
        message: `Very low return (${ampToDb(peak)}) — verify cable routing from send output to amp/pedal and back to return input.`,
      })
    } else {
      setProbeSummary({
        peak,
        status: 'safe',
        message: `Loop verified (${ampToDb(peak)}) — safe headroom, ready to record sweep.`,
      })
    }
  }

  const runDesktopCapture = async (isProbe: boolean) => {
    const bridge = getOpenAxe()
    if (!bridge) throw new Error('Desktop bridge unavailable')
    const cfg = await bridge.getConfig()
    if (!cfg.running) {
      throw new Error('Power on the audio engine first so Desktop audio I/O is running')
    }

    const startReply = await bridge.capture({
      op: isProbe ? 'probe' : 'start',
      durationSec,
      sendChannel: sendChannel <= 2 ? (sendChannel as 0 | 1 | 2) : 0,
      returnChannel: returnChannel <= 1 ? (returnChannel as 0 | 1) : 0,
      sendGain: isProbe ? 0.063 : 1.0,
    })
    if (!startReply.ok) {
      throw new Error(startReply.error ?? 'Failed to start Desktop hardware capture')
    }

    await new Promise<void>((resolve, reject) => {
      const controller = new AbortController()
      abortRef.current = controller
      controller.signal.addEventListener(
        'abort',
        () => {
          clearPoll()
          void bridge.capture({ op: 'stop' })
          reject(new DOMException('Capture cancelled', 'AbortError'))
        },
        { once: true },
      )

      clearPoll()
      pollTimerRef.current = setInterval(() => {
        void bridge
          .capture({ op: 'status' })
          .then((st) => {
            if (!st.ok) {
              clearPoll()
              reject(new Error(st.error ?? 'Capture status failed'))
              return
            }
            setProgress(st.progress ?? 0)
            setLivePeak(st.livePeak ?? 0)
            setClipCount(st.clipCount ?? 0)
            if (st.done && !st.active) {
              clearPoll()
              resolve()
            }
          })
          .catch((err) => {
            clearPoll()
            reject(err)
          })
      }, 100)
    })

    const collected = await bridge.capture({ op: 'collect' })
    if (!collected.ok || !collected.inputWavBase64 || !collected.outputWavBase64) {
      throw new Error(collected.error ?? 'Failed to collect recorded audio from Desktop')
    }

    if (isProbe) {
      const s = await bridge.capture({ op: 'status' })
      evaluateProbe(s.livePeak ?? 0, s.clipCount ?? 0)
      return
    }

    const inBlob = base64ToBlob(collected.inputWavBase64, 'audio/wav')
    const outBlob = base64ToBlob(collected.outputWavBase64, 'audio/wav')
    const inDecoded = decodeWavFile(await inBlob.arrayBuffer())
    const outDecoded = decodeWavFile(await outBlob.arrayBuffer())

    setInputWav({
      name: 'hardware-reference-48k.wav',
      samples: inDecoded.samples,
      sampleRate: inDecoded.sampleRate,
      sourceChannels: 1,
      durationSec: inDecoded.samples.length / inDecoded.sampleRate,
    })
    setOutputWav({
      name: 'hardware-capture-48k.wav',
      samples: outDecoded.samples,
      sampleRate: outDecoded.sampleRate,
      sourceChannels: 1,
      durationSec: outDecoded.samples.length / outDecoded.sampleRate,
    })

    if (collected.analysis) {
      setAnalysis(collected.analysis)
    } else {
      onRunAnalysis()
    }
    toast.success('Hardware sweep captured and aligned')
  }

  const runWebCapture = async (isProbe: boolean) => {
    const controller = new AbortController()
    abortRef.current = controller
    const ref = await generateReferenceSweep(TARGET_RATE, isProbe ? 0.6 : durationSec)
    const res = await runWebHardwareCapture({
      reference: ref,
      sampleRate: TARGET_RATE,
      sendChannel,
      returnChannel,
      sendGain: isProbe ? 0.063 : 1.0,
      ...(inputDeviceId ? { deviceId: inputDeviceId } : {}),
      ...(outputDeviceId ? { outputDeviceId } : {}),
      signal: controller.signal,
      onProgress: (p) => {
        setProgress(p.progress)
        setLivePeak(p.livePeak)
        setClipCount(p.clipCount)
      },
    })

    if (isProbe) {
      evaluateProbe(res.peak, res.clipCount)
      return
    }

    setInputWav({
      name: 'hardware-reference-48k.wav',
      samples: res.input,
      sampleRate: res.sampleRate,
      sourceChannels: 1,
      durationSec: res.input.length / res.sampleRate,
    })
    setOutputWav({
      name: 'hardware-capture-48k.wav',
      samples: res.output,
      sampleRate: res.sampleRate,
      sourceChannels: 1,
      durationSec: res.output.length / res.sampleRate,
    })
    onRunAnalysis()
    toast.success('Hardware sweep captured — analyzing alignment')
  }

  const handleProbe = async () => {
    setProbing(true)
    setProgress(0)
    setLivePeak(0)
    setClipCount(0)
    setProbeSummary(null)
    try {
      if (isDesktop) await runDesktopCapture(true)
      else await runWebCapture(true)
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        toast.error(err instanceof Error ? err.message : 'Safety probe failed')
      }
    } finally {
      setProbing(false)
      abortRef.current = null
    }
  }

  const handleStartSweep = async () => {
    setCapturing(true)
    setProgress(0)
    setLivePeak(0)
    setClipCount(0)
    try {
      if (isDesktop) await runDesktopCapture(false)
      else await runWebCapture(false)
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        toast.error(err instanceof Error ? err.message : 'Hardware capture failed')
      }
    } finally {
      setCapturing(false)
      abortRef.current = null
    }
  }

  const handleAbort = () => {
    abortRef.current?.abort()
  }

  if (isPlugin) {
    return (
      <div className={styles.noticeBox}>
        In DAW plugin mode, hardware routing and re-amping are handled by your DAW tracks. Switch to{' '}
        <strong>Import WAV Pair</strong> above to drop your re-amped input/output WAVs for alignment
        and training.
      </div>
    )
  }

  const pct = Math.min(100, Math.round(progress * 100))
  const activeInputLabel =
    inputDevices.find((d) => d.deviceId === inputDeviceId)?.label || 'System Default'
  const activeOutputLabel =
    outputDevices.find((d) => d.deviceId === outputDeviceId)?.label || 'System Default'

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <p className={styles.cardHint}>
        Send the profiling sweep through your re-amp box/amp/pedal and record the return
        sample-locked ({isDesktop ? 'Desktop miniaudio duplex' : 'Web AudioWorklet duplex'}).
        Monitor output is muted during capture to prevent feedback.
      </p>
      {!isDesktop && (
        <p className={styles.cardHint}>
          Active I/O (Settings): In <strong>{activeInputLabel}</strong> · Out{' '}
          <strong>{activeOutputLabel}</strong>
        </p>
      )}

      <div className={styles.controlsRow}>
        <Select
          label="Send Output"
          value={String(sendChannel)}
          disabled={isLocked}
          onChange={(e) => setSendChannel(Number(e.target.value) as CaptureSendChannel)}
        >
          <option value="0">Out L (Ch 1)</option>
          <option value="1">Out R (Ch 2)</option>
          <option value="2">Out L+R (Both)</option>
          {!isDesktop && <option value="3">Out Ch 3 (Re-Amp / USB 3)</option>}
          {!isDesktop && <option value="4">Out Ch 4 (USB 4)</option>}
          {!isDesktop && <option value="5">Out Ch 3+4 (USB 3/4)</option>}
        </Select>

        <Select
          label="Return Input"
          value={String(returnChannel)}
          disabled={isLocked}
          onChange={(e) => setReturnChannel(Number(e.target.value) as CaptureReturnChannel)}
        >
          <option value="0">In L (Ch 1)</option>
          <option value="1">In R (Ch 2)</option>
          {!isDesktop && <option value="2">In Ch 3 (USB 3)</option>}
          {!isDesktop && <option value="3">In Ch 4 (USB 4)</option>}
        </Select>

        <Select
          label="Sweep Duration"
          value={String(durationSec)}
          disabled={isLocked}
          onChange={(e) => setDurationSec(Number(e.target.value))}
        >
          <option value="6">6 s (Quick)</option>
          <option value="18">18 s (Standard)</option>
          <option value="45">45 s (Extended)</option>
        </Select>
      </div>

      <div className={styles.actionsRow}>
        <HardwareButton
          label={probing ? 'Probing (-24 dBFS)…' : 'Safety Probe (-24 dBFS)'}
          size="small"
          disabled={isLocked}
          onClick={() => void handleProbe()}
        />
        {capturing || probing ? (
          <HardwareButton
            label="Abort Capture"
            variant="danger"
            size="small"
            onClick={handleAbort}
          />
        ) : (
          <HardwareButton
            label="Record Hardware Sweep"
            variant="accent"
            size="small"
            disabled={isLocked}
            onClick={() => void handleStartSweep()}
          />
        )}
      </div>

      {(capturing || probing || progress > 0) && (
        <>
          <div
            className={styles.progressTrack}
            role="progressbar"
            aria-valuenow={pct}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div className={styles.progressFill} style={{ width: `${pct}%` }} />
          </div>
          <div className={styles.metricsGrid}>
            <div className={styles.metricBox}>
              <span className={styles.metricLabel}>Progress</span>
              <span className={styles.metricValue}>{pct}%</span>
            </div>
            <div className={styles.metricBox}>
              <span className={styles.metricLabel}>Return Peak</span>
              <span className={`${styles.metricValue} ${clipCount > 0 ? styles.metricHot : ''}`}>
                {ampToDb(livePeak)}
              </span>
            </div>
            <div className={styles.metricBox}>
              <span className={styles.metricLabel}>Clipping</span>
              <span className={styles.metricValue}>
                <Led
                  on={clipCount > 0}
                  color={clipCount > 0 ? 'statusRed' : 'statusGreen'}
                  label={`${clipCount} smp`}
                />
              </span>
            </div>
          </div>
        </>
      )}

      {probeSummary && (
        <div
          className={
            probeSummary.status === 'hot'
              ? styles.errorBox
              : probeSummary.status === 'silent'
                ? styles.noticeBox
                : styles.metricBox
          }
        >
          {probeSummary.message}
        </div>
      )}
    </div>
  )
}
