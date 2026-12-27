/**
 * Picks a render scale that keeps the ray march inside a frame. Only acts on
 * measured GPU time: the frame rate alone can't tell a slow GPU from the
 * user's own frame rate cap, so without a timer the scale stays as set.
 */
interface TimerExt {
  readonly TIME_ELAPSED_EXT: number
  readonly GPU_DISJOINT_EXT: number
}

const MIN_SCALE = 0.4
/** GPU milliseconds per frame to aim for, and the band that is left alone. */
const TARGET_MS = 10
const HIGH_MS = 12.5
const LOW_MS = 7.5
const SAMPLES = 20

/** Next scale for an average GPU time at the current one. Cost goes with area. */
export function nextScale(scale: number, gpuMs: number, max: number): number {
  const wanted = scale * Math.sqrt(TARGET_MS / Math.max(gpuMs, 0.05))
  let next = scale
  if (gpuMs > HIGH_MS) next = Math.max(Math.min(wanted, scale * 0.92), scale * 0.65)
  else if (gpuMs < LOW_MS) next = Math.min(wanted, scale * 1.1)
  return Math.min(max, Math.max(Math.min(MIN_SCALE, max), next))
}

export class GpuBudget {
  scale: number
  private readonly gl: WebGL2RenderingContext
  private readonly ext: TimerExt | null
  private query: WebGLQuery | null = null
  private pending = false
  private sum = 0
  private count = 0
  /** Frames to ignore: compiling a shader is not a slow frame. */
  private skip = 8

  constructor(gl: WebGL2RenderingContext, scale: number) {
    this.gl = gl
    this.scale = scale
    this.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExt | null
  }

  warmUp() {
    this.skip = 8
    this.sum = this.count = 0
  }

  /** Runs `draw`, timing it when the last measurement is in. */
  measure(draw: () => void) {
    const { gl, ext } = this
    if (!ext || this.pending) return draw()
    this.query ??= gl.createQuery()
    if (!this.query) return draw()
    gl.beginQuery(ext.TIME_ELAPSED_EXT, this.query)
    draw()
    gl.endQuery(ext.TIME_ELAPSED_EXT)
    this.pending = true
  }

  update(adaptive: boolean, max: number) {
    const { gl, ext } = this
    if (ext && this.query && this.pending) {
      if (gl.getQueryParameter(this.query, gl.QUERY_RESULT_AVAILABLE)) {
        this.pending = false
        const ms = Number(gl.getQueryParameter(this.query, gl.QUERY_RESULT)) / 1e6
        if (this.skip > 0) this.skip--
        else if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) {
          this.sum += ms
          this.count++
        }
      }
    }
    if (!adaptive || !ext) this.scale = max
    else if (this.scale > max) this.scale = max
    else if (this.count >= SAMPLES) {
      this.scale = nextScale(this.scale, this.sum / this.count, max)
      this.sum = this.count = 0
    }
  }

  dispose() {
    if (this.query) this.gl.deleteQuery(this.query)
  }
}
