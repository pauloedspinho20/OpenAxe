// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { getCachedAsset } from '../engine/assetCache'
import { Tone3000Library } from '../tone3000/library'
import { CaptureView } from './CaptureView'
import { useCaptureStore } from './captureStore'
import { initWaveNetWeights } from './trainer/cpuTrainer'
import * as trainerClient from './trainer/trainerClient'
import { WAVENET_PRESETS } from './trainer/wavenetConfig'

describe('CaptureView', () => {
  beforeEach(() => {
    useCaptureStore.getState().resetAll()
    vi.restoreAllMocks()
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
        backend: 'cpu',
      }
    })

    render(<CaptureView active={true} rig={null} context={null} onSwitchToRig={() => {}} />)

    expect(screen.getByText('NAM Capture & Model Trainer')).toBeInTheDocument()

    // 1. Load synthetic demo pair (+96 sample delay)
    const demoBtn = screen.getByRole('button', { name: 'Load Demo Pair' })
    fireEvent.click(demoBtn)

    await waitFor(() => {
      expect(screen.getByText(/\+9[6-9] smp \(/)).toBeInTheDocument()
      expect(useCaptureStore.getState().analysis?.valid).toBe(true)
    })

    // 2. Run training
    const trainBtn = screen.getByRole('button', { name: 'Start Training' })
    expect(trainBtn).not.toBeDisabled()
    fireEvent.click(trainBtn)

    await waitFor(() => {
      expect(useCaptureStore.getState().trainingStatus).toBe('done')
    })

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
})
