#include "openaxe/dsp/chorus.h"

// Studio-grade native stereo Chorus (issue #622):
//   - Replaces the dual-daisysp::Chorus wrapper (which ran 2 identical engines
//     per channel, used 2-point linear interpolation, capped buffers at 2400
//     samples / 25 ms @ 96 kHz, and took ~10 minutes to drift from mono to
//     stereo at default 0.2 Hz rate).
//   - Uses internal::VariableDelay (Lagrange3 cubic interpolation, power-of-two
//     masked wrap, sized for 45 ms at any sample rate including 96/192 kHz).
//   - Constant quadrature stereo (fixed 90-degree L/R LFO offset) when `stereo`
//     is on; mono when `stereo` is off, crossfaded so the toggle never clicks.
//   - Triangle LFO with rounded peaks (smooth pitch turnarounds, zero trig in the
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

// Generated from packages/core/param_schema.json (issue #51) - run
// scripts/gen-param-schema.mjs after editing the schema.
const Chorus::ParamInfo kParamInfo[kParamCount] = {
#include "generated/chorus_params.inc"
};

// Covers max delay (30 ms) + max depth (10 ms) + slack at any sample rate.
constexpr float kMaxDelayMs = 45.0f;
constexpr float kMinTapMs = 0.5f;
constexpr float kMaxDepthFraction = 0.93f;
// Both channels share one LFO rate. Any L/R rate spread would walk this offset
// through 0 degrees and periodically collapse the image to mono.
constexpr float kStereoPhaseOffset = 0.25f;
constexpr float kStereoFadeMs = 20.0f;
constexpr float kFeedbackLpHz = 5500.0f;
constexpr float kTwoPi = 6.28318530718f;

inline float FlushDenormal(float v) { return std::fabs(v) < 1e-20f ? 0.0f : v; }

// Triangle wave in [-1, 1] for phase in [0, 1) with parabolic peaks: constant
// pitch shift across most of the sweep like a classic BBD triangle LFO, easing
// to zero slope at the turnarounds so the pitch never flips abruptly. Zero
// trig calls.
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
  // Linear up to the knee, then a parabola matching its value and slope there
  // and reaching exactly 1 with zero slope at the peak.
  constexpr float kKnee = 0.6f;
  constexpr float kSlope = 2.0f / (1.0f + kKnee);
  const float mag = std::fabs(tri);
  if (mag <= kKnee) return kSlope * tri;
  const float to_peak = 1.0f - mag;
  return std::copysign(1.0f - kSlope * to_peak * to_peak / (2.0f * (1.0f - kKnee)), tri);
}

struct Channel {
  internal::VariableDelay line;
  float fb_lp = 0.0f;

  void Prepare(float sr) {
    line.Prepare(sr, kMaxDelayMs);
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
  float phase = 0.0f;  // left LFO; the right one is derived from it
  // Right channel's blend between the in-phase (0) and quadrature (1) taps.
  float width = 1.0f;
  // False until audio has run since Reset: with nothing audible to protect, a
  // `stereo` change then applies at once instead of fading.
  bool running = false;

  void Prepare(float sr) {
    sample_rate = sr > 0.0f ? sr : 48000.0f;
    for (auto& ch : channels) ch.Prepare(sample_rate);
    phase = 0.0f;
    width = stereo;
    running = false;
  }
};

Chorus::Chorus() : impl_(std::make_unique<Impl>()) { impl_->Prepare(48000.0f); }

Chorus::~Chorus() = default;

void Chorus::Reset(double sample_rate) { impl_->Prepare(static_cast<float>(sample_rate)); }

void Chorus::Mute() { impl_->Prepare(impl_->sample_rate); }

void Chorus::Process(const float* const* input, float* const* output, int num_frames) {
  if (num_frames <= 0) return;
  Impl& st = *impl_;
  const float sr = st.sample_rate;
  const float rate = std::clamp(st.rate, 0.1f, 10.0f);
  const float base_delay = std::clamp(st.delay, 0.5f, 30.0f);
  // Also keep the deepest tap at kMinTapMs, so the sweep never flattens there.
  const float max_depth = std::min(base_delay * kMaxDepthFraction, base_delay - kMinTapMs);
  const float depth = std::clamp(st.depth, 0.0f, max_depth);
  const float fb = std::clamp(st.feedback, 0.0f, 0.5f);

  const float lp_coeff = 1.0f - std::exp(-kTwoPi * kFeedbackLpHz / sr);
  const float phase_inc = rate / sr;
  const float width_step = 1000.0f / (kStereoFadeMs * sr);
  if (!st.running) {
    st.width = st.stereo;
    st.running = true;
  }

  for (int i = 0; i < num_frames; ++i) {
    const float in_l = input[0][i];
    const float in_r = input[1][i];

    st.width += std::clamp(st.stereo - st.width, -width_step, width_step);
    const float tap_l = base_delay + SmoothTriangle(st.phase) * depth;
    float quad_phase = st.phase + kStereoPhaseOffset;
    if (quad_phase >= 1.0f) quad_phase -= 1.0f;
    const float tap_quad = base_delay + SmoothTriangle(quad_phase) * depth;

    for (int ch = 0; ch < 2; ++ch) {
      Channel& c = st.channels[static_cast<size_t>(ch)];
      const float in = (ch == 0) ? in_l : in_r;

      float wet;
      if (ch == 0 || st.width <= 0.0f) {
        wet = c.line.Read(tap_l, sr);
      } else if (st.width >= 1.0f) {
        wet = c.line.Read(tap_quad, sr);
      } else {
        // Mid-toggle: fade between the taps rather than jumping or gliding the
        // read position, which would click or chirp.
        const float mono = c.line.Read(tap_l, sr);
        wet = mono + st.width * (c.line.Read(tap_quad, sr) - mono);
      }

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
    }

    st.phase += phase_inc;
    if (st.phase >= 1.0f) st.phase -= 1.0f;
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
    case kStereoParam: impl_->stereo = value >= 0.5f ? 1.0f : 0.0f; break;
    default: return;
  }
}

}  // namespace openaxe::dsp
