/**
 * WGSL compute kernels for causal WaveNet forward pass, backpropagation,
 * ESR + DC loss reduction, and Adam optimizer (issue #503).
 *
 * All tensor buffers are channel-major `array<f32>` of shape `[C, T]`,
 * indexed as `c * T + t`. Uniform structs are 16-byte aligned.
 */

// A causal conv with K taps and dilation 1 (K = 0 or 1: a 1x1 conv). Used for
// the rechannel, layer1x1 and head convs; only A2's head has K > 1. Weights are
// NAM's order: out, in, tap, with tap K - 1 on the current sample.
export const CONV1X1_FWD_WGSL = /* wgsl */ `
struct Params {
  inCh: u32,
  outCh: u32,
  T: u32,
  hasBias: u32,
  wOff: u32,
  bOff: u32,
  addResidual: u32,
  K: u32,
}

@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> input: array<f32>;
@group(0) @binding(2) var<storage, read> weights: array<f32>;
@group(0) @binding(3) var<storage, read> residual: array<f32>;
@group(0) @binding(4) var<storage, read_write> output: array<f32>;

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  let total = p.outCh * p.T;
  if (idx >= total) { return; }
  let o = idx / p.T;
  let t = idx - o * p.T;

  let K = max(p.K, 1u);
  var sum: f32 = 0.0;
  if (p.hasBias != 0u) {
    sum = weights[p.bOff + o];
  }
  for (var i: u32 = 0u; i < p.inCh; i = i + 1u) {
    let wBase = p.wOff + (o * p.inCh + i) * K;
    for (var k: u32 = 0u; k < K; k = k + 1u) {
      let shift = K - 1u - k;
      if (t >= shift) {
        sum = sum + weights[wBase + k] * input[i * p.T + (t - shift)];
      }
    }
  }
  if (p.addResidual != 0u) {
    sum = sum + residual[idx];
  }
  output[idx] = sum;
}
`

export const WAVENET_LAYER_FWD_WGSL = /* wgsl */ `
struct Params {
  C: u32,
  K: u32,
  dilation: u32,
  T: u32,
  convWOff: u32,
  convBOff: u32,
  mixWOff: u32,
  // 0 = tanh (A1), 1 = LeakyReLU(0.01) (A2)
  activation: u32,
}

@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> xIn: array<f32>;
@group(0) @binding(2) var<storage, read> condIn: array<f32>;
@group(0) @binding(3) var<storage, read> weights: array<f32>;
@group(0) @binding(4) var<storage, read_write> actOut: array<f32>;
@group(0) @binding(5) var<storage, read_write> headAcc: array<f32>;

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  let total = p.C * p.T;
  if (idx >= total) { return; }
  let o = idx / p.T;
  let t = idx - o * p.T;

  var z: f32 = weights[p.convBOff + o] + weights[p.mixWOff + o] * condIn[t];
  let wBase = p.convWOff + o * p.C * p.K;

  for (var i: u32 = 0u; i < p.C; i = i + 1u) {
    let inRow = i * p.T;
    let wiBase = wBase + i * p.K;
    for (var k: u32 = 0u; k < p.K; k = k + 1u) {
      let shift = (p.K - 1u - k) * p.dilation;
      if (t >= shift) {
        z = z + weights[wiBase + k] * xIn[inRow + (t - shift)];
      }
    }
  }

  // WGSL tanh() is NaN for |z| >= ~45 on Apple GPUs (Metal), which poisons
  // every weight within a step. tanh(15) is already 1.0 in f32, and the
  // backward pass uses 1 - a*a, so clamping changes nothing else.
  var a: f32;
  if (p.activation == 1u) {
    a = select(0.01 * z, z, z > 0.0);
  } else {
    a = tanh(clamp(z, -15.0, 15.0));
  }
  actOut[idx] = a;
  headAcc[idx] = headAcc[idx] + a;
}
`

