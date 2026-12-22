/**
 * The RIG view on its own, for embedding outside the app (the landing's
 * playable rig). It is the app's real GridEditor - input and output rails,
 * the grid, the block palette and the block inspector with its params panel -
 * driven by the app's real audio engine, so it can never drift from the app.
 *
 * What it leaves out: the header, the other views, scenes, presets, MIDI,
 * Tone3000 (its sign-in only works on the app's own origin) and the power
 * gate; the host shows its own gate and calls `start()` from the click, so
 * the AudioContext is created inside the user gesture (Safari needs that).
 *
 * The host must serve the app's `/wasm-core/` and `/di-samples/` at its root.
 */
import { useEffect, useImperativeHandle, useRef, type Ref } from 'react'
import { Toaster } from '@openaxe/ui'

import { GridEditor } from '../components/grid/GridEditor/GridEditor'
import { DI_SAMPLES } from '../diSamples'
import { useAudioEngine, type EngineStatus } from '../hooks/useAudioEngine'
import { useAudioIO } from '../hooks/useAudioIO'
import { useGraphStore } from '../state/graphStore'
import { sceneUi } from '../state/sceneUi'
import { DEMO_RIG } from './demoRig'

sceneUi.visible = false

export type RigEmbedMode = 'live' | 'di'

export interface RigEmbedHandle {
  /** Power the engine on. Call it straight from a click handler. */
  start: (mode: RigEmbedMode) => void
  /** Power off and free the audio device. */
  stop: () => void
  /** Put the starting chain back. */
  reset: () => void
}

export interface RigEmbedProps {
  ref?: Ref<RigEmbedHandle>
  onStatusChange?: (status: EngineStatus, error: string | null) => void
  className?: string
}

function loadDemoRig() {
  const { blocks, edges, masterLevel, masterMuted } = DEMO_RIG
  useGraphStore.getState().loadGraph(
    blocks.map((b) => ({ ...b, params: { ...b.params } })),
    edges.map((e) => ({ ...e })),
    masterLevel,
    masterMuted,
  )
}

export function RigEmbed({ ref, onStatusChange, className }: RigEmbedProps) {
  const engine = useAudioEngine()
  const { outputSelectionSupported } = useAudioIO()
  const pendingDi = useRef(false)

  // An empty grid says nothing: start from the demo chain.
  useEffect(() => {
    if (useGraphStore.getState().blocks.length === 0) loadDemoRig()
  }, [])

  useImperativeHandle(
    ref,
    () => ({
      start: (mode) => {
        pendingDi.current = mode === 'di'
        void engine.powerOn(mode === 'di' ? { noSound: true } : undefined)
      },
      stop: () => {
        pendingDi.current = false
        void engine.powerOff()
      },
      reset: loadDemoRig,
    }),
    [engine],
  )

  // playDI needs the engine to report 'ready' first.
  const { status, error, playDI } = engine
  useEffect(() => {
    if (status !== 'ready' || !pendingDi.current) return
    pendingDi.current = false
    const first = DI_SAMPLES[0]
    if (first) void playDI(first.id)
  }, [status, playDI])

  const onStatusRef = useRef(onStatusChange)
  useEffect(() => {
    onStatusRef.current = onStatusChange
  })
  useEffect(() => {
    onStatusRef.current?.(status, error)
  }, [status, error])

  // Leaving the page (or unmounting) frees the audio device.
  const powerOff = engine.powerOff
  const powerOffRef = useRef(powerOff)
  useEffect(() => {
    powerOffRef.current = powerOff
  })
  useEffect(() => () => void powerOffRef.current(), [])

  return (
    <div className={className}>
      <GridEditor
        rig={engine.rig}
        tunerAnalyser={engine.tunerAnalyser}
        tunerAnalyserL={engine.tunerAnalyserL}
        tunerAnalyserR={engine.tunerAnalyserR}
        analyserL={engine.analyserL}
        analyserR={engine.analyserR}
        outputSelectionSupported={outputSelectionSupported}
        context={engine.context}
        engine={engine}
      />
      <Toaster />
    </div>
  )
}
