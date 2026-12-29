import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from '@openaxe/ui'
import { GraphRig } from '../engine/GraphRig'
import { bindGraphRig } from '../engine/bindGraphRig'
import { useGraphStore } from '../state/graphStore'
import { usesRelayHardware } from '../engine/blocks/relays'
import { diInputGain, useIOStore } from '../state/ioStore'
import { useSettingsStore } from '../state/settingsStore'
import { isMicFeedbackMuted, liveInputGain } from '../audio/micFeedbackGuard'
import { refreshAudioDevices } from './useAudioIO'
import {
  channelModeUsedChannels,
  clampChannelMode,
  minRequiredChannels,
  parseChannelSelection,
  type InputChannelMode,
  type OutputChannelMode,
} from '../state/channelRouting'
import { getOpenAxe } from '../native/openaxe'
import { readMaxOutputChannels } from './destinationChannels'
import { useNativeAudioEngine } from './useNativeAudioEngine'
import { loadDIWav } from '../diRecordings'
import {
  recordWebDI,
  type DIRecorder,
  type DIRecordingProgress,
  type DITake,
} from '../audio/diRecorder'

export type EngineStatus = 'off' | 'starting' | 'ready' | 'error'

export interface AudioEnginePowerOnOptions {
  /** Skip the initial mic connection attempt (no permission prompt). The
   * device-list watcher below retries automatically once a real input
   * device appears - no user confirmation needed. */
  noSound?: boolean
}

export interface AudioEngineState {
  status: EngineStatus
  error: string | null
  rig: GraphRig | null
  context: AudioContext | null
  analyser: AnalyserNode | null
  /** Per-channel taps of the rig output for the stereo rail meter (issue #385). */
  analyserL: AnalyserNode | null
  analyserR: AnalyserNode | null
  /** Taps the raw input (post-trim, pre-graph) for the tuner - never touches the signal path itself. */
  tunerAnalyser: AnalyserNode | null
  /** Per-channel taps of the trimmed input for the stereo rail meter (issue #385). */
  tunerAnalyserL: AnalyserNode | null
  tunerAnalyserR: AnalyserNode | null
  micGranted: boolean
  /** True once the user chose "Continue without sound" - cleared the moment
   * a mic connects successfully, whether that's this initial no-sound skip
   * recovering on its own or a later manual device change. */
  noSound: boolean
  /** DI audition: true while a DI sample is looping through the rig. */
  diPlaying: boolean
  /** Which DI sample is currently playing (or last selected while stopped). */
  diError: string | null
}

export interface AudioEngineActions {
  powerOn: (opts?: AudioEnginePowerOnOptions) => Promise<void>
  powerOff: () => Promise<void>
  /** Start looping the given DI sample or recording through the rig (muting live mic). */
  playDI: (sampleId: string) => Promise<void>
  /** Stop DI playback and restore live mic. */
  stopDI: () => void
  /**
   * Record the live input of the Tuner / DI target port. Resolves with the take once it
   * ends: by stopDIRecording, at the time limit or when the input changes.
   */
  recordDI: (onProgress: (progress: DIRecordingProgress) => void) => Promise<DITake | null>
  stopDIRecording: () => void
}

/**
 * The rail meters read once per animation frame, so their window has to be longer than a
 * frame (17 ms) at any sample rate: a shorter one misses most metronome clicks.
 */
const METER_FFT_SIZE = 2048

const IDLE_STATE: AudioEngineState = {
  status: 'off',
  error: null,
  rig: null,
  context: null,
  analyser: null,
  analyserL: null,
  analyserR: null,
  tunerAnalyser: null,
  tunerAnalyserL: null,
  tunerAnalyserR: null,
  micGranted: false,
  noSound: false,
  diPlaying: false,
  diError: null,
}

/**
 * Turns a powerOn failure (AudioContext creation, WASM fetch/instantiation,
 * GraphRig setup) into a message worth showing a guitarist, not a raw
 * `TypeError: Failed to fetch`. Falls back to the original message for
 * anything unrecognized so real detail is never hidden.
 */
export function describePowerOnError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  if (error instanceof TypeError && /fetch/i.test(raw)) {
    return "Couldn't load the audio engine — check your connection and press Power On again."
  }
  if (/NotAllowedError|permission/i.test(raw)) {
    return 'Audio was blocked by the browser — check your site permissions and try again.'
  }
  return raw
}

