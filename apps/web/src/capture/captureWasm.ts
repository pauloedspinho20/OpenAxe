/**
 * Main-thread WASM bridge for capture alignment, reference sweep generation,
 * and signal diagnostics (issue #503), with pure-TS fallbacks for headless tests.
 */

import { generateProbeTone } from './hardwareCapture'

export interface CaptureAnalysisResult {
  delaySamples: number
  endDelaySamples: number
  clockDriftSamples: number
  /**
   * Where the drift was measured: the lag grew by clockDriftSamples between
   * input index driftAnchorSamples and driftAnchorSamples + driftSpanSamples.
   * A span of 0 means drift wasn't measured.
   */
  driftAnchorSamples: number
  driftSpanSamples: number
  /**
   * True when the input is our reference sweep, so delaySamples marks the
   * gear's onset. On any other signal it is a cross-correlation peak, which
   * through distortion or a cab lands after the onset (see autoDelaySamples).
   */
  referenceDetected: boolean
  inputClippedSamples: number
  outputClippedSamples: number
  alignedLength: number
  polarityInverted: boolean
  valid: boolean
  delayMs: number
  peakCorrelation: number
  inputPeakDb: number
  outputPeakDb: number
  noiseFloorDb: number
  snrDb: number
  loudnessDb: number
}

interface CaptureWasmModule {
  _openaxe_capture_analyze: (
    inPtr: number,
    inLen: number,
    outPtr: number,
    outLen: number,
    sampleRate: number,
    maxLagSamples: number,
    outAnalysisPtr: number,
  ) => number
  _openaxe_capture_generate_reference: (
    sampleRate: number,
    durationSeconds: number,
    outPtr: number,
    maxSamples: number,
  ) => number
  _openaxe_capture_generate_probe: (
    sampleRate: number,
    durationSeconds: number,
    outPtr: number,
    maxSamples: number,
  ) => number
  _openaxe_capture_compute_esr: (targetPtr: number, predPtr: number, numSamples: number) => number
  _malloc: (size: number) => number
  _free: (ptr: number) => void
  HEAPF32: Float32Array
  HEAP32: Int32Array
}

let modulePromise: Promise<CaptureWasmModule | null> | null = null
let cachedModule: CaptureWasmModule | null = null

/** Past this, a load that hasn't settled is treated as failed (TS fallback). */
export const CAPTURE_WASM_LOAD_TIMEOUT_MS = 20000

type EmscriptenFactory<M> = (opts: Record<string, unknown>) => Promise<M>

/**
 * Runs an Emscripten module factory with our own wasm bytes. The factory's
 * promise never settles if instantiation fails (the failure only reaches the
 * instantiateWasm callback), so this rejects on that failure, or after
 * `timeoutMs`, instead of leaving every caller waiting forever.
 */
export async function instantiateGuarded<M>(
  factory: EmscriptenFactory<M>,
  wasmBytes: ArrayBuffer,
  timeoutMs: number,
): Promise<M> {
  let failInstantiate: (e: unknown) => void = () => {}
  const instantiateFailed = new Promise<never>((_, reject) => {
    failInstantiate = reject
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('capture WASM load timed out')), timeoutMs)
  })
  try {
    return await Promise.race([
      factory({
        instantiateWasm(
          imports: WebAssembly.Imports,
          success: (instance: WebAssembly.Instance) => void,
        ) {
          WebAssembly.instantiate(wasmBytes, imports).then(
            (r) => success(r.instance),
            (e) => failInstantiate(e),
          )
          return {}
        },
      }),
      instantiateFailed,
      timedOut,
    ])
  } finally {
    clearTimeout(timer)
  }
}

