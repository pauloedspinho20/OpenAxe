import { create } from 'zustand'

/** Whether CAPTURE is training, for the header. The capture store itself loads with the view. */
export const useCaptureActivity = create<{ training: boolean }>(() => ({ training: false }))
