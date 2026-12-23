import { useEffect, useState } from 'react'
import type { GraphRig } from '../../../../engine/GraphRig'
import type { EngineStatus } from '../../../../hooks/useAudioEngine'
import { useIOStore, type InputChannelMode, type LatencyHint } from '../../../../state/ioStore'
import {
  buildInputChannelOptions,
  buildOutputChannelOptions,
  clampChannelMode,
  minRequiredChannels,
  type OutputChannelMode,
} from '../../../../state/channelRouting'
import { getOpenAxe, getShellKind, shellOwnsAudioDevice } from '../../../../native/openaxe'
import { MicFeedbackNotice } from '../../MicFeedbackNotice/MicFeedbackNotice'
import { BluetoothLatencyNotice } from '../../BluetoothLatencyNotice/BluetoothLatencyNotice'
import { HardwareButton, Select } from '@openaxe/ui'
import { PanelMessages } from './PanelMessages'
import styles from '../SettingsDialog.module.css'

export interface AudioPanelProps {
  rig: GraphRig | null
  context: AudioContext | null
  status: EngineStatus
  outputSelectionSupported: boolean
  onPowerOff: () => Promise<void>
  onPowerOn: () => Promise<void>
}

const LATENCY_OPTIONS: Array<{ value: LatencyHint; label: string }> = [
  { value: 'interactive', label: 'Low latency (smallest buffer)' },
  { value: 'balanced', label: 'Balanced' },
  { value: 'playback', label: 'Safe (largest buffer, most stable)' },
]

interface NativeConfig {
  sampleRate: number
  bufferFrames: number
  latencyMs: number
  latencyFrames: number
}

/**
 * For desktop, poll getConfig() for the real device latency/buffer info.
 * The NativeAudioContext shim always reports 0 for baseLatency/outputLatency,
 * so the diagnostics would otherwise show 0ms/48000Hz even when the device
 * is running at a different rate or buffer size.
 */
function useNativeConfig(isNative: boolean): NativeConfig | null {
  const [nativeConfig, setNativeConfig] = useState<NativeConfig | null>(null)
  useEffect(() => {
    if (!isNative) return
    let cancelled = false
    const poll = async () => {
      try {
        const bridge = getOpenAxe()
        if (!bridge) return
        const cfg = await bridge.getConfig()
        if (cancelled) return
        if (typeof cfg.sampleRate === 'number' && typeof cfg.bufferFrames === 'number') {
          setNativeConfig({
            sampleRate: cfg.sampleRate,
            bufferFrames: cfg.bufferFrames,
            latencyMs: typeof cfg.latencyMs === 'number' ? cfg.latencyMs : -1,
            latencyFrames: typeof cfg.latencyFrames === 'number' ? cfg.latencyFrames : -1,
          })
        }
      } catch {
        // ignore
      }
    }
    void poll()
    const id = window.setInterval(() => void poll(), 1000)
    return () => {
      cancelled = true
      window.clearInterval(id)
    }
  }, [isNative])
  return nativeConfig
}

