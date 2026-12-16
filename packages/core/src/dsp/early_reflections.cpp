#include "openaxe/dsp/early_reflections.h"

// Shared-buffer stereo early reflections (issue #618).
//
// Preserves the original 7 parameters and their order (so presets and
// plugin automation keep working) and appends `wet_level` and `duck`.
//
// Improvements over the previous 24-buffer implementation:
//   - Single shared VariableDelay buffer per channel (12x memory reduction:
//     ~128 KB instead of ~1.5 MB, keeping the buffer hot in L1/L2 cache).
//   - 12 decorrelated L/R taps per channel for a genuine stereo image even from
//     a mono source; `program` 0..7 picks one of 8 reflection patterns.
//   - Gentle 2-stage short allpass diffusion so reflections sound like real
//     acoustic room boundaries rather than dry comb slapbacks.
//   - Full per-frame parameter smoothing; tap times crossfade, so Size and
//     Program changes don't bend the pitch.

#include <algorithm>
#include <array>
#include <cmath>
#include <memory>

#include "internal/reverb_dsp.h"
#include "internal/variable_delay.h"

namespace openaxe {
namespace dsp {
namespace {

constexpr int kParamCount = 9;

constexpr int kDryLevel = 0;
constexpr int kEarlyLevel = 1;  // wet level
constexpr int kProgram = 2;
constexpr int kSize = 3;
constexpr int kWidth = 4;
constexpr int kLowCut = 5;
constexpr int kHighCut = 6;
constexpr int kLevel = 7;  // scales the whole wet signal, never the dry
constexpr int kDuck = 8;

const EarlyReflections::ParamInfo kParamInfo[kParamCount] = {
#include "generated/early_reflections_params.inc"
};

constexpr int kTaps = 12;
constexpr int kDiffStages = 2;

// Tap times (ms) at nominal size = 30 m. The first lands on both sides at once,
// the rest take turns leading, so a mono source stays centred.
constexpr float kTapMs[2][kTaps] = {
    {3.3f, 6.9f, 9.1f, 15.2f, 18.6f, 26.8f, 30.8f, 41.2f, 45.7f, 57.6f, 62.9f, 76.3f},
    {3.3f, 5.7f, 10.8f, 13.4f, 20.9f, 24.3f, 33.7f, 37.9f, 49.1f, 54.1f, 66.8f, 72.4f},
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

struct EarlyReflections::Impl {
  float dry = 100.0f, wet = 80.0f, program = 2.0f;
  float size = 30.0f, width = 100.0f, low_cut = 0.0f, high_cut = 12000.0f;
  float level = 100.0f, duck = 0.0f;

  float sr = 48000.0f;
  // One shared delay buffer per channel (instead of 12 per channel).
  std::array<internal::VariableDelay, 2> line;
  std::array<std::array<internal::AllpassStage, kDiffStages>, 2> diff;
  float lp[2] = {0.0f, 0.0f};
  std::array<internal::LowCut, 2> low_cut_f;
  internal::Ducker ducker;

  internal::SmoothValue sm_dry, sm_wet, sm_level, sm_duck, sm_width, sm_lp_t, sm_hp;
  // Tap positions in samples, crossfaded when the size or program changes.
  internal::Crossfade taps;
  int tap_from[2][kTaps] = {};
  int tap_to[2][kTaps] = {};

  void Resize(float sample_rate) {
    sr = sample_rate > 0.0f ? sample_rate : 48000.0f;
    for (int ch = 0; ch < 2; ++ch) {
      line[ch].Prepare(sr, kMaxTapMs);
      for (int a = 0; a < kDiffStages; ++a) diff[ch][a].Prepare(sr, kMaxDiffMs);
    }
    ducker.Prepare(sr);
    Silence();
  }

  void Silence() {
    for (int ch = 0; ch < 2; ++ch) {
      line[ch].Reset();
      for (int a = 0; a < kDiffStages; ++a) diff[ch][a].Reset();
      lp[ch] = 0.0f;
      low_cut_f[static_cast<size_t>(ch)].Reset();
    }
    sm_dry.Reset();
    sm_wet.Reset();
    sm_level.Reset();
    sm_duck.Reset();
    ducker.Reset();
    taps.Reset();
    sm_width.Reset();
    sm_lp_t.Reset();
    sm_hp.Reset();
  }
};

EarlyReflections::EarlyReflections() : impl_(std::make_unique<Impl>()) {
  impl_->Resize(48000.0f);
}

EarlyReflections::~EarlyReflections() = default;

void EarlyReflections::Reset(double sample_rate) {
  impl_->Resize(static_cast<float>(sample_rate));
}

void EarlyReflections::Mute() { impl_->Silence(); }

void EarlyReflections::Process(const float* const* input, float* const* output,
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
  const float duck_tgt = std::clamp(st.duck, 0.0f, 100.0f) / 100.0f;
  const float hp_tgt = internal::LowCut::Coeff(st.low_cut, sr);

  const float max_tap_samps = (kMaxTapMs - 2.0f) * ms_to_samps;
  int tap_tgt[2][kTaps];
  for (int ch = 0; ch < 2; ++ch) {
    for (int t = 0; t < kTaps; ++t) {
      const float ms = kLastTapMs * std::pow(kTapMs[ch][t] / kLastTapMs, kProgramWarp[program]);
      tap_tgt[ch][t] = static_cast<int>(std::clamp(ms * scale_tgt * ms_to_samps, 2.0f, max_tap_samps));
    }
  }

  // One number that differs whenever the tap table does (scale stays below 4).
  const float tap_key = 10.0f * static_cast<float>(program) + scale_tgt;
  const float fade_step = 1.0f / (internal::kDelayFadeS * sr);

  for (int n = 0; n < num_frames; ++n) {
    const float in_l = input[0][n];
    const float in_r = input[1][n];

    const float dry_g = st.sm_dry.Step(dry_tgt, smooth_a);
    const float wet_g =
        st.sm_wet.Step(wet_tgt, smooth_a) * st.sm_level.Step(level_tgt, smooth_a) *
        st.ducker.Process(in_l, in_r, st.sm_duck.Step(duck_tgt, smooth_a));
    const float width = st.sm_width.Step(width_tgt, smooth_a);
    const float lp_t = st.sm_lp_t.Step(lp_t_tgt, smooth_a);
    const float hp_g = st.sm_hp.Step(hp_tgt, smooth_a);

    if (st.taps.Step(tap_key, fade_step)) {
      const bool first = !st.taps.Fading();
      std::copy_n(first ? &tap_tgt[0][0] : &st.tap_to[0][0], 2 * kTaps, &st.tap_from[0][0]);
      std::copy_n(&tap_tgt[0][0], 2 * kTaps, &st.tap_to[0][0]);
    }

    float wet_ch[2] = {0.0f, 0.0f};
    for (int ch = 0; ch < 2; ++ch) {
      const float in = (ch == 0) ? in_l : in_r;
      st.line[ch].Write(in);
      const auto sum = [&](const int* tap) {
        float s = 0.0f;
        for (int t = 0; t < kTaps; ++t) s += kTapGain[t] * internal::ReadTap(st.line[ch], tap[t]);
        return s;
      };
      float cluster = 0.45f * (st.taps.Fading() ? st.taps.Blend(sum(st.tap_from[ch]), sum(st.tap_to[ch]))
                                                : sum(st.tap_to[ch]));

      for (int a = 0; a < kDiffStages; ++a) {
        cluster = st.diff[ch][a].Process(cluster, std::max(kDiffMs[ch][a] * ms_to_samps, 4.0f),
                                         kDiffGain);
      }

      if (lp_t < 0.9999f) {
        st.lp[ch] = internal::FlushDenormal(st.lp[ch] + lp_t * (cluster - st.lp[ch]));
        cluster = st.lp[ch];
      }
      cluster = st.low_cut_f[static_cast<size_t>(ch)].Process(cluster, hp_g);
      wet_ch[ch] = cluster;
    }

    const float mid = 0.5f * (wet_ch[0] + wet_ch[1]);
    const float side = 0.5f * (wet_ch[0] - wet_ch[1]) * width;
    output[0][n] = dry_g * in_l + wet_g * (mid + side);
    output[1][n] = dry_g * in_r + wet_g * (mid - side);
  }
}

int EarlyReflections::ParamCount() { return kParamCount; }

const EarlyReflections::ParamInfo& EarlyReflections::GetParamInfo(int index) {
  return kParamInfo[static_cast<size_t>(index)];
}

float EarlyReflections::GetParam(int index) const {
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
    case kDuck: return st.duck;
    default: return 0.0f;
  }
}

void EarlyReflections::SetParam(int index, float value) {
  Impl& st = *impl_;
  switch (index) {
    case kDryLevel: st.dry = std::clamp(value, 0.0f, 100.0f); break;
    case kEarlyLevel: st.wet = std::clamp(value, 0.0f, 100.0f); break;
    case kProgram: st.program = std::clamp(value, 0.0f, 7.0f); break;
    case kSize: st.size = std::clamp(value, 10.0f, 60.0f); break;
    case kWidth: st.width = std::clamp(value, 50.0f, 150.0f); break;
    case kLowCut: st.low_cut = std::clamp(value, 0.0f, 600.0f); break;
    case kHighCut: st.high_cut = std::clamp(value, 1000.0f, 16000.0f); break;
    case kLevel: st.level = std::clamp(value, 0.0f, 150.0f); break;
    case kDuck: st.duck = std::clamp(value, 0.0f, 100.0f); break;
    default: break;
  }
}

}  // namespace dsp
}  // namespace openaxe
