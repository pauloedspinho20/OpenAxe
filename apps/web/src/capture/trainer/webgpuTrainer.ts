import {
  DEFAULT_BATCH_CHUNKS,
  assertFiniteAudio,
  checkEpochFinite,
  computeEsrAndDcLoss,
  computeLossDenominator,
  epochWindowStarts,
  forwardWaveNetCpu,
  initWaveNetWeights,
  planTrainingWindows,
  type TrainOptions,
  type TrainResult,
} from './cpuTrainer'
import { splitTrainVal } from './dataSplit'
import { computeReceptiveField, computeWaveNetWeightLayout } from './wavenetConfig'
import {
  ADAM_STEP_WGSL,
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
      input,
      target,
      epochs,
      learningRate = 0.004,
      dcLossWeight = 0.001,
      chunkSize = 4096,
      batchChunksPerStep = DEFAULT_BATCH_CHUNKS,
      signal,
      onProgress,
    } = options

    const rf = computeReceptiveField(config)
    const { trainIn, trainOut, valIn, valOut, validationOverlapsTraining } = splitTrainVal(
      input,
      target,
      rf,
    )

    const initW = initWaveNetWeights(config, 42)
    const bestWeights = new Float32Array(initW)
    const layout = computeWaveNetWeightLayout(config)

    const trainLen = trainIn.length
    const {
      warmup,
      effectiveChunk,
      windowTotal: T,
      evalStart,
    } = planTrainingWindows(config, trainLen, chunkSize)
    assertFiniteAudio(input, target)
    const N_eval = Math.max(1, T - evalStart)
    const lossDenom = computeLossDenominator(trainOut, N_eval)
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
    const pipelineError = await device.popErrorScope()
    if (pipelineError) {
      throw new Error(`WebGPU trainer shaders failed to compile: ${pipelineError.message}`)
    }

    // ── Persistent GPU parameter & state buffers ─────────────────────────
    const paramBytes = layout.totalParams * 4
    const weightsBuf = track(
      device.createBuffer({
        size: paramBytes,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
      }),
    )
    device.queue.writeBuffer(weightsBuf, 0, initW.buffer, initW.byteOffset, initW.byteLength)

    const gradsBuf = track(
      device.createBuffer({
        size: paramBytes,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      }),
    )
    const mBuf = track(
      device.createBuffer({
        size: paramBytes,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      }),
    )
    const vBuf = track(
      device.createBuffer({
        size: paramBytes,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      }),
    )

    const inputBuf = track(
      device.createBuffer({
        size: T * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      }),
    )
    const targetBuf = track(
      device.createBuffer({
        size: T * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      }),
    )

    // Max channel count across arrays for scratch buffers
    let maxCh = 1
    for (const arr of config.layers) {
      maxCh = Math.max(maxCh, arr.channels, arr.head_size, arr.input_size)
    }

    const dummyZeroBuf = track(
      device.createBuffer({
        size: maxCh * T * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      }),
    )
    const dHeadBufA = track(
      device.createBuffer({
        size: maxCh * T * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      }),
    )
    const dHeadBufB = track(
      device.createBuffer({
        size: maxCh * T * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      }),
    )
    // Copied into the next array's dHead between backward passes: needs COPY_SRC.
    const dHeadAccBuf = track(
      device.createBuffer({
        size: maxCh * T * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
      }),
    )
    const dXBufA = track(
      device.createBuffer({
        size: maxCh * T * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      }),
    )
    const dXBufB = track(
      device.createBuffer({
        size: maxCh * T * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      }),
    )
    const dActBuf = track(
      device.createBuffer({
        size: maxCh * T * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      }),
    )
    const dZBuf = track(
      device.createBuffer({
        size: maxCh * T * 4,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      }),
    )

    const lossNumGroups = ceilDiv(N_eval, 256)
    const lossPartialBuf = track(
      device.createBuffer({
        size: lossNumGroups * 16,
        usage: GPUBufferUsage.STORAGE,
      }),
    )
    const lossScalarsBuf = track(
      device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
      }),
    )
    // Epoch sums [errSq, targetSq] accumulated by the loss reduction.
    const epochAccBuf = track(
      device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
      }),
    )
    const lossReadbackBuf = track(
      device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      }),
    )

    const normNumGroups = ceilDiv(layout.totalParams, 256)
    const normPartialBuf = track(
      device.createBuffer({
        size: normNumGroups * 4,
        usage: GPUBufferUsage.STORAGE,
      }),
    )
    const normScalarBuf = track(
      device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.STORAGE,
      }),
    )

    const weightsReadbackBuf = track(
      device.createBuffer({
        size: paramBytes,
        usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
      }),
    )

    // ── Per-array activation buffers ─────────────────────────────────────
    interface ArrayGpuBuffers {
      layerStates: GPUBuffer[] // [0] = rechannelOut, [l+1] = after layer l
      layerActs: GPUBuffer[]
      headAcc: GPUBuffer
      headOut: GPUBuffer
    }

    const arrayGpu: ArrayGpuBuffers[] = config.layers.map((arr) => {
      const layerStates: GPUBuffer[] = [
        track(
          device.createBuffer({
            size: arr.channels * T * 4,
            usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
          }),
        ),
      ]
      const layerActs: GPUBuffer[] = []
      for (let l = 0; l < arr.dilations.length; l++) {
        layerActs.push(
          track(
            device.createBuffer({
              size: arr.channels * T * 4,
              usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
            }),
          ),
        )
        layerStates.push(
          track(
            device.createBuffer({
              size: arr.channels * T * 4,
              usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
            }),
          ),
        )
      }
      const headAcc = track(
        device.createBuffer({
          size: arr.channels * T * 4,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        }),
      )
      const headOut = track(
        device.createBuffer({
          size: arr.head_size * T * 4,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
        }),
      )
      return { layerStates, layerActs, headAcc, headOut }
    })

    // ── Pre-build static bind groups for Forward + Loss + Backward ───────
    interface DispatchOp {
      pipeline: GPUComputePipeline
      bindGroup: GPUBindGroup
      workgroups: number
    }
    const forwardOps: DispatchOp[] = []

    const mkBg = (pipe: GPUComputePipeline, entries: GPUBuffer[]) =>
      device.createBindGroup({
        layout: pipe.getBindGroupLayout(0),
        entries: entries.map((buffer, binding) => ({
          binding,
          resource: { buffer },
        })),
      })

    for (let a = 0; a < config.layers.length; a++) {
      const arr = config.layers[a]!
      const arrLayout = layout.arrays[a]!
      const gpu = arrayGpu[a]!
      const arrInBuf =
        a === 0 ? inputBuf : arrayGpu[a - 1]!.layerStates[config.layers[a - 1]!.dilations.length]!

      // 1. Rechannel forward
      const rechU = track(
        createUniformBuffer(
          device,
          makeU32Uniform([arr.input_size, arr.channels, T, 0, arrLayout.rechannelWeight, 0, 0, 0]),
        ),
      )
      forwardOps.push({
        pipeline: conv1x1FwdPipe,
        bindGroup: mkBg(conv1x1FwdPipe, [
          rechU,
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
        const layerU = track(
          createUniformBuffer(
            device,
            makeU32Uniform([
              arr.channels,
              arr.kernel_size,
              arr.dilations[l]!,
              T,
              layerLayout.convWeight,
              layerLayout.convBias,
              layerLayout.inputMixinWeight,
              0,
            ]),
          ),
        )
        forwardOps.push({
          pipeline: layerFwdPipe,
          bindGroup: mkBg(layerFwdPipe, [
            layerU,
            gpu.layerStates[l]!,
            inputBuf,
            weightsBuf,
            gpu.layerActs[l]!,
            gpu.headAcc,
          ]),
          workgroups: ceilDiv(arr.channels * T, 256),
        })

        const resU = track(
          createUniformBuffer(
            device,
            makeU32Uniform([
              arr.channels,
              arr.channels,
              T,
              1,
              layerLayout.layer1x1Weight,
              layerLayout.layer1x1Bias,
              1,
              0,
            ]),
          ),
        )
        forwardOps.push({
          pipeline: conv1x1FwdPipe,
          bindGroup: mkBg(conv1x1FwdPipe, [
            resU,
            gpu.layerActs[l]!,
            weightsBuf,
            gpu.layerStates[l]!,
            gpu.layerStates[l + 1]!,
          ]),
          workgroups: ceilDiv(arr.channels * T, 256),
        })
      }

      // 3. Head rechannel forward
      const headU = track(
        createUniformBuffer(
          device,
          makeU32Uniform([
            arr.channels,
            arr.head_size,
            T,
            arr.head_bias ? 1 : 0,
            arrLayout.headRechannelWeight,
            arrLayout.headRechannelBias,
            0,
            0,
          ]),
        ),
      )
      forwardOps.push({
        pipeline: conv1x1FwdPipe,
        bindGroup: mkBg(conv1x1FwdPipe, [
          headU,
          gpu.headAcc,
          weightsBuf,
          dummyZeroBuf,
          gpu.headOut,
        ]),
        workgroups: ceilDiv(arr.head_size * T, 256),
      })
    }

    // Loss & output grad ops
    const lastHeadOut = arrayGpu[arrayGpu.length - 1]!.headOut
    const lossU1Buf = new ArrayBuffer(16)
    new Uint32Array(lossU1Buf, 0, 2).set([T, evalStart])
    new Float32Array(lossU1Buf, 8, 2).set([config.head_scale, dcLossWeight])
    const lossU1 = track(createUniformBuffer(device, new Uint32Array(lossU1Buf)))

    const lossU2Buf = new ArrayBuffer(32)
    new Uint32Array(lossU2Buf, 0, 2).set([lossNumGroups, N_eval])
    new Float32Array(lossU2Buf, 8, 3).set([config.head_scale, dcLossWeight, lossDenom])
    const lossU2 = track(createUniformBuffer(device, new Uint32Array(lossU2Buf)))

    const lossU3Buf = new ArrayBuffer(32)
    new Uint32Array(lossU3Buf, 0, 2).set([T, evalStart])
    new Float32Array(lossU3Buf, 8, 2).set([config.head_scale, dcLossWeight])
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
        bindGroup: mkBg(lossGradPipe, [lossU3, lastHeadOut, targetBuf, lossScalarsBuf, dHeadBufA]),
        workgroups: ceilDiv(T, 256),
      },
    ]

    // Backward ops per array (so we can emit copyBufferToBuffer for dHead between arrays)
    const arrayBackwardPasses: Array<{
      ops: DispatchOp[]
      copyDHeadTo?: { src: GPUBuffer; dst: GPUBuffer; bytes: number }
    }> = []

    {
      let dHeadIn = dHeadBufA
      let dXIn = dXBufA
      let dXAlt = dXBufB

      for (let a = config.layers.length - 1; a >= 0; a--) {
        const arr = config.layers[a]!
        const arrLayout = layout.arrays[a]!
        const gpu = arrayGpu[a]!
        const ops: DispatchOp[] = []

        const headBwdW = track(
          createUniformBuffer(
            device,
            makeU32Uniform([
              arr.channels,
              arr.head_size,
              T,
              arr.head_bias ? 1 : 0,
              arrLayout.headRechannelWeight,
              arrLayout.headRechannelBias,
              0,
              0,
            ]),
          ),
        )
        ops.push({
          pipeline: conv1x1BwdWeightPipe,
          bindGroup: mkBg(conv1x1BwdWeightPipe, [headBwdW, dHeadIn, gpu.headAcc, gradsBuf]),
          workgroups: arr.head_size * arr.channels + (arr.head_bias ? arr.head_size : 0),
        })

        const headBwdD = track(
          createUniformBuffer(
            device,
            makeU32Uniform([
              arr.channels,
              arr.head_size,
              T,
              arrLayout.headRechannelWeight,
              0,
              0,
              0,
              0,
            ]),
          ),
        )
        ops.push({
          pipeline: conv1x1BwdDataPipe,
          bindGroup: mkBg(conv1x1BwdDataPipe, [
            headBwdD,
            dHeadIn,
            weightsBuf,
            dummyZeroBuf,
            dHeadAccBuf,
          ]),
          workgroups: ceilDiv(arr.channels * T, 256),
        })

        for (let l = arr.dilations.length - 1; l >= 0; l--) {
          const layerLayout = arrLayout.layers[l]!

          const l1x1W = track(
            createUniformBuffer(
              device,
              makeU32Uniform([
                arr.channels,
                arr.channels,
                T,
                1,
                layerLayout.layer1x1Weight,
                layerLayout.layer1x1Bias,
                0,
                0,
              ]),
            ),
          )
          ops.push({
            pipeline: conv1x1BwdWeightPipe,
            bindGroup: mkBg(conv1x1BwdWeightPipe, [l1x1W, dXIn, gpu.layerActs[l]!, gradsBuf]),
            workgroups: arr.channels * arr.channels + arr.channels,
          })

          const l1x1D = track(
            createUniformBuffer(
              device,
              makeU32Uniform([
                arr.channels,
                arr.channels,
                T,
                layerLayout.layer1x1Weight,
                1,
                0,
                0,
                0,
              ]),
            ),
          )
          ops.push({
            pipeline: conv1x1BwdDataPipe,
            bindGroup: mkBg(conv1x1BwdDataPipe, [l1x1D, dXIn, weightsBuf, dHeadAccBuf, dActBuf]),
            workgroups: ceilDiv(arr.channels * T, 256),
          })

          const dzU = track(
            createUniformBuffer(device, makeU32Uniform([arr.channels * T, 0, 0, 0])),
          )
          ops.push({
            pipeline: layerDzPipe,
            bindGroup: mkBg(layerDzPipe, [dzU, dActBuf, gpu.layerActs[l]!, dZBuf]),
            workgroups: ceilDiv(arr.channels * T, 256),
          })

          const convWU = track(
            createUniformBuffer(
              device,
              makeU32Uniform([
                arr.channels,
                arr.kernel_size,
                arr.dilations[l]!,
                T,
                layerLayout.convWeight,
                layerLayout.convBias,
                layerLayout.inputMixinWeight,
                0,
              ]),
            ),
          )
          ops.push({
            pipeline: layerBwdWeightPipe,
            bindGroup: mkBg(layerBwdWeightPipe, [
              convWU,
              dZBuf,
              gpu.layerStates[l]!,
              inputBuf,
              gradsBuf,
            ]),
            workgroups: arr.channels * arr.channels * arr.kernel_size + 2 * arr.channels,
          })

          const convDU = track(
            createUniformBuffer(
              device,
              makeU32Uniform([
                arr.channels,
                arr.kernel_size,
                arr.dilations[l]!,
                T,
                layerLayout.convWeight,
                0,
                0,
                0,
              ]),
            ),
          )
          ops.push({
            pipeline: layerBwdDataPipe,
            bindGroup: mkBg(layerBwdDataPipe, [convDU, dZBuf, dXIn, weightsBuf, dXAlt]),
            workgroups: ceilDiv(arr.channels * T, 256),
          })

          const tmp = dXIn
          dXIn = dXAlt
          dXAlt = tmp
        }

        const arrInBuf =
          a === 0 ? inputBuf : arrayGpu[a - 1]!.layerStates[config.layers[a - 1]!.dilations.length]!
        const rechWU = track(
          createUniformBuffer(
            device,
            makeU32Uniform([
              arr.input_size,
              arr.channels,
              T,
              0,
              arrLayout.rechannelWeight,
              0,
              0,
              0,
            ]),
          ),
        )
        ops.push({
          pipeline: conv1x1BwdWeightPipe,
          bindGroup: mkBg(conv1x1BwdWeightPipe, [rechWU, dXIn, arrInBuf, gradsBuf]),
          workgroups: arr.channels * arr.input_size,
        })

        if (a > 0) {
          const rechDU = track(
            createUniformBuffer(
              device,
              makeU32Uniform([
                arr.input_size,
                arr.channels,
                T,
                arrLayout.rechannelWeight,
                0,
                0,
                0,
                0,
              ]),
            ),
          )
          ops.push({
            pipeline: conv1x1BwdDataPipe,
            bindGroup: mkBg(conv1x1BwdDataPipe, [rechDU, dXIn, weightsBuf, dummyZeroBuf, dXAlt]),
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

    // Norm + Adam uniforms & bind groups
    const normU1 = track(
      createUniformBuffer(
        device,
        makeU32Uniform([layout.totalParams, layout.headScaleOffset, 0, 0]),
      ),
    )
    const normU2 = track(createUniformBuffer(device, makeU32Uniform([normNumGroups, 0, 0, 0])))
    const adamUniformBuf = track(
      device.createBuffer({
        size: 32,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      }),
    )

    const normOp1: DispatchOp = {
      pipeline: gradNormStage1Pipe,
      bindGroup: mkBg(gradNormStage1Pipe, [normU1, gradsBuf, normPartialBuf]),
      workgroups: normNumGroups,
    }
    const normOp2: DispatchOp = {
      pipeline: gradNormStage2Pipe,
      bindGroup: mkBg(gradNormStage2Pipe, [normU2, normPartialBuf, normScalarBuf]),
      workgroups: 1,
    }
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

    // ── Training loop ────────────────────────────────────────────────────
    const rand = createMulberry32(1337)
    const beta1 = 0.9
    const beta2 = 0.999
    const eps = 1e-8
    let step = 0
    let bestValEsr = Infinity
    let finalTrainEsr = 1.0
    let divergedAtEpoch: number | null = null
    const t0 = performance.now()
    const latestWeights = new Float32Array(initW)

    for (let epoch = 1; epoch <= epochs; epoch++) {
      if (signal?.aborted) {
        throw new DOMException('Training cancelled', 'AbortError')
      }

      const order = epochWindowStarts(trainLen, T, effectiveChunk, rand)
      const lr = learningRate * Math.pow(0.993, epoch - 1)
      // Like shader errors, an invalid command buffer is dropped without
      // throwing; check the first epoch so such a failure is reported.
      if (epoch === 1) device.pushErrorScope('validation')

      {
        const encoder = device.createCommandEncoder()
        encoder.clearBuffer(epochAccBuf)
        device.queue.submit([encoder.finish()])
      }

      for (let c = 0; c < order.length; c++) {
        if (signal?.aborted) {
          throw new DOMException('Training cancelled', 'AbortError')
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
          const thisBatch = Math.min(batchSize, order.length - c)
          device.queue.writeBuffer(lossU3, 20, new Float32Array([1 / thisBatch]))
        }

        if (isBatchEnd) {
          step += 1
          const invB1Corr = 1 / (1 - Math.pow(beta1, step))
          const invB2Corr = 1 / (1 - Math.pow(beta2, step))
          const adamData = new ArrayBuffer(32)
          new Uint32Array(adamData, 0, 2).set([layout.totalParams, layout.headScaleOffset])
          new Float32Array(adamData, 8, 6).set([lr, beta1, beta2, eps, invB1Corr, invB2Corr])
          device.queue.writeBuffer(adamUniformBuf, 0, adamData)
        }

        const encoder = device.createCommandEncoder()
        encoder.clearBuffer(dXBufA)
        // Gradients accumulate across the windows of a batch.
        if (isBatchStart) encoder.clearBuffer(gradsBuf)
        encoder.clearBuffer(arrayGpu[0]!.headAcc)

        // Forward pass (with inter-array headAcc copies)
        {
          let opIdx = 0
          for (let a = 0; a < config.layers.length; a++) {
            const arr = config.layers[a]!
            if (a > 0) {
              encoder.copyBufferToBuffer(
                arrayGpu[a - 1]!.headOut,
                0,
                arrayGpu[a]!.headAcc,
                0,
                arr.channels * T * 4,
              )
            }
            const opsForArray = 1 + arr.dilations.length * 2 + 1
            const pass = encoder.beginComputePass()
            for (let k = 0; k < opsForArray; k++) {
              const op = forwardOps[opIdx++]!
              pass.setPipeline(op.pipeline)
              pass.setBindGroup(0, op.bindGroup)
              pass.dispatchWorkgroups(op.workgroups)
            }
            pass.end()
          }
        }

        // Loss + output gradient
        {
          const pass = encoder.beginComputePass()
          for (const op of lossOps) {
            pass.setPipeline(op.pipeline)
            pass.setBindGroup(0, op.bindGroup)
            pass.dispatchWorkgroups(op.workgroups)
          }
          pass.end()
        }

        // Backward passes per array
        for (const abp of arrayBackwardPasses) {
          const pass = encoder.beginComputePass()
          for (const op of abp.ops) {
            pass.setPipeline(op.pipeline)
            pass.setBindGroup(0, op.bindGroup)
            pass.dispatchWorkgroups(op.workgroups)
          }
          pass.end()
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

        if (isBatchEnd) {
          const pass = encoder.beginComputePass()
          for (const op of [normOp1, normOp2, adamOp]) {
            pass.setPipeline(op.pipeline)
            pass.setBindGroup(0, op.bindGroup)
            pass.dispatchWorkgroups(op.workgroups)
          }
          pass.end()
        }

        const isLastChunk = c === order.length - 1
        if (isLastChunk) {
          encoder.copyBufferToBuffer(epochAccBuf, 0, lossReadbackBuf, 0, 16)
          encoder.copyBufferToBuffer(weightsBuf, 0, weightsReadbackBuf, 0, paramBytes)
        }

        device.queue.submit([encoder.finish()])

        // Yield periodically to keep TDR happy on Windows
        if (!isLastChunk && c % 4 === 3) {
          await device.queue.onSubmittedWorkDone()
        }
      }

      // Read epoch loss sums + weights once per epoch
      await lossReadbackBuf.mapAsync(GPUMapMode.READ)
      const lossView = new Float32Array(lossReadbackBuf.getMappedRange())
      finalTrainEsr = lossView[0]! / (lossView[1]! + 1e-5)
      lossReadbackBuf.unmap()

      await weightsReadbackBuf.mapAsync(GPUMapMode.READ)
      latestWeights.set(new Float32Array(weightsReadbackBuf.getMappedRange()))
      weightsReadbackBuf.unmap()

      if (epoch === 1) {
        const stepError = await device.popErrorScope()
        if (stepError) {
          throw new Error(`WebGPU training step failed validation: ${stepError.message}`)
        }
      }

      const valPred = forwardWaveNetCpu(config, latestWeights, valIn)
      const valMetrics = computeEsrAndDcLoss(valOut, valPred, warmup, dcLossWeight)
      const valEsr = valMetrics.esr
      if (checkEpochFinite(epoch, finalTrainEsr, valEsr, bestValEsr) === 'stop') {
        divergedAtEpoch = epoch
        break
      }

      if (valEsr < bestValEsr) {
        bestValEsr = valEsr
        bestWeights.set(latestWeights)
      }

      onProgress?.({
        epoch,
        totalEpochs: epochs,
        trainEsr: finalTrainEsr,
        valEsr,
        bestValEsr,
        elapsedMs: performance.now() - t0,
        backend: 'webgpu',
      })
    }

    const bestValPred = forwardWaveNetCpu(config, bestWeights, valIn)
    const valStart = warmup
    return {
      weights: bestWeights,
      bestValEsr,
      finalTrainEsr,
      validationInput: valIn.slice(valStart),
      validationTarget: valOut.slice(valStart),
      validationPred: bestValPred.slice(valStart),
      validationOverlapsTraining,
      divergedAtEpoch,
      backend: 'webgpu',
    }
  } finally {
    for (const buf of allocatedBuffers) {
      buf.destroy()
    }
    device.destroy()
  }
}
