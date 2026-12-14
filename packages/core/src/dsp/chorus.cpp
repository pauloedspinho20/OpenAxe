#include "openaxe/dsp/chorus.h"

// Studio-grade native stereo Chorus (issue #622):
//   - Replaces the dual-daisysp::Chorus wrapper (which ran 2 identical engines
//     per channel, used 2-point linear interpolation, capped buffers at 2400
//     samples / 25 ms @ 96 kHz, and took ~10 minutes to drift from mono to
//     stereo at default 0.2 Hz rate).
//   - Uses internal::VariableDelay (Lagrange3 cubic interpolation, power-of-two
//     masked wrap, sized for 45 ms at any sample rate including 96/192 kHz).
//   - Immediate quadrature stereo (90-degree L/R LFO offset + subtle rate
//     drift) when `stereo` is on; bit-identical mono when `stereo` is off.
//   - Softly rounded triangle LFO (smooth pitch turnarounds, zero trig in the
//     sample loop) + warm BBD lowpass & soft-clipped feedback loop.

#include <algorithm>
#include <array>
#include <cmath>

#include "internal/variable_delay.h"

namespace openaxe::dsp {

namespace {

constexpr int kRateParam = 0;
constexpr int kDepthParam = 1;
constexpr int kDelayParam = 2;
constexpr int kFeedbackParam = 3;
constexpr int kStereoParam = 4;
constexpr int kParamCount = 5;

const Chorus::ParamInfo kParamInfo[kParamCount] = {
#include "generated/chorus_params.inc"
};

// Covers max delay (30 ms) + max depth (10 ms) + slack at any sample rate.
constexpr float kMaxDelayMs = 45.0f;
constexpr float kMinTapMs = 0.5f;
constexpr float kMaxDepthFraction = 0.93f;
constexpr float kRightRateSpread = 1.015f;
constexpr float kFeedbackLpHz = 5500.0f;
constexpr float kTwoPi = 6.28318530718f;

inline float FlushDenormal(float v) { return std::fabs(v) < 1e-20f ? 0.0f : v; }

// Smoothly rounded triangle wave in [-1, 1] for phase in [0, 1).
// Constant pitch shift across most of the sweep like a classic BBD triangle
// LFO, with gentle cubic softening at the turnarounds. Zero trig calls.
inline float SmoothTriangle(float phase) {
  float t = phase * 4.0f;
  float tri;
  if (t < 1.0f) {
    tri = t;
  } else if (t < 3.0f) {
    tri = 2.0f - t;
  } else {
    tri = t - 4.0f;
  }
  // Subtle cubic rounding: 1.15*x - 0.15*x^3 stays in [-1, 1] and rounds peaks.
  return tri * (1.15f - 0.15f * tri * tri);
}

struct Channel {
  internal::VariableDelay line;
  float phase = 0.0f;
  float fb_lp = 0.0f;

  void Prepare(float sr) {
    line.Prepare(sr, kMaxDelayMs);
    phase = 0.0f;
    fb_lp = 0.0f;
  }
};

}  // namespace

struct Chorus::Impl {
  std::array<Channel, 2> channels;
  float rate = 0.2f;
  float depth = 0.8f;
  float delay = 5.5f;
  float feedback = 0.15f;
  float stereo = 1.0f;
  float sample_rate = 48000.0f;

  void Prepare(float sr) {
    sample_rate = sr > 0.0f ? sr : 48000.0f;
    for (auto& ch : channels) ch.Prepare(sample_rate);
    channels[0].phase = 0.0f;
    channels[1].phase = (stereo >= 0.5f) ? 0.25f : 0.0f;
  }
};

Chorus::Chorus() : impl_(std::make_unique<Impl>()) { impl_->Prepare(48000.0f); }

Chorus::~Chorus() = default;

void Chorus::Reset(double sample_rate) { impl_->Prepare(static_cast<float>(sample_rate)); }

void Chorus::Process(const float* const* input, float* const* output, int num_frames) {
  if (num_frames <= 0) return;
  Impl& st = *impl_;
  const float sr = st.sample_rate;
  const float rate = std::clamp(st.rate, 0.1f, 10.0f);
  const float base_delay = std::clamp(st.delay, 0.5f, 30.0f);
  const float max_depth = base_delay * kMaxDepthFraction;
  const float depth = std::clamp(st.depth, 0.0f, max_depth);
  const float fb = std::clamp(st.feedback, 0.0f, 0.5f);
  const bool is_stereo = st.stereo >= 0.5f;

  const float lp_coeff = 1.0f - std::exp(-kTwoPi * kFeedbackLpHz / sr);
  const float inc_l = rate / sr;
  const float inc_r = is_stereo ? (rate * kRightRateSpread / sr) : inc_l;

  // Keep right phase locked to left when mono mode is selected.
  if (!is_stereo) {
    st.channels[1].phase = st.channels[0].phase;
  }

  for (int i = 0; i < num_frames; ++i) {
    const float in_l = input[0][i];
    const float in_r = input[1][i];

    for (int ch = 0; ch < 2; ++ch) {
      Channel& c = st.channels[static_cast<size_t>(ch)];
      const float in = (ch == 0) ? in_l : in_r;
      const float lfo = SmoothTriangle(c.phase);
      const float delay_ms = std::clamp(base_delay + lfo * depth, kMinTapMs, kMaxDelayMs - 1.0f);

      const float wet = c.line.Read(delay_ms, sr);

      // Warm BBD lowpass + soft-clipped feedback loop keeps regeneration smooth.
      float fb_sig = 0.0f;
      if (fb > 1e-5f) {
        c.fb_lp = FlushDenormal(c.fb_lp + lp_coeff * (wet - c.fb_lp));
        fb_sig = std::tanh(c.fb_lp * 1.2f) / 1.2f * fb;
      } else {
        c.fb_lp = 0.0f;
      }

      c.line.Write(FlushDenormal(in + fb_sig));
      output[ch][i] = wet;

      c.phase += (ch == 0) ? inc_l : inc_r;
      if (c.phase >= 1.0f) c.phase -= 1.0f;
    }
  }
}

int Chorus::ParamCount() { return kParamCount; }

const Chorus::ParamInfo& Chorus::GetParamInfo(int index) {
  return kParamInfo[static_cast<size_t>(index)];
}

float Chorus::GetParam(int index) const {
  switch (index) {
    case kRateParam: return impl_->rate;
    case kDepthParam: return impl_->depth;
    case kDelayParam: return impl_->delay;
    case kFeedbackParam: return impl_->feedback;
    case kStereoParam: return impl_->stereo;
    default: return 0.0f;
  }
}

void Chorus::SetParam(int index, float value) {
  switch (index) {
    case kRateParam: impl_->rate = std::clamp(value, 0.1f, 10.0f); break;
    case kDepthParam: impl_->depth = std::clamp(value, 0.2f, 10.0f); break;
    case kDelayParam: impl_->delay = std::clamp(value, 5.0f, 30.0f); break;
    case kFeedbackParam: impl_->feedback = std::clamp(value, 0.0f, 0.5f); break;
    case kStereoParam: {
      const float next = value >= 0.5f ? 1.0f : 0.0f;
      if (next >= 0.5f && impl_->stereo < 0.5f) {
        // Re-establish 90-degree quadrature offset immediately when enabling stereo.
        float p = impl_->channels[0].phase + 0.25f;
        if (p >= 1.0f) p -= 1.0f;
        impl_->channels[1].phase = p;
      }
      impl_->stereo = next;
      break;
    }
    default: return;
  }
}

}  // namespace openaxe::dsp
