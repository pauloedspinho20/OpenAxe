#include "openaxe/dsp/dragonfly_early_reflections.h"

// Studio-grade shared-buffer stereo Early Reflections (issue #618).
//
// Preserves the original 7 parameters and their order (so presets and
// plugin automation keep working) and appends `level`, the overall wet level.
//
// Improvements over the previous 24-buffer implementation:
//   - Single shared VariableDelay buffer per channel (12x memory reduction:
//     ~128 KB instead of ~1.5 MB, keeping the buffer hot in L1/L2 cache).
//   - 12 decorrelated L/R taps per channel for a genuine stereo image even from
//     a mono source; `program` 0..7 picks one of 8 reflection patterns.
//   - Gentle 2-stage short allpass diffusion so reflections sound like real
//     acoustic room boundaries rather than dry comb slapbacks.
//   - Full per-frame parameter smoothing (tap times included) so knob moves are completely zipper-free.

#include <algorithm>
#include <array>
#include <cmath>
#include <memory>

#include "internal/reverb_dsp.h"
#include "internal/variable_delay.h"

namespace openaxe {
namespace dsp {
namespace {

constexpr int kParamCount = 8;

constexpr int kDryLevel = 0;
constexpr int kEarlyLevel = 1;  // wet level
constexpr int kProgram = 2;
constexpr int kSize = 3;
constexpr int kWidth = 4;
constexpr int kLowCut = 5;
constexpr int kHighCut = 6;
constexpr int kLevel = 7;  // scales the whole wet signal, never the dry

const DragonflyEarlyReflections::ParamInfo kParamInfo[kParamCount] = {
#include "generated/dragonfly_early_reflections_params.inc"
};

constexpr int kTaps = 12;
constexpr int kDiffStages = 2;

// Decorrelated L/R tap times (ms) at nominal size = 30 m.
constexpr float kTapMs[2][kTaps] = {
    {2.9f, 5.7f, 9.1f, 13.4f, 18.6f, 24.3f, 30.8f, 37.9f, 45.7f, 54.1f, 62.9f, 72.4f},
    {3.8f, 6.9f, 10.8f, 15.2f, 20.9f, 26.8f, 33.7f, 41.2f, 49.1f, 57.6f, 66.8f, 76.3f},
};
constexpr float kTapGain[kTaps] = {0.55f, -0.48f, 0.43f, -0.38f, 0.34f, -0.30f,
                                   0.27f, -0.24f, 0.21f, -0.19f, 0.17f, -0.15f};

// Each program is a room shape: an overall scale (small -> large) plus a warp
// on where the taps fall. Above 1 crowds reflections toward the start (close
// walls, long tail of stragglers); below 1 opens a gap first (far walls).
// Program 2, the default, is the table as written.
constexpr int kPrograms = 8;
constexpr float kProgramWarp[kPrograms] = {1.25f, 1.10f, 1.00f, 0.90f, 1.40f, 0.80f, 1.20f, 0.70f};
constexpr float kLastTapMs = 76.3f;  // longest tap above; warps leave it in place

// Gentle short boundary diffusers (decorrelated L/R, ms).
constexpr float kDiffMs[2][kDiffStages] = {
    {1.31f, 2.83f},
    {1.57f, 3.17f},
};
constexpr float kDiffGain = 0.35f;

constexpr float kMaxTapMs = 260.0f;
constexpr float kMaxDiffMs = 10.0f;
constexpr float kSmoothTauS = 0.020f;

}  // namespace

struct DragonflyEarlyReflections::Impl {
  float dry = 80.0f, wet = 80.0f, program = 2.0f;
  float size = 30.0f, width = 100.0f, low_cut = 0.0f, high_cut = 12000.0f;
  float level = 100.0f;

  float sr = 48000.0f;
  // One shared delay buffer per channel (instead of 12 per channel).
  std::array<internal::VariableDelay, 2> line;
  std::array<std::array<internal::AllpassStage, kDiffStages>, 2> diff;
  float lp[2] = {0.0f, 0.0f};
  float hp[2] = {0.0f, 0.0f};

  internal::SmoothValue sm_dry, sm_wet, sm_level, sm_width, sm_lp_t, sm_hp_t;
  std::array<std::array<internal::SmoothValue, kTaps>, 2> sm_tap;

  void Resize(float sample_rate) {
    sr = sample_rate > 0.0f ? sample_rate : 48000.0f;
    for (int ch = 0; ch < 2; ++ch) {
      line[ch].Prepare(sr, kMaxTapMs);
      for (int a = 0; a < kDiffStages; ++a) diff[ch][a].Prepare(sr, kMaxDiffMs);
    }
    Silence();
  }