async function loadCaptureWasmModule(): Promise<CaptureWasmModule | null> {
  if (typeof window === 'undefined' || typeof fetch !== 'function') return null
  try {
    const wasmBytes = await fetch('/wasm-core/openaxe_core.wasm').then((r) =>
      r.ok ? r.arrayBuffer() : Promise.reject(new Error(`wasm fetch ${r.status}`)),
    )
    const wasmJsUrl = '/wasm-core/' + 'openaxe_core.js'
    type GlueModule = { default: (opts: Record<string, unknown>) => Promise<CaptureWasmModule> }
    // @ts-ignore - wasm-core is a generated Emscripten output, not a TS module
    const glue: GlueModule = await (import.meta.env.DEV
      ? Function('u', 'return import(u)')(wasmJsUrl)
      : import(/* @vite-ignore */ wasmJsUrl))
    const mod = await instantiateGuarded(glue.default, wasmBytes, CAPTURE_WASM_LOAD_TIMEOUT_MS)
    return typeof mod._openaxe_capture_analyze === 'function' ? mod : null
  } catch (e) {
    console.warn('[captureWasm] load failed, using TS fallback', e)
    return null
  }
}

export function ensureCaptureWasm(): Promise<CaptureWasmModule | null> {
  if (cachedModule) return Promise.resolve(cachedModule)
  if (!modulePromise) {
    modulePromise = loadCaptureWasmModule().then((m) => {
      cachedModule = m
      return m
    })
  }
  return modulePromise
}

function linearToDb(amp: number): number {
  if (amp <= 1e-6) return -120
  return Math.max(-120, 20 * Math.log10(amp))
}

/** Mirrors WriteCalibrationBursts in capture_align.cpp. */
function writeCalibrationBursts(buf: Float32Array, startIdx: number, sampleRate: number): void {
  const spacing = Math.floor(0.15 * sampleRate)
  const halfWidth = Math.max(8, Math.floor(0.004 * sampleRate))
  for (let b = 0; b < 3; b++) {
    const center = startIdx + b * spacing
    const polarity = b === 1 ? -1 : 1
    for (let off = -halfWidth; off <= halfWidth; off++) {
      const idx = center + off
      if (idx < 0 || idx >= buf.length) continue
      const x = off * 0.45
      const sinc = off === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)
      const win = 0.5 * (1 + Math.cos((Math.PI * off) / halfWidth))
      buf[idx] = buf[idx]! + polarity * 0.75 * sinc * win
    }
  }
}

/**
 * Mirrors RefTailSilence in capture_align.cpp: 0.7 s (max searched delay +
 * decay) from 3 s up, 0.2 s for shorter sweeps.
 */
function refTailSilence(sampleRate: number, total: number): number {
  return Math.floor(sampleRate * (total >= Math.floor(sampleRate * 3) ? 0.7 : 0.2))
}

/**
 * Whether `input` is our reference sweep: both calibration burst trains are
 * where the generator puts them. Mirrors FindReferenceBurstWindows in
 * capture_align.cpp.
 */
export function isReferenceSweep(input: Float32Array, sampleRate: number): boolean {
  const lead = Math.floor(sampleRate * 0.2)
  const tail = refTailSilence(sampleRate, input.length)
  const span = Math.floor(sampleRate * 0.4)
  if (input.length <= lead + tail + span * 2) return false
  const margin = Math.floor(sampleRate * 0.02)
  const len = Math.floor(sampleRate * 0.3) + 2 * margin
  const headStart = lead + Math.floor(sampleRate * 0.05) - margin
  const tailStart = input.length - tail - Math.floor(sampleRate * 0.35) - margin
  if (headStart < 0 || tailStart + len > input.length) return false
  const burst = new Float32Array(len)
  writeCalibrationBursts(burst, margin, sampleRate)
  const matches = (start: number) => {
    let dot = 0
    let ee = 0
    let eb = 0
    for (let i = 0; i < len; i++) {
      const x = input[start + i]!
      const b = burst[i]!
      dot += x * b
      ee += x * x
      eb += b * b
    }
    return ee > 1e-9 && dot / Math.sqrt(ee * eb) > 0.98
  }
  return matches(headStart) && matches(tailStart)
}

