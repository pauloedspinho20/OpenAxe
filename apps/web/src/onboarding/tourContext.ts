import type { TourRuntimeContext } from './types'

let runtimeContext: TourRuntimeContext | null = null

/** What the running app tells the tours: the current view, how to change it, and so on. */
export function setTourRuntimeContext(ctx: TourRuntimeContext | null): void {
  runtimeContext = ctx
}

export function getTourRuntimeContext(): TourRuntimeContext | null {
  return runtimeContext
}
