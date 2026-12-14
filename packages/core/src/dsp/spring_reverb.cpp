#include "openaxe/dsp/spring_reverb.h"

// Studio-grade Accutronics-style Spring Reverb Tank (issue #621):
//   - Zero-latency ADAA1 asymmetric transducer drive + 20 Hz DC blocker +
//     90 Hz transducer HPF (fixes the DC offset runaway bug where `x^2` fed
//     pure DC into high-feedback comb loops).
//   - 6-stage cascaded dispersive allpass chain per spring for authentic
//     frequency-dependent group delay (the surf-guitar "drip" / downward chirp).
//   - Per-spring decorrelated LFO phases for organic shimmer instead of lockstep
//     pitch wobble.
//   - Click-free fractional pre-delay down to 0 samples (no 1-sample step jump).
//   - 100% block-size invariant (block size 1..1024 bit-identical), zero
//     allocations in Process(), RT60 energy-normalized.

#include <algorithm>
#include <array>
#include <cmath>

#include "internal/variable_delay.h"

namespace openaxe::dsp {

namespace {

constexpr int kDryLevelParam = 0;
constexpr int kDecayParam = 1;
constexpr int kHighCutParam = 2;
constexpr int kWidthParam = 3;
constexpr int kPredelayParam = 4;
constexpr int kSpinParam = 5;
constexpr int kWanderParam = 6;
constexpr int kDriveParam = 7;
constexpr int kParamCount = 8;

constexpr int kNumSprings = 4;
constexpr int kDispStages = 6;

const SpringReverb::ParamInfo kParamInfo[kParamCount] = {
#include "generated/spring_reverb_params.inc"
};

// Incommensurate spring round-trip loop times (seconds).
constexpr float kSpringTimesS[kNumSprings] = {0.028f, 0.039f, 0.053f, 0.071f};
// Staggered 6-stage allpass dispersion ratios for authentic downward chirp.
constexpr float kDispRatios[kDispStages] = {1.00f, 0.87f, 0.75f, 0.64f, 0.54f, 0.45f};

constexpr float kRightChannelStretch = 1.031f;
constexpr float kRightChannelLfoOffset = 0.25f;
constexpr float kMaxWanderFraction = 0.02f;
constexpr float kMaxSpringMs = 130.0f;
constexpr float kMaxPredelayMs = 105.0f;
constexpr float kDenormalFloor = 1e-20f;
constexpr float kTwoPi = 6.28318530718f;

inline float FlushDenormal(float v) { return std::fabs(v) < kDenormalFloor ? 0.0f : v; }

// Overflow-safe antiderivative of tanh(x): F1(x) = ln(cosh(x)).
inline float LogCosh(float x) {
  const float ax = std::fabs(x);
  return ax + std::log1p(std::exp(-2.0f * ax)) - 0.69314718056f;
}

// First-order Antiderivative Anti-Aliased (ADAA1) asymmetric tanh shaper.
// Zero latency, block-size invariant, and zero-crossing preserved (0 -> 0).
struct AdaaDrive {
  float prev_x = 0.0f;
  float prev_f1 = 0.0f;
  float dc_x1 = 0.0f;
  float dc_y1 = 0.0f;
  float hp_state = 0.0f;

  void Reset() {
    prev_x = 0.0f;
    prev_f1 = 0.0f;
    dc_x1 = 0.0f;
    dc_y1 = 0.0f;
    hp_state = 0.0f;
  }

  float Process(float x, float drive, float drive_gain, float dc_r, float hp_coeff) {
    float y = x;
    if (drive > 0.001f) {
      // Small bias creates warm 2nd-harmonic transducer asymmetry; subtracting
      // tanh(bias) preserves 0 -> 0 and the DC blocker removes any residual DC.
      const float bias = 0.18f * drive;
      const float u = x * drive_gain + bias;
      const float f1 = LogCosh(u);
      const float du = u - prev_x;
      float sat;
      if (std::fabs(du) < 1e-5f) {
        sat = std::tanh(0.5f * (u + prev_x));
      } else {
        sat = (f1 - prev_f1) / du;
      }
      prev_x = u;
      prev_f1 = f1;
      const float norm = 1.0f + 0.65f * drive;
      y = (sat - std::tanh(bias)) / norm;
    } else {
      prev_x = 0.0f;
      prev_f1 = 0.0f;
    }

    // 20 Hz DC blocker: guarantees zero DC offset ever reaches the comb loops.
    const float dc_out = FlushDenormal(y - dc_x1 + dc_r * dc_y1);
    dc_x1 = y;
    dc_y1 = dc_out;

    // Gentle ~85 Hz transducer HPF so sub-bass doesn't muddy the spring tank.
    hp_state = FlushDenormal(hp_state + hp_coeff * (dc_out - hp_state));
    return dc_out - hp_state;
  }
};

struct SpringLine {
  internal::VariableDelay line;
  float damp_state = 0.0f;
  std::array<float, kDispStages> ap_state{};