export function useWebAudioEngine() {
  const [state, setState] = useState<AudioEngineState>(IDLE_STATE)
  const startingRef = useRef(false)
  const unbindRef = useRef<(() => void) | null>(null)
  const contextRef = useRef<AudioContext | null>(null)
  const rigRef = useRef<GraphRig | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null)
  const channelRouterRef = useRef<AudioNode[]>([])
  const outputRouterRef = useRef<AudioNode[]>([])
  const appliedOutputRouteRef = useRef<{
    ctx: AudioContext
    mode: OutputChannelMode
    /** Whether hardware Send outputs (issue #566) are connected. */
    hardware: boolean
  } | null>(null)
  // Mirrors whether a hardware Return is placed, for connectMic (issue #566).
  const hardwareInRef = useRef(false)
  const analyserRef = useRef<AnalyserNode | null>(null)
  const trimRef = useRef<GainNode | null>(null)
  const tunerAnalyserRef = useRef<AnalyserNode | null>(null)
  // Stereo meter taps (issue #385): fixed splitters fanning the trimmed input
  // and the rig output out to per-channel analysers. Created once on power-on;
  // each (re)connect fans the fresh trim/gain node into the tuner splitter.
  const tunerSplitterRef = useRef<ChannelSplitterNode | null>(null)
  const outputSplitterRef = useRef<ChannelSplitterNode | null>(null)
  // Nodes that tap IN 2-4 for the tuner, and the mic source feeding the first.
  const tunerRouteRef = useRef<{ source: AudioNode; nodes: AudioNode[] } | null>(null)
  const connectingRef = useRef(false)
  // ── DI audition ───────────────────────────────────────────────────────
  const diSourceRef = useRef<AudioBufferSourceNode | null>(null)
  const diGainRef = useRef<GainNode | null>(null)
  const diBufferCache = useRef<Map<string, AudioBuffer>>(new Map())
  const diPlayingRef = useRef(false)
  const diRecorderRef = useRef<DIRecorder | null>(null)

  /** Point the tuner at the playing DI take, or at the chosen live input. */
  const routeTuner = useCallback(() => {
    const ctx = contextRef.current
    const tuner = tunerAnalyserRef.current
    const drop = (from: AudioNode | null | undefined, to: AudioNode | null | undefined) => {
      try {
        if (from && to) from.disconnect(to)
      } catch {
        // Not connected - fine.
      }
    }
    const route = tunerRouteRef.current
    if (route) {
      drop(route.source, route.nodes[0])
      for (const node of route.nodes) node.disconnect()
      tunerRouteRef.current = null
    }
    if (!ctx || !tuner) return
    drop(trimRef.current, tuner)
    drop(diGainRef.current, tuner)
    if (diPlayingRef.current) {
      diGainRef.current?.connect(tuner)
      return
    }
    const io = useIOStore.getState()
    const port = io.railInputs.find((p) => p.port === io.tunerInputPort)
    const source = sourceRef.current
    if (!port || port.port === 0 || !source) {
      trimRef.current?.connect(tuner)
      return
    }
    const channels = io.maxInputChannels
    if (channelModeUsedChannels(port.channel).some((ch) => ch > channels)) return
    const nodes: AudioNode[] = []
    const out = buildChannelRouter(ctx, source, port.channel, channels, nodes)
    const gain = new GainNode(ctx, {
      gain: port.muted || isMicFeedbackMuted(io) ? 0 : port.trim,
    })
    nodes.push(gain)
    out.connect(gain)
    gain.connect(tuner)
    tunerRouteRef.current = { source, nodes }
  }, [])

  useEffect(
    () =>
      useIOStore.subscribe((state, prev) => {
        if (
          state.tunerInputPort !== prev.tunerInputPort ||
          (state.tunerInputPort > 0 &&
            (state.railInputs !== prev.railInputs ||
              isMicFeedbackMuted(state) !== isMicFeedbackMuted(prev)))
        ) {
          routeTuner()
        }
      }),
    [routeTuner],
  )

  // Sync input gain to the trim node when it changes while the engine is running.
  // The live trim follows liveInputGain: zero while the built-in mic + speakers
  // guard holds the mic (issue #422). DI has its own gain node and never mutes.
  useEffect(() => {
    const applyGain = (live: number, di: number) => {
      if (trimRef.current && contextRef.current) {
        trimRef.current.gain.setTargetAtTime(live, contextRef.current.currentTime, 0.01)
      }
      if (diGainRef.current && contextRef.current) {
        diGainRef.current.gain.setTargetAtTime(di, contextRef.current.currentTime, 0.01)
      }
    }
    const initial = useIOStore.getState()
    applyGain(liveInputGain(initial), diInputGain(initial))
    return useIOStore.subscribe((state, prev) => {
      const live = liveInputGain(state)
      const di = diInputGain(state)
      if (!Object.is(di, diInputGain(prev)) || !Object.is(live, liveInputGain(prev))) {
        applyGain(live, di)
      }
    })
  }, [])

  const inputDeviceId = useIOStore((s) => s.inputDeviceId)
  const inputChannel = useIOStore((s) => s.inputChannel)
  const outputChannel = useIOStore((s) => s.outputChannel)

  // Re-route to the selected output device live, without recreating the context.
  const outputDeviceId = useIOStore((s) => s.outputDeviceId)
  useEffect(() => {
    const ctx = contextRef.current
    if (state.status !== 'ready' || !ctx || !('setSinkId' in AudioContext.prototype)) return
    void (ctx as AudioContext & { setSinkId(id: string): Promise<void> })
      .setSinkId(outputDeviceId)
      .then(() => {
        if (contextRef.current === ctx && analyserRef.current) {
          const mode = useIOStore.getState().outputChannel
          applyWebOutputRouting(ctx, analyserRef.current, mode, outputRouterRef)
          const hardware = appliedOutputRouteRef.current?.hardware ?? false
          if (rigRef.current) applyHardwareOutputRouting(ctx, rigRef.current, hardware)
          appliedOutputRouteRef.current = { ctx, mode, hardware }
          const st = useIOStore.getState()
          const fixed = clampChannelMode<OutputChannelMode>(
            st.outputChannel,
            st.maxOutputChannels,
            'stereo',
          )
          if (fixed !== st.outputChannel) st.setOutputChannel(fixed)
        }
      })
      .catch((err: unknown) => {
        // setSinkId fails if the device disappeared — keep playing on whatever
        // output the context already has, but say so instead of going silent.
        console.warn('[useAudioEngine] output device unavailable:', err)
        toast.warning('Output device unavailable', {
          description: 'Switched output disconnected — staying on the previous device.',
        })
      })
  }, [outputDeviceId, state.status])

  // Hardware Send/Return relays (issue #566): the interface's raw channels
  // reach the rig only while one is on the grid, so a plain rig never touches
  // the destination's channel layout (see the WebKitGTK note on
  // applyWebOutputRouting).
  const multiRailIn = useIOStore((s) => s.railInputs.length > 1)
  const multiRailOut = useIOStore((s) => s.railOutputs.length > 1)
  const hardwareIn = useGraphStore((s) => usesRelayHardware(s.blocks, 'in')) || multiRailIn
  const hardwareOut = useGraphStore((s) => usesRelayHardware(s.blocks, 'out')) || multiRailOut
  hardwareInRef.current = hardwareIn

  useEffect(() => {
    const ctx = contextRef.current
    const analyser = analyserRef.current
    if (state.status !== 'ready' || !ctx || !analyser) return
    const applied = appliedOutputRouteRef.current
    if (
      applied?.ctx === ctx &&
      applied.mode === outputChannel &&
      applied.hardware === hardwareOut
    ) {
      return
    }
    applyWebOutputRouting(ctx, analyser, outputChannel, outputRouterRef)
    if (rigRef.current) applyHardwareOutputRouting(ctx, rigRef.current, hardwareOut)
    appliedOutputRouteRef.current = { ctx, mode: outputChannel, hardware: hardwareOut }
  }, [outputChannel, hardwareOut, state.status])

  useEffect(() => {
    if (state.status !== 'ready') return
    rigRef.current?.connectHardwareInput(hardwareIn ? sourceRef.current : null)
  }, [hardwareIn, state.status])

  // Recover a suspended AudioContext: browsers/OSes can interrupt playback
  // (a phone call, another app taking exclusive audio, a screen lock) without
  // this app ever calling suspend() itself. Retry on the state's own
  // statechange event and again whenever the tab regains visibility/focus,
  // since resume() sometimes needs a fresh user-gesture-adjacent moment to
  // succeed on strict autoplay policies.
  useEffect(() => {
    if (state.status !== 'ready' || !state.context) return
    const ctx = state.context
    const tryResume = () => {
      if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
    }
    tryResume()
    ctx.addEventListener('statechange', tryResume)
    document.addEventListener('visibilitychange', tryResume)
    window.addEventListener('focus', tryResume)
    return () => {
      ctx.removeEventListener('statechange', tryResume)
      document.removeEventListener('visibilitychange', tryResume)
      window.removeEventListener('focus', tryResume)
    }
  }, [state.status, state.context])

  // ── Mic connection ──────────────────────────────────────────────────────

  function teardownMic() {
    diRecorderRef.current?.stop()
    useIOStore.getState().setMicError(null)
    for (const node of channelRouterRef.current) node.disconnect()
    channelRouterRef.current = []
    trimRef.current?.disconnect()
    trimRef.current = null
    sourceRef.current?.disconnect()
    sourceRef.current = null
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
  }

  const connectMic = useCallback(async () => {
    const ctx = contextRef.current
    const rig = rigRef.current
    if (!ctx || !rig) return
    if (connectingRef.current) return
    connectingRef.current = true

    teardownMic()

    try {
      const io = useIOStore.getState()
      const audioConstraints: MediaTrackConstraints = {
        // Ask for more than 2 so multi-channel interfaces expose Ch 3+; browsers
        // clamp `ideal` to what the device actually has.
        channelCount: { ideal: Math.max(8, minRequiredChannels(io.inputChannel)) },
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      }
      if (io.inputDeviceId) audioConstraints.deviceId = { exact: io.inputDeviceId }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints })

      streamRef.current = stream
      const source = ctx.createMediaStreamSource(stream)
      source.channelInterpretation = 'discrete'
      sourceRef.current = source

      const routerNodes: AudioNode[] = []
      const track = stream.getAudioTracks()[0]
      const trackChannels = track?.getSettings?.().channelCount ?? 0
      // What the device supports, when the browser says (issue #566): more than
      // it delivers means the browser holds channels back, which the relay
      // select explains.
      const capability = (
        track?.getCapabilities?.() as { channelCount?: { max?: number } } | undefined
      )?.channelCount?.max
      useIOStore.getState().setDeviceInputChannels(capability ?? 0)
      const actualChannels = Math.max(source.channelCount, trackChannels)
      useIOStore
        .getState()
        .setChannelCounts(actualChannels, useIOStore.getState().maxOutputChannels)
      {
        const st = useIOStore.getState()
        const fixed = clampChannelMode<InputChannelMode>(st.inputChannel, actualChannels, 'l')
        if (fixed !== st.inputChannel) st.setInputChannel(fixed)
      }
      const routerOut = buildChannelRouter(
        ctx,
        source,
        io.inputChannel,
        actualChannels,
        routerNodes,
      )
      channelRouterRef.current = routerNodes

      const trim = new GainNode(ctx, { gain: liveInputGain(useIOStore.getState()) })
      trimRef.current = trim
      routerOut.connect(trim)
      rig.connectInput(trim)
      // Hardware Returns (issue #566) read the raw interface, before the
      // channel router and trim.
      rig.connectHardwareInput(hardwareInRef.current ? source : null)
      // Tap the same trimmed signal for the tuner - a second fan-out from
      // `trim`, entirely separate from the graph it feeds into, so tuning
      // never touches (or is touched by) whatever's on the grid.
      routeTuner()
      // Per-channel fan-out for the stereo input meter (issue #385).
      if (tunerSplitterRef.current) trim.connect(tunerSplitterRef.current)

      const micGranted = true
      // A successful connection always means we're no longer in a deliberate
      // no-sound state, whether this was the explicit initial attempt, a
      // manual device change, or the auto-recovery watcher below finding a
      // device on its own.
      setState((s) => (s.context === ctx ? { ...s, micGranted, noSound: false } : s))
      // Permission is granted now, so the browser will tell us the real device
      // names - the built-in mic guard needs them to recognise the laptop mic.
      void refreshAudioDevices()
    } catch (micError: unknown) {
      const msg = micError instanceof Error ? micError.message : String(micError)
      useIOStore.getState().setMicError(msg)
      setState((s) => (s.context === ctx ? { ...s, micGranted: false } : s))
      console.warn('[useAudioEngine] microphone unavailable:', msg)
    } finally {
      connectingRef.current = false
    }
  }, [routeTuner])

  // ── DI audition (loops through the rig, muting live mic) ───────────────

  const stopDI = useCallback(() => {
    const ctx = contextRef.current
    const rig = rigRef.current
    const source = diSourceRef.current
    const gain = diGainRef.current
    if (!source && !gain) {
      if (diPlayingRef.current) {
        diPlayingRef.current = false
        setState((s) => (s.diPlaying ? { ...s, diPlaying: false } : s))
      }
      return
    }
    try {
      source?.stop()
    } catch {
      // already stopped
    }
    try {
      source?.disconnect()
    } catch {}
    try {
      gain?.disconnect()
    } catch {}
    diSourceRef.current = null
    diGainRef.current = null
    diPlayingRef.current = false

    // Restore live mic path if one existed before DI took over.
    if (ctx && rig && trimRef.current) {
      try {
        rig.connectInput(trimRef.current)
      } catch {}
      routeTuner()
      if (tunerSplitterRef.current) {
        try {
          trimRef.current.connect(tunerSplitterRef.current)
        } catch {}
      }
    }
    setState((s) => (s.diPlaying ? { ...s, diPlaying: false } : s))
  }, [routeTuner])

  const playDI = useCallback(
    async (sampleId: string) => {
      const ctx = contextRef.current
      const rig = rigRef.current
      if (!ctx || !rig || state.status !== 'ready') {
        setState((s) => ({ ...s, diError: 'Audio engine not ready' }))
        return
      }

      // Stop any current DI first (ensures no double-voice).
      if (diPlayingRef.current) stopDI()

      try {
        let buffer = diBufferCache.current.get(sampleId)
        if (!buffer) {
          buffer = await ctx.decodeAudioData(await loadDIWav(sampleId))
          diBufferCache.current.set(sampleId, buffer)
        }

        if (ctx.state === 'suspended') await ctx.resume().catch(() => {})

        // Mute live mic: disconnect trim from rig/tuner (router->trim stays, so restore is trivial).
        if (trimRef.current) {
          try {
            rig.disconnectInput()
          } catch {}
          try {
            trimRef.current.disconnect()
          } catch {}
        }

        const gain = new GainNode(ctx, { gain: diInputGain(useIOStore.getState()) })
        const source = ctx.createBufferSource()
        source.buffer = buffer
        source.loop = true
        source.connect(gain)
        // Route DI through the rig (GraphRig tracks the single input source).
        // Disconnect any previous mic input first so DI is exclusive.
        try {
          rig.disconnectInput()
        } catch {}
        rig.connectInput(gain)
        if (tunerSplitterRef.current) gain.connect(tunerSplitterRef.current)

        diSourceRef.current = source
        diGainRef.current = gain
        diPlayingRef.current = true
        routeTuner()
        setState((s) => ({ ...s, diPlaying: true, diError: null }))

        source.start()
        source.onended = () => {
          // onended fires on stop() too; only clear if still the active source.
          if (diSourceRef.current === source) stopDI()
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err)
        setState((s) => ({ ...s, diError: msg }))
        // Ensure mic is restored on failure.
        if (trimRef.current && rig) {
          try {
            rig.connectInput(trimRef.current)
          } catch {}
          routeTuner()
          if (tunerSplitterRef.current) {
            try {
              trimRef.current.connect(tunerSplitterRef.current)
            } catch {}
          }
        }
        console.warn('[useAudioEngine] DI playback failed:', msg)
      }
    },
    [state.status, stopDI, routeTuner],
  )

  const recordDI = useCallback(
    async (onProgress: (progress: DIRecordingProgress) => void) => {
      const ctx = contextRef.current
      const source = sourceRef.current
      if (!ctx || !source) throw new Error('Connect an input to record.')
      if (diRecorderRef.current) throw new Error('A recording is already running.')
      if (diPlayingRef.current) stopDI()

      const io = useIOStore.getState()
      const port = io.railInputs.find((p) => p.port === io.tunerInputPort)
      const nodes: AudioNode[] = []
      const input = buildChannelRouter(
        ctx,
        source,
        port?.channel ?? io.inputChannel,
        io.maxInputChannels,
        nodes,
      )
      const recorder = recordWebDI(ctx, input, onProgress)
      diRecorderRef.current = recorder
      try {
        return await recorder.done
      } finally {
        diRecorderRef.current = null
        try {
          if (nodes[0]) source.disconnect(nodes[0])
        } catch {
          // The input changed meanwhile and is disconnected already.
        }
        for (const node of nodes) node.disconnect()
      }
    },
    [stopDI],
  )

  const stopDIRecording = useCallback(() => diRecorderRef.current?.stop(), [])

  // Auto-stop DI when the live input device/channel changes (all-triggers rule).
  useEffect(() => {
    if (diPlayingRef.current) stopDI()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inputDeviceId, inputChannel])

  // Reconnect mic when the input device or channel routing changes live.
  // Skipped once right after a no-sound power-on (see powerOn below) so
  // choosing "Continue without sound" doesn't immediately trigger the very
  // permission prompt it was meant to skip; any later device/channel change -
  // manual or auto-detected - clears the skip and reconnects normally.
  const skipNextAutoConnectRef = useRef(false)
  useEffect(() => {
    if (state.status !== 'ready' || connectingRef.current) return
    if (skipNextAutoConnectRef.current) {
      skipNextAutoConnectRef.current = false
      return
    }
    void connectMic()
  }, [inputDeviceId, inputChannel, state.status, connectMic])

  // No-sound recovery: while deliberately running without a mic, re-attempt
  // connectMic() whenever the enumerated input device list changes (a device
  // was plugged in). Switches back to normal mode automatically on success -
  // no user confirmation - and silently stays in no-sound mode if permission
  // is denied, without spamming the browser's permission prompt on every
  // unrelated devicechange.
  const inputDevices = useIOStore((s) => s.inputDevices)
  const inputDevicesSignature = inputDevices.map((d) => d.deviceId).join(',')
  const lastRecoveryAttemptRef = useRef<string | null>(null)
  useEffect(() => {
    if (state.status !== 'ready' || !state.noSound) {
      lastRecoveryAttemptRef.current = null
      return
    }
    if (inputDevicesSignature === '' || lastRecoveryAttemptRef.current === inputDevicesSignature)
      return
    lastRecoveryAttemptRef.current = inputDevicesSignature
    void connectMic()
  }, [inputDevicesSignature, state.status, state.noSound, connectMic])

  // ── Power on / off ──────────────────────────────────────────────────────

  const powerOn = useCallback(
    async (opts?: AudioEnginePowerOnOptions) => {
      if (startingRef.current || state.status === 'ready') return
      startingRef.current = true
      setState((s) => ({ ...s, status: 'starting', error: null }))

      try {
        const io = useIOStore.getState()
        const context = new AudioContext({ latencyHint: io.latencyHint })
        if (
          io.outputDeviceId &&
          io.outputDeviceId !== 'default' &&
          'setSinkId' in AudioContext.prototype
        ) {
          try {
            await (context as AudioContext & { setSinkId(id: string): Promise<void> }).setSinkId(
              io.outputDeviceId,
            )
          } catch (err) {
            console.warn('[useAudioEngine] initial output device unavailable:', err)
          }
        }
        // No NAM engine to attach any more: amp blocks run packages/core's own
        // inference in the rig worklet, same as every effect.
        const rig = await GraphRig.create(context, useGraphStore.getState().hasChannels)
        contextRef.current = context
        rigRef.current = rig

        // Before the first capture loads, so that none has to load twice.
        rig.setModelOversampling(useSettingsStore.getState().oversampleCaptures)
        unbindRef.current = bindGraphRig(useGraphStore, rig)

        const analyser = new AnalyserNode(context, { fftSize: 256, smoothingTimeConstant: 0.6 })
        analyserRef.current = analyser
        rig.outputNode.connect(analyser)
        // Always start in plain stereo, which touches nothing on the
        // destination. A saved non-stereo mode is applied by the output-routing
        // effect once the engine is 'ready' (it sees the mode differs from
        // what's recorded here), so no destination property is read or written
        // inside powerOn() itself (WebKitGTK startup hang, docs/known-issues.md).
        applyWebOutputRouting(context, analyser, 'stereo', outputRouterRef, true)
        appliedOutputRouteRef.current = { ctx: context, mode: 'stereo', hardware: false }

        // Per-channel output taps for the stereo rail meter (issue #385): a
        // parallel fan-out beside the mono analyser above, so each side reads
        // its real channel instead of a mono mix.
        const outputSplitter = new ChannelSplitterNode(context, { numberOfOutputs: 2 })
        rig.outputNode.connect(outputSplitter)
        const analyserL = new AnalyserNode(context, { fftSize: METER_FFT_SIZE })
        const analyserR = new AnalyserNode(context, { fftSize: METER_FFT_SIZE })
        outputSplitter.connect(analyserL, 0)
        outputSplitter.connect(analyserR, 1)
        outputSplitterRef.current = outputSplitter

        // Large fftSize: the tuner's autocorrelation needs a wide enough
        // time-domain window to resolve low frequencies (a 5-string bass's
        // low B is ~31Hz, needing >1500 samples per cycle at 48kHz).
        const tunerAnalyser = new AnalyserNode(context, { fftSize: 4096, smoothingTimeConstant: 0 })
        tunerAnalyserRef.current = tunerAnalyser

        // Per-channel input taps for the stereo rail meter (issue #385): the
        // trim/gain node fans into this splitter on every (re)connect, so the
        // pair reads post-trim L/R exactly like the mono tuner tap does.
        const tunerSplitter = new ChannelSplitterNode(context, { numberOfOutputs: 2 })
        const tunerAnalyserL = new AnalyserNode(context, { fftSize: METER_FFT_SIZE })
        const tunerAnalyserR = new AnalyserNode(context, { fftSize: METER_FFT_SIZE })
        tunerSplitter.connect(tunerAnalyserL, 0)
        tunerSplitter.connect(tunerAnalyserR, 1)
        tunerSplitterRef.current = tunerSplitter

        const noSound = opts?.noSound ?? false
        setState((s) => ({
          ...s,
          status: 'ready',
          error: null,
          rig,
          context,
          analyser,
          analyserL,
          analyserR,
          tunerAnalyser,
          tunerAnalyserL,
          tunerAnalyserR,
          micGranted: false,
          noSound,
          diPlaying: false,
          diError: null,
        }))

        // Publish the destination's channel count once the context is
        // running, then re-clamp the saved output mode to it. On WebKit this
        // reports plain stereo without reading maxChannelCount at all: the
        // read itself freezes the page there, even after startup
        // (readMaxOutputChannels, docs/known-issues.md).
        const refreshWhenRunning = () => {
          if (contextRef.current !== context || context.state !== 'running') return
          context.removeEventListener('statechange', refreshWhenRunning)
          refreshOutputChannelCount(context)
          const st = useIOStore.getState()
          const fixed = clampChannelMode<OutputChannelMode>(
            st.outputChannel,
            st.maxOutputChannels,
            'stereo',
          )
          if (fixed !== st.outputChannel) st.setOutputChannel(fixed)
        }
        context.addEventListener('statechange', refreshWhenRunning)
        setTimeout(refreshWhenRunning, 0)

        if (noSound) {
          skipNextAutoConnectRef.current = true
        } else {
          // Start mic connection — the useEffect on inputDeviceId/inputChannel triggers this.
          void connectMic()
        }
      } catch (error) {
        const message = describePowerOnError(error)
        toast.error('Audio engine failed to start', { description: message })
        setState({
          ...IDLE_STATE,
          status: 'error',
          error: message,
        })
      } finally {
        startingRef.current = false
      }
    },
    [state.status, connectMic],
  )

  const powerOff = useCallback(async () => {
    stopDI()
    unbindRef.current?.()
    unbindRef.current = null
    teardownMic()
    for (const node of outputRouterRef.current) node.disconnect()
    outputRouterRef.current = []
    appliedOutputRouteRef.current = null
    analyserRef.current = null
    state.analyser?.disconnect()
    state.analyserL?.disconnect()
    state.analyserR?.disconnect()
    state.tunerAnalyser?.disconnect()
    state.tunerAnalyserL?.disconnect()
    state.tunerAnalyserR?.disconnect()
    tunerAnalyserRef.current = null
    tunerSplitterRef.current?.disconnect()
    tunerSplitterRef.current = null
    outputSplitterRef.current?.disconnect()
    outputSplitterRef.current = null
    await state.rig?.dispose()
    await state.context?.close()
    contextRef.current = null
    rigRef.current = null
    diBufferCache.current.clear()
    setState(IDLE_STATE)
  }, [
    state.rig,
    state.context,
    state.analyser,
    state.analyserL,
    state.analyserR,
    state.tunerAnalyser,
    state.tunerAnalyserL,
    state.tunerAnalyserR,
    stopDI,
  ])

  return { ...state, powerOn, powerOff, playDI, stopDI, recordDI, stopDIRecording }
}