export function generateReferenceSweepFallback(
  sampleRate: number,
  durationSeconds: number,
): Float32Array {
  if (sampleRate <= 0 || durationSeconds <= 0) return new Float32Array(0)
  const total = Math.max(Math.floor(sampleRate), Math.round(sampleRate * durationSeconds))
  const buf = new Float32Array(total)

  const writeBursts = (startIdx: number) => writeCalibrationBursts(buf, startIdx, sampleRate)

  const leadSilence = Math.floor(sampleRate * 0.2)
  const tailSilence = refTailSilence(sampleRate, total)
  const burstSpan = Math.floor(sampleRate * 0.4)
  if (total > leadSilence + burstSpan) {
    writeBursts(leadSilence + Math.floor(sampleRate * 0.05))
  }
  if (total > leadSilence + tailSilence + burstSpan * 2) {
    writeBursts(total - tailSilence - Math.floor(sampleRate * 0.35))
  }

  const bodyStart = Math.min(total, leadSilence + burstSpan)
  const bodyEnd = Math.max(bodyStart, total - tailSilence - burstSpan)
  const bodyLen = bodyEnd - bodyStart
  if (bodyLen <= 0) return buf

  let rng = 0x5a17c93d >>> 0
  let pink0 = 0
  let pink1 = 0
  let pink2 = 0
  let phase = 0
  const chirpEnd = Math.floor(bodyLen / 4)
  const noiseEnd = Math.floor(bodyLen / 2)
  const roots = [82.41, 110.0, 146.83, 196.0, 246.94, 329.63, 98.0, 130.81]

  for (let i = 0; i < bodyLen; i++) {
    let sample = 0
    if (i < chirpEnd) {
      const u = i / Math.max(1, chirpEnd)
      const freq = 45 * Math.pow(12000 / 45, u)
      phase += (2 * Math.PI * freq) / sampleRate
      const env = Math.min(1, Math.min(i, chirpEnd - i) / (0.02 * sampleRate + 1))
      sample = 0.6 * env * Math.sin(phase)
    } else if (i < noiseEnd) {
      const u = (i - chirpEnd) / Math.max(1, noiseEnd - chirpEnd)
      rng ^= rng << 13
      rng ^= rng >>> 17
      rng ^= rng << 5
      const white = ((rng & 0xffffff) / 16777216) * 2 - 1
      pink0 = 0.99765 * pink0 + white * 0.099046
      pink1 = 0.963 * pink1 + white * 0.2965164
      pink2 = 0.57 * pink2 + white * 1.0526913
      const pink = (pink0 + pink1 + pink2 + white * 0.1848) * 0.14
      const gain = u < 0.33 ? 0.2 : u < 0.66 ? 0.5 : 0.85
      const edge = Math.min(1, Math.min(i - chirpEnd, noiseEnd - i) / (0.015 * sampleRate + 1))
      sample = pink * gain * edge
    } else {
      const local = i - noiseEnd
      const noteLen = Math.max(1, Math.floor(sampleRate * 0.35))
      const noteIdx = Math.floor(local / noteLen)
      const notePos = local % noteLen
      const tNote = notePos / sampleRate
      const f0 = roots[noteIdx % roots.length]!
      const vel = 0.25 + 0.65 * ((noteIdx % 4) / 3)
      const attack = Math.min(1, tNote / 0.006)
      const decay = Math.exp(-tNote * 5.2)
      const sig =
        0.52 * Math.sin(2 * Math.PI * f0 * tNote) +
        0.28 * Math.sin(2 * Math.PI * f0 * 1.498 * tNote) +
        0.18 * Math.sin(2 * Math.PI * f0 * 2.0 * tNote) +
        0.1 * Math.sin(2 * Math.PI * f0 * 3.0 * tNote)
      const fadeOut = Math.min(1, (bodyLen - i) / (0.02 * sampleRate + 1))
      sample = vel * attack * decay * sig * fadeOut
    }
    buf[bodyStart + i] = Math.max(-0.95, Math.min(0.95, sample))
  }

  return buf
}

function fftRadix2(re: Float64Array, im: Float64Array, inverse: boolean): void {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      const tr = re[i]!
      re[i] = re[j]!
      re[j] = tr
      const ti = im[i]!
      im[i] = im[j]!
      im[j] = ti
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((2 * Math.PI) / len) * (inverse ? -1 : 1)
    const wLenR = Math.cos(ang)
    const wLenI = Math.sin(ang)
    for (let i = 0; i < n; i += len) {
      let wr = 1
      let wi = 0
      const half = len >> 1
      for (let j = 0; j < half; j++) {
        const uR = re[i + j]!
        const uI = im[i + j]!
        const vR = re[i + j + half]! * wr - im[i + j + half]! * wi
        const vI = re[i + j + half]! * wi + im[i + j + half]! * wr
        re[i + j] = uR + vR
        im[i + j] = uI + vI
        re[i + j + half] = uR - vR
        im[i + j + half] = uI - vI
        const nextWr = wr * wLenR - wi * wLenI
        wi = wr * wLenI + wi * wLenR
        wr = nextWr
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] = re[i]! / n
      im[i] = im[i]! / n
    }
  }
}