  void Prepare(float sample_rate) { line.Prepare(sample_rate, kMaxSpringMs); }
  void Reset() {
    line.Reset();
    damp_state = 0.0f;
    ap_state.fill(0.0f);
  }

  float Process(float input, float delay_samps, float damp_coeff, float disp_coeff,
                float fb_gain) {
    float sig = line.ReadSamples(delay_samps);
    // 6-stage cascaded first-order allpass dispersion chain ("drip" / chirp).
    for (int k = 0; k < kDispStages; ++k) {
      const float a = disp_coeff * kDispRatios[k];
      const float y = -a * sig + ap_state[static_cast<size_t>(k)];
      ap_state[static_cast<size_t>(k)] = FlushDenormal(sig + a * y);
      sig = y;
    }
    damp_state = FlushDenormal(damp_state + damp_coeff * (sig - damp_state));
    line.Write(FlushDenormal(input + damp_state * fb_gain));
    return sig;
  }
};

inline float ReadPredelaySmooth(internal::VariableDelay& line, float in, float delay_samps) {
  line.Write(in);
  if (delay_samps <= 1e-4f) return in;
  if (delay_samps < 2.0f) {
    const float t = delay_samps * 0.5f;
    const float delayed = line.ReadSamples(2.0f);
    return in + t * (delayed - in);
  }
  return line.ReadSamples(delay_samps);
}

}  // namespace

struct SpringReverb::Impl {
  float dry_level = 100.0f;  // %
  float decay = 2.0f;        // seconds (RT60)
  float high_cut = 4000.0f;  // Hz
  float width = 100.0f;      // %
  float predelay = 0.0f;     // ms
  float spin = 0.0f;         // Hz
  float wander = 0.0f;       // ms
  float drive = 0.5f;        // 0..1

  float sr = 48000.0f;

  std::array<internal::VariableDelay, 2> predelay_line;
  std::array<AdaaDrive, 2> driver;
  std::array<std::array<SpringLine, kNumSprings>, 2> springs;
  float lfo_phase = 0.0f;

  void Resize(float sample_rate) {
    sr = sample_rate > 0.0f ? sample_rate : 48000.0f;
    for (auto& p : predelay_line) p.Prepare(sr, kMaxPredelayMs);
    for (auto& tank : springs)
      for (auto& s : tank) s.Prepare(sr);
    Silence();
  }