// Engine dispatcher (issue #15 M3, issue #44): in the desktop shell the audio
// runs in the C++ core via window.openAxe; in the browser it's Web Audio.
// window.openAxe is injected by the desktop shell's native init script
// before this module's own script ever runs (apps/desktop/src/main.cpp binds
// it, then navigates), so which shell this is runs exactly once, at module
// load, and never changes for the page's lifetime. Selecting the hook
// implementation itself here - rather than calling both hooks every render
// and picking which result to keep (the previous approach) - means only the
// active engine's effects/subscriptions ever mount: no double store
// subscriptions, no wasted mount-time effects on the inactive engine. Every
// call site still does a single, unconditional `useAudioEngine()` call, so
// the rules of hooks hold; the branch just lives outside any component.
const isNativeShell = getOpenAxe() !== null

/** The union is cast to the web shape so App.tsx and every component consume
 * the same AudioEngineState - NativeGraphRig satisfies the
 * GraphRigControls/PresetRig surface they actually use. */
export const useAudioEngine: () => AudioEngineState & AudioEngineActions = isNativeShell
  ? (useNativeAudioEngine as unknown as () => AudioEngineState & AudioEngineActions)
  : useWebAudioEngine

/**
 * Build a channel router that maps the source's input channels to the
 * desired mode (supports Ch 1..16 mono, Ch 1+2 / paired stereo, or Ch 1+2 sum).
 * Returns the output node that should connect to the trim.
 * Collected nodes are pushed into `nodes` for later disconnect.
 */
