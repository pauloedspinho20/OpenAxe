import {
  DEFAULT_BATCH_CHUNKS,
  assertFiniteAudio,
  checkEpochFinite,
  computeEsrAndDcLoss,
  computeLossDenominator,
  epochWindowStarts,
  forwardWaveNetCpu,
  assertCheckpointFits,
  initWaveNetWeights,
  jointReceptiveField,
  spectralLossWeight,
  planTrainingWindows,
  widestConfig,
  type TrainOptions,
  type TrainResult,
} from './cpuTrainer'
import { splitTrainVal } from './dataSplit'
import { mrstftLoss } from './mrstft'
import {
  computeWaveNetWeightLayout,
  headKernelSize,
  layerKernelSize,
  type WaveNetConfig,
} from './wavenetConfig'
import {
  ADAM_STEP_WGSL,
  ADD_INTO_WGSL,
  CONV1X1_BWD_DATA_WGSL,
  CONV1X1_BWD_WEIGHT_WGSL,
  CONV1X1_FWD_WGSL,
  GRAD_NORM_STAGE1_WGSL,
  GRAD_NORM_STAGE2_WGSL,
  LOSS_GRAD_WGSL,
  LOSS_REDUCE_STAGE1_WGSL,
  LOSS_REDUCE_STAGE2_WGSL,
  WAVENET_LAYER_BWD_DATA_WGSL,
  WAVENET_LAYER_BWD_WEIGHT_WGSL,
  WAVENET_LAYER_DZ_WGSL,
  WAVENET_LAYER_FWD_WGSL,
} from './wgslShaders'

export async function isWebGpuAvailable(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !('gpu' in navigator) || !navigator.gpu) {
    return false
  }
  try {
    const adapter = await navigator.gpu.requestAdapter()
    return adapter !== null
  } catch {
    return false
  }
}

function ceilDiv(a: number, b: number): number {
  return Math.ceil(a / b)
}

function createUniformBuffer(device: GPUDevice, data: Uint32Array | Float32Array): GPUBuffer {
  const byteSize = Math.max(16, Math.ceil(data.byteLength / 16) * 16)
  const buf = device.createBuffer({
    size: byteSize,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  })
  device.queue.writeBuffer(buf, 0, data.buffer, data.byteOffset, data.byteLength)
  return buf
}

function makeU32Uniform(values: number[]): Uint32Array {
  return new Uint32Array(values)
}

function createMulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface DispatchOp {
  pipeline: GPUComputePipeline
  bindGroup: GPUBindGroup
  workgroups: number
}

interface ArrayGpuBuffers {
  layerStates: GPUBuffer[] // [0] = rechannelOut, [l+1] = after layer l
  layerActs: GPUBuffer[]
  headAcc: GPUBuffer
  headOut: GPUBuffer
}

/** One network on the GPU: its own weights, Adam state, activations and pre-built dispatches. */
interface GpuModel {
  config: WaveNetConfig
  totalParams: number
  headScaleOffset: number
  paramBytes: number
  weightsBuf: GPUBuffer
  gradsBuf: GPUBuffer
  arrayGpu: ArrayGpuBuffers[]
  /** Forward dispatches, grouped per layer array (a headAcc copy separates arrays). */
  forwardPasses: DispatchOp[][]
  lossOps: DispatchOp[]
  lossU3: GPUBuffer
  arrayBackwardPasses: Array<{
    ops: DispatchOp[]
    copyDHeadTo?: { src: GPUBuffer; dst: GPUBuffer; bytes: number }
  }>
  normOps: DispatchOp[]
  adamOp: DispatchOp
  adamUniformBuf: GPUBuffer
  epochAccBuf: GPUBuffer
  lossReadbackBuf: GPUBuffer
  weightsReadbackBuf: GPUBuffer
  /** Adam moments, and their readback for checkpoints (only when checkpointing). */
  mBuf: GPUBuffer
  vBuf: GPUBuffer
  momentsReadbackBuf: GPUBuffer | null
  /** MRSTFT: the output read back each window, and the CPU gradient added into dHead. */
  headReadbackBuf: GPUBuffer | null
  spectralGradBuf: GPUBuffer | null
  addSpectralOp: DispatchOp | null
  latestWeights: Float32Array
  latestM: Float32Array
  latestV: Float32Array
  bestWeights: Float32Array
  bestValEsr: number
  finalTrainEsr: number
  lastValEsr: number
}

