/**
 * One requestAnimationFrame loop for everything that redraws while audio runs, at most
 * about 60 times a second. On a 120 Hz display a meter looks the same at half the work.
 */

/** Just under a 60 Hz frame, so an early frame on such a display is not skipped. */
const MIN_FRAME_MS = 15

interface Listener {
  run: (now: number) => void
  /** Runs on its first frame whenever that comes, then in step with the others. */
  started: boolean
}

const listeners = new Set<Listener>()
let frame: number | null = null
let lastRun = -Infinity

function tick(): void {
  frame = requestAnimationFrame(tick)
  const now = performance.now()
  const due = now - lastRun >= MIN_FRAME_MS
  if (due) lastRun = now
  for (const listener of listeners) {
    if (!due && listener.started) continue
    listener.started = true
    listener.run(now)
  }
}

/** Calls `run` on every shared frame until the returned function is called. */
export function onFrame(run: (now: number) => void): () => void {
  const listener: Listener = { run, started: false }
  listeners.add(listener)
  frame ??= requestAnimationFrame(tick)
  return () => {
    listeners.delete(listener)
    if (listeners.size > 0 || frame === null) return
    cancelAnimationFrame(frame)
    frame = null
    lastRun = -Infinity
  }
}