export function buildChannelRouter(
  context: BaseAudioContext,
  source: MediaStreamAudioSourceNode,
  mode: InputChannelMode,
  channelCount: number,
  nodes: AudioNode[],
): AudioNode {
  const parsed = parseChannelSelection(mode)
  if (mode === 'stereo' && channelCount === 2) return source

  const needed = Math.max(channelCount, 2)
  const splitter = new ChannelSplitterNode(context, { numberOfOutputs: needed })
  source.connect(splitter)
  nodes.push(splitter)

  if (parsed.kind === 'mono') {
    const ch = parsed.ch < channelCount ? parsed.ch : 0
    const g = new GainNode(context, { channelCount: 1, channelCountMode: 'explicit' })
    splitter.connect(g, ch, 0)
    nodes.push(g)
    return g
  }

  if (parsed.kind === 'stereo') {
    const chL = parsed.chL < channelCount ? parsed.chL : 0
    const chR = parsed.chR < channelCount ? parsed.chR : channelCount >= 2 ? 1 : 0
    const merger = new ChannelMergerNode(context, { numberOfInputs: 2 })
    splitter.connect(merger, chL, 0)
    splitter.connect(merger, chR, 1)
    nodes.push(merger)
    return merger
  }

  // Sum paired channels to mono.
  const chL = parsed.chL < channelCount ? parsed.chL : 0
  const chR = parsed.chR < channelCount ? parsed.chR : channelCount >= 2 ? 1 : 0
  const merger = new ChannelMergerNode(context, { numberOfInputs: 2 })
  splitter.connect(merger, chL, 0)
  if (channelCount >= 2) splitter.connect(merger, chR, 1)
  nodes.push(merger)
  const g = new GainNode(context, { channelCount: 1, channelCountMode: 'explicit' })
  merger.connect(g)
  nodes.push(g)
  return g
}

