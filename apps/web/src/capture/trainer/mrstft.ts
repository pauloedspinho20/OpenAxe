/**
 * Multi-resolution STFT loss, the spectral term NAM adds to its MSE
 * (neural-amp-modeler `mrstft_weight` 0.0005, via auraloss
 * `MultiResolutionSTFTLoss` with its defaults): for each resolution,
 * spectral convergence ‖|Y| − |X|‖ / ‖|Y|‖ plus the mean L1 distance of the
 * log magnitudes, averaged over the resolutions.
 *
 * It differs from auraloss only at the edges: frames lie fully inside the
 * scored stretch (no centre padding). The gradient is exact (finite-difference
 * tested in mrstft.test.ts) and goes back through the magnitudes, the FFT and
 * the window to the predicted samples.
 */

export interface StftResolution {
  fftSize: number
  hop: number
  winLength: number
}

/** auraloss MultiResolutionSTFTLoss defaults, as NAM uses them. */
export const NAM_MRSTFT_RESOLUTIONS: readonly StftResolution[] = [
  { fftSize: 1024, hop: 120, winLength: 600 },
  { fftSize: 2048, hop: 240, winLength: 1200 },
  { fftSize: 512, hop: 50, winLength: 240 },
]

/** NAM's default weight of the MRSTFT term next to the MSE. */
export const NAM_MRSTFT_WEIGHT = 0.0005

const MAG_EPS = 1e-8

interface FftPlan {
  n: number
  rev: Uint32Array
  cos: Float64Array
  sin: Float64Array
  /** Hann window of `winLength`, centred in `n` (torch.stft pads it that way). */
  window: Float64Array
}

const plans = new Map<string, FftPlan>()

function planFor(res: StftResolution): FftPlan {
  const key = `${res.fftSize}/${res.winLength}`
  const cached = plans.get(key)
  if (cached) return cached
  const n = res.fftSize
  if ((n & (n - 1)) !== 0) throw new Error(`FFT size ${n} is not a power of two`)
  const bits = Math.log2(n)
  const rev = new Uint32Array(n)
  for (let i = 0; i < n; i++) {
    let r = 0
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b)
    rev[i] = r
  }
  const cos = new Float64Array(n / 2)
  const sin = new Float64Array(n / 2)
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / n)
    sin[i] = Math.sin((2 * Math.PI * i) / n)
  }
  const window = new Float64Array(n)
  const w = Math.min(res.winLength, n)
  const off = Math.floor((n - w) / 2)
  // torch.hann_window(periodic=True)
  for (let i = 0; i < w; i++) window[off + i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / w)
  const plan = { n, rev, cos, sin, window }
  plans.set(key, plan)
  return plan
}

/** In-place forward FFT (e^{-iθ}). */
function fft(plan: FftPlan, re: Float64Array, im: Float64Array): void {
  const { n, rev, cos, sin } = plan
  for (let i = 0; i < n; i++) {
    const j = rev[i]!
    if (j > i) {
      let t = re[i]!
      re[i] = re[j]!
      re[j] = t
      t = im[i]!
      im[i] = im[j]!
      im[j] = t
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1
    const step = n / size
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < half; k++) {
        const wr = cos[k * step]!
        const wi = -sin[k * step]!
        const a = start + k
        const b = a + half
        const tr = re[b]! * wr - im[b]! * wi
        const ti = re[b]! * wi + im[b]! * wr
        re[b] = re[a]! - tr
        im[b] = im[a]! - ti
        re[a] = re[a]! + tr
        im[a] = im[a]! + ti
      }
    }
  }
}