export function analyzeCapturePairFallback(
  input: Float32Array,
  output: Float32Array,
  sampleRate: number,
  maxLagSamples = 0,
): CaptureAnalysisResult {
  const empty: CaptureAnalysisResult = {
    delaySamples: 0,
    endDelaySamples: 0,
    clockDriftSamples: 0,
    driftAnchorSamples: 0,
    driftSpanSamples: 0,
    referenceDetected: false,
    inputClippedSamples: 0,
    outputClippedSamples: 0,
    alignedLength: 0,
    polarityInverted: false,
    valid: false,
    delayMs: 0,
    peakCorrelation: 0,
    inputPeakDb: -120,
    outputPeakDb: -120,
    noiseFloorDb: -120,
    snrDb: 0,
    loudnessDb: -120,
  }
  if (input.length <= 64 || output.length <= 64 || sampleRate <= 0) return empty

  const minLen = Math.min(input.length, output.length)
  const maxLag =
    maxLagSamples > 0
      ? Math.min(maxLagSamples, minLen - 64)
      : Math.min(Math.floor(sampleRate * 0.25), Math.floor(minLen / 4))
  const winLen = Math.min(minLen, 65536)

  let fftSize = 1
  while (fftSize < winLen * 2) fftSize <<= 1

  const xr = new Float64Array(fftSize)
  const xi = new Float64Array(fftSize)
  const yr = new Float64Array(fftSize)
  const yi = new Float64Array(fftSize)
  const px = new Float64Array(winLen + 1)
  const py = new Float64Array(winLen + 1)
  for (let i = 0; i < winLen; i++) {
    const xv = input[i]!
    const yv = output[i]!
    xr[i] = xv
    yr[i] = yv
    px[i + 1] = px[i]! + xv * xv
    py[i + 1] = py[i]! + yv * yv
  }

  fftRadix2(xr, xi, false)
  fftRadix2(yr, yi, false)
  for (let i = 0; i < fftSize; i++) {
    // conj(X) * Y
    const cr = xr[i]! * yr[i]! + xi[i]! * yi[i]!
    const ci = xr[i]! * yi[i]! - xi[i]! * yr[i]!
    xr[i] = cr
    xi[i] = ci
  }
  fftRadix2(xr, xi, true)

  let bestLag = 0
  let bestSigned = 0
  let bestAbs = -1

  for (let lag = -maxLag; lag <= maxLag; lag++) {
    const xStart = Math.max(0, -lag)
    const yStart = Math.max(0, lag)
    const overlap = Math.min(winLen - xStart, winLen - yStart)
    if (overlap < 64) continue
    const ex = px[xStart + overlap]! - px[xStart]!
    const ey = py[yStart + overlap]! - py[yStart]!
    const denom = Math.sqrt(ex * ey)
    if (denom <= 1e-12) continue
    const bin = lag >= 0 ? lag : fftSize + lag
    const corr = xr[bin]! / denom
    if (Math.abs(corr) > bestAbs) {
      bestAbs = Math.abs(corr)
      bestLag = lag
      bestSigned = corr
    }
  }

  let inPeak = 0
  let inClip = 0
  for (let i = 0; i < input.length; i++) {
    const a = Math.abs(input[i]!)
    if (a > inPeak) inPeak = a
    if (a >= 0.999) inClip++
  }

  let outPeak = 0
  let outClip = 0
  let outSq = 0
  for (let i = 0; i < output.length; i++) {
    const v = output[i]!
    const a = Math.abs(v)
    if (a > outPeak) outPeak = a
    if (a >= 0.999) outClip++
    outSq += v * v
  }

  const block = Math.max(64, Math.floor(sampleRate * 0.05))
  const winDbs: number[] = []
  for (let pos = 0; pos + block <= output.length; pos += block) {
    let s = 0
    for (let i = 0; i < block; i++) {
      const v = output[pos + i]!
      s += v * v
    }
    winDbs.push(linearToDb(Math.sqrt(s / block)))
  }
  winDbs.sort((a, b) => a - b)
  const noiseFloorDb = winDbs.length > 0 ? winDbs[Math.floor((winDbs.length - 1) * 0.1)]! : -120
  const sigDb = winDbs.length > 0 ? winDbs[Math.floor((winDbs.length - 1) * 0.9)]! : -120
  const meanSq = outSq / Math.max(1, output.length)
  const loudnessDb = meanSq > 1e-12 ? Math.max(-120, -0.691 + 10 * Math.log10(meanSq)) : -120

  const alignedLength =
    bestLag >= 0
      ? Math.max(0, Math.min(input.length, output.length - bestLag))
      : Math.max(0, Math.min(input.length + bestLag, output.length))

  return {
    delaySamples: bestLag,
    endDelaySamples: bestLag,
    clockDriftSamples: 0,
    driftAnchorSamples: 0,
    driftSpanSamples: 0,
    referenceDetected: isReferenceSweep(input, sampleRate),
    inputClippedSamples: inClip,
    outputClippedSamples: outClip,
    alignedLength,
    polarityInverted: bestSigned < 0,
    valid: alignedLength > 0,
    delayMs: (bestLag * 1000) / sampleRate,
    peakCorrelation: Math.min(1, Math.abs(bestSigned)),
    inputPeakDb: linearToDb(inPeak),
    outputPeakDb: linearToDb(outPeak),
    noiseFloorDb,
    snrDb: Math.max(0, sigDb - noiseFloorDb),
    loudnessDb,
  }
}

