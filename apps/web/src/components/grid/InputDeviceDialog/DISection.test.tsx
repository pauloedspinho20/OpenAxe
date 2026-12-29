// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildTake, type DITake } from '../../../audio/diRecorder'
import type { AudioEngineActions, AudioEngineState } from '../../../hooks/useAudioEngine'
import { useDIAuditionStore } from '../../../state/diAuditionStore'
import { useDIRecordingStore } from '../../../state/diRecordingStore'
import { kvClear } from '../../../storage/kv'
import { DISection } from './DISection'

type Engine = AudioEngineState & AudioEngineActions

function fakeEngine(over: Partial<Engine> = {}) {
  let end: (take: DITake | null) => void = () => {}
  const engine = {
    status: 'ready',
    micGranted: true,
    diPlaying: false,
    diError: null,
    playDI: vi.fn(async () => {}),
    stopDI: vi.fn(),
    recordDI: vi.fn((onProgress) => {
      onProgress({ seconds: 65, peak: 0.5 })
      return new Promise<DITake | null>((resolve) => (end = resolve))
    }),
    stopDIRecording: vi.fn(() => end(buildTake([Float32Array.of(0.5)], 48000))),
    ...over,
  } as unknown as Engine
  return engine
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
const saved = () => useDIRecordingStore.getState().recordings ?? []

beforeEach(async () => {
  for (const store of ['di-recordings', 'assets']) await kvClear(store)
  useDIRecordingStore.setState({ recordings: null })
})
afterEach(cleanup)

it('records, saves and plays the take, then renames and deletes it', async () => {
  const engine = fakeEngine()
  render(<DISection open engine={engine} />)
  fireEvent.click(button('Record'))
  expect(screen.getByText('1:05 / 2:00')).toBeTruthy()
  expect(button('Play').disabled).toBe(true)

  fireEvent.click(button('Stop'))
  await waitFor(() => button('Rename Recording 1'))
  await waitFor(() => expect(button('Play').disabled).toBe(false))
  fireEvent.click(button('Play'))
  expect(engine.playDI).toHaveBeenCalledWith(saved()[0]!.id)

  fireEvent.click(button('Rename Recording 1'))
  fireEvent.change(screen.getByLabelText('Recording name'), { target: { value: ' Riff ' } })
  fireEvent.click(button('Save'))
  await waitFor(() => button('Delete Riff'))

  fireEvent.click(button('Delete Riff'))
  expect(saved()).toHaveLength(1)
  fireEvent.click(button('Delete'))
  await waitFor(() => expect(saved()).toEqual([]))
  expect(useDIAuditionStore.getState().selectedId).not.toMatch(/^di-/)
})

it('saves the take when the dialog closes', async () => {
  const engine = fakeEngine()
  const { rerender } = render(<DISection open engine={engine} />)
  fireEvent.click(button('Record'))
  rerender(<DISection open={false} engine={engine} />)
  await waitFor(() => expect(saved()).toHaveLength(1))
  await act(async () => {})
})

it('needs an input to record', () => {
  render(<DISection open engine={fakeEngine({ micGranted: false })} />)
  expect(button('Record').disabled).toBe(true)
  expect(button('Play').disabled).toBe(false)
})