export const LOSS_REDUCE_STAGE1_WGSL = /* wgsl */ `
struct Params {
  T: u32,
  startIdx: u32,
  headScale: f32,
  dcWeight: f32,
}

@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> headOut: array<f32>;
@group(0) @binding(2) var<storage, read> targetSamples: array<f32>;
@group(0) @binding(3) var<storage, read_write> partial: array<vec4<f32>>;

var<workgroup> sdata: array<vec3<f32>, 256>;

@compute @workgroup_size(256)
fn main(
  @builtin(local_invocation_id) lid: vec3<u32>,
  @builtin(workgroup_id) wid: vec3<u32>,
) {
  let tid = lid.x;
  let globalIdx = wid.x * 256u + tid;
  let t = p.startIdx + globalIdx;

  var acc = vec3<f32>(0.0, 0.0, 0.0);
  if (t < p.T) {
    let pred = p.headScale * headOut[t];
    let targ = targetSamples[t];
    let diff = pred - targ;
    acc = vec3<f32>(diff * diff, targ * targ, diff);
  }
  sdata[tid] = acc;
  workgroupBarrier();

  var stride: u32 = 128u;
  while (stride > 0u) {
    if (tid < stride) {
      sdata[tid] = sdata[tid] + sdata[tid + stride];
    }
    workgroupBarrier();
    stride = stride >> 1u;
  }

  if (tid == 0u) {
    partial[wid.x] = vec4<f32>(sdata[0], 0.0);
  }
}
`

export const LOSS_REDUCE_STAGE2_WGSL = /* wgsl */ `
struct Params {
  numGroups: u32,
  N: u32,
  headScale: f32,
  dcWeight: f32,
  // Fixed loss denominator shared by every window (see computeLossDenominator).
  lossDenom: f32,
  _pad0: u32,
  _pad1: u32,
  _pad2: u32,
}

@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> partial: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> scalars: array<f32>;
// Running epoch sums [errSq, targetSq] for the reported train ESR.
@group(0) @binding(3) var<storage, read_write> epochAcc: array<f32>;

var<workgroup> sdata: array<vec3<f32>, 256>;

@compute @workgroup_size(256)
fn main(@builtin(local_invocation_id) lid: vec3<u32>) {
  let tid = lid.x;
  var acc = vec3<f32>(0.0, 0.0, 0.0);
  var i = tid;
  while (i < p.numGroups) {
    acc = acc + partial[i].xyz;
    i = i + 256u;
  }
  sdata[tid] = acc;
  workgroupBarrier();

  var stride: u32 = 128u;
  while (stride > 0u) {
    if (tid < stride) {
      sdata[tid] = sdata[tid] + sdata[tid + stride];
    }
    workgroupBarrier();
    stride = stride >> 1u;
  }

  if (tid == 0u) {
    let errSq = sdata[0].x;
    let targSq = sdata[0].y;
    let errSum = sdata[0].z;
    let denom = p.lossDenom;
    let esr = errSq / (targSq + 1e-5);
    let n = f32(max(1u, p.N));
    let meanErr = errSum / n;
    let dcLoss = meanErr * meanErr;
    scalars[0] = esr;
    scalars[1] = errSq / denom + p.dcWeight * dcLoss;
    scalars[2] = denom;
    scalars[3] = meanErr;
    epochAcc[0] = epochAcc[0] + errSq;
    epochAcc[1] = epochAcc[1] + targSq;
  }
}
`

export const LOSS_GRAD_WGSL = /* wgsl */ `
struct Params {
  T: u32,
  startIdx: u32,
  headScale: f32,
  dcWeight: f32,
  N: u32,
  // 1 / batch size: each window's gradient is averaged into the batch.
  gradScale: f32,
  _pad1: u32,
  _pad2: u32,
}

@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> headOut: array<f32>;
@group(0) @binding(2) var<storage, read> targetSamples: array<f32>;
@group(0) @binding(3) var<storage, read> scalars: array<f32>;
@group(0) @binding(4) var<storage, read_write> dHeadOut: array<f32>;

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let t = gid.x;
  if (t >= p.T) { return; }
  if (t < p.startIdx) {
    dHeadOut[t] = 0.0;
    return;
  }
  let denom = scalars[2];
  let meanErr = scalars[3];
  let n = f32(max(1u, p.N));
  let diff = p.headScale * headOut[t] - targetSamples[t];
  let invDenom2 = 2.0 / denom;
  let dcScale2 = p.dcWeight * (2.0 / n) * meanErr;
  dHeadOut[t] = p.gradScale * p.headScale * (invDenom2 * diff + dcScale2);
}
`