export async function analyzeCapturePair(
  input: Float32Array,
  output: Float32Array,
  sampleRate: number,
  maxLagSamples = 0,
): Promise<CaptureAnalysisResult> {
  const mod = await ensureCaptureWasm()
  if (!mod) {
    return analyzeCapturePairFallback(input, output, sampleRate, maxLagSamples)
  }

  const inPtr = mod._malloc(input.length * 4)
  const outPtr = mod._malloc(output.length * 4)
  const resPtr = mod._malloc(128)
  if (!inPtr || !outPtr || !resPtr) {
    if (inPtr) mod._free(inPtr)
    if (outPtr) mod._free(outPtr)
    if (resPtr) mod._free(resPtr)
    return analyzeCapturePairFallback(input, output, sampleRate, maxLagSamples)
  }

  try {
    mod.HEAPF32.set(input, inPtr >> 2)
    mod.HEAPF32.set(output, outPtr >> 2)
    mod._openaxe_capture_analyze(
      inPtr,
      input.length,
      outPtr,
      output.length,
      sampleRate,
      maxLagSamples,
      resPtr,
    )
    const i32 = resPtr >> 2
    const f32 = resPtr >> 2
    return {
      delaySamples: mod.HEAP32[i32]!,
      endDelaySamples: mod.HEAP32[i32 + 1]!,
      clockDriftSamples: mod.HEAP32[i32 + 2]!,
      inputClippedSamples: mod.HEAP32[i32 + 3]!,
      outputClippedSamples: mod.HEAP32[i32 + 4]!,
      alignedLength: mod.HEAP32[i32 + 5]!,
      polarityInverted: mod.HEAP32[i32 + 6] !== 0,
      valid: mod.HEAP32[i32 + 7] !== 0,
      delayMs: mod.HEAPF32[f32 + 8]!,
      peakCorrelation: mod.HEAPF32[f32 + 9]!,
      inputPeakDb: mod.HEAPF32[f32 + 10]!,
      outputPeakDb: mod.HEAPF32[f32 + 11]!,
      noiseFloorDb: mod.HEAPF32[f32 + 12]!,
      snrDb: mod.HEAPF32[f32 + 13]!,
      loudnessDb: mod.HEAPF32[f32 + 14]!,
      driftAnchorSamples: mod.HEAP32[i32 + 15]!,
      driftSpanSamples: mod.HEAP32[i32 + 16]!,
      referenceDetected: mod.HEAP32[i32 + 17] !== 0,
    }
  } finally {
    mod._free(inPtr)
    mod._free(outPtr)
    mod._free(resPtr)
  }
}

