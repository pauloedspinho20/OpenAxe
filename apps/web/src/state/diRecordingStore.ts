import { create } from 'zustand'
import {
  addDIRecording,
  isDIRecordingId,
  listDIRecordings,
  putDIRecording,
  removeDIRecording,
  type DIRecording,
} from '../diRecordings'
import { DEFAULT_DI_SAMPLE_ID } from '../diSamples'
import type { DITake } from '../audio/diRecorder'
import { useDIAuditionStore } from './diAuditionStore'

/** The DI takes on this device. Null until read. */
export const useDIRecordingStore = create<{ recordings: DIRecording[] | null }>(() => ({
  recordings: null,
}))

export async function refreshDIRecordings(): Promise<void> {
  const recordings = await listDIRecordings()
  useDIRecordingStore.setState({ recordings })
  // The selected one may have been deleted, here or in another window.
  const { selectedId, setSelectedId } = useDIAuditionStore.getState()
  if (isDIRecordingId(selectedId) && !recordings.some((r) => r.id === selectedId)) {
    setSelectedId(DEFAULT_DI_SAMPLE_ID)
  }
}

/** "Recording N", one past the highest number in use. */
function nextName(recordings: DIRecording[]): string {
  const numbers = recordings.map((r) => Number(/^Recording (\d+)$/.exec(r.name)?.[1] ?? 0))
  return `Recording ${Math.max(0, ...numbers) + 1}`
}

/** Saves a take and selects it. */
export async function saveDITake(take: DITake): Promise<DIRecording> {
  const name = nextName(await listDIRecordings())
  const recording = await addDIRecording(name, take.wav, take.seconds)
  useDIAuditionStore.getState().setSelectedId(recording.id)
  await refreshDIRecordings()
  return recording
}

export async function renameDIRecording(recording: DIRecording, name: string): Promise<void> {
  await putDIRecording({ ...recording, name })
  await refreshDIRecordings()
}

export async function deleteDIRecording(id: string): Promise<void> {
  await removeDIRecording(id)
  await refreshDIRecordings()
}
