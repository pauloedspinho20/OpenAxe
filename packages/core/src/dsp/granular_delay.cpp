#include "openaxe/dsp/granular_delay.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <memory>

#include "Core/DenormalGuard.h"
#include "internal/grain_cloud.h"

namespace openaxe::dsp {

namespace {

constexpr int kTimeParam = 0;
constexpr int kGrainSizeParam = 1;
constexpr int kDensityParam = 2;
constexpr int kPitchParam = 3;
constexpr int kJitterParam = 4;
constexpr int kFeedbackParam = 5;
constexpr int kSpreadParam = 6;
constexpr int kCharacterParam = 7;
constexpr int kFreezeParam = 8;
constexpr int kParamCount = 9;

const DsparkParamInfo kParamInfo[kParamCount] = {
#include "generated/granular_delay_params.inc"
};

constexpr double kTwoPi = 6.283185307179586476925;

// What a repeat loses on its way round: always a little treble, more with
// Character, and the rumble that repeats shifted down would pile up.
constexpr double kBrightHz = 12000.0;
constexpr double kDarkHz = 1500.0;
constexpr double kRumbleHz = 30.0;
// Saturator gain at full Character.
constexpr float kMaxGrit = 4.0f;

// tanh at a gain of 1 for quiet signals. It can only ever take level away, so
// the loop stays under the Feedback setting.
float Saturate(float x, float g) { return g < 1e-3f ? x : std::tanh(x * g) / g; }

}  // namespace

struct GranularDelay::Impl {
  std::array<float, kParamCount> params{400.0f, 80.0f, 25.0f, 0.0f, 0.1f, 0.3f, 0.5f, 0.0f, 0.0f};
  double sample_rate = 48000.0;
  internal::GrainCloud cloud;
  float dark[2] = {0.0f, 0.0f};    // the loop's low-pass
  float rumble[2] = {0.0f, 0.0f};  // and what its high-pass takes out

  void Prepare(double sr) {
    sample_rate = sr > 0.0 ? sr : 48000.0;
    cloud.Prepare(sample_rate, kParamInfo[kTimeParam].max_value * 1e-3,
                  kParamInfo[kGrainSizeParam].max_value * 1e-3);
    for (int ch = 0; ch < 2; ++ch) dark[ch] = rumble[ch] = 0.0f;
  }

  float OnePole(double hz) const {
    return static_cast<float>(1.0 - std::exp(-kTwoPi * hz / sample_rate));
  }
};

GranularDelay::GranularDelay() : impl_(std::make_unique<Impl>()) { impl_->Prepare(48000.0); }
GranularDelay::~GranularDelay() = default;

void GranularDelay::Reset(double sample_rate) { impl_->Prepare(sample_rate); }

void GranularDelay::Process(const float* const* input, float* const* output, int num_frames) {
  if (num_frames <= 0) return;
  dspark::DenormalGuard guard;
  Impl& st = *impl_;
  const auto& p = st.params;

  internal::GrainCloud::Settings s;
  s.distance = std::round(p[kTimeParam] * 1e-3 * st.sample_rate);
  s.length = p[kGrainSizeParam] * 1e-3 * st.sample_rate;
  s.overlap = static_cast<double>(p[kDensityParam]) * p[kGrainSizeParam] * 1e-3;
  s.rate = p[kPitchParam] == 0.0f ? 1.0 : std::exp2(p[kPitchParam] / 12.0);
  s.jitter = p[kJitterParam];
  s.spread = p[kSpreadParam];
  s.freeze = p[kFreezeParam] >= 0.5f;

  const float character = p[kCharacterParam];
  const float treble = st.OnePole(kBrightHz * std::pow(kDarkHz / kBrightHz, character));
  const float bass = st.OnePole(kRumbleHz);
  const float grit = character * kMaxGrit;
  const float feedback = p[kFeedbackParam];
  const float across = 0.5f * s.spread;  // share of a repeat that changes sides

  for (int i = 0; i < num_frames; ++i) {
    const auto frame = st.cloud.Read(s);
    float loop[2] = {frame.loop_l, frame.loop_r};
    for (int ch = 0; ch < 2; ++ch) {
      st.dark[ch] += treble * (loop[ch] - st.dark[ch]);
      st.rumble[ch] += bass * (st.dark[ch] - st.rumble[ch]);
      loop[ch] = feedback * Saturate(st.dark[ch] - st.rumble[ch], grit);
    }
    const float in_l = input[0][i], in_r = input[1][i];
    st.cloud.Write(in_l + loop[0] + across * (loop[1] - loop[0]),
                   in_r + loop[1] + across * (loop[0] - loop[1]));
    output[0][i] = frame.l;
    output[1][i] = frame.r;
  }
}

bool GranularDelay::IsFrozen() const { return impl_->params[kFreezeParam] >= 0.5f; }

int GranularDelay::ParamCount() { return kParamCount; }

const GranularDelay::ParamInfo& GranularDelay::GetParamInfo(int index) {
  return kParamInfo[static_cast<size_t>(index)];
}

float GranularDelay::GetParam(int index) const {
  if (index < 0 || index >= kParamCount) return 0.0f;
  return impl_->params[static_cast<size_t>(index)];
}

// Clamped here because nothing else does: a host's automation or a preset can
// hold any value.
void GranularDelay::SetParam(int index, float value) {
  if (index < 0 || index >= kParamCount) return;
  const ParamInfo& info = kParamInfo[index];
  value = std::clamp(value, info.min_value, info.max_value);
  if (index == kFreezeParam) value = value >= 0.5f ? 1.0f : 0.0f;
  impl_->params[static_cast<size_t>(index)] = value;
}

}  // namespace openaxe::dsp