export const CONV1X1_BWD_DATA_WGSL = /* wgsl */ `
struct Params {
  inCh: u32,
  outCh: u32,
  T: u32,
  wOff: u32,
  addExisting: u32,
  // Taps of the conv (0 or 1: a 1x1), dilation 1.
  K: u32,
  _pad1: u32,
  _pad2: u32,
}

@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> dOut: array<f32>;
@group(0) @binding(2) var<storage, read> weights: array<f32>;
@group(0) @binding(3) var<storage, read> existing: array<f32>;
@group(0) @binding(4) var<storage, read_write> dIn: array<f32>;

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  let total = p.inCh * p.T;
  if (idx >= total) { return; }
  let i = idx / p.T;
  let t = idx - i * p.T;

  let K = max(p.K, 1u);
  var sum: f32 = 0.0;
  if (p.addExisting != 0u) {
    sum = existing[idx];
  }
  for (var o: u32 = 0u; o < p.outCh; o = o + 1u) {
    let wBase = p.wOff + (o * p.inCh + i) * K;
    for (var k: u32 = 0u; k < K; k = k + 1u) {
      let tOut = t + (K - 1u - k);
      if (tOut < p.T) {
        sum = sum + weights[wBase + k] * dOut[o * p.T + tOut];
      }
    }
  }
  dIn[idx] = sum;
}
`

export const CONV1X1_BWD_WEIGHT_WGSL = /* wgsl */ `
struct Params {
  inCh: u32,
  outCh: u32,
  T: u32,
  hasBias: u32,
  wGradOff: u32,
  bGradOff: u32,
  // Taps of the conv (0 or 1: a 1x1), dilation 1.
  K: u32,
  _pad1: u32,
}

@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> dOut: array<f32>;
@group(0) @binding(2) var<storage, read> xIn: array<f32>;
@group(0) @binding(3) var<storage, read_write> grads: array<f32>;

var<workgroup> sdata: array<f32, 256>;

@compute @workgroup_size(256)
fn main(
  @builtin(local_invocation_id) lid: vec3<u32>,
  @builtin(workgroup_id) wid: vec3<u32>,
) {
  let tid = lid.x;
  let paramIdx = wid.x;
  let K = max(p.K, 1u);
  let numW = p.outCh * p.inCh * K;

  var acc: f32 = 0.0;
  if (paramIdx < numW) {
    let o = paramIdx / (p.inCh * K);
    let rem = paramIdx - o * (p.inCh * K);
    let i = rem / K;
    let k = rem - i * K;
    let shift = K - 1u - k;
    let dRow = o * p.T;
    let xRow = i * p.T;
    var t = shift + tid;
    while (t < p.T) {
      acc = acc + dOut[dRow + t] * xIn[xRow + (t - shift)];
      t = t + 256u;
    }
  } else if (p.hasBias != 0u && paramIdx < numW + p.outCh) {
    let o = paramIdx - numW;
    let dRow = o * p.T;
    var t = tid;
    while (t < p.T) {
      acc = acc + dOut[dRow + t];
      t = t + 256u;
    }
  }

  sdata[tid] = acc;
  workgroupBarrier();

  var stride: u32 = 128u;
  while (stride > 0u) {
    if (tid < stride) {
      sdata[tid] = sdata[tid] + sdata[tid + stride];
    }
    workgroupBarrier();
    stride = stride >> 1u;
  }

  if (tid == 0u) {
    if (paramIdx < numW) {
      let gIdx = p.wGradOff + paramIdx;
      grads[gIdx] = grads[gIdx] + sdata[0];
    } else if (p.hasBias != 0u && paramIdx < numW + p.outCh) {
      let gIdx = p.bGradOff + (paramIdx - numW);
      grads[gIdx] = grads[gIdx] + sdata[0];
    }
  }
}
`

export const WAVENET_LAYER_DZ_WGSL = /* wgsl */ `
struct Params {
  total: u32,
  // 0 = tanh, 1 = LeakyReLU(0.01); its output has the sign of its input.
  activation: u32,
  _pad1: u32,
  _pad2: u32,
}

@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> dAct: array<f32>;
@group(0) @binding(2) var<storage, read> act: array<f32>;
@group(0) @binding(3) var<storage, read_write> dZ: array<f32>;

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= p.total) { return; }
  let a = act[idx];
  var g: f32;
  if (p.activation == 1u) {
    g = select(0.01, 1.0, a > 0.0);
  } else {
    g = 1.0 - a * a;
  }
  dZ[idx] = dAct[idx] * g;
}
`

