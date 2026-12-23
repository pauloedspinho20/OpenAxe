import { expect, it } from 'vitest'
import { useCaptureActivity } from './captureActivity'
import { useCaptureStore } from './captureStore'

it('follows the capture store', () => {
  expect(useCaptureActivity.getState().training).toBe(false)
  useCaptureStore.getState().beginTraining()
  expect(useCaptureActivity.getState().training).toBe(true)
  useCaptureStore.getState().failTraining('stopped', true)
  expect(useCaptureActivity.getState().training).toBe(false)
})