/** Publish the destination's channel count to the IO store (deferred out of power-on). */
export function refreshOutputChannelCount(ctx: AudioContext): void {
  const maxOut = readMaxOutputChannels(ctx)
  useIOStore.getState().setChannelCounts(useIOStore.getState().maxInputChannels, maxOut)
}

/**
 * Route the stereo analyser output onto the chosen physical output channels of
 * `ctx.destination` (supporting stereo pairs `Ch 1+2`, `Ch 3+4`, ... and mono channels).
 * `initial` (power-on only) must be paired with `'stereo'`: that path touches no
 * destination property at all.
 */
/**
 * Hardware Send outputs (issue #566): open the destination up to every
 * interface output, discrete, and play the rig's second (16-channel) output
 * into it - channel N there is interface output N. The main routing above
 * lands on its own channels of the same destination. Inactive, the
 * connection is dropped; the caller has just re-applied the main routing,
 * which restores the destination's layout.
 */
export function applyHardwareOutputRouting(
  ctx: AudioContext,
  rig: Pick<GraphRig, 'connectHardwareOutput'>,
  active: boolean,
): void {
  if (!active) {
    rig.connectHardwareOutput(null)
    return
  }
  const maxOut = readMaxOutputChannels(ctx)
  try {
    if (ctx.destination.channelCount !== maxOut) ctx.destination.channelCount = maxOut
    if (ctx.destination.channelCountMode !== 'explicit') {
      ctx.destination.channelCountMode = 'explicit'
    }
    if (ctx.destination.channelInterpretation !== 'discrete') {
      ctx.destination.channelInterpretation = 'discrete'
    }
  } catch {
    // A destination that refuses the layout still gets what fits.
  }
  rig.connectHardwareOutput(ctx.destination)
}

