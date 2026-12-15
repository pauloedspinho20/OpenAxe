#include "openaxe/dsp/dragonfly_hall_reverb.h"

// Studio-grade 8-channel Hadamard FDN hall reverb (issue #618).
//
// Preserves the original 18 parameters and their order (so presets and
// plugin automation keep working) and appends `level`, the overall wet level.
//
// Topology:
//   1. Input HPF (`low_cut`) + bandwidth LPF (`high_cut`) -> smooth `predelay`
//      (continuous fractional read down to 0 samples).
//   2. Shared-buffer stereo Early Reflections (1 buffer/ch, 8 decorrelated L/R
//      taps scaled by `size`) feeding both the early output and (`early_send`)
//      the late tank.
//   3. 2-stage stereo input diffusion allpasses (`diffuse`) with decorrelated
//      L/R lengths.
//   4. 8-channel Feedback Delay Network (FDN) with normalized 8x8 Walsh-Hadamard
//      orthogonal mixing matrix, incommensurate prime-spaced delay lengths,
//      per-line 3-band RT60 crossover damping (`low_xo`/`low_mult` and
//      `high_xo`/`high_mult`), RT60 energy normalization (`sqrt(1 - g^2)`),
//      quadrature LFO modulation (`spin`/`wander`/`modulation`), and
//      decorrelated stereo readout + M/S `width`.
//
// RT rules: Process() allocates nothing, calls no trig/pow in the sample loop,
// advances all parameter smoothers exactly once per frame (block-size
// invariant), and flushes denormals in every recursive state.

#include <algorithm>
#include <array>
#include <cmath>
#include <memory>

#include "internal/reverb_dsp.h"
#include "internal/variable_delay.h"

namespace openaxe {
namespace dsp {
namespace {

constexpr int kParamCount = 19;

constexpr int kDryLevel = 0;
constexpr int kEarlyLevel = 1;
constexpr int kLateLevel = 2;
constexpr int kSize = 3;
constexpr int kWidth = 4;
constexpr int kPredelay = 5;  // symbol "delay"
constexpr int kDiffuse = 6;
constexpr int kLowCut = 7;
constexpr int kLowXo = 8;
constexpr int kLowMult = 9;
constexpr int kHighCut = 10;
constexpr int kHighXo = 11;
constexpr int kHighMult = 12;
constexpr int kSpin = 13;
constexpr int kWander = 14;
constexpr int kDecay = 15;
constexpr int kEarlySend = 16;
constexpr int kModulation = 17;
constexpr int kLevel = 18;  // scales the whole wet signal, never the dry

const DragonflyHallReverb::ParamInfo kParamInfo[kParamCount] = {
#include "generated/dragonfly_hall_reverb_params.inc"
};

constexpr int kFdnLines = 8;
constexpr int kInputAllpasses = 2;
constexpr int kErTaps = 8;

// 8 mutually incommensurate delay lengths (ms) at nominal size = 30 m.
// Range 29.7..68.3 ms gives high modal density with zero metallic clustering.
constexpr float kFdnMs[kFdnLines] = {29.7f, 34.3f, 39.1f, 43.7f, 49.9f, 55.3f, 61.7f, 68.3f};

// Decorrelated L/R input diffuser times (ms).
constexpr float kDiffMs[2][kInputAllpasses] = {
    {4.77f, 11.31f},
    {5.41f, 12.67f},
};

// Decorrelated L/R early-reflection tap times (ms) at nominal size = 30 m.
constexpr float kErMs[2][kErTaps] = {
    {3.7f, 8.9f, 14.3f, 20.1f, 27.4f, 35.1f, 43.8f, 52.6f},
    {5.1f, 10.7f, 16.9f, 23.3f, 30.8f, 38.9f, 47.2f, 56.1f},
};
constexpr float kErGains[kErTaps] = {0.58f, -0.49f, 0.43f, -0.37f, 0.32f, -0.27f, 0.23f, -0.19f};

constexpr float kMaxFdnMs = 165.0f;
constexpr float kMaxDiffMs = 35.0f;
constexpr float kMaxPredelayMs = 105.0f;
constexpr float kMaxErMs = 130.0f;
constexpr float kSmoothTauS = 0.020f;

// Brings the wet signal level with the spring tank at the UI's default knobs,
// so switching algorithm doesn't change how much reverb there is.
constexpr float kWetMakeup = 1.8f;

struct FdnLine {
  internal::VariableDelay line;
  float lp_low = 0.0f;
  float lp_high = 0.0f;

