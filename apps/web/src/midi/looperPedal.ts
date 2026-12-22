import type { LooperPedal, LooperRig } from '../engine/looper'

let rig: Pick<LooperRig, 'looperPedal'> | null = null

/** The live rig registers itself here. Returns the unregister (a no-op once another rig took over). */
export function setLooperRig(next: Pick<LooperRig, 'looperPedal'>): () => void {
  rig = next
  return () => {
    if (rig === next) rig = null
  }
}

/** A mapped footswitch. Without a rig, or a Looper in it, nothing happens. */
export function sendLooperPedal(pedal: LooperPedal): void {
  rig?.looperPedal(pedal)
}
