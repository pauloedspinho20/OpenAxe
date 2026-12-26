#include "openaxe/dsp/tremolo.h"

// Studio-grade Tremolo DSP (issue #625):
//   - First-order crossover for Harmonic mode, with matching 6 dB/oct slopes and
//     no bump in the high band. Its bands add up to the input itself, so the
//     block's Mix and a dry path beside it stay in phase. A Linkwitz-Riley pair
//     is steeper but adds up to an all-pass, 180 degrees out at the crossover:
//     at 50% Mix it cut 800 Hz to silence (#723).
//   - Fixed time-constant (4 ms) cosine-smoothed square-wave edges: punchy at
//     slow rates, click-free at 20 Hz.
//   - Constructor initializes filters at 48 kHz so Harmonic mode works
//     immediately even before an explicit Reset().
//   - Branch-based phase wrap instead of per-sample libm std::fmod().

#include <algorithm>
#include <cmath>


namespace openaxe::dsp {

namespace {

constexpr int kRateParam = 0;
constexpr int kDepthParam = 1;
constexpr int kShapeParam = 2;
constexpr int kStereoParam = 3;
constexpr int kModeParam = 4;
constexpr int kParamCount = 5;

constexpr float kCrossoverHz = 800.0f;
constexpr float kSquareEdgeSec = 0.004f;  // 4 ms click-free edge
constexpr float kPi = 3.14159265359f;
constexpr float kTwoPi = 6.28318530718f;

const Tremolo::ParamInfo kParamInfo[kParamCount] = {
#include "generated/tremolo_params.inc"
};

inline float ShapeValue(float phase, int shape, float square_slew_phase) {
  switch (shape) {
    case 1: {  // triangle
      const float t = phase * 4.0f;
      if (t < 1.0f) return t;
      if (t < 3.0f) return 2.0f - t;
      return t - 4.0f;
    }
    case 2: {  // square with fixed-time cosine-smoothed edges
      const float s = square_slew_phase;
      if (phase < s) {
        return -std::cos(kPi * (phase / s));
      }
      if (phase < 0.5f) return 1.0f;
      if (phase < 0.5f + s) {
        return std::cos(kPi * ((phase - 0.5f) / s));
      }
      return -1.0f;
    }
    default:  // sine
      return std::sin(phase * kTwoPi);
  }
}

}  // namespace

struct Tremolo::Impl {
  float rate = 4.0f;
  float depth = 0.5f;
  int shape = 0;
  int stereo = 1;
  int mode = 0;  // 0 normal, 1 harmonic
  float sr = 48000.0f;
  float phase = 0.0f;

  // Harmonic mode's low band, one first-order lowpass per channel. The high band
  // is the input minus this, which for a first-order filter is exactly the
  // matching highpass.
  float lp_coeff = 0.0f;
  float lp_state[2] = {0.0f, 0.0f};

  void ResetFilters() {
    const float k = std::tan(kPi * kCrossoverHz / sr);
    lp_coeff = k / (1.0f + k);
    lp_state[0] = lp_state[1] = 0.0f;
  }

  float LowBand(int ch, float x) {
    const float step = (x - lp_state[ch]) * lp_coeff;
    const float low = lp_state[ch] + step;
    lp_state[ch] = low + step;
    if (std::fabs(lp_state[ch]) < 1e-20f) lp_state[ch] = 0.0f;  // no denormals in the tail
    return low;
  }
};

Tremolo::Tremolo() : impl_(std::make_unique<Impl>()) { impl_->ResetFilters(); }
Tremolo::~Tremolo() = default;

void Tremolo::Reset(double sample_rate) {
  impl_->sr = static_cast<float>(sample_rate > 0.0 ? sample_rate : 48000.0);
  impl_->phase = 0.0f;
  impl_->ResetFilters();
}

void Tremolo::Process(const float* const* input, float* const* output, int num_frames) {
  if (num_frames <= 0) return;
  const float sr = impl_->sr;
  const float rate = std::clamp(impl_->rate, 0.1f, 20.0f);
  const float depth = std::clamp(impl_->depth, 0.0f, 1.0f);
  const int shape = impl_->shape;
  const int stereo = impl_->stereo;
  const int mode = impl_->mode;
  float phase = impl_->phase;
  const float inc = rate / sr;
  const float square_slew_phase = std::clamp(kSquareEdgeSec * rate, 1e-4f, 0.2f);

  for (int i = 0; i < num_frames; ++i) {
    const float inL = input[0][i];
    const float inR = input[1][i];

    const float base_phase = phase;
    float phaseR = base_phase;
    if (stereo) {
      phaseR = base_phase + 0.5f;
      if (phaseR >= 1.0f) phaseR -= 1.0f;
    }

    const float modL = ShapeValue(base_phase, shape, square_slew_phase);
    const float modR = ShapeValue(phaseR, shape, square_slew_phase);
    const float gainL = 1.0f - depth * (1.0f - modL) * 0.5f;
    const float gainR = 1.0f - depth * (1.0f - modR) * 0.5f;

    if (mode == 0) {
      output[0][i] = inL * gainL;
      output[1][i] = inR * gainR;
    } else {
      const float lowL = impl_->LowBand(0, inL);
      const float lowR = impl_->LowBand(1, inR);
      const float highL = inL - lowL;
      const float highR = inR - lowR;
      const float invGainL = 1.0f - depth * (1.0f + modL) * 0.5f;
      const float invGainR = 1.0f - depth * (1.0f + modR) * 0.5f;
      output[0][i] = lowL * gainL + highL * invGainL;
      output[1][i] = lowR * gainR + highR * invGainR;
    }

    phase += inc;
    if (phase >= 1.0f) phase -= 1.0f;
  }
  impl_->phase = phase;
}

int Tremolo::ParamCount() { return kParamCount; }

const Tremolo::ParamInfo& Tremolo::GetParamInfo(int index) {
  return kParamInfo[static_cast<size_t>(index)];
}

float Tremolo::GetParam(int index) const {
  switch (index) {
    case kRateParam: return impl_->rate;
    case kDepthParam: return impl_->depth;
    case kShapeParam: return static_cast<float>(impl_->shape);
    case kStereoParam: return static_cast<float>(impl_->stereo);
    case kModeParam: return static_cast<float>(impl_->mode);
    default: return 0.0f;
  }
}

void Tremolo::SetParam(int index, float value) {
  switch (index) {
    case kRateParam: impl_->rate = std::clamp(value, 0.1f, 20.0f); break;
    case kDepthParam: impl_->depth = std::clamp(value, 0.0f, 1.0f); break;
    case kShapeParam: impl_->shape = std::clamp(static_cast<int>(std::round(value)), 0, 2); break;
    case kStereoParam: impl_->stereo = value >= 0.5f ? 1 : 0; break;
    case kModeParam: impl_->mode = value >= 0.5f ? 1 : 0; break;
    default: break;
  }
}

}  // namespace openaxe::dsp