export const WAVENET_LAYER_BWD_DATA_WGSL = /* wgsl */ `
struct Params {
  C: u32,
  K: u32,
  dilation: u32,
  T: u32,
  convWOff: u32,
  _pad0: u32,
  _pad1: u32,
  _pad2: u32,
}

@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> dZ: array<f32>;
@group(0) @binding(2) var<storage, read> dResidual: array<f32>;
@group(0) @binding(3) var<storage, read> weights: array<f32>;
@group(0) @binding(4) var<storage, read_write> dXOut: array<f32>;

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  let total = p.C * p.T;
  if (idx >= total) { return; }
  let i = idx / p.T;
  let u = idx - i * p.T;

  var sum: f32 = dResidual[idx];
  for (var o: u32 = 0u; o < p.C; o = o + 1u) {
    let dzRow = o * p.T;
    let wiBase = p.convWOff + (o * p.C + i) * p.K;
    for (var k: u32 = 0u; k < p.K; k = k + 1u) {
      let shift = (p.K - 1u - k) * p.dilation;
      let t = u + shift;
      if (t < p.T) {
        sum = sum + weights[wiBase + k] * dZ[dzRow + t];
      }
    }
  }
  dXOut[idx] = sum;
}
`

export const WAVENET_LAYER_BWD_WEIGHT_WGSL = /* wgsl */ `
struct Params {
  C: u32,
  K: u32,
  dilation: u32,
  T: u32,
  convWGradOff: u32,
  convBGradOff: u32,
  mixWGradOff: u32,
  _pad: u32,
}

@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> dZ: array<f32>;
@group(0) @binding(2) var<storage, read> xIn: array<f32>;
@group(0) @binding(3) var<storage, read> condIn: array<f32>;
@group(0) @binding(4) var<storage, read_write> grads: array<f32>;

var<workgroup> sdata: array<f32, 256>;

@compute @workgroup_size(256)
fn main(
  @builtin(local_invocation_id) lid: vec3<u32>,
  @builtin(workgroup_id) wid: vec3<u32>,
) {
  let tid = lid.x;
  let widIdx = wid.x;
  let numConvW = p.C * p.C * p.K;

  var acc: f32 = 0.0;
  if (widIdx < numConvW) {
    let o = widIdx / (p.C * p.K);
    let rem = widIdx - o * (p.C * p.K);
    let i = rem / p.K;
    let k = rem - i * p.K;
    let shift = (p.K - 1u - k) * p.dilation;
    let dzRow = o * p.T;
    let xRow = i * p.T;
    var t = shift + tid;
    while (t < p.T) {
      acc = acc + dZ[dzRow + t] * xIn[xRow + (t - shift)];
      t = t + 256u;
    }
  } else if (widIdx < numConvW + p.C) {
    let o = widIdx - numConvW;
    let dzRow = o * p.T;
    var t = tid;
    while (t < p.T) {
      acc = acc + dZ[dzRow + t];
      t = t + 256u;
    }
  } else if (widIdx < numConvW + 2u * p.C) {
    let o = widIdx - numConvW - p.C;
    let dzRow = o * p.T;
    var t = tid;
    while (t < p.T) {
      acc = acc + dZ[dzRow + t] * condIn[t];
      t = t + 256u;
    }
  }

  sdata[tid] = acc;
  workgroupBarrier();

  var stride: u32 = 128u;
  while (stride > 0u) {
    if (tid < stride) {
      sdata[tid] = sdata[tid] + sdata[tid + stride];
    }
    workgroupBarrier();
    stride = stride >> 1u;
  }

  if (tid == 0u) {
    if (widIdx < numConvW) {
      let gIdx = p.convWGradOff + widIdx;
      grads[gIdx] = grads[gIdx] + sdata[0];
    } else if (widIdx < numConvW + p.C) {
      let gIdx = p.convBGradOff + (widIdx - numConvW);
      grads[gIdx] = grads[gIdx] + sdata[0];
    } else if (widIdx < numConvW + 2u * p.C) {
      let gIdx = p.mixWGradOff + (widIdx - numConvW - p.C);
      grads[gIdx] = grads[gIdx] + sdata[0];
    }
  }
}
`