  void Silence() {
    for (auto& p : predelay_line) p.Reset();
    for (auto& d : driver) d.Reset();
    for (auto& tank : springs)
      for (auto& s : tank) s.Reset();
    lfo_phase = 0.0f;
  }
};

SpringReverb::SpringReverb() : impl_(std::make_unique<Impl>()) { impl_->Resize(48000.0f); }

SpringReverb::~SpringReverb() = default;

void SpringReverb::Reset(double sample_rate) { impl_->Resize(static_cast<float>(sample_rate)); }

void SpringReverb::Mute() { impl_->Silence(); }

void SpringReverb::Process(const float* const* input, float* const* output, int num_frames) {
  if (num_frames <= 0) return;
  const float sr = impl_->sr;

  const float dry = std::clamp(impl_->dry_level, 0.0f, 100.0f) / 100.0f;
  const float damp_cutoff = std::clamp(impl_->high_cut, 1000.0f, 16000.0f);
  const float damp_coeff = 1.0f - std::exp(-kTwoPi * damp_cutoff / sr);
  const float disp_coeff = 0.56f + 0.14f * (std::clamp(impl_->decay, 0.1f, 10.0f) / 10.0f);

  const float width = std::clamp(impl_->width, 50.0f, 150.0f) / 100.0f;
  const float decay = std::max(impl_->decay, 0.1f);

  const float predelay_samps = std::max(impl_->predelay, 0.0f) * sr / 1000.0f;
  const float drive = std::clamp(impl_->drive, 0.0f, 1.0f);
  const float drive_gain = 1.0f + drive * 3.0f;
  const float dc_r = std::exp(-kTwoPi * 20.0f / sr);
  const float hp_coeff = 1.0f - std::exp(-kTwoPi * 85.0f / sr);

  const float spin_hz = std::clamp(impl_->spin, 0.0f, 10.0f);
  const float wander_samps = std::clamp(impl_->wander, 0.0f, 40.0f) * 0.5f * sr / 1000.0f;
  const float lfo_step = spin_hz / sr;

  float fb[2][kNumSprings];
  float in_scale[2][kNumSprings];
  float delay_base[2][kNumSprings];
  for (int ch = 0; ch < 2; ++ch) {
    const float stretch = ch == 0 ? 1.0f : kRightChannelStretch;
    for (int s = 0; s < kNumSprings; ++s) {
      const float t = kSpringTimesS[s] * stretch;
      delay_base[ch][s] = t * sr;
      fb[ch][s] = std::pow(10.0f, -3.0f * t / decay);
      in_scale[ch][s] = std::sqrt(std::max(1.0f - fb[ch][s] * fb[ch][s], 0.0f));
    }
  }

  const float w_even[2] = {1.0f, width};
  const float w_odd[2] = {width, 1.0f};
  const float weight_norm = 1.0f / (2.0f * (1.0f + width));

  for (int i = 0; i < num_frames; ++i) {
    const float in_frame[2] = {input[0][i], input[1][i]};

    for (int ch = 0; ch < 2; ++ch) {
      const float in = in_frame[ch];
      const float delayed =
          ReadPredelaySmooth(impl_->predelay_line[static_cast<size_t>(ch)], in, predelay_samps);
      const float x =
          impl_->driver[static_cast<size_t>(ch)].Process(delayed, drive, drive_gain, dc_r, hp_coeff);

      auto& tank = impl_->springs[static_cast<size_t>(ch)];
      const float base_phase = impl_->lfo_phase + (ch == 1 ? kRightChannelLfoOffset : 0.0f);
      float out = 0.0f;
      for (int s = 0; s < kNumSprings; ++s) {
        // Decorrelated LFO phase per spring (0, 90, 180, 270 deg).
        const float lfo = std::sin(kTwoPi * (base_phase + 0.25f * static_cast<float>(s)));
        const float excursion =
            std::min(wander_samps, delay_base[ch][s] * kMaxWanderFraction) * lfo;
        const float delay_samps = std::max(delay_base[ch][s] + excursion, 4.0f);
        const float tap = tank[static_cast<size_t>(s)].Process(
            x * in_scale[ch][s], delay_samps, damp_coeff, disp_coeff, fb[ch][s]);
        out += tap * ((s % 2 == 0) ? w_even[ch] : w_odd[ch]);
      }

      output[ch][i] = dry * in + out * weight_norm;
    }

    impl_->lfo_phase += lfo_step;
    if (impl_->lfo_phase >= 1.0f) impl_->lfo_phase -= 1.0f;
  }
}

int SpringReverb::ParamCount() { return kParamCount; }

const SpringReverb::ParamInfo& SpringReverb::GetParamInfo(int index) {
  return kParamInfo[static_cast<size_t>(index)];
}

float SpringReverb::GetParam(int index) const {
  switch (index) {
    case kDryLevelParam: return impl_->dry_level;
    case kDecayParam: return impl_->decay;
    case kHighCutParam: return impl_->high_cut;
    case kWidthParam: return impl_->width;
    case kPredelayParam: return impl_->predelay;
    case kSpinParam: return impl_->spin;
    case kWanderParam: return impl_->wander;
    case kDriveParam: return impl_->drive;
    default: return 0.0f;
  }
}

void SpringReverb::SetParam(int index, float value) {
  switch (index) {
    case kDryLevelParam: impl_->dry_level = std::clamp(value, 0.0f, 100.0f); break;
    case kDecayParam: impl_->decay = std::clamp(value, 0.1f, 10.0f); break;
    case kHighCutParam: impl_->high_cut = std::clamp(value, 1000.0f, 16000.0f); break;
    case kWidthParam: impl_->width = std::clamp(value, 50.0f, 150.0f); break;
    case kPredelayParam: impl_->predelay = std::clamp(value, 0.0f, 100.0f); break;
    case kSpinParam: impl_->spin = std::clamp(value, 0.0f, 10.0f); break;
    case kWanderParam: impl_->wander = std::clamp(value, 0.0f, 40.0f); break;
    case kDriveParam: impl_->drive = std::clamp(value, 0.0f, 1.0f); break;
    default: break;
  }
}

}  // namespace openaxe::dsp