/** One-sided magnitudes of every frame, plus the complex bins for the gradient. */
function stft(
  plan: FftPlan,
  hop: number,
  x: Float32Array,
  start: number,
  frames: number,
  keepComplex: boolean,
) {
  const n = plan.n
  const bins = n / 2 + 1
  const mag = new Float64Array(frames * bins)
  const reAll = keepComplex ? new Float64Array(frames * bins) : null
  const imAll = keepComplex ? new Float64Array(frames * bins) : null
  const re = new Float64Array(n)
  const im = new Float64Array(n)
  for (let f = 0; f < frames; f++) {
    const base = start + f * hop
    for (let i = 0; i < n; i++) {
      re[i] = plan.window[i]! * x[base + i]!
      im[i] = 0
    }
    fft(plan, re, im)
    for (let k = 0; k < bins; k++) {
      const p = re[k]! * re[k]! + im[k]! * im[k]!
      mag[f * bins + k] = Math.sqrt(Math.max(p, MAG_EPS))
      if (reAll && imAll) {
        reAll[f * bins + k] = re[k]!
        imAll[f * bins + k] = im[k]!
      }
    }
  }
  return { mag, re: reAll, im: imAll, bins }
}

/**
 * The MRSTFT loss of `pred` against `target` over [start, length), and, when
 * `grad` is given, its gradient with respect to `pred` added into `grad`
 * (times `gradScale`). Resolutions longer than the stretch are skipped; the
 * loss is 0 if none fits.
 */
export function mrstftLoss(
  pred: Float32Array,
  target: Float32Array,
  start: number,
  grad?: Float32Array,
  gradScale = 1,
  resolutions: readonly StftResolution[] = NAM_MRSTFT_RESOLUTIONS,
): number {
  const len = target.length - start
  const usable = resolutions.filter((r) => r.fftSize <= len)
  if (usable.length === 0) return 0
  const perRes = 1 / usable.length
  let total = 0

  for (const res of usable) {
    const plan = planFor(res)
    const frames = Math.floor((len - res.fftSize) / res.hop) + 1
    const Y = stft(plan, res.hop, target, start, frames, false)
    const X = stft(plan, res.hop, pred, start, frames, grad !== undefined)
    const bins = Y.bins
    const count = frames * bins

    let diffSq = 0
    let ySq = 0
    let logL1 = 0
    for (let i = 0; i < count; i++) {
      const d = Y.mag[i]! - X.mag[i]!
      diffSq += d * d
      ySq += Y.mag[i]! * Y.mag[i]!
      logL1 += Math.abs(Math.log(Y.mag[i]!) - Math.log(X.mag[i]!))
    }
    const diffNorm = Math.sqrt(diffSq)
    const yNorm = Math.sqrt(ySq) + 1e-12
    total += perRes * (diffNorm / yNorm + logL1 / count)
    if (!grad || !X.re || !X.im) continue

    // dL/d|X|, then through |X| to the real/imaginary bins, then back through
    // the FFT (Σ_k G_k e^{+iθ}, real part) and the window to the samples.
    const n = plan.n
    const gRe = new Float64Array(n)
    const gIm = new Float64Array(n)
    const scale = perRes * gradScale
    for (let f = 0; f < frames; f++) {
      gRe.fill(0)
      gIm.fill(0)
      for (let k = 0; k < bins; k++) {
        const i = f * bins + k
        const xm = X.mag[i]!
        const re = X.re[i]!
        const im = X.im[i]!
        // sqrt(max(p, eps)): no gradient through the clamp.
        if (re * re + im * im <= MAG_EPS) continue
        const dSc = diffNorm > 0 ? (xm - Y.mag[i]!) / (diffNorm * yNorm) : 0
        const lx = Math.log(xm)
        const ly = Math.log(Y.mag[i]!)
        const dLog = (lx > ly ? 1 : lx < ly ? -1 : 0) / (count * xm)
        const g = (dSc + dLog) * scale
        // conj(G): the forward FFT of conj(G) is conj(Σ G e^{+iθ}); same real part.
        gRe[k] = (g * re) / xm
        gIm[k] = -(g * im) / xm
      }
      fft(plan, gRe, gIm)
      const base = start + f * res.hop
      for (let i = 0; i < n; i++) grad[base + i]! += plan.window[i]! * gRe[i]!
    }
  }
  return total
}