  void Silence() {
    for (int ch = 0; ch < 2; ++ch) {
      line[ch].Reset();
      for (int a = 0; a < kDiffStages; ++a) diff[ch][a].Reset();
      lp[ch] = hp[ch] = 0.0f;
    }
    sm_dry.Reset();
    sm_wet.Reset();
    sm_level.Reset();
    for (auto& ch : sm_tap)
      for (auto& t : ch) t.Reset();
    sm_width.Reset();
    sm_lp_t.Reset();
    sm_hp_t.Reset();
  }
};

DragonflyEarlyReflections::DragonflyEarlyReflections() : impl_(std::make_unique<Impl>()) {
  impl_->Resize(48000.0f);
}

DragonflyEarlyReflections::~DragonflyEarlyReflections() = default;

void DragonflyEarlyReflections::Reset(double sample_rate) {
  impl_->Resize(static_cast<float>(sample_rate));
}

void DragonflyEarlyReflections::Mute() { impl_->Silence(); }

void DragonflyEarlyReflections::Process(const float* const* input, float* const* output,
                                        int num_frames) {
  if (num_frames <= 0) return;
  Impl& st = *impl_;
  const float sr = st.sr;
  const float ms_to_samps = sr / 1000.0f;
  const float smooth_a = internal::SmoothCoeff(kSmoothTauS, sr);

  const float dry_tgt = std::clamp(st.dry, 0.0f, 100.0f) / 100.0f;
  const float wet_tgt = std::clamp(st.wet, 0.0f, 100.0f) / 100.0f;
  const float level_tgt = std::clamp(st.level, 0.0f, 150.0f) / 100.0f;
  const int program = static_cast<int>(std::clamp(st.program, 0.0f, 7.0f) + 0.5f);
  const float program_scale = 0.6f + 0.143f * static_cast<float>(program);
  const float scale_tgt = std::clamp(st.size, 10.0f, 60.0f) / 30.0f * program_scale;
  const float width_tgt = std::clamp(st.width, 50.0f, 150.0f) / 100.0f;
  const float hc = std::clamp(st.high_cut, 1000.0f, 16000.0f);
  const float lp_t_tgt = hc < 15950.0f ? internal::OnePoleCoeff(hc, sr) : 1.0f;
  const float hp_t_tgt = st.low_cut > 1.0f
                             ? internal::OnePoleCoeff(std::clamp(st.low_cut, 0.0f, 200.0f), sr)
                             : 0.0f;

  const float max_tap_samps = (kMaxTapMs - 2.0f) * ms_to_samps;
  float tap_tgt[2][kTaps];
  for (int ch = 0; ch < 2; ++ch) {
    for (int t = 0; t < kTaps; ++t) {
      const float ms = kLastTapMs * std::pow(kTapMs[ch][t] / kLastTapMs, kProgramWarp[program]);
      tap_tgt[ch][t] = std::clamp(ms * scale_tgt * ms_to_samps, 2.0f, max_tap_samps);
    }
  }

  for (int n = 0; n < num_frames; ++n) {
    const float in_l = input[0][n];
    const float in_r = input[1][n];

    const float dry_g = st.sm_dry.Step(dry_tgt, smooth_a);
    const float wet_g =
        st.sm_wet.Step(wet_tgt, smooth_a) * st.sm_level.Step(level_tgt, smooth_a);
    const float width = st.sm_width.Step(width_tgt, smooth_a);
    const float lp_t = st.sm_lp_t.Step(lp_t_tgt, smooth_a);
    const float hp_t = st.sm_hp_t.Step(hp_t_tgt, smooth_a);

    float wet_ch[2] = {0.0f, 0.0f};
    for (int ch = 0; ch < 2; ++ch) {
      const float in = (ch == 0) ? in_l : in_r;
      st.line[ch].Write(in);
      float cluster = 0.0f;
      for (int t = 0; t < kTaps; ++t) {
        const float delay_samps = st.sm_tap[ch][t].Step(tap_tgt[ch][t], smooth_a);
        cluster += st.line[ch].ReadSamples(delay_samps) * kTapGain[t];
      }
      cluster *= 0.45f;

      for (int a = 0; a < kDiffStages; ++a) {
        cluster = st.diff[ch][a].Process(cluster, std::max(kDiffMs[ch][a] * ms_to_samps, 4.0f),
                                         kDiffGain);
      }

      if (lp_t < 0.9999f) {
        st.lp[ch] = internal::FlushDenormal(st.lp[ch] + lp_t * (cluster - st.lp[ch]));
        cluster = st.lp[ch];
      }
      if (hp_t > 0.0f) {
        st.hp[ch] = internal::FlushDenormal(st.hp[ch] + hp_t * (cluster - st.hp[ch]));
        cluster -= st.hp[ch];
      }
      wet_ch[ch] = cluster;
    }

    const float mid = 0.5f * (wet_ch[0] + wet_ch[1]);
    const float side = 0.5f * (wet_ch[0] - wet_ch[1]) * width;
    output[0][n] = dry_g * in_l + wet_g * (mid + side);
    output[1][n] = dry_g * in_r + wet_g * (mid - side);
  }
}

int DragonflyEarlyReflections::ParamCount() { return kParamCount; }

const DragonflyEarlyReflections::ParamInfo& DragonflyEarlyReflections::GetParamInfo(int index) {
  return kParamInfo[static_cast<size_t>(index)];
}

float DragonflyEarlyReflections::GetParam(int index) const {
  const Impl& st = *impl_;
  switch (index) {
    case kDryLevel: return st.dry;
    case kEarlyLevel: return st.wet;
    case kProgram: return st.program;
    case kSize: return st.size;
    case kWidth: return st.width;
    case kLowCut: return st.low_cut;
    case kHighCut: return st.high_cut;
    case kLevel: return st.level;
    default: return 0.0f;
  }
}

void DragonflyEarlyReflections::SetParam(int index, float value) {
  Impl& st = *impl_;
  switch (index) {
    case kDryLevel: st.dry = std::clamp(value, 0.0f, 100.0f); break;
    case kEarlyLevel: st.wet = std::clamp(value, 0.0f, 100.0f); break;
    case kProgram: st.program = std::clamp(value, 0.0f, 7.0f); break;
    case kSize: st.size = std::clamp(value, 10.0f, 60.0f); break;
    case kWidth: st.width = std::clamp(value, 50.0f, 150.0f); break;
    case kLowCut: st.low_cut = std::clamp(value, 0.0f, 200.0f); break;
    case kHighCut: st.high_cut = std::clamp(value, 1000.0f, 16000.0f); break;
    case kLevel: st.level = std::clamp(value, 0.0f, 150.0f); break;
    default: break;
  }
}

}  // namespace dsp
}  // namespace openaxe