/** Audio input/output devices and channels, buffer size, and engine diagnostics. */
export function AudioPanel({
  rig,
  context,
  status,
  outputSelectionSupported,
  onPowerOff,
  onPowerOn,
}: AudioPanelProps) {
  const io = useIOStore()
  const isNative = getOpenAxe() !== null
  // Device selection is only ours when this shell actually opens the device.
  // In a plugin the DAW owns input, output, sample rate and buffer size, so
  // offering pickers for them is offering controls that do nothing
  // (issue #300 E1).
  const ownsAudioDevice = shellOwnsAudioDevice()
  // A plugin has no device of its own at all: the DAW routes a track into it
  // and takes the result back. That is different from the web, which also
  // does not "own" a device but does still choose which microphone to open,
  // so the two cannot share a branch.
  const isPluginShell = getShellKind() === 'plugin'
  const nativeConfig = useNativeConfig(isNative)

  const [restarting, setRestarting] = useState(false)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const selectedInputDevice = io.inputDeviceId
    ? io.inputDevices.find((d) => d.deviceId === io.inputDeviceId)
    : io.inputDevices[0]
  const selectedOutputDevice = io.outputDeviceId
    ? io.outputDevices.find((d) => d.deviceId === io.outputDeviceId)
    : io.outputDevices[0]
  const activeInputChannels = Math.max(
    ownsAudioDevice
      ? Math.max(io.maxInputChannels, selectedInputDevice?.inputChannels ?? 2)
      : io.maxInputChannels,
    minRequiredChannels(io.inputChannel),
  )
  const activeOutputChannels = Math.max(
    ownsAudioDevice
      ? Math.max(io.maxOutputChannels, selectedOutputDevice?.outputChannels ?? 2)
      : io.maxOutputChannels,
    minRequiredChannels(io.outputChannel),
  )
  // Native shells know the real device channel counts up front: reset a stale
  // chN/pair selection that the newly selected device cannot provide.
  const nativeIn = selectedInputDevice?.inputChannels
  const nativeOut = selectedOutputDevice?.outputChannels
  const { setInputChannel: fixInput, setOutputChannel: fixOutput } = io
  useEffect(() => {
    if (!ownsAudioDevice) return
    if (nativeIn) {
      const fixed = clampChannelMode<InputChannelMode>(io.inputChannel, nativeIn, 'l')
      if (fixed !== io.inputChannel) fixInput(fixed)
    }
    if (nativeOut) {
      const fixed = clampChannelMode<OutputChannelMode>(io.outputChannel, nativeOut, 'stereo')
      if (fixed !== io.outputChannel) fixOutput(fixed)
    }
  }, [ownsAudioDevice, nativeIn, nativeOut, io.inputChannel, io.outputChannel, fixInput, fixOutput])
  const inputChannelOptions = buildInputChannelOptions(activeInputChannels)
  const outputChannelOptions = buildOutputChannelOptions(activeOutputChannels)

  // Desktop opens input and output as independent devices - the C++ core
  // takes separate createDevice(output, input) names (packages/shared/audio/audio.cpp).
  // The web can pick an output only where the browser supports setSinkId.
  const showOutputDevice = ownsAudioDevice || outputSelectionSupported

  const handleRestartEngine = async () => {
    setRestarting(true)
    setStatusMessage(null)
    setErrorMessage(null)
    try {
      await onPowerOff()
      await onPowerOn()
      setStatusMessage('Audio engine restarted.')
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setRestarting(false)
    }
  }

  const outputChannelSelect = (
    <Select
      label="Channel"
      value={io.outputChannel}
      onChange={(e) => io.setOutputChannel(e.target.value as OutputChannelMode)}
      aria-label="Output channel"
      className={styles.field}
    >
      {outputChannelOptions.map((opt) => (
        <option key={opt.value} value={opt.value}>
          {opt.label}
        </option>
      ))}
    </Select>
  )

  return (
    <>
      {/* In a plugin there is no device to pick - the DAW decides what feeds
          it and where the result goes - so the input device picker and the
          whole output section are gone. Which channel of the incoming bus the
          rig hears is still a real choice, though: a guitar is one cable on a
          stereo track. */}
      {isPluginShell ? (
        <section className={styles.section} data-tour="settings-audio">
          <span className={`label ${styles.sectionLabel}`}>Audio Input</span>
          <div className={styles.row}>
            <Select
              label="Channel"
              value={io.inputChannel}
              onChange={(e) => io.setInputChannel(e.target.value as InputChannelMode)}
              aria-label="Input channel"
              className={styles.field}
            >
              <option value="l">Ch 1</option>
              <option value="r">Ch 2</option>
              <option value="stereo">Stereo</option>
              <option value="sum">Ch 1+2</option>
            </Select>
          </div>
          <p className={styles.sectionHint}>
            Which channels of the track feeding this plugin reach the rig. Ch 1 or Ch 2 sends that
            one in as mono; Ch 1+2 averages them.
          </p>
        </section>
      ) : (
        <>
          <section className={styles.section} data-tour="settings-audio">
            <span className={`label ${styles.sectionLabel}`}>Audio Input</span>
            <div className={styles.row}>
              <Select
                label="Device"
                value={io.inputDeviceId}
                onChange={(e) => io.setInputDevice(e.target.value)}
                aria-label="Input device"
                className={styles.field}
              >
                <option value="">Default input</option>
                {io.inputDevices.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label}
                  </option>
                ))}
              </Select>
              <Select
                label="Channel"
                value={io.inputChannel}
                onChange={(e) => io.setInputChannel(e.target.value as InputChannelMode)}
                aria-label="Input channel"
                className={styles.field}
              >
                {inputChannelOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </Select>
            </div>
            <MicFeedbackNotice />
            {io.micError && <p className={styles.errorText}>{io.micError}</p>}
          </section>

          <section className={styles.section}>
            <span className={`label ${styles.sectionLabel}`}>Audio Output</span>
            {!showOutputDevice && (
              <p className={styles.sectionHint}>
                Output device selection isn't supported in this browser.
              </p>
            )}
            <div className={styles.row}>
              {showOutputDevice && (
                <Select
                  label="Device"
                  value={io.outputDeviceId}
                  onChange={(e) => io.setOutputDevice(e.target.value)}
                  aria-label="Output device"
                  className={styles.field}
                >
                  <option value="">Default output</option>
                  {io.outputDevices.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label}
                    </option>
                  ))}
                </Select>
              )}
              {outputChannelSelect}
            </div>
            <BluetoothLatencyNotice />
          </section>
        </>
      )}

      {/* Buffer size / latency — the DAW owns both in a plugin, so the whole
          section is hidden there rather than left as controls that do nothing.
          That also removes "Restart Audio Engine", which is a power control:
          in a plugin it would tear down the UI's view of a graph the host keeps
          processing. */}
      {ownsAudioDevice && (
        <section className={styles.section}>
          <span className={`label ${styles.sectionLabel}`}>Buffer Size / Latency</span>
          <p className={styles.sectionHint}>
            A smaller buffer responds faster but is more likely to click/drop out on a slower
            machine. Changes only take effect after restarting the audio engine.
          </p>
          <div className={styles.row}>
            <Select
              label="Buffer"
              value={io.latencyHint}
              onChange={(e) => io.setLatencyHint(e.target.value as LatencyHint)}
              aria-label="Buffer size / latency"
              className={styles.field}
            >
              {LATENCY_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </Select>
            {status === 'ready' && (
              <HardwareButton
                label="Restart Audio Engine"
                disabled={restarting}
                onClick={() => void handleRestartEngine()}
                title="Power-cycles the audio engine to apply the buffer size"
              />
            )}
          </div>
          <PanelMessages status={statusMessage} error={errorMessage} />
        </section>
      )}

      {/* Diagnostics */}
      <section className={styles.section}>
        <span className={`label ${styles.sectionLabel}`}>Diagnostics</span>
        <div className={styles.diagGrid}>
          <div className={styles.diagItem}>
            <span className={styles.diagValue}>{context?.state ?? 'off'}</span>
            <span className={`label ${styles.diagLabel}`}>Engine State</span>
          </div>
          <div className={styles.diagItem}>
            <span className={styles.diagValue}>
              {isNative && nativeConfig
                ? `${nativeConfig.sampleRate} Hz`
                : context
                  ? `${context.sampleRate} Hz`
                  : '—'}
            </span>
            <span className={`label ${styles.diagLabel}`}>Sample Rate</span>
          </div>
          {isNative ? (
            <>
              <div className={styles.diagItem}>
                <span className={styles.diagValue}>
                  {nativeConfig ? `${nativeConfig.bufferFrames} frames` : '—'}
                </span>
                <span className={`label ${styles.diagLabel}`}>Buffer Frames</span>
              </div>
              <div className={styles.diagItem}>
                <span className={styles.diagValue}>
                  {nativeConfig && nativeConfig.latencyMs >= 0
                    ? `${Math.round(nativeConfig.latencyMs)} ms`
                    : '—'}
                </span>
                <span className={`label ${styles.diagLabel}`}>Round-trip Latency</span>
              </div>
              <div className={styles.diagItem}>
                <span className={styles.diagValue}>
                  {nativeConfig && nativeConfig.latencyFrames >= 0
                    ? `${nativeConfig.latencyFrames} frames`
                    : '—'}
                </span>
                <span className={`label ${styles.diagLabel}`}>Latency Frames</span>
              </div>
            </>
          ) : (
            <>
              <div className={styles.diagItem}>
                <span className={styles.diagValue}>
                  {context ? `${Math.round(context.baseLatency * 1000)} ms` : '—'}
                </span>
                <span className={`label ${styles.diagLabel}`}>Base Latency</span>
              </div>
              <div className={styles.diagItem}>
                <span className={styles.diagValue}>
                  {context ? `${Math.round((context.outputLatency || 0) * 1000)} ms` : '—'}
                </span>
                <span className={`label ${styles.diagLabel}`}>Output Latency</span>
              </div>
            </>
          )}
          <div className={styles.diagItem}>
            <span className={styles.diagValue}>{rig?.countActiveHeavyBlocks() ?? 0}</span>
            <span className={`label ${styles.diagLabel}`}>Amps/Cabs Loaded</span>
          </div>
        </div>
        {isNative && nativeConfig && (
          <p className={styles.sectionHint}>
            Round-trip is input + output buffering reported by{' '}
            {nativeConfig.latencyFrames >= 0 ? 'the device' : '—'} at {nativeConfig.sampleRate} Hz.
            Lower buffer = lower latency but higher CPU.
          </p>
        )}
      </section>
    </>
  )
}
