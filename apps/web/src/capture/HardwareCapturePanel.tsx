import { useEffect, useRef, useState } from 'react'
import { HardwareButton, Led, Select, toast } from '@openaxe/ui'

import { getOpenAxe, getShellKind, shellOwnsAudioDevice } from '../native/openaxe'
import { useIOStore } from '../state/ioStore'
import { buildCaptureReturnOptions, buildCaptureSendOptions } from '../state/channelRouting'
import { base64ToBlob } from '../storage/base64'
import { useCaptureStore } from './captureStore'
import { generateProbeSignal, generateReferenceSweep } from './captureWasm'
import {
  SAFETY_PROBE_GAIN,
  type CaptureReturnChannel,
  type CaptureSendMask,
  type ProbeVerdict,
  evaluateLevelProbe,
  evaluateSafetyProbe,
  runWebHardwareCapture,
  sendDbToGain,
} from './hardwareCapture'
import { decodeWavFile } from './wavCodec'
import styles from './CaptureView.module.css'

const TARGET_RATE = 48000
const SEND_LEVEL_DB_OPTIONS = [0, -3, -6, -12, -18] as const

interface ProbeReading {
  peak: number
  clipCount: number
}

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

  const maxIn = useIOStore((s) => s.maxInputChannels)
  const maxOut = useIOStore((s) => s.maxOutputChannels)
  const selIn = inputDeviceId
    ? inputDevices.find((d) => d.deviceId === inputDeviceId)
    : inputDevices[0]
  const selOut = outputDeviceId
    ? outputDevices.find((d) => d.deviceId === outputDeviceId)
    : outputDevices[0]
  const inCount = Math.max(isDesktop ? (selIn?.inputChannels ?? 2) : maxIn, 2)
  const outCount = Math.max(isDesktop ? (selOut?.outputChannels ?? 2) : maxOut, 2)
  const sendOptions = buildCaptureSendOptions(outCount)
  const returnOptions = buildCaptureReturnOptions(inCount)

  const [sendMask, setSendMask] = useState<CaptureSendMask>(1)
  const [returnChannel, setReturnChannel] = useState<CaptureReturnChannel>(0)
  const [durationSec, setDurationSec] = useState<number>(18)
  const [sendDb, setSendDb] = useState<number>(0)
  const [capturing, setCapturing] = useState(false)
  const [probing, setProbing] = useState(false)
  const [progress, setProgress] = useState(0)
  const [livePeak, setLivePeak] = useState(0)
  const [clipCount, setClipCount] = useState(0)
  const [probeSummary, setProbeSummary] = useState<ProbeVerdict | null>(null)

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

  const runDesktopCapture = async (
    isProbe: boolean,
    sendGain: number,
  ): Promise<ProbeReading | null> => {
    const bridge = getOpenAxe()
    if (!bridge) throw new Error('Desktop bridge unavailable')
    const cfg = await bridge.getConfig()
    if (!cfg.running) {
      throw new Error('Power on the audio engine first so Desktop audio I/O is running')
    }

    const startReply = await bridge.capture({
      op: isProbe ? 'probe' : 'start',
      durationSec,
      sendMask,
      returnChannel,
      sendGain,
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
      return { peak: s.livePeak ?? 0, clipCount: s.clipCount ?? 0 }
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
    return null
  }

  const runWebCapture = async (
    isProbe: boolean,
    sendGain: number,
  ): Promise<ProbeReading | null> => {
    const controller = new AbortController()
    abortRef.current = controller
    const ref = isProbe
      ? await generateProbeSignal(TARGET_RATE, 0.7)
      : await generateReferenceSweep(TARGET_RATE, durationSec)
    const res = await runWebHardwareCapture({
      reference: ref,
      sampleRate: TARGET_RATE,
      sendMask,
      returnChannel,
      sendGain,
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
      return { peak: res.peak, clipCount: res.clipCount }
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
    return null
  }

  const runCapture = (isProbe: boolean, sendGain: number) =>
    isDesktop ? runDesktopCapture(isProbe, sendGain) : runWebCapture(isProbe, sendGain)

  const handleProbe = async () => {
    setProbing(true)
    setProgress(0)
    setLivePeak(0)
    setClipCount(0)
    setProbeSummary(null)
    try {
      // Pass 1: quiet, to catch feedback loops and dead routing safely.
      const quiet = await runCapture(true, SAFETY_PROBE_GAIN)
      if (!quiet) return
      const stop = evaluateSafetyProbe(quiet.peak, quiet.clipCount)
      if (stop) {
        setProbeSummary(stop)
        return
      }
      // Pass 2: at the level the sweep will be sent at, so the verdict holds for it.
      setProgress(0)
      setLivePeak(0)
      setClipCount(0)
      const atLevel = await runCapture(true, sendDbToGain(sendDb))
      if (!atLevel) return
      setProbeSummary(evaluateLevelProbe(atLevel.peak, atLevel.clipCount, sendDb))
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
    setProbeSummary(null)
    try {
      await runCapture(false, sendDbToGain(sendDb))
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
          value={String(sendMask)}
          disabled={isLocked}
          onChange={(e) => setSendMask(Number(e.target.value))}
        >
          {sendOptions.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>

        <Select
          label="Return Input"
          value={String(returnChannel)}
          disabled={isLocked}
          onChange={(e) => setReturnChannel(Number(e.target.value))}
        >
          {returnOptions.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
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

        <Select
          label="Send Level"
          value={String(sendDb)}
          disabled={isLocked}
          onChange={(e) => {
            setSendDb(Number(e.target.value))
            setProbeSummary(null)
          }}
        >
          {SEND_LEVEL_DB_OPTIONS.map((db) => (
            <option key={db} value={db}>
              {db === 0 ? '0 dB (Full scale)' : `${db} dB`}
            </option>
          ))}
        </Select>
      </div>

      <div className={styles.actionsRow}>
        <HardwareButton
          label={probing ? 'Probing…' : 'Safety Probe'}
          title="Plays a short tone at -24 dBFS to check for feedback, then at the Send Level to check headroom"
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
            <div
              className={`${styles.progressFill} ${capturing ? styles.progressFillRec : ''}`}
              style={{ width: `${pct}%` }}
            />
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
              : probeSummary.status === 'silent' || probeSummary.status === 'low'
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