export const GRAD_NORM_STAGE1_WGSL = /* wgsl */ `
struct Params {
  totalParams: u32,
  headScaleOffset: u32,
  _pad0: u32,
  _pad1: u32,
}

@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> grads: array<f32>;
@group(0) @binding(2) var<storage, read_write> partial: array<f32>;

var<workgroup> sdata: array<f32, 256>;

@compute @workgroup_size(256)
fn main(
  @builtin(local_invocation_id) lid: vec3<u32>,
  @builtin(workgroup_id) wid: vec3<u32>,
) {
  let tid = lid.x;
  let idx = wid.x * 256u + tid;
  var acc: f32 = 0.0;
  if (idx < p.totalParams && idx != p.headScaleOffset) {
    let g = grads[idx];
    acc = g * g;
  }
  sdata[tid] = acc;
  workgroupBarrier();

  var stride: u32 = 128u;
  while (stride > 0u) {
    if (tid < stride) {
      sdata[tid] = sdata[tid] + sdata[tid + stride];
    }
    workgroupBarrier();
    stride = stride >> 1u;
  }

  if (tid == 0u) {
    partial[wid.x] = sdata[0];
  }
}
`

export const GRAD_NORM_STAGE2_WGSL = /* wgsl */ `
struct Params {
  numGroups: u32,
  _pad0: u32,
  _pad1: u32,
  _pad2: u32,
}

@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> partial: array<f32>;
@group(0) @binding(2) var<storage, read_write> normOut: array<f32>;

var<workgroup> sdata: array<f32, 256>;

@compute @workgroup_size(256)
fn main(@builtin(local_invocation_id) lid: vec3<u32>) {
  let tid = lid.x;
  var acc: f32 = 0.0;
  var i = tid;
  while (i < p.numGroups) {
    acc = acc + partial[i];
    i = i + 256u;
  }
  sdata[tid] = acc;
  workgroupBarrier();

  var stride: u32 = 128u;
  while (stride > 0u) {
    if (tid < stride) {
      sdata[tid] = sdata[tid] + sdata[tid + stride];
    }
    workgroupBarrier();
    stride = stride >> 1u;
  }

  if (tid == 0u) {
    let norm = sqrt(sdata[0]);
    normOut[0] = select(1.0, 1.0 / norm, norm > 1.0);
  }
}
`

export const ADAM_STEP_WGSL = /* wgsl */ `
struct Params {
  totalParams: u32,
  headScaleOffset: u32,
  lr: f32,
  beta1: f32,
  beta2: f32,
  eps: f32,
  invB1Corr: f32,
  invB2Corr: f32,
}

@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read_write> weights: array<f32>;
@group(0) @binding(2) var<storage, read_write> grads: array<f32>;
@group(0) @binding(3) var<storage, read_write> mBuf: array<f32>;
@group(0) @binding(4) var<storage, read_write> vBuf: array<f32>;
@group(0) @binding(5) var<storage, read> clipScaleBuf: array<f32>;

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= p.totalParams) { return; }
  if (idx == p.headScaleOffset) {
    grads[idx] = 0.0;
    return;
  }
  let g = grads[idx] * clipScaleBuf[0];
  let mNew = p.beta1 * mBuf[idx] + (1.0 - p.beta1) * g;
  let vNew = p.beta2 * vBuf[idx] + (1.0 - p.beta2) * g * g;
  mBuf[idx] = mNew;
  vBuf[idx] = vNew;
  let mHat = mNew * p.invB1Corr;
  let vHat = vNew * p.invB2Corr;
  weights[idx] = weights[idx] - (p.lr * mHat) / (sqrt(vHat) + p.eps);
  grads[idx] = 0.0;
}
`

// dst[t] += src[t]: adds a gradient computed on the CPU (the MRSTFT term) to
// the loss gradient before the backward pass.
export const ADD_INTO_WGSL = /* wgsl */ `
struct Params {
  T: u32,
  _pad0: u32,
  _pad1: u32,
  _pad2: u32,
}

@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> src: array<f32>;
@group(0) @binding(2) var<storage, read_write> dst: array<f32>;

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let t = gid.x;
  if (t >= p.T) { return; }
  dst[t] = dst[t] + src[t];
}
`
