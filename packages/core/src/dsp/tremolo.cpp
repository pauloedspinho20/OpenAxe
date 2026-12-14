#include "openaxe/dsp/tremolo.h"

// Studio-grade Tremolo DSP (issue #625):
//   - Symmetric 4th-order Linkwitz-Riley (LR4, 24 dB/oct) crossover for
//     Harmonic mode: flat 0.000 dB allpass sum across the entire audio band
//     with clean, symmetric low/high band separation (eliminates the old
//     6 dB/oct high-band bleed and +1.76 dB bump at 800 Hz).
//   - Fixed time-constant (4 ms) cosine-smoothed square-wave edges: punchy at
//     slow rates, click-free at 20 Hz.
//   - Constructor initializes filters at 48 kHz so Harmonic mode works
//     immediately even before an explicit Reset().
//   - Branch-based phase wrap instead of per-sample libm std::fmod().

#include <algorithm>
#include <cmath>

#include "internal/biquad.h"

namespace openaxe::dsp {

namespace {

constexpr int kRateParam = 0;
constexpr int kDepthParam = 1;
constexpr int kShapeParam = 2;
constexpr int kStereoParam = 3;
constexpr int kModeParam = 4;
constexpr int kParamCount = 5;

constexpr float kCrossoverHz = 800.0f;
constexpr float kButterworthQ = 0.70710678f;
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

  // Symmetric 4th-order Linkwitz-Riley (LR4) crossover: two cascaded
  // Butterworth 2nd-order sections per band per channel. At fc, LP4 and HP4
  // are both -6 dB and IN PHASE, summing to an exact flat allpass.
  internal::Biquad lp1[2], lp2[2];
  internal::Biquad hp1[2], hp2[2];

  void ResetFilters() {
    for (int ch = 0; ch < 2; ++ch) {
      lp1[ch].Reset();
      lp2[ch].Reset();
      hp1[ch].Reset();
      hp2[ch].Reset();
      lp1[ch].SetLowpass(kCrossoverHz, kButterworthQ, sr);
      lp2[ch].SetLowpass(kCrossoverHz, kButterworthQ, sr);
      hp1[ch].SetHighpass(kCrossoverHz, kButterworthQ, sr);
      hp2[ch].SetHighpass(kCrossoverHz, kButterworthQ, sr);
    }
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
      const float lowL = impl_->lp2[0].Process(impl_->lp1[0].Process(inL));
      const float lowR = impl_->lp2[1].Process(impl_->lp1[1].Process(inR));
      const float highL = impl_->hp2[0].Process(impl_->hp1[0].Process(inL));
      const float highR = impl_->hp2[1].Process(impl_->hp1[1].Process(inR));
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