export async function trainWaveNetWebGpu(options: TrainOptions): Promise<TrainResult> {
  if (typeof navigator === 'undefined' || !navigator.gpu) {
    throw new Error('WebGPU is not available in this environment')
  }
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
  if (!adapter) {
    throw new Error('No WebGPU adapter found')
  }

  const device = await adapter.requestDevice()
  const allocatedBuffers: GPUBuffer[] = []
  const track = <T extends GPUBuffer>(b: T): T => {
    allocatedBuffers.push(b)
    return b
  }

  try {
    const {
      config,
      companions = [],
      input,
      target,
      epochs,
      learningRate = 0.004,
      dcLossWeight = 0.001,
      chunkSize = 4096,
      batchChunksPerStep = DEFAULT_BATCH_CHUNKS,
      mrstftWeight = 0,
      signal,
      stopSignal,
      resumeFrom,
      onCheckpoint,
      onProgress,
    } = options

    const allConfigs = [config, ...companions]
    if (resumeFrom) assertCheckpointFits(resumeFrom, allConfigs)
    const rf = jointReceptiveField(allConfigs)
    const { trainIn, trainOut, valIn, valOut, validationOverlapsTraining } = splitTrainVal(
      input,
      target,
      rf,
    )

    const trainLen = trainIn.length
    const {
      warmup,
      effectiveChunk,
      windowTotal: T,
      evalStart,
    } = planTrainingWindows(widestConfig(allConfigs), trainLen, chunkSize)
    assertFiniteAudio(input, target)
    const N_eval = Math.max(1, T - evalStart)
    const lossDenom = computeLossDenominator(trainOut, N_eval)
    const spectralWeight = spectralLossWeight(mrstftWeight, lossDenom, N_eval)
    const batchSize = Math.max(1, Math.floor(batchChunksPerStep))

    // ── Compile compute pipelines ────────────────────────────────────────
    const mkPipeline = (code: string) =>
      device.createComputePipeline({
        layout: 'auto',
        compute: {
          module: device.createShaderModule({ code }),
          entryPoint: 'main',
        },
      })

    // A WGSL error does not throw: it only invalidates the pipeline, and every
    // dispatch on it is then silently skipped. Catch it here so a broken shader
    // fails the job (and `auto` falls back to the CPU trainer) instead of
    // "training" for every epoch without changing a weight.
    device.pushErrorScope('validation')
    const conv1x1FwdPipe = mkPipeline(CONV1X1_FWD_WGSL)
    const layerFwdPipe = mkPipeline(WAVENET_LAYER_FWD_WGSL)
    const lossStage1Pipe = mkPipeline(LOSS_REDUCE_STAGE1_WGSL)
    const lossStage2Pipe = mkPipeline(LOSS_REDUCE_STAGE2_WGSL)
    const lossGradPipe = mkPipeline(LOSS_GRAD_WGSL)
    const conv1x1BwdDataPipe = mkPipeline(CONV1X1_BWD_DATA_WGSL)
    const conv1x1BwdWeightPipe = mkPipeline(CONV1X1_BWD_WEIGHT_WGSL)
    const layerDzPipe = mkPipeline(WAVENET_LAYER_DZ_WGSL)
    const layerBwdDataPipe = mkPipeline(WAVENET_LAYER_BWD_DATA_WGSL)
    const layerBwdWeightPipe = mkPipeline(WAVENET_LAYER_BWD_WEIGHT_WGSL)
    const gradNormStage1Pipe = mkPipeline(GRAD_NORM_STAGE1_WGSL)
    const gradNormStage2Pipe = mkPipeline(GRAD_NORM_STAGE2_WGSL)
    const adamStepPipe = mkPipeline(ADAM_STEP_WGSL)
    const addIntoPipe = mkPipeline(ADD_INTO_WGSL)
    const pipelineError = await device.popErrorScope()
    if (pipelineError) {
      throw new Error(`WebGPU trainer shaders failed to compile: ${pipelineError.message}`)
    }

    const storageBuf = (bytes: number, extra = 0) =>
      track(
        device.createBuffer({
          size: Math.max(16, bytes),
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | extra,
        }),
      )
    const uniform = (values: number[]) => track(createUniformBuffer(device, makeU32Uniform(values)))
    const mkBg = (pipe: GPUComputePipeline, entries: GPUBuffer[]) =>
      device.createBindGroup({
        layout: pipe.getBindGroupLayout(0),
        entries: entries.map((buffer, binding) => ({
          binding,
          resource: { buffer },
        })),
      })

    // ── Buffers shared by every network ───────────────────────────────────
    // The input/target window, and scratch the networks use one after another
    // within a submit (passes in one encoder run in order).
    const inputBuf = storageBuf(T * 4)
    const targetBuf = storageBuf(T * 4)

    let maxCh = 1
    let maxParams = 1
    for (const cfg of allConfigs) {
      for (const arr of cfg.layers) {
        maxCh = Math.max(maxCh, arr.channels, arr.head_size, arr.input_size)
      }
      maxParams = Math.max(maxParams, computeWaveNetWeightLayout(cfg).totalParams)
    }
    const scratchBytes = maxCh * T * 4
    const dummyZeroBuf = storageBuf(scratchBytes)
    const dHeadBufA = storageBuf(scratchBytes)
    const dHeadBufB = storageBuf(scratchBytes)
    // Copied into the next array's dHead between backward passes: needs COPY_SRC.
    const dHeadAccBuf = storageBuf(scratchBytes, GPUBufferUsage.COPY_SRC)
    const dXBufA = storageBuf(scratchBytes)
    const dXBufB = storageBuf(scratchBytes)
    const dActBuf = storageBuf(scratchBytes)
    const dZBuf = storageBuf(scratchBytes)

    const lossNumGroups = ceilDiv(N_eval, 256)
    const lossPartialBuf = storageBuf(lossNumGroups * 16)
    const lossScalarsBuf = storageBuf(16, GPUBufferUsage.COPY_SRC)
    const normNumGroupsMax = ceilDiv(maxParams, 256)
    const normPartialBuf = storageBuf(normNumGroupsMax * 4)
    const normScalarBuf = storageBuf(16)

    // ── Per-network buffers and dispatches ────────────────────────────────
    const upload = (buf: GPUBuffer, data: Float32Array) =>
      device.queue.writeBuffer(buf, 0, data.buffer, data.byteOffset, data.byteLength)

    const buildModel = (cfg: WaveNetConfig, index: number): GpuModel => {
      const layout = computeWaveNetWeightLayout(cfg)
      const paramBytes = layout.totalParams * 4
      const saved = resumeFrom?.models[index]
      const initW = saved ? new Float32Array(saved.weights) : initWaveNetWeights(cfg, 42)
      const weightsBuf = storageBuf(paramBytes, GPUBufferUsage.COPY_SRC)
      upload(weightsBuf, initW)
      const gradsBuf = storageBuf(paramBytes)
      const mBuf = storageBuf(paramBytes, GPUBufferUsage.COPY_SRC)
      const vBuf = storageBuf(paramBytes, GPUBufferUsage.COPY_SRC)
      if (saved) {
        upload(mBuf, saved.m)
        upload(vBuf, saved.v)
      }

      const arrayGpu: ArrayGpuBuffers[] = cfg.layers.map((arr) => {
        const layerStates: GPUBuffer[] = [storageBuf(arr.channels * T * 4)]
        const layerActs: GPUBuffer[] = []
        for (let l = 0; l < arr.dilations.length; l++) {
          layerActs.push(storageBuf(arr.channels * T * 4))
          layerStates.push(storageBuf(arr.channels * T * 4))
        }
        const headAcc = storageBuf(arr.channels * T * 4)
        const headOut = storageBuf(arr.head_size * T * 4, GPUBufferUsage.COPY_SRC)
        return { layerStates, layerActs, headAcc, headOut }
      })

      // Forward
      const forwardPasses: DispatchOp[][] = []
      for (let a = 0; a < cfg.layers.length; a++) {
        const arr = cfg.layers[a]!
        const arrLayout = layout.arrays[a]!
        const gpu = arrayGpu[a]!
        const ops: DispatchOp[] = []
        const arrInBuf =
          a === 0 ? inputBuf : arrayGpu[a - 1]!.layerStates[cfg.layers[a - 1]!.dilations.length]!
        const actCode = arr.activation === 'LeakyReLU' ? 1 : 0

        // 1. Rechannel forward
        ops.push({
          pipeline: conv1x1FwdPipe,
          bindGroup: mkBg(conv1x1FwdPipe, [
            uniform([arr.input_size, arr.channels, T, 0, arrLayout.rechannelWeight, 0, 0, 1]),
            arrInBuf,
            weightsBuf,
            dummyZeroBuf,
            gpu.layerStates[0]!,
          ]),
          workgroups: ceilDiv(arr.channels * T, 256),
        })

        // 2. Layers forward
        for (let l = 0; l < arr.dilations.length; l++) {
          const layerLayout = arrLayout.layers[l]!
          ops.push({
            pipeline: layerFwdPipe,
            bindGroup: mkBg(layerFwdPipe, [
              uniform([
                arr.channels,
                layerKernelSize(arr, l),
                arr.dilations[l]!,
                T,
                layerLayout.convWeight,
                layerLayout.convBias,
                layerLayout.inputMixinWeight,
                actCode,
              ]),
              gpu.layerStates[l]!,
              inputBuf,
              weightsBuf,
              gpu.layerActs[l]!,
              gpu.headAcc,
            ]),
            workgroups: ceilDiv(arr.channels * T, 256),
          })
          ops.push({
            pipeline: conv1x1FwdPipe,
            bindGroup: mkBg(conv1x1FwdPipe, [
              uniform([
                arr.channels,
                arr.channels,
                T,
                1,
                layerLayout.layer1x1Weight,
                layerLayout.layer1x1Bias,
                1,
                1,
              ]),
              gpu.layerActs[l]!,
              weightsBuf,
              gpu.layerStates[l]!,
              gpu.layerStates[l + 1]!,
            ]),
            workgroups: ceilDiv(arr.channels * T, 256),
          })
        }

        // 3. Head conv forward (K taps; 1 for A1)
        ops.push({
          pipeline: conv1x1FwdPipe,
          bindGroup: mkBg(conv1x1FwdPipe, [
            uniform([
              arr.channels,
              arr.head_size,
              T,
              arr.head_bias ? 1 : 0,
              arrLayout.headRechannelWeight,
              arrLayout.headRechannelBias,
              0,
              headKernelSize(arr),
            ]),
            gpu.headAcc,
            weightsBuf,
            dummyZeroBuf,
            gpu.headOut,
          ]),
          workgroups: ceilDiv(arr.head_size * T, 256),
        })
        forwardPasses.push(ops)
      }

      // Loss & output gradient
      const epochAccBuf = storageBuf(16, GPUBufferUsage.COPY_SRC)
      const lastHeadOut = arrayGpu[arrayGpu.length - 1]!.headOut
      const spectralGradBuf = spectralWeight > 0 ? storageBuf(T * 4) : null
      const addSpectralOp: DispatchOp | null = spectralGradBuf
        ? {
            pipeline: addIntoPipe,
            bindGroup: mkBg(addIntoPipe, [uniform([T, 0, 0, 0]), spectralGradBuf, dHeadBufA]),
            workgroups: ceilDiv(T, 256),
          }
        : null
      const lossU1Buf = new ArrayBuffer(16)
      new Uint32Array(lossU1Buf, 0, 2).set([T, evalStart])
      new Float32Array(lossU1Buf, 8, 2).set([cfg.head_scale, dcLossWeight])
      const lossU1 = track(createUniformBuffer(device, new Uint32Array(lossU1Buf)))

      const lossU2Buf = new ArrayBuffer(32)
      new Uint32Array(lossU2Buf, 0, 2).set([lossNumGroups, N_eval])
      new Float32Array(lossU2Buf, 8, 3).set([cfg.head_scale, dcLossWeight, lossDenom])
      const lossU2 = track(createUniformBuffer(device, new Uint32Array(lossU2Buf)))

      const lossU3Buf = new ArrayBuffer(32)
      new Uint32Array(lossU3Buf, 0, 2).set([T, evalStart])
      new Float32Array(lossU3Buf, 8, 2).set([cfg.head_scale, dcLossWeight])
      new Uint32Array(lossU3Buf, 16, 4).set([N_eval, 0, 0, 0])
      // gradScale is set per batch (1 / windows in that batch) in the training loop.
      new Float32Array(lossU3Buf, 20, 1).set([1 / batchSize])
      const lossU3 = track(createUniformBuffer(device, new Uint32Array(lossU3Buf)))

      const lossOps: DispatchOp[] = [
        {
          pipeline: lossStage1Pipe,
          bindGroup: mkBg(lossStage1Pipe, [lossU1, lastHeadOut, targetBuf, lossPartialBuf]),
          workgroups: lossNumGroups,
        },
        {
          pipeline: lossStage2Pipe,
          bindGroup: mkBg(lossStage2Pipe, [lossU2, lossPartialBuf, lossScalarsBuf, epochAccBuf]),
          workgroups: 1,
        },
        {
          pipeline: lossGradPipe,
          bindGroup: mkBg(lossGradPipe, [
            lossU3,
            lastHeadOut,
            targetBuf,
            lossScalarsBuf,
            dHeadBufA,
          ]),
          workgroups: ceilDiv(T, 256),
        },
      ]

      // Backward, per array (a dHead copy between arrays)
      const arrayBackwardPasses: GpuModel['arrayBackwardPasses'] = []
      {
        let dHeadIn = dHeadBufA
        let dXIn = dXBufA
        let dXAlt = dXBufB

        for (let a = cfg.layers.length - 1; a >= 0; a--) {
          const arr = cfg.layers[a]!
          const arrLayout = layout.arrays[a]!
          const gpu = arrayGpu[a]!
          const ops: DispatchOp[] = []
          const HK = headKernelSize(arr)

          ops.push({
            pipeline: conv1x1BwdWeightPipe,
            bindGroup: mkBg(conv1x1BwdWeightPipe, [
              uniform([
                arr.channels,
                arr.head_size,
                T,
                arr.head_bias ? 1 : 0,
                arrLayout.headRechannelWeight,
                arrLayout.headRechannelBias,
                HK,
                0,
              ]),
              dHeadIn,
              gpu.headAcc,
              gradsBuf,
            ]),
            workgroups: arr.head_size * arr.channels * HK + (arr.head_bias ? arr.head_size : 0),
          })
          ops.push({
            pipeline: conv1x1BwdDataPipe,
            bindGroup: mkBg(conv1x1BwdDataPipe, [
              uniform([arr.channels, arr.head_size, T, arrLayout.headRechannelWeight, 0, HK, 0, 0]),
              dHeadIn,
              weightsBuf,
              dummyZeroBuf,
              dHeadAccBuf,
            ]),
            workgroups: ceilDiv(arr.channels * T, 256),
          })

          for (let l = arr.dilations.length - 1; l >= 0; l--) {
            const layerLayout = arrLayout.layers[l]!
            const K = layerKernelSize(arr, l)

            ops.push({
              pipeline: conv1x1BwdWeightPipe,
              bindGroup: mkBg(conv1x1BwdWeightPipe, [
                uniform([
                  arr.channels,
                  arr.channels,
                  T,
                  1,
                  layerLayout.layer1x1Weight,
                  layerLayout.layer1x1Bias,
                  1,
                  0,
                ]),
                dXIn,
                gpu.layerActs[l]!,
                gradsBuf,
              ]),
              workgroups: arr.channels * arr.channels + arr.channels,
            })
            ops.push({
              pipeline: conv1x1BwdDataPipe,
              bindGroup: mkBg(conv1x1BwdDataPipe, [
                uniform([arr.channels, arr.channels, T, layerLayout.layer1x1Weight, 1, 1, 0, 0]),
                dXIn,
                weightsBuf,
                dHeadAccBuf,
                dActBuf,
              ]),
              workgroups: ceilDiv(arr.channels * T, 256),
            })
            ops.push({
              pipeline: layerDzPipe,
              bindGroup: mkBg(layerDzPipe, [
                uniform([arr.channels * T, arr.activation === 'LeakyReLU' ? 1 : 0, 0, 0]),
                dActBuf,
                gpu.layerActs[l]!,
                dZBuf,
              ]),
              workgroups: ceilDiv(arr.channels * T, 256),
            })
            ops.push({
              pipeline: layerBwdWeightPipe,
              bindGroup: mkBg(layerBwdWeightPipe, [
                uniform([
                  arr.channels,
                  K,
                  arr.dilations[l]!,
                  T,
                  layerLayout.convWeight,
                  layerLayout.convBias,
                  layerLayout.inputMixinWeight,
                  0,
                ]),
                dZBuf,
                gpu.layerStates[l]!,
                inputBuf,
                gradsBuf,
              ]),
              workgroups: arr.channels * arr.channels * K + 2 * arr.channels,
            })
            ops.push({
              pipeline: layerBwdDataPipe,
              bindGroup: mkBg(layerBwdDataPipe, [
                uniform([arr.channels, K, arr.dilations[l]!, T, layerLayout.convWeight, 0, 0, 0]),
                dZBuf,
                dXIn,
                weightsBuf,
                dXAlt,
              ]),
              workgroups: ceilDiv(arr.channels * T, 256),
            })

            const tmp = dXIn
            dXIn = dXAlt
            dXAlt = tmp
          }

          const arrInBuf =
            a === 0 ? inputBuf : arrayGpu[a - 1]!.layerStates[cfg.layers[a - 1]!.dilations.length]!
          ops.push({
            pipeline: conv1x1BwdWeightPipe,
            bindGroup: mkBg(conv1x1BwdWeightPipe, [
              uniform([arr.input_size, arr.channels, T, 0, arrLayout.rechannelWeight, 0, 1, 0]),
              dXIn,
              arrInBuf,
              gradsBuf,
            ]),
            workgroups: arr.channels * arr.input_size,
          })

          if (a > 0) {
            ops.push({
              pipeline: conv1x1BwdDataPipe,
              bindGroup: mkBg(conv1x1BwdDataPipe, [
                uniform([arr.input_size, arr.channels, T, arrLayout.rechannelWeight, 0, 1, 0, 0]),
                dXIn,
                weightsBuf,
                dummyZeroBuf,
                dXAlt,
              ]),
              workgroups: ceilDiv(arr.input_size * T, 256),
            })
            const tmp = dXIn
            dXIn = dXAlt
            dXAlt = tmp

            const nextDHead = dHeadIn === dHeadBufA ? dHeadBufB : dHeadBufA
            arrayBackwardPasses.push({
              ops,
              copyDHeadTo: { src: dHeadAccBuf, dst: nextDHead, bytes: arr.channels * T * 4 },
            })
            dHeadIn = nextDHead
          } else {
            arrayBackwardPasses.push({ ops })
          }
        }
      }

      // Norm + Adam
      const normNumGroups = ceilDiv(layout.totalParams, 256)
      const adamUniformBuf = track(
        device.createBuffer({
          size: 32,
          usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        }),
      )
      const normOps: DispatchOp[] = [
        {
          pipeline: gradNormStage1Pipe,
          bindGroup: mkBg(gradNormStage1Pipe, [
            uniform([layout.totalParams, layout.headScaleOffset, 0, 0]),
            gradsBuf,
            normPartialBuf,
          ]),
          workgroups: normNumGroups,
        },
        {
          pipeline: gradNormStage2Pipe,
          bindGroup: mkBg(gradNormStage2Pipe, [
            uniform([normNumGroups, 0, 0, 0]),
            normPartialBuf,
            normScalarBuf,
          ]),
          workgroups: 1,
        },
      ]
      const adamOp: DispatchOp = {
        pipeline: adamStepPipe,
        bindGroup: mkBg(adamStepPipe, [
          adamUniformBuf,
          weightsBuf,
          gradsBuf,
          mBuf,
          vBuf,
          normScalarBuf,
        ]),
        workgroups: ceilDiv(layout.totalParams, 256),
      }

      return {
        config: cfg,
        totalParams: layout.totalParams,
        headScaleOffset: layout.headScaleOffset,
        paramBytes,
        weightsBuf,
        gradsBuf,
        arrayGpu,
        forwardPasses,
        lossOps,
        lossU3,
        arrayBackwardPasses,
        normOps,
        adamOp,
        adamUniformBuf,
        epochAccBuf,
        lossReadbackBuf: track(
          device.createBuffer({
            size: 16,
            usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
          }),
        ),
        weightsReadbackBuf: track(
          device.createBuffer({
            size: paramBytes,
            usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
          }),
        ),
        mBuf,
        vBuf,
        momentsReadbackBuf: onCheckpoint
          ? track(
              device.createBuffer({
                size: paramBytes * 2,
                usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
              }),
            )
          : null,
        headReadbackBuf: spectralGradBuf
          ? track(
              device.createBuffer({
                size: T * 4,
                usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
              }),
            )
          : null,
        spectralGradBuf,
        addSpectralOp,
        latestWeights: new Float32Array(initW),
        latestM: new Float32Array(layout.totalParams),
        latestV: new Float32Array(layout.totalParams),
        bestWeights: new Float32Array(saved?.bestWeights ?? initW),
        bestValEsr: saved?.bestValEsr ?? Infinity,
        finalTrainEsr: 1.0,
        lastValEsr: Infinity,
      }
    }

    const models = allConfigs.map((cfg, i) => buildModel(cfg, i))
    const primary = models[0]!

    const runPass = (encoder: GPUCommandEncoder, ops: DispatchOp[]) => {
      const pass = encoder.beginComputePass()
      for (const op of ops) {
        pass.setPipeline(op.pipeline)
        pass.setBindGroup(0, op.bindGroup)
        pass.dispatchWorkgroups(op.workgroups)
      }
      pass.end()
    }

    // ── Training loop ────────────────────────────────────────────────────
    const rand = createMulberry32(1337)
    const beta1 = 0.9
    const beta2 = 0.999
    const eps = 1e-8
    let step = resumeFrom?.step ?? 0
    let divergedAtEpoch: number | null = null
    let stoppedAtEpoch: number | null = null
    const firstEpoch = (resumeFrom?.epoch ?? 0) + 1
    // Same window order as an unbroken run (see trainWaveNetCpu).
    for (let e = 1; e < firstEpoch; e++) epochWindowStarts(trainLen, T, effectiveChunk, rand)
    let batchLen = batchSize
    const t0 = performance.now()

    epochs: for (let epoch = firstEpoch; epoch <= epochs; epoch++) {
      if (signal?.aborted) {
        throw new DOMException('Training cancelled', 'AbortError')
      }
      if (stopSignal?.aborted) {
        stoppedAtEpoch = epoch - 1
        break
      }

      const order = epochWindowStarts(trainLen, T, effectiveChunk, rand)
      const lr = learningRate * Math.pow(0.993, epoch - 1)
      // Like shader errors, an invalid command buffer is dropped without
      // throwing; check the first epoch so such a failure is reported.
      if (epoch === firstEpoch) device.pushErrorScope('validation')

      {
        const encoder = device.createCommandEncoder()
        for (const mdl of models) encoder.clearBuffer(mdl.epochAccBuf)
        device.queue.submit([encoder.finish()])
      }

      for (let c = 0; c < order.length; c++) {
        if (signal?.aborted) {
          throw new DOMException('Training cancelled', 'AbortError')
        }
        if (stopSignal?.aborted) {
          // Unfinished, unscored epoch: keep the best of the earlier ones.
          if (epoch === firstEpoch) await device.popErrorScope()
          stoppedAtEpoch = epoch - 1
          break epochs
        }
        const start = order[c]!
        const chunkIn = trainIn.subarray(start, start + T)
        const chunkOut = trainOut.subarray(start, start + T)
        const batchIdx = c % batchSize
        const isBatchStart = batchIdx === 0
        const isBatchEnd = batchIdx === batchSize - 1 || c === order.length - 1

        // Each window is its own submit: queue.writeBuffer is ordered against
        // submits, so batching windows in one encoder would see only the last.
        device.queue.writeBuffer(inputBuf, 0, chunkIn.buffer, chunkIn.byteOffset, T * 4)
        device.queue.writeBuffer(targetBuf, 0, chunkOut.buffer, chunkOut.byteOffset, T * 4)

        if (isBatchStart) {
          batchLen = Math.min(batchSize, order.length - c)
          for (const mdl of models) {
            device.queue.writeBuffer(mdl.lossU3, 20, new Float32Array([1 / batchLen]))
          }
        }
        if (isBatchEnd) {
          step += 1
          const invB1Corr = 1 / (1 - Math.pow(beta1, step))
          const invB2Corr = 1 / (1 - Math.pow(beta2, step))
          for (const mdl of models) {
            const adamData = new ArrayBuffer(32)
            new Uint32Array(adamData, 0, 2).set([mdl.totalParams, mdl.headScaleOffset])
            new Float32Array(adamData, 8, 6).set([lr, beta1, beta2, eps, invB1Corr, invB2Corr])
            device.queue.writeBuffer(mdl.adamUniformBuf, 0, adamData)
          }
        }

        const isLastChunk = c === order.length - 1
        let encoder = device.createCommandEncoder()
        for (const mdl of models) {
          // The backward pass starts from a zero dX (the last array's output feeds nothing).
          encoder.clearBuffer(dXBufA)
          // Gradients accumulate across the windows of a batch.
          if (isBatchStart) encoder.clearBuffer(mdl.gradsBuf)
          encoder.clearBuffer(mdl.arrayGpu[0]!.headAcc)

          // Forward pass (with inter-array headAcc copies)
          for (let a = 0; a < mdl.forwardPasses.length; a++) {
            if (a > 0) {
              encoder.copyBufferToBuffer(
                mdl.arrayGpu[a - 1]!.headOut,
                0,
                mdl.arrayGpu[a]!.headAcc,
                0,
                mdl.config.layers[a]!.channels * T * 4,
              )
            }
            runPass(encoder, mdl.forwardPasses[a]!)
          }

          runPass(encoder, mdl.lossOps)

          if (mdl.headReadbackBuf && mdl.spectralGradBuf && mdl.addSpectralOp) {
            // The MRSTFT gradient comes from the CPU: read this window's output
            // back, then add head_scale · dL/dpred (averaged into the batch).
            const lastHeadOut = mdl.arrayGpu[mdl.arrayGpu.length - 1]!.headOut
            encoder.copyBufferToBuffer(lastHeadOut, 0, mdl.headReadbackBuf, 0, T * 4)
            device.queue.submit([encoder.finish()])
            await mdl.headReadbackBuf.mapAsync(GPUMapMode.READ)
            const pred = new Float32Array(mdl.headReadbackBuf.getMappedRange()).slice()
            mdl.headReadbackBuf.unmap()
            const hs = mdl.config.head_scale
            for (let t = 0; t < T; t++) pred[t]! *= hs
            const dPred = new Float32Array(T)
            mrstftLoss(pred, chunkOut, evalStart, dPred, (spectralWeight * hs) / batchLen)
            upload(mdl.spectralGradBuf, dPred)
            encoder = device.createCommandEncoder()
            runPass(encoder, [mdl.addSpectralOp])
          }

          for (const abp of mdl.arrayBackwardPasses) {
            runPass(encoder, abp.ops)
            if (abp.copyDHeadTo) {
              encoder.copyBufferToBuffer(
                abp.copyDHeadTo.src,
                0,
                abp.copyDHeadTo.dst,
                0,
                abp.copyDHeadTo.bytes,
              )
            }
          }

          if (isBatchEnd) runPass(encoder, [...mdl.normOps, mdl.adamOp])

          if (isLastChunk) {
            encoder.copyBufferToBuffer(mdl.epochAccBuf, 0, mdl.lossReadbackBuf, 0, 16)
            encoder.copyBufferToBuffer(mdl.weightsBuf, 0, mdl.weightsReadbackBuf, 0, mdl.paramBytes)
            if (mdl.momentsReadbackBuf) {
              encoder.copyBufferToBuffer(mdl.mBuf, 0, mdl.momentsReadbackBuf, 0, mdl.paramBytes)
              encoder.copyBufferToBuffer(
                mdl.vBuf,
                0,
                mdl.momentsReadbackBuf,
                mdl.paramBytes,
                mdl.paramBytes,
              )
            }
          }
        }
        device.queue.submit([encoder.finish()])

        // Yield periodically to keep TDR happy on Windows
        if (!isLastChunk && c % 4 === 3) {
          await device.queue.onSubmittedWorkDone()
        }
      }

      // Read each network's epoch loss sums + weights once per epoch
      for (const mdl of models) {
        await mdl.lossReadbackBuf.mapAsync(GPUMapMode.READ)
        const lossView = new Float32Array(mdl.lossReadbackBuf.getMappedRange())
        mdl.finalTrainEsr = lossView[0]! / (lossView[1]! + 1e-5)
        mdl.lossReadbackBuf.unmap()

        await mdl.weightsReadbackBuf.mapAsync(GPUMapMode.READ)
        mdl.latestWeights.set(new Float32Array(mdl.weightsReadbackBuf.getMappedRange()))
        mdl.weightsReadbackBuf.unmap()

        if (mdl.momentsReadbackBuf) {
          await mdl.momentsReadbackBuf.mapAsync(GPUMapMode.READ)
          const mv = new Float32Array(mdl.momentsReadbackBuf.getMappedRange())
          mdl.latestM.set(mv.subarray(0, mdl.totalParams))
          mdl.latestV.set(mv.subarray(mdl.totalParams))
          mdl.momentsReadbackBuf.unmap()
        }
      }

      if (epoch === firstEpoch) {
        const stepError = await device.popErrorScope()
        if (stepError) {
          throw new Error(`WebGPU training step failed validation: ${stepError.message}`)
        }
      }

      let stop = false
      for (const mdl of models) {
        const valPred = forwardWaveNetCpu(mdl.config, mdl.latestWeights, valIn)
        mdl.lastValEsr = computeEsrAndDcLoss(valOut, valPred, warmup, dcLossWeight).esr
        if (checkEpochFinite(epoch, mdl.finalTrainEsr, mdl.lastValEsr, mdl.bestValEsr) === 'stop') {
          stop = true
        } else if (mdl.lastValEsr < mdl.bestValEsr) {
          mdl.bestValEsr = mdl.lastValEsr
          mdl.bestWeights.set(mdl.latestWeights)
        }
      }
      if (stop) {
        divergedAtEpoch = epoch
        break
      }

      onProgress?.({
        epoch,
        totalEpochs: epochs,
        trainEsr: primary.finalTrainEsr,
        valEsr: primary.lastValEsr,
        bestValEsr: primary.bestValEsr,
        elapsedMs: performance.now() - t0,
        backend: 'webgpu',
        ...(models.length > 1
          ? {
              companions: models.slice(1).map((mdl) => ({
                trainEsr: mdl.finalTrainEsr,
                valEsr: mdl.lastValEsr,
                bestValEsr: mdl.bestValEsr,
              })),
            }
          : {}),
      })
      onCheckpoint?.({
        epoch,
        step,
        models: models.map((mdl) => ({
          weights: new Float32Array(mdl.latestWeights),
          m: new Float32Array(mdl.latestM),
          v: new Float32Array(mdl.latestV),
          bestWeights: new Float32Array(mdl.bestWeights),
          bestValEsr: mdl.bestValEsr,
        })),
      })
    }

    if (!Number.isFinite(primary.bestValEsr)) {
      throw new DOMException('Training stopped before the first epoch finished', 'AbortError')
    }
    const bestValPred = forwardWaveNetCpu(config, primary.bestWeights, valIn)
    const valStart = warmup
    return {
      weights: primary.bestWeights,
      bestValEsr: primary.bestValEsr,
      finalTrainEsr: primary.finalTrainEsr,
      validationInput: valIn.slice(valStart),
      validationTarget: valOut.slice(valStart),
      validationPred: bestValPred.slice(valStart),
      validationOverlapsTraining,
      divergedAtEpoch,
      stoppedAtEpoch,
      backend: 'webgpu',
      ...(models.length > 1
        ? {
            companions: models.slice(1).map((mdl) => ({
              weights: mdl.bestWeights,
              bestValEsr: mdl.bestValEsr,
              finalTrainEsr: mdl.finalTrainEsr,
            })),
          }
        : {}),
    }
  } finally {
    for (const buf of allocatedBuffers) {
      buf.destroy()
    }
    device.destroy()
  }
}