export function applyWebOutputRouting(
  ctx: AudioContext,
  source: AnalyserNode,
  mode: OutputChannelMode,
  routerRef: { current: AudioNode[] },
  initial = false,
): void {
  if (!initial) {
    // Only drop the analyser's output-routing edges, never its other taps.
    try {
      source.disconnect(ctx.destination)
    } catch {
      // ignore if not connected
    }
    const oldSplitter = routerRef.current[0]
    if (oldSplitter) {
      try {
        source.disconnect(oldSplitter)
      } catch {
        // ignore
      }
    }
    for (const node of routerRef.current) {
      try {
        node.disconnect()
      } catch {
        // ignore
      }
    }
    routerRef.current = []
  }

  // First start in plain stereo: the destination is already a fresh stereo
  // node, so touch nothing on it. #511 added destination.maxChannelCount /
  // channelCount / channelInterpretation reads here and push CI's WebKitGTK
  // power-on has hung ever since (docs/known-issues.md); the channel count is
  // read right after the engine is ready instead (refreshOutputChannelCount).
  if (initial && mode === 'stereo') {
    source.connect(ctx.destination)
    return
  }

  const maxOut = readMaxOutputChannels(ctx)
  useIOStore.getState().setChannelCounts(useIOStore.getState().maxInputChannels, maxOut)

  const parsed = parseChannelSelection(mode)
  if (mode === 'stereo') {
    const targetStereo = Math.min(maxOut, 2)
    try {
      // Only touch AudioDestinationNode properties when restoring from a >2ch
      // or discrete routing mode. Unconditionally assigning `channelCount` on
      // WebKitGTK triggers a synchronous AudioDestinationGStreamer pipeline
      // restart that can deadlock the main thread during AudioContext startup
      // (see docs/known-issues.md).
      if (ctx.destination.channelCount > 2 && ctx.destination.channelCount !== targetStereo) {
        ctx.destination.channelCount = targetStereo
      }
      if (ctx.destination.channelInterpretation !== 'speakers') {
        ctx.destination.channelInterpretation = 'speakers'
      }
    } catch {
      // some environments fix destination channelCount
    }
    source.connect(ctx.destination)
    return
  }

  const targetCh = Math.min(maxOut, Math.max(2, minRequiredChannels(mode)))
  try {
    if (ctx.destination.channelCount !== targetCh) {
      ctx.destination.channelCount = targetCh
    }
    if (ctx.destination.channelCountMode !== 'explicit') {
      ctx.destination.channelCountMode = 'explicit'
    }
    if (ctx.destination.channelInterpretation !== 'discrete') {
      ctx.destination.channelInterpretation = 'discrete'
    }
  } catch {
    // fall back gracefully if destination rejects explicit channel count
  }

  const nodes: AudioNode[] = []
  const splitter = new ChannelSplitterNode(ctx, { numberOfOutputs: 2 })
  const merger = new ChannelMergerNode(ctx, { numberOfInputs: targetCh })
  merger.channelInterpretation = 'discrete'
  source.connect(splitter)
  merger.connect(ctx.destination)
  nodes.push(splitter, merger)

  const dstL =
    parsed.kind === 'mono'
      ? parsed.ch < targetCh
        ? parsed.ch
        : 0
      : parsed.chL < targetCh
        ? parsed.chL
        : 0
  const dstR =
    parsed.kind === 'mono' ? dstL : parsed.chR < targetCh ? parsed.chR : targetCh > 1 ? 1 : 0

  if (parsed.kind === 'stereo') {
    splitter.connect(merger, 0, dstL)
    if (targetCh > 1 && dstR !== dstL) {
      splitter.connect(merger, 1, dstR)
    } else if (dstR === dstL) {
      splitter.connect(merger, 1, dstL)
    }
  } else {
    const monoGain = new GainNode(ctx, {
      gain: 0.5,
      channelCount: 1,
      channelCountMode: 'explicit',
    })
    splitter.connect(monoGain, 0, 0)
    splitter.connect(monoGain, 1, 0)
    monoGain.connect(merger, 0, dstL)
    if (parsed.kind === 'sum' && dstR !== dstL) {
      monoGain.connect(merger, 0, dstR)
    }
    nodes.push(monoGain)
  }

  routerRef.current = nodes
}