export async function generateReferenceSweep(
  sampleRate = 48000,
  durationSeconds = 18,
): Promise<Float32Array> {
  const mod = await ensureCaptureWasm()
  if (!mod) {
    return generateReferenceSweepFallback(sampleRate, durationSeconds)
  }
  const needed = mod._openaxe_capture_generate_reference(sampleRate, durationSeconds, 0, 0)
  if (needed <= 0) return new Float32Array(0)
  const ptr = mod._malloc(needed * 4)
  if (!ptr) return generateReferenceSweepFallback(sampleRate, durationSeconds)
  try {
    const written = mod._openaxe_capture_generate_reference(
      sampleRate,
      durationSeconds,
      ptr,
      needed,
    )
    return new Float32Array(mod.HEAPF32.buffer, ptr, written).slice()
  } finally {
    mod._free(ptr)
  }
}

/**
 * Short hardware-check probe tone from the core (single source of truth with
 * the desktop shell); falls back to the TS port when the WASM is unavailable
 * or predates `openaxe_capture_generate_probe`.
 */
export async function generateProbeSignal(sampleRate = 48000, durationSeconds = 0.7) {
  const mod = await ensureCaptureWasm()
  if (!mod || typeof mod._openaxe_capture_generate_probe !== 'function') {
    return generateProbeTone(sampleRate, durationSeconds)
  }
  const needed = mod._openaxe_capture_generate_probe(sampleRate, durationSeconds, 0, 0)
  if (needed <= 0) return new Float32Array(0)
  const ptr = mod._malloc(needed * 4)
  if (!ptr) return generateProbeTone(sampleRate, durationSeconds)
  try {
    const written = mod._openaxe_capture_generate_probe(sampleRate, durationSeconds, ptr, needed)
    return new Float32Array(mod.HEAPF32.buffer, ptr, written).slice()
  } finally {
    mod._free(ptr)
  }
}

/**
 * Delay to remove by default. On our reference sweep, the measured onset.
 * On any other pair, none: a cross-correlation peak through an amp and cab
 * sits after the sound's onset, and removing it moves the target ahead of
 * the input, which a causal model can't learn (on a DI/amp song pair, 0
 * trained best and the measured +74 noticeably worse). The model's receptive
 * field (~85 ms) absorbs the latency instead, as NAM's trainer does when it
 * isn't given one.
 */
export function autoDelaySamples(
  analysis: Pick<CaptureAnalysisResult, 'delaySamples' | 'referenceDetected'>,
): number {
  return analysis.referenceDetected ? analysis.delaySamples : 0
}

/** Linear clock drift to undo: see CaptureAnalysisResult.driftAnchorSamples. */
export interface ClockDriftCorrection {
  driftSamples: number
  anchorSamples: number
  spanSamples: number
}

/** Below this much drift over the measured span, correction isn't worth resampling. */
export const MIN_CORRECTABLE_DRIFT_SAMPLES = 1

const SINC_HALF_TAPS = 16

/** Band-limited read of `buf` at fractional position `pos` (Blackman-windowed sinc). */
function readFractional(buf: Float32Array, pos: number): number {
  const base = Math.floor(pos)
  const frac = pos - base
  if (frac < 1e-9) return buf[base] ?? 0
  let acc = 0
  let norm = 0
  for (let k = -SINC_HALF_TAPS + 1; k <= SINC_HALF_TAPS; k++) {
    const idx = base + k
    const x = k - frac
    const sinc = Math.sin(Math.PI * x) / (Math.PI * x)
    const w = (x + SINC_HALF_TAPS) / (2 * SINC_HALF_TAPS)
    const win = 0.42 - 0.5 * Math.cos(2 * Math.PI * w) + 0.08 * Math.cos(4 * Math.PI * w)
    const c = sinc * win
    norm += c
    if (idx >= 0 && idx < buf.length) acc += buf[idx]! * c
  }
  return acc / norm
}

