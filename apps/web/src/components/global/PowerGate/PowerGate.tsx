import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import { HardwareButton, PowerIcon, Select, Wordmark } from '@openaxe/ui'
import pkg from '../../../../package.json'
import type { AudioEnginePowerOnOptions, EngineStatus } from '@/hooks/useAudioEngine'
import { useIOStore, type LatencyHint } from '@/state/ioStore'
import { useGraphStore } from '@/state/graphStore'
import { armStartMuted, clearStartMuted } from '@/state/startMuted'
import { MicFeedbackNotice } from '@/components/global/MicFeedbackNotice/MicFeedbackNotice'
import { BluetoothLatencyNotice } from '@/components/global/BluetoothLatencyNotice/BluetoothLatencyNotice'
import { builtinFeedbackPair } from '@/audio/micFeedbackGuard'
import { getShellKind, shellOwnsAudioDevice } from '@/native/openaxe'
import { useTone3000Auth } from '@/tone3000/authStore'
import { useUpdateCheck } from '@/hooks/useUpdateCheck'
import { useSettingsStore } from '@/state/settingsStore'
import { LANDING_DOWNLOAD_URL } from '@/config/landing'
import { CymaticsBackdrop } from '@/visuals/hero/CymaticsBackdrop'
import { HeroKnob } from '@/visuals/hero/HeroKnob'
import { heroStore } from '@/visuals/hero/settings'
import styles from './PowerGate.module.css'

export interface PowerGateProps {
  status: EngineStatus
  error: string | null
  latencyHint: LatencyHint
  onLatencyChange: (hint: LatencyHint) => void
  /** Output device selection isn't supported by every browser (no setSinkId) -
   * and is never applicable in the desktop shell, where output routing is
   * owned by the native RtAudio device picker below instead. */
  outputSelectionSupported: boolean
  onPowerOn: (opts?: AudioEnginePowerOnOptions) => void
}

const LATENCY_OPTIONS: Array<{ value: LatencyHint; label: string }> = [
  { value: 'interactive', label: 'Low latency' },
  { value: 'balanced', label: 'Balanced' },
  { value: 'playback', label: 'Safe' },
]

/** Enter powers on, as the big button does; Shift+Enter starts muted. */
function PowerKeys({
  gate,
  onEnter,
  onShiftEnter,
}: {
  gate: RefObject<HTMLElement | null>
  onEnter: () => void
  onShiftEnter: () => void
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.defaultPrevented || e.repeat || e.isComposing) return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      // Enter on a control of this screen presses that control. Shift+Enter means
      // nothing to a button, so there it still starts muted.
      const target = e.target instanceof Element ? e.target : null
      const own = e.shiftKey ? 'a, [role="combobox"]' : 'a, button'
      if (target && gate.current?.contains(target) && target.closest(own)) return
      e.preventDefault()
      if (e.shiftKey) onShiftEnter()
      else onEnter()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [gate, onEnter, onShiftEnter])
  return null
}

/**
 * Full-screen gate shown until the engine is 'ready' - the power button and
 * a short explanation are the only things on screen, everything else (grid,
 * shelf, inspector, header controls) stays mounted underneath but hidden.
 * Starting the AudioContext needs a user gesture every page load regardless
 * of whether microphone permission is already granted (a browser autoplay-
 * policy restriction, not something this app can store its way out of) -
 * the copy here says so plainly instead of implying one click should be
 * enough forever.
 */
