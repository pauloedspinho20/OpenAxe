// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { getCachedAsset } from '../engine/assetCache'
import { Tone3000Library } from '../tone3000/library'
import { CaptureView } from './CaptureView'
import { useCaptureStore } from './captureStore'
import { generateReferenceSweepFallback } from './captureWasm'
import { useIOStore } from '../state/ioStore'
import { generateProbeTone } from './hardwareCapture'
import { initWaveNetWeights } from './trainer/cpuTrainer'
import * as trainerClient from './trainer/trainerClient'
import { WAVENET_PRESETS } from './trainer/wavenetConfig'
import { encodeWavF32 } from './wavCodec'

describe('CaptureView', () => {
  beforeEach(() => {
    useCaptureStore.getState().resetAll()
    vi.restoreAllMocks()
  })

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>)['openAxe.version']
    delete (window as unknown as Record<string, unknown>)['openAxe.getConfig']
    delete (window as unknown as Record<string, unknown>)['openAxe.capture']
    delete (window as unknown as { openAxe?: unknown }).openAxe
  })

  it('loads the synthetic demo pair, displays alignment metrics, trains, and saves .nam', async () => {
    const mockWeights = initWaveNetWeights(WAVENET_PRESETS.feather.config, 7)
    vi.spyOn(trainerClient, 'runTrainingJob').mockImplementation(async (req) => {
      req.onProgress?.({
        epoch: req.epochs,
        totalEpochs: req.epochs,
        trainEsr: 0.008,
        valEsr: 0.006,
        bestValEsr: 0.006,
        elapsedMs: 120,
        backend: 'cpu',
      })
      return {
        weights: mockWeights,
        bestValEsr: 0.006,
        finalTrainEsr: 0.008,
        validationInput: new Float32Array(256),
        validationTarget: new Float32Array(256),
        validationPred: new Float32Array(256),
        validationOverlapsTraining: true,
        divergedAtEpoch: null,
        backend: 'cpu',
      }
    })

    render(<CaptureView active={true} rig={null} context={null} onSwitchToRig={() => {}} />)

    expect(screen.getByText('NAM Capture & Model Trainer')).toBeInTheDocument()
    // Only step 1 is open, and later steps are locked until it's done.
    expect(screen.getByRole('tab', { name: /1\. Audio Pair/ })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(screen.getByRole('tab', { name: /3\. Train/ })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Start Training' })).toBeNull()

    // 1. Load synthetic demo pair (+96 sample delay)
    const demoBtn = screen.getByRole('button', { name: 'Load Demo Pair' })
    fireEvent.click(demoBtn)

    await waitFor(() => {
      expect(screen.getByText(/\+9[6-9] smp \(/)).toBeInTheDocument()
      expect(useCaptureStore.getState().analysis?.valid).toBe(true)
    })

    // A valid analysis opens the Alignment step by itself.
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: /2\. Alignment/ })).toHaveAttribute(
        'aria-selected',
        'true',
      ),
    )

    // 2. Run training
    fireEvent.click(screen.getByRole('button', { name: /Train →/ }))
    const trainBtn = screen.getByRole('button', { name: 'Start Training' })
    expect(trainBtn).not.toBeDisabled()
    fireEvent.click(trainBtn)

    await waitFor(() => {
      expect(useCaptureStore.getState().trainingStatus).toBe('done')
    })
    // Finishing training opens Audition & Save by itself.
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: /4\. Audition & Save/ })).toHaveAttribute(
        'aria-selected',
        'true',
      ),
    )
    // The mocked result reports overlapping validation: the panel must say so.
    expect(screen.getByText(/measured on training audio/i)).toBeInTheDocument()

    const namJson = useCaptureStore.getState().namJson
    expect(namJson).toBeTruthy()
    const parsed = JSON.parse(namJson!) as Record<string, unknown>
    expect(parsed.version).toBe('0.5.4')
    expect(parsed.architecture).toBe('WaveNet')

    // 3. Save to library
    const saveBtn = screen.getByRole('button', { name: 'Save to Library' })
    expect(saveBtn).not.toBeDisabled()
    fireEvent.click(saveBtn)

    await waitFor(async () => {
      const savedId = useCaptureStore.getState().savedAssetId
      expect(savedId).toBeTruthy()
      const blob = await getCachedAsset(savedId!)
      expect(blob).not.toBeNull()
      const list = await Tone3000Library.list()
      expect(list.some((e) => e.id === savedId)).toBe(true)
    })
  })

  it('exposes per-channel send/return options sized to the detected interface', () => {
    useIOStore.getState().setChannelCounts(4, 4)
    render(<CaptureView active={true} rig={null} context={null} onSwitchToRig={() => {}} />)
    fireEvent.click(screen.getByRole('radio', { name: 'Hardware Re-Amp' }))
    expect(screen.getByText(/Web AudioWorklet duplex/i)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('combobox', { name: 'Send Output' }))
    expect(screen.getByRole('option', { name: 'Out Ch 3' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Out Ch 3+4' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('option', { name: 'Out Ch 3' }))

    fireEvent.click(screen.getByRole('combobox', { name: 'Return Input' }))
    expect(screen.getByRole('option', { name: 'In Ch 3' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'In Ch 4' })).toBeInTheDocument()
  })

  it('generates a non-silent safety probe tone with lead and tail silence margins', () => {
    const probe = generateProbeTone(48000, 0.7)
    expect(probe.length).toBe(33600)
    expect(probe[0]).toBe(0)
    expect(probe[probe.length - 1]).toBe(0)
    let peak = 0
    for (let i = 0; i < probe.length; i++) {
      const a = Math.abs(probe[i]!)
      if (a > peak) peak = a
    }
    expect(peak).toBeGreaterThan(0.8)
    expect(peak).toBeLessThanOrEqual(0.95)
  })

  it('switches to Hardware Re-Amp mode, shows plugin notice, and supports Desktop bridge probe & sweep', async () => {
    const w = window as unknown as Record<string, unknown>
    w['openAxe.version'] = async () => '0.11.0'
    w['openAxe.getConfig'] = async () => ({
      ok: true,
      open: true,
      running: true,
      sampleRate: 48000,
      bufferFrames: 128,
      latencyFrames: 256,
      latencyMs: 5.3,
      lastError: '',
      cpuLoad: 0.05,
    })

    const ref = generateReferenceSweepFallback(48000, 1.5)
    const inBuf = await encodeWavF32(ref, 48000).arrayBuffer()
    const inB64 = Buffer.from(inBuf).toString('base64')

    const probeGains: number[] = []
    let sweepGain: number | null = null
    w['openAxe.capture'] = async (args: { op: string; sendGain?: number }) => {
      if (args.op === 'cliInfo') return { ok: true, available: false }
      if (args.op === 'probe') probeGains.push(args.sendGain ?? -1)
      if (args.op === 'start') sweepGain = args.sendGain ?? -1
      if (args.op === 'probe' || args.op === 'start') {
        return { ok: true, total: ref.length, sampleRate: 48000 }
      }
      if (args.op === 'status') {
        return {
          ok: true,
          active: false,
          done: true,
          pos: ref.length,
          total: ref.length,
          progress: 1,
          livePeak: 0.25,
          clipCount: 0,
          sampleRate: 48000,
        }
      }
      if (args.op === 'collect') {
        return {
          ok: true,
          sampleRate: 48000,
          frames: ref.length,
          inputWavBase64: inB64,
          outputWavBase64: inB64,
          analysis: {
            delaySamples: 64,
            endDelaySamples: 64,
            clockDriftSamples: 0,
            driftAnchorSamples: 0,
            driftSpanSamples: 0,
            referenceDetected: true,
            inputClippedSamples: 0,
            outputClippedSamples: 0,
            alignedLength: ref.length - 64,
            polarityInverted: false,
            valid: true,
            delayMs: 1.33,
            peakCorrelation: 0.99,
            inputPeakDb: -2,
            outputPeakDb: -2,
            noiseFloorDb: -90,
            snrDb: 88,
            loudnessDb: -18,
          },
        }
      }
      return { ok: true }
    }

    render(<CaptureView active={true} rig={null} context={null} onSwitchToRig={() => {}} />)

    fireEvent.click(screen.getByRole('radio', { name: 'Hardware Re-Amp' }))
    expect(screen.getByText(/Desktop miniaudio duplex/i)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Safety Probe' }))
    await waitFor(() => {
      expect(screen.getByText(/Loop verified/i)).toBeInTheDocument()
    })
    // Quiet feedback check first, then a pass at the sweep's own send level.
    expect(probeGains).toEqual([0.063, 1])

    fireEvent.click(screen.getByRole('button', { name: 'Record Hardware Sweep' }))
    await waitFor(() => {
      expect(screen.getByText('+64 smp (1.33 ms)')).toBeInTheDocument()
    })
    expect(sweepGain).toBe(1)

    delete w['openAxe.version']
    delete w['openAxe.getConfig']
    delete w['openAxe.capture']
  })
})
