import { canPreload, reportLoadFailure } from '../components/global/OnDemand/loadFailure'
import type { TourId } from './types'

type TourEngine = typeof import('./tourEngine')

let engine: TourEngine | null = null
let loading: Promise<TourEngine> | null = null

function loadEngine(): Promise<TourEngine> {
  loading ??= import('./tourEngine').then(
    (loaded) => (engine = loaded),
    (error: unknown) => {
      loading = null
      throw error
    },
  )
  return loading
}

/** Fetch the tours ahead of time. A failure is left for `startTour` to report. */
export function preloadTours(): void {
  if (canPreload()) loadEngine().catch(() => {})
}

/** Start a tour. driver.js and the steps load with the first one, to keep them out of startup. */
export async function startTour(tourId: TourId): Promise<boolean> {
  let loaded: TourEngine
  try {
    loaded = await loadEngine()
  } catch (error) {
    reportLoadFailure('The tour', error)
    return false
  }
  return loaded.startTour(tourId)
}

export function stopActiveTour(): void {
  engine?.stopActiveTour('api')
}