  void Prepare(float sr) { line.Prepare(sr, kMaxFdnMs); }
  void Clear() {
    line.Reset();
    lp_low = 0.0f;
    lp_high = 0.0f;
  }
};

}  // namespace

struct DragonflyHallReverb::Impl {
  float dry = 80.0f, early = 60.0f, late = 65.0f;
  float size = 30.0f, width = 100.0f, predelay = 0.0f, diffuse = 65.0f;
  float low_cut = 0.0f, low_xo = 300.0f, low_mult = 1.0f;
  float high_cut = 8000.0f, high_xo = 8000.0f, high_mult = 1.0f;
  float spin = 0.5f, wander = 5.0f, decay = 2.5f, early_send = 50.0f, modulation = 50.0f;
  float level = 100.0f;

  float sr = 48000.0f;

  // Single pre-delay and single shared ER buffer per channel.
  std::array<internal::VariableDelay, 2> predelay_line;
  std::array<internal::VariableDelay, 2> er_line;
  std::array<std::array<internal::AllpassStage, kInputAllpasses>, 2> diff;
  std::array<FdnLine, kFdnLines> fdn;

  float in_hp[2] = {0.0f, 0.0f};
  float in_lp[2] = {0.0f, 0.0f};
  internal::QuadLfo lfo;

  // Per-frame smoothers (all updated once per frame outside channel/line loops).
  internal::SmoothValue sm_dry, sm_early, sm_late, sm_level, sm_wander;
  internal::SmoothValue sm_size, sm_width, sm_predelay, sm_diff, sm_send;
  internal::SmoothValue sm_in_scale;
  internal::SmoothValue sm_low_t, sm_high_t, sm_hp_t, sm_lp_t;
  std::array<internal::SmoothValue, kFdnLines> sm_g_low, sm_g_mid, sm_g_high;

  void Resize(float sample_rate) {
    sr = sample_rate > 0.0f ? sample_rate : 48000.0f;
    for (int ch = 0; ch < 2; ++ch) {
      predelay_line[ch].Prepare(sr, kMaxPredelayMs);
      er_line[ch].Prepare(sr, kMaxErMs);
      for (int a = 0; a < kInputAllpasses; ++a) diff[ch][a].Prepare(sr, kMaxDiffMs);
    }
    for (auto& f : fdn) f.Prepare(sr);
    Silence();
  }