/**
 * Pairs input[i] with output[i] for training: shifts by `delaySamples`,
 * optionally flips polarity, and, given a measured clock drift, stretches
 * the output so the lag stays constant across the whole take (an interface
 * whose DAC and ADC clocks differ slowly slides out of alignment; NAM can't
 * learn a moving delay).
 */
export function applyCaptureAlignment(
  input: Float32Array,
  output: Float32Array,
  delaySamples: number,
  invertPolarity: boolean,
  drift?: ClockDriftCorrection | null,
): { input: Float32Array; output: Float32Array } {
  const inStart = delaySamples < 0 ? -delaySamples : 0
  const outStart = delaySamples >= 0 ? delaySamples : 0
  if (inStart >= input.length || outStart >= output.length) {
    return { input: new Float32Array(0), output: new Float32Array(0) }
  }
  const sign = invertPolarity ? -1 : 1
  const rate =
    drift && drift.spanSamples > 0 && Math.abs(drift.driftSamples) >= MIN_CORRECTABLE_DRIFT_SAMPLES
      ? drift.driftSamples / drift.spanSamples
      : 0

  if (rate === 0) {
    const len = Math.min(input.length - inStart, output.length - outStart)
    const alignedIn = input.slice(inStart, inStart + len)
    const alignedOut = new Float32Array(len)
    for (let i = 0; i < len; i++) alignedOut[i] = sign * output[outStart + i]!
    return { input: alignedIn, output: alignedOut }
  }

  // Output position for input index j: j + delay + rate * (j - anchor).
  const anchor = drift!.anchorSamples
  const outPos = (j: number) => j + delaySamples + rate * (j - anchor)
  let len = input.length - inStart
  while (len > 0 && outPos(inStart + len - 1) > output.length - 1) len--
  let first = 0
  while (first < len && outPos(inStart + first) < 0) first++
  const alignedIn = input.slice(inStart + first, inStart + len)
  const alignedOut = new Float32Array(alignedIn.length)
  for (let i = 0; i < alignedOut.length; i++) {
    alignedOut[i] = sign * readFractional(output, outPos(inStart + first + i))
  }
  return { input: alignedIn, output: alignedOut }
}

/** The drift correction an analysis asks for, or null when there's none to apply. */
export function driftCorrectionFor(
  analysis: Pick<
    CaptureAnalysisResult,
    'clockDriftSamples' | 'driftAnchorSamples' | 'driftSpanSamples'
  > | null,
): ClockDriftCorrection | null {
  if (
    !analysis ||
    analysis.driftSpanSamples <= 0 ||
    Math.abs(analysis.clockDriftSamples) < MIN_CORRECTABLE_DRIFT_SAMPLES
  ) {
    return null
  }
  return {
    driftSamples: analysis.clockDriftSamples,
    anchorSamples: analysis.driftAnchorSamples,
    spanSamples: analysis.driftSpanSamples,
  }
}

/**
 * Generates a realistic synthetic dry/wet capture pair with a known +96 sample
 * round-trip delay so users can test alignment and training immediately.
 */
export async function createSyntheticDemoPair(
  sampleRate = 48000,
  durationSeconds = 3.0,
): Promise<{ input: Float32Array; output: Float32Array; sampleRate: number }> {
  const input = await generateReferenceSweep(sampleRate, durationSeconds)
  const wet = new Float32Array(input.length)
  let lp = 0
  let hpPrevIn = 0
  let hpPrevOut = 0
  for (let i = 0; i < input.length; i++) {
    const x = input[i]!
    // Subtle coupling high-pass + warm asymmetric tube saturation + cabinet-style lowpass
    const hp = 0.995 * (hpPrevOut + x - hpPrevIn)
    hpPrevIn = x
    hpPrevOut = hp
    const driven = 0.68 * Math.tanh(2.4 * hp + 0.08) - 0.68 * Math.tanh(0.08)
    lp = 0.72 * lp + 0.28 * driven
    wet[i] = lp
  }

  const delay = 96
  const output = new Float32Array(input.length)
  for (let i = delay; i < output.length; i++) {
    output[i] = wet[i - delay]!
  }
  return { input, output, sampleRate }
}