export function PowerGate({
  status,
  error,
  latencyHint,
  onLatencyChange,
  outputSelectionSupported,
  onPowerOn,
}: PowerGateProps) {
  const auth = useTone3000Auth()
  // Once the engine runs there is no gate to draw, so it stops following the store.
  const io = useIOStore((s) => (status === 'ready' ? null : s)) ?? useIOStore.getState()
  // Three shells, not two (issue #300 E1). The desktop shell picks devices
  // through the native bridge; the browser picks them through MediaDevices;
  // a plugin picks nothing at all, because the DAW already chose the device,
  // sample rate and buffer size. Branching on "is there a bridge?" collapsed
  // plugin into desktop, and branching on ownsAudioDevice alone would have
  // collapsed it into web - either way the user got pickers that do nothing.
  const ownsAudioDevice = shellOwnsAudioDevice()
  const isPluginShell = getShellKind() === 'plugin'
  const hostOwnsTransport = isPluginShell
  const { latest: updateLatest, dismiss: dismissUpdate } = useUpdateCheck()
  const powerOnMuted = useSettingsStore((s) => s.powerOnMuted)
  // Same backdrop as the landing hero: the logo knob sets the frequency of
  // the cymatics plate behind the gate (src/visuals/hero). Unmounts, and
  // frees its GPU renderer, when the gate closes.
  const gateRef = useRef<HTMLDivElement | null>(null)
  const [backdropLive, setBackdropLive] = useState(false)
  const backdropOpacity = useSyncExternalStore(
    heroStore.subscribe,
    () => heroStore.get().landing.opacity,
  )

  if (status === 'ready') return null

  // A plugin has no power switch to offer: the DAW owns the transport, it is
  // already calling ProcessBlock, and App powers the engine on automatically
  // when the editor opens. Showing the gate meant a panel that flashed up and
  // dismissed itself, with a button that did nothing a user would want.
  //
  // Failures still surface — silently rendering nothing when the engine could
  // not start would leave a blank editor with no explanation — but with a
  // retry rather than a power button, since retrying is the only action that
  // means anything here.
  if (isPluginShell && status !== 'error') return null

  const starting = status === 'starting'
  // Built-in mic + speakers pair not yet unmuted this session (issue #422).
  const rawFeedbackPair = hostOwnsTransport ? null : builtinFeedbackPair(io)
  const feedbackPair =
    rawFeedbackPair && !io.micFeedbackAckedPairs.includes(rawFeedbackPair) ? rawFeedbackPair : null

  const startLive = () => {
    clearStartMuted()
    // With the built-in mic + speakers selected, starting live is the
    // "unmute anyway" (issue #422): the notice above warned, and Start muted
    // is the way to keep it quiet.
    if (feedbackPair) io.acknowledgeMicFeedbackPair(feedbackPair)
    onPowerOn()
  }
  const startMuted = () => {
    // Arm the flag too: the boot preset restore would otherwise overwrite the
    // mute with the preset's saved value.
    armStartMuted()
    useGraphStore.getState().setMasterMuted(true)
    // The master mute covers the built-in mic too, and the output rail's MUTE
    // button lifts it, so the mic guard steps aside rather than leaving a
    // second, hidden mute behind (#422).
    if (feedbackPair) io.acknowledgeMicFeedbackPair(feedbackPair)
    onPowerOn()
  }

  const tone3000Text =
    auth.status === 'connected'
      ? `TONE3000 - Connected${auth.user ? ` as ${auth.user.username}` : ''}`
      : 'Connect TONE3000'
  return (
    <div
      ref={gateRef}
      className={styles.overlay}
      role="dialog"
      aria-modal="true"
      aria-label="Power on"
      style={{ ['--backdrop-opacity' as string]: String(backdropOpacity) }}
    >
      {!isPluginShell && !starting && (
        <PowerKeys
          gate={gateRef}
          onEnter={powerOnMuted ? startMuted : startLive}
          onShiftEnter={startMuted}
        />
      )}
      {!isPluginShell && (
        <CymaticsBackdrop
          className={`${styles.backdrop} ${backdropLive ? styles.backdropLive : ''}`}
          onLive={setBackdropLive}
        />
      )}
      <div className={styles.heroWrapper}>
        <Wordmark
          variant="hero"
          version={pkg.version}
          downloadUrl={LANDING_DOWNLOAD_URL}
          heroLogo={
            isPluginShell ? undefined : (
              <div className={styles.logoKnob}>
                <HeroKnob />
              </div>
            )
          }
        />

        {status === 'error' && error && <p className={styles.error}>{error}</p>}

        <div>
          {auth.status === 'anonymous' && (
            <HardwareButton
              size="large"
              label={auth.pendingFlow ? 'Connecting' : tone3000Text}
              disabled={auth.pendingFlow}
              onClick={() => void auth.connect()}
            />
          )}
        </div>
        {auth.status === 'error' && auth.error && (
          <p className={styles.tone3000Hint}>
            Couldn't connect to Tone3000 ({auth.error}) - you can still power on and browse the
            catalog anonymously, or try connecting again above.
          </p>
        )}

        {hostOwnsTransport ? null : ownsAudioDevice ? (
          <div className={styles.deviceRow}>
            <Select
              label="Input"
              id="powergate-input-device"
              value={io.inputDeviceId}
              onChange={(e) => io.setInputDevice(e.target.value)}
              disabled={starting}
              aria-label="Input device"
              className={styles.deviceField}
            >
              <option value="">Default input</option>
              {io.inputDevices.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label}
                </option>
              ))}
            </Select>
            <Select
              label="Output"
              id="powergate-output-device"
              value={io.outputDeviceId}
              onChange={(e) => io.setOutputDevice(e.target.value)}
              disabled={starting}
              aria-label="Output device"
              className={styles.deviceField}
            >
              <option value="">Default output</option>
              {io.outputDevices.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label}
                </option>
              ))}
            </Select>
            {io.inputDevices.length === 0 && io.outputDevices.length === 0 && (
              <p className={styles.deviceHint}>No audio interface found - plug one in</p>
            )}
          </div>
        ) : (
          <div className={styles.deviceRow}>
            <Select
              label="Input"
              id="powergate-input-device"
              value={io.inputDeviceId}
              onChange={(e) => io.setInputDevice(e.target.value)}
              disabled={starting}
              aria-label="Input device"
              className={styles.deviceField}
            >
              <option value="">Default input</option>
              {io.inputDevices.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label}
                </option>
              ))}
            </Select>
            {outputSelectionSupported && (
              <Select
                label="Output"
                id="powergate-output-device"
                value={io.outputDeviceId}
                onChange={(e) => io.setOutputDevice(e.target.value)}
                disabled={starting}
                aria-label="Output device"
                className={styles.deviceField}
              >
                <option value="">Default output</option>
                {io.outputDevices.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label}
                  </option>
                ))}
              </Select>
            )}
            <Select
              label="Latency"
              id="powergate-latency"
              value={latencyHint}
              onChange={(e) => onLatencyChange(e.target.value as LatencyHint)}
              disabled={starting}
              aria-label="Latency mode"
              className={styles.deviceField}
            >
              {LATENCY_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </Select>
          </div>
        )}

        {!hostOwnsTransport && <MicFeedbackNotice variant="gate" />}
        {!hostOwnsTransport && <BluetoothLatencyNotice />}

        {isPluginShell ? (
          <HardwareButton
            label="Retry"
            onClick={() => onPowerOn()}
            disabled={starting}
            size="large"
          />
        ) : (
          <div className={styles.powerRow}>
            {/* With "Power on muted" set (Settings → General), the big
                button starts muted and the small one is the way to start
                live - the two swap roles rather than adding a third. */}
            <HardwareButton
              label={starting ? 'Starting' : 'POWER ON'}
              iconOnly
              icon={<PowerIcon />}
              onClick={powerOnMuted ? startMuted : startLive}
              disabled={starting}
              size="large"
              title={
                powerOnMuted
                  ? 'Power on muted (Settings → General) (Enter)'
                  : feedbackPair
                    ? 'Power on with the built-in mic live (Enter)'
                    : 'Power on (Enter)'
              }
            />
            <HardwareButton
              size="small"
              label={powerOnMuted ? 'Start live' : 'Start muted'}
              ariaLabel={powerOnMuted ? 'Start live' : 'Start muted'}
              title={powerOnMuted ? 'Start live' : 'Start muted (Shift+Enter)'}
              onClick={powerOnMuted ? startLive : startMuted}
              disabled={starting}
            />
          </div>
        )}
        {updateLatest && (
          <div className={styles.updateBanner} role="status" aria-live="polite">
            <span className={styles.updateText}>New version {updateLatest.tag} available</span>
            <span className={styles.updateActions}>
              <a
                className={styles.updateLink}
                href={LANDING_DOWNLOAD_URL}
                target="_blank"
                rel="noopener"
              >
                Download
              </a>
              <HardwareButton
                size="small"
                label="Dismiss"
                ariaLabel="Dismiss update notification"
                onClick={dismissUpdate}
              />
            </span>
          </div>
        )}
      </div>
    </div>
  )
}