  void Silence() {
    for (int ch = 0; ch < 2; ++ch) {
      predelay_line[ch].Reset();
      er_line[ch].Reset();
      for (int a = 0; a < kInputAllpasses; ++a) diff[ch][a].Reset();
      in_hp[ch] = 0.0f;
      in_lp[ch] = 0.0f;
    }
    for (auto& f : fdn) f.Clear();
    lfo.Reset(0.0f);
    sm_dry.Reset();
    sm_early.Reset();
    sm_late.Reset();
    sm_level.Reset();
    sm_wander.Reset();
    sm_size.Reset();
    sm_width.Reset();
    sm_predelay.Reset();
    sm_diff.Reset();
    sm_send.Reset();
    sm_in_scale.Reset();
    sm_low_t.Reset();
    sm_high_t.Reset();
    sm_hp_t.Reset();
    sm_lp_t.Reset();
    for (int i = 0; i < kFdnLines; ++i) {
      sm_g_low[i].Reset();
      sm_g_mid[i].Reset();
      sm_g_high[i].Reset();
    }
  }
};

DragonflyHallReverb::DragonflyHallReverb() : impl_(std::make_unique<Impl>()) {
  impl_->Resize(48000.0f);
}

DragonflyHallReverb::~DragonflyHallReverb() = default;

void DragonflyHallReverb::Reset(double sample_rate) {
  impl_->Resize(static_cast<float>(sample_rate));
}

void DragonflyHallReverb::Mute() { impl_->Silence(); }

void DragonflyHallReverb::Process(const float* const* input, float* const* output,
                                  int num_frames) {
  if (num_frames <= 0) return;
  Impl& st = *impl_;
  const float sr = st.sr;
  const float ms_to_samps = sr / 1000.0f;
  const float smooth_a = internal::SmoothCoeff(kSmoothTauS, sr);

  const float dry_tgt = std::clamp(st.dry, 0.0f, 100.0f) / 100.0f;
  const float early_tgt = std::clamp(st.early, 0.0f, 100.0f) / 100.0f;
  const float late_tgt = std::clamp(st.late, 0.0f, 100.0f) / 100.0f;
  const float level_tgt = std::clamp(st.level, 0.0f, 150.0f) / 100.0f * kWetMakeup;
  const float size_tgt = std::clamp(st.size, 10.0f, 60.0f) / 30.0f;
  const float width_tgt = std::clamp(st.width, 50.0f, 150.0f) / 100.0f;
  const float predelay_tgt = std::clamp(st.predelay, 0.0f, 100.0f) * ms_to_samps;
  const float diff_tgt = 0.25f + 0.45f * (std::clamp(st.diffuse, 0.0f, 100.0f) / 100.0f);
  const float send_tgt = std::clamp(st.early_send, 0.0f, 100.0f) / 100.0f;

  const float hp_t_tgt = st.low_cut > 1.0f
                             ? internal::OnePoleCoeff(std::clamp(st.low_cut, 0.0f, 200.0f), sr)
                             : 0.0f;
  const float high_cut = std::clamp(st.high_cut, 1000.0f, 16000.0f);
  const float lp_t_tgt = high_cut < 15950.0f ? internal::OnePoleCoeff(high_cut, sr) : 1.0f;

  // Crossover frequencies for 3-band FDN decay shaping. Keep high_xo > low_xo.
  const float low_xo = std::clamp(st.low_xo, 200.0f, 1200.0f);
  const float high_xo = std::max(std::clamp(st.high_xo, 1000.0f, 16000.0f), low_xo + 200.0f);
  const float low_t_tgt = internal::OnePoleCoeff(low_xo, sr);
  const float high_t_tgt = internal::OnePoleCoeff(high_xo, sr);

  const float decay = std::max(st.decay, 0.1f);
  const float low_decay = std::max(decay * std::clamp(st.low_mult, 0.5f, 2.5f), 0.05f);
  const float high_decay = std::max(decay * std::clamp(st.high_mult, 0.2f, 1.2f), 0.05f);

  float g_low_tgt[kFdnLines];
  float g_mid_tgt[kFdnLines];
  float g_high_tgt[kFdnLines];
  float g_mid_sum = 0.0f;
  for (int i = 0; i < kFdnLines; ++i) {
    const float t_sec = kFdnMs[i] * size_tgt / 1000.0f;
    g_mid_tgt[i] = std::clamp(std::pow(10.0f, -3.0f * t_sec / decay), 0.0f, 0.9985f);
    g_low_tgt[i] = std::clamp(std::pow(10.0f, -3.0f * t_sec / low_decay), 0.0f, 0.9985f);
    g_high_tgt[i] = std::clamp(std::pow(10.0f, -3.0f * t_sec / high_decay), 0.0f, 0.9985f);
    g_mid_sum += g_mid_tgt[i];
  }
  // RT60 energy normalizer: holds wet RMS consistent across decay = 0.5..10s.
  const float g_avg = g_mid_sum / static_cast<float>(kFdnLines);
  // The lines are read after their decay gain, so short decays lose a further
  // g^2 on the way out; divide it back (bounded, or a tiny decay would explode).
  const float g_sq = g_avg * g_avg;
  const float in_scale_tgt = std::sqrt(std::max(1.0f - g_sq, 0.003f) / std::max(g_sq, 0.2f)) * 0.72f;

  const float spin = std::clamp(st.spin, 0.0f, 10.0f);
  const float mod_scale = std::clamp(st.modulation, 0.0f, 100.0f) / 100.0f;
  // The full 0..40 range maps to +/-1.2 ms: lush shimmer without pitch wobble.
  const float wander_tgt = std::clamp(st.wander, 0.0f, 40.0f) * 0.03f * mod_scale * ms_to_samps;
  st.lfo.SetFreq(spin, sr);

  const float max_fdn_samps = (kMaxFdnMs - 2.0f) * ms_to_samps;
  const float max_er_samps = (kMaxErMs - 2.0f) * ms_to_samps;

  for (int n = 0; n < num_frames; ++n) {
    const float in_l = input[0][n];
    const float in_r = input[1][n];

    // Advance all smoothers exactly once per frame.
    const float dry_g = st.sm_dry.Step(dry_tgt, smooth_a);
    const float early_g = st.sm_early.Step(early_tgt, smooth_a);
    const float late_g = st.sm_late.Step(late_tgt, smooth_a);
    const float level_g = st.sm_level.Step(level_tgt, smooth_a);
    const float wander_samps = st.sm_wander.Step(wander_tgt, smooth_a);
    const float size_s = st.sm_size.Step(size_tgt, smooth_a);
    const float width = st.sm_width.Step(width_tgt, smooth_a);
    const float predelay_s = st.sm_predelay.Step(predelay_tgt, smooth_a);
    const float diff_g = st.sm_diff.Step(diff_tgt, smooth_a);
    const float send = st.sm_send.Step(send_tgt, smooth_a);
    const float in_scale = st.sm_in_scale.Step(in_scale_tgt, smooth_a);
    const float low_t = st.sm_low_t.Step(low_t_tgt, smooth_a);
    const float high_t = st.sm_high_t.Step(high_t_tgt, smooth_a);
    const float hp_t = st.sm_hp_t.Step(hp_t_tgt, smooth_a);
    const float lp_t = st.sm_lp_t.Step(lp_t_tgt, smooth_a);

    float er_out[2] = {0.0f, 0.0f};
    float tank_in[2] = {0.0f, 0.0f};

    for (int ch = 0; ch < 2; ++ch) {
      float x = (ch == 0) ? in_l : in_r;
      if (hp_t > 0.0f) {
        st.in_hp[ch] = internal::FlushDenormal(st.in_hp[ch] + hp_t * (x - st.in_hp[ch]));
        x -= st.in_hp[ch];
      }
      if (lp_t < 0.9999f) {
        st.in_lp[ch] = internal::FlushDenormal(st.in_lp[ch] + lp_t * (x - st.in_lp[ch]));
        x = st.in_lp[ch];
      }

      const float delayed = internal::ReadPredelay(st.predelay_line[ch], x, predelay_s);

      // Shared-buffer early reflections (8 decorrelated taps per channel).
      st.er_line[ch].Write(delayed);
      float er_sum = 0.0f;
      for (int t = 0; t < kErTaps; ++t) {
        const float tap_samps =
            std::clamp(kErMs[ch][t] * size_s * ms_to_samps, 4.0f, max_er_samps);
        er_sum += st.er_line[ch].ReadSamples(tap_samps) * kErGains[t];
      }
      er_out[ch] = er_sum * 0.30f;

      // 2-stage stereo input diffusion feeding the FDN tank.
      float d_sig = delayed + send * er_out[ch];
      for (int a = 0; a < kInputAllpasses; ++a) {
        const float ap_samps = std::max(kDiffMs[ch][a] * ms_to_samps, 4.0f);
        d_sig = st.diff[ch][a].Process(d_sig, ap_samps, diff_g);
      }
      tank_in[ch] = d_sig * in_scale;
    }

    // 8-channel Hadamard FDN with quadrature LFO modulation.
    st.lfo.Step();
    const float lfo_vals[4] = {st.lfo.s, st.lfo.c, -st.lfo.s, -st.lfo.c};

    float taps[kFdnLines];
    for (int i = 0; i < kFdnLines; ++i) {
      const float g_low = st.sm_g_low[i].Step(g_low_tgt[i], smooth_a);
      const float g_mid = st.sm_g_mid[i].Step(g_mid_tgt[i], smooth_a);
      const float g_high = st.sm_g_high[i].Step(g_high_tgt[i], smooth_a);

      float d_samps = kFdnMs[i] * size_s * ms_to_samps +
                      wander_samps * lfo_vals[i & 3] * (i >= 4 ? 0.65f : 1.0f);
      d_samps = std::clamp(d_samps, 4.0f, max_fdn_samps);

      FdnLine& f = st.fdn[i];
      const float raw = f.line.ReadSamples(d_samps);
      // Complementary 3-band RT60 damping inside the feedback loop.
      f.lp_low = internal::FlushDenormal(f.lp_low + low_t * (raw - f.lp_low));
      f.lp_high = internal::FlushDenormal(f.lp_high + high_t * (raw - f.lp_high));
      const float low_b = f.lp_low;
      const float mid_b = f.lp_high - f.lp_low;
      const float high_b = raw - f.lp_high;
      taps[i] = low_b * g_low + mid_b * g_mid + high_b * g_high;
    }

    // Orthogonal stereo output readout before mixing (even taps -> L, odd -> R).
    const float late_l = (taps[0] - taps[2] + taps[4] - taps[6]) * 0.48f;
    const float late_r = (taps[1] - taps[3] + taps[5] - taps[7]) * 0.48f;

    // Unitary 8x8 Hadamard mixing + stereo injection back into delay lines.
    internal::Hadamard8(taps);
    for (int i = 0; i < kFdnLines; ++i) {
      const float inj = (i & 1) == 0 ? tank_in[0] : tank_in[1];
      st.fdn[i].line.Write(internal::FlushDenormal(taps[i] + inj));
    }

    const float wet_l = level_g * (early_g * er_out[0] + late_g * late_l);
    const float wet_r = level_g * (early_g * er_out[1] + late_g * late_r);
    const float mid = 0.5f * (wet_l + wet_r);
    const float side = 0.5f * (wet_l - wet_r) * width;
    output[0][n] = dry_g * in_l + mid + side;
    output[1][n] = dry_g * in_r + mid - side;
  }
}

int DragonflyHallReverb::ParamCount() { return kParamCount; }

const DragonflyHallReverb::ParamInfo& DragonflyHallReverb::GetParamInfo(int index) {
  return kParamInfo[static_cast<size_t>(index)];
}

float DragonflyHallReverb::GetParam(int index) const {
  const Impl& st = *impl_;
  switch (index) {
    case kDryLevel: return st.dry;
    case kEarlyLevel: return st.early;
    case kLateLevel: return st.late;
    case kSize: return st.size;
    case kWidth: return st.width;
    case kPredelay: return st.predelay;
    case kDiffuse: return st.diffuse;
    case kLowCut: return st.low_cut;
    case kLowXo: return st.low_xo;
    case kLowMult: return st.low_mult;
    case kHighCut: return st.high_cut;
    case kHighXo: return st.high_xo;
    case kHighMult: return st.high_mult;
    case kSpin: return st.spin;
    case kWander: return st.wander;
    case kDecay: return st.decay;
    case kEarlySend: return st.early_send;
    case kModulation: return st.modulation;
    case kLevel: return st.level;
    default: return 0.0f;
  }
}

void DragonflyHallReverb::SetParam(int index, float value) {
  Impl& st = *impl_;
  switch (index) {
    case kDryLevel: st.dry = std::clamp(value, 0.0f, 100.0f); break;
    case kEarlyLevel: st.early = std::clamp(value, 0.0f, 100.0f); break;
    case kLateLevel: st.late = std::clamp(value, 0.0f, 100.0f); break;
    case kSize: st.size = std::clamp(value, 10.0f, 60.0f); break;
    case kWidth: st.width = std::clamp(value, 50.0f, 150.0f); break;
    case kPredelay: st.predelay = std::clamp(value, 0.0f, 100.0f); break;
    case kDiffuse: st.diffuse = std::clamp(value, 0.0f, 100.0f); break;
    case kLowCut: st.low_cut = std::clamp(value, 0.0f, 200.0f); break;
    case kLowXo: st.low_xo = std::clamp(value, 200.0f, 1200.0f); break;
    case kLowMult: st.low_mult = std::clamp(value, 0.5f, 2.5f); break;
    case kHighCut: st.high_cut = std::clamp(value, 1000.0f, 16000.0f); break;
    case kHighXo: st.high_xo = std::clamp(value, 1000.0f, 16000.0f); break;
    case kHighMult: st.high_mult = std::clamp(value, 0.2f, 1.2f); break;
    case kSpin: st.spin = std::clamp(value, 0.0f, 10.0f); break;
    case kWander: st.wander = std::clamp(value, 0.0f, 40.0f); break;
    case kDecay: st.decay = std::clamp(value, 0.1f, 10.0f); break;
    case kEarlySend: st.early_send = std::clamp(value, 0.0f, 100.0f); break;
    case kModulation: st.modulation = std::clamp(value, 0.0f, 100.0f); break;
    case kLevel: st.level = std::clamp(value, 0.0f, 150.0f); break;
    default: break;
  }
}

}  // namespace dsp
}  // namespace openaxe
