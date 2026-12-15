#include "openaxe/dsp/flanger.h"

// Studio-grade Analog Flanger DSP (issue #624, closes #391):
//   - Clamped SetParam bounds (feedback in [-0.9, +0.9], safe delay/depth/rate).
//   - Bipolar feedback: positive for classic resonant jet sweep, negative for
//     hollow Electric Mistress / A/DA odd-harmonic comb notches.
//   - Exponential delay-time sweep (hoisted log-ratio per block) so comb
//     notches glide evenly across musical octaves instead of dwelling at lows.
//   - Warm feedback path: 7.5 kHz 1-pole HF damping + tanh soft saturation +
//     20 Hz DC blocker so high resonance stays musical and bounded.
//   - Zero-trig smoothed triangle LFO and Lagrange3 VariableDelay reads.

#include <algorithm>
#include <array>
#include <cmath>

#include "internal/variable_delay.h"

namespace openaxe::dsp {

namespace {

constexpr int kRateParam = 0;
constexpr int kDepthParam = 1;
constexpr int kFeedbackParam = 2;
constexpr int kDelayParam = 3;
constexpr int kParamCount = 4;

const Flanger::ParamInfo kParamInfo[kParamCount] = {
#include "generated/flanger_params.inc"
};

constexpr float kMaxDelayMs = 8.5f;
constexpr float kFeedbackLpHz = 7500.0f;
constexpr float kTwoPi = 6.28318530718f;

inline float FlushDenormal(float v) { return std::fabs(v) < 1e-20f ? 0.0f : v; }

// Smoothly rounded unipolar triangle in [0, 1] for phase in [0, 1).
inline float UnipolarSmoothTriangle(float phase) {
  const float tri = phase < 0.5f ? (phase * 2.0f) : (2.0f - phase * 2.0f);
  // Smoothstep-blended triangle: constant glide through middle, soft peaks.
  const float smooth = tri * tri * (3.0f - 2.0f * tri);
  return 0.65f * tri + 0.35f * smooth;
}

struct Channel {
  internal::VariableDelay line;
  float phase = 0.0f;
  float fb_lp = 0.0f;
  float dc_x1 = 0.0f;
  float dc_y1 = 0.0f;

  void Prepare(float sr) {
    line.Prepare(sr, kMaxDelayMs);
    phase = 0.0f;
    fb_lp = 0.0f;
    dc_x1 = 0.0f;
    dc_y1 = 0.0f;
  }
};

}  // namespace

struct Flanger::Impl {
  std::array<Channel, 2> channels;
  float rate = 0.2f;
  float depth = 0.4f;
  float feedback = 0.25f;
  float delay = 0.3f;
  float sample_rate = 48000.0f;

  void ApplySampleRate() {
    for (auto& ch : channels) ch.Prepare(sample_rate);
  }
};

Flanger::Flanger() : impl_(std::make_unique<Impl>()) { impl_->ApplySampleRate(); }

Flanger::~Flanger() = default;

void Flanger::Reset(double sample_rate) {
  impl_->sample_rate = static_cast<float>(sample_rate > 0.0 ? sample_rate : 48000.0);
  impl_->ApplySampleRate();
}

void Flanger::Process(const float* const* input, float* const* output, int num_frames) {
  if (num_frames <= 0) return;
  const float sr = impl_->sample_rate;
  const float fb = std::clamp(impl_->feedback, -0.9f, 0.9f);
  const float min_delay = std::clamp(impl_->delay, 0.1f, 3.0f);
  const float mod_depth = std::clamp(impl_->depth, 0.0f, 5.0f);
  const float max_delay = std::min(min_delay + mod_depth, kMaxDelayMs - 0.2f);
  const float log_ratio = std::log(std::max(max_delay / min_delay, 1.0f));
  const float phase_step = std::clamp(impl_->rate, 0.1f, 10.0f) / sr;

  const float lp_coeff = 1.0f - std::exp(-kTwoPi * kFeedbackLpHz / sr);
  const float dc_r = std::exp(-kTwoPi * 20.0f / sr);

  for (int ch = 0; ch < 2; ++ch) {
    Channel& c = impl_->channels[static_cast<size_t>(ch)];
    float phase = c.phase;
    for (int i = 0; i < num_frames; ++i) {
      const float in = input[ch][i];
      const float u = UnipolarSmoothTriangle(phase);
      // Exponential delay sweep: glides comb notches evenly across octaves.
      const float delay_ms = min_delay * std::exp(u * log_ratio);
      const float wet = c.line.Read(delay_ms, sr);

      float fb_sig = 0.0f;
      if (std::fabs(fb) > 1e-5f) {
        c.fb_lp = FlushDenormal(c.fb_lp + lp_coeff * (wet - c.fb_lp));
        const float sat = std::tanh(c.fb_lp * 1.25f) / 1.25f;
        const float dc_out = FlushDenormal(sat - c.dc_x1 + dc_r * c.dc_y1);
        c.dc_x1 = sat;
        c.dc_y1 = dc_out;
        fb_sig = dc_out * fb;
      }

      c.line.Write(FlushDenormal(in + fb_sig));
      output[ch][i] = wet;

      phase += phase_step;
      if (phase >= 1.0f) phase -= 1.0f;
    }
    c.phase = phase;
  }
}

int Flanger::ParamCount() { return kParamCount; }

const Flanger::ParamInfo& Flanger::GetParamInfo(int index) {
  return kParamInfo[static_cast<size_t>(index)];
}

float Flanger::GetParam(int index) const {
  switch (index) {
    case kRateParam: return impl_->rate;
    case kDepthParam: return impl_->depth;
    case kFeedbackParam: return impl_->feedback;
    case kDelayParam: return impl_->delay;
    default: return 0.0f;
  }
}

void Flanger::SetParam(int index, float value) {
  switch (index) {
    case kRateParam: impl_->rate = std::clamp(value, 0.1f, 10.0f); break;
    case kDepthParam: impl_->depth = std::clamp(value, 0.1f, 5.0f); break;
    case kFeedbackParam: impl_->feedback = std::clamp(value, -0.9f, 0.9f); break;
    case kDelayParam: impl_->delay = std::clamp(value, 0.1f, 3.0f); break;
    default: return;
  }
}

}  // namespace openaxe::dsp
