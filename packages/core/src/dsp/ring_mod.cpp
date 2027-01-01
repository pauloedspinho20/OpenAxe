#include "openaxe/dsp/ring_mod.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <memory>
#include <vector>

#include "Core/AudioBuffer.h"
#include "Core/AudioSpec.h"
#include "Core/DenormalGuard.h"
#include "Core/Oversampling.h"
#include "internal/svf_tpt.h"

namespace openaxe::dsp {

namespace {

constexpr int kFrequencyParam = 0;
constexpr int kDriveParam = 1;
constexpr int kToneParam = 2;
constexpr int kWidthParam = 3;
constexpr int kParamCount = 4;

const DsparkParamInfo kParamInfo[kParamCount] = {
#include "generated/ring_mod_params.inc"
};

constexpr int kChannels = 2;
constexpr int kMaxBlock = 512;
constexpr int kMaxOversample = 4;
constexpr double kHighRateHz = 88000.0;  // base rates from here up need only 2x

constexpr double kTwoPi = 6.283185307179586476925;
constexpr float kHalfPi = 1.57079632679489661923f;

// Saturator gain at full drive.
constexpr float kMaxDriveGain = 5.0f;
// How long the level match listens. Long enough not to follow the waveform of a
// low note, short enough to have caught up within a pick attack.
constexpr double kLevelSeconds = 0.010;
// Keeps the match at 1 in silence. About -120 dBFS.
constexpr float kLevelFloor = 1e-12f;

// How fast a moved control reaches its new value, per stage of its Glide.
constexpr double kGlideSeconds = 0.005;

// The tone filter fades out over the top of its range, so that fully open is off
// rather than a lowpass at 20 kHz.
constexpr float kToneFadeHz = 14000.0f;
constexpr float kToneQ = 0.70710678f;
// Below this much of it, the filter is not run: -120 dB.
constexpr float kToneOff = 1e-6f;

// A control on its way to a new value. Two stages, so that it also starts
// gently: a single one turns a corner, which clicks on a low note.
struct Glide {
  float lag = 0.0f;
  float value = 0.0f;
  void Snap(float to) { lag = value = to; }
  float Next(float to, float coeff) {
    lag += coeff * (to - lag);
    value += coeff * (lag - value);
    return value;
  }
};

}  // namespace

struct RingMod::Impl {
  std::array<float, kParamCount> params{400.0f, 0.2f, 20000.0f, 0.3f};

  double sample_rate = 48000.0;
  int oversample = kMaxOversample;
  int latency = 0;
  // Rebuilt by Prepare: its factor depends on the sample rate.
  std::unique_ptr<dspark::Oversampling<float>> os;
  std::array<std::vector<float>, kChannels> scratch;
  float* scratch_ptr[kChannels] = {nullptr, nullptr};

  double phase = 0.0;  // of the carrier, in cycles [0, 1)

  // What the controls glide through, per oversampled sample.
  Glide step;         // carrier, in cycles
  Glide gain;         // drive
  Glide tone_g;
  Glide tone_amount;  // 0 is off
  Glide offset;       // carrier, left to right, in radians
  float glide_coeff = 1.0f;
  bool snap = true;  // start at the params, not glide to them

  // Power of both channels before and after the saturator, and how fast they
  // follow it.
  float clean_power = 0.0f;
  float driven_power = 0.0f;
  float level_coeff = 0.0f;

  internal::SvfTPT tone[kChannels];

  void Prepare(double sr) {
    sample_rate = sr > 0.0 ? sr : 48000.0;
    oversample = sample_rate >= kHighRateHz ? 2 : kMaxOversample;
    // Linear phase, so the delay is the same at every frequency and the engine
    // can line the dry side up with it exactly.
    os = std::make_unique<dspark::Oversampling<float>>(oversample,
                                                       dspark::Oversampling<float>::Quality::Medium);
    os->prepare(dspark::AudioSpec{sample_rate, kMaxBlock, kChannels});
    latency = os->getLatency();
    for (int ch = 0; ch < kChannels; ++ch) {
      scratch[static_cast<size_t>(ch)].assign(static_cast<size_t>(kMaxBlock), 0.0f);
      scratch_ptr[ch] = scratch[static_cast<size_t>(ch)].data();
      tone[ch].Reset();
    }
    const double high_rate = sample_rate * oversample;
    glide_coeff = static_cast<float>(1.0 - std::exp(-1.0 / (kGlideSeconds * high_rate)));
    level_coeff = static_cast<float>(1.0 - std::exp(-1.0 / (kLevelSeconds * high_rate)));
    clean_power = driven_power = 0.0f;
    phase = 0.0;
    snap = true;
  }

  // tanh at a gain of 1 for quiet signals, whatever the drive, and so the
  // identity at drive 0.
  static float Saturate(float x, float g) { return g < 1e-3f ? x : std::tanh(x * g) / g; }

  void ProcessHigh(float* l, float* r, int n) {
    const double high_rate = sample_rate * oversample;
    const float step_to = static_cast<float>(params[kFrequencyParam] / high_rate);
    const float gain_to = params[kDriveParam] * kMaxDriveGain;
    const float offset_to = params[kWidthParam] * kHalfPi;
    internal::SvfTPT target;
    target.SetLowpass(params[kToneParam], kToneQ, static_cast<float>(high_rate));
    const float max_tone = kParamInfo[kToneParam].max_value;
    const float amount_to =
        std::clamp((max_tone - params[kToneParam]) / (max_tone - kToneFadeHz), 0.0f, 1.0f);
    if (snap) {
      step.Snap(step_to);
      gain.Snap(gain_to);
      offset.Snap(offset_to);
      tone_g.Snap(target.g);
      tone_amount.Snap(amount_to);
      snap = false;
    }

    for (int i = 0; i < n; ++i) {
      const float drive_gain = gain.Next(gain_to, glide_coeff);
      const float cutoff = tone_g.Next(target.g, glide_coeff);
      const float filtered = tone_amount.Next(amount_to, glide_coeff);

      const float angle = static_cast<float>(kTwoPi * phase);
      const float clean_l = l[i] * std::sin(angle);
      const float clean_r = r[i] * std::sin(angle + offset.Next(offset_to, glide_coeff));
      phase += step.Next(step_to, glide_coeff);
      if (phase >= 1.0) phase -= 1.0;

      float wet_l = Saturate(clean_l, drive_gain);
      float wet_r = Saturate(clean_r, drive_gain);
      // Give back what the saturator took, measured rather than assumed: it takes
      // nothing from a quiet note and over 10 dB from a loud one.
      clean_power += level_coeff * (clean_l * clean_l + clean_r * clean_r - clean_power);
      driven_power += level_coeff * (wet_l * wet_l + wet_r * wet_r - driven_power);
      const float match = std::sqrt((clean_power + kLevelFloor) / (driven_power + kLevelFloor));
      wet_l *= match;
      wet_r *= match;

      l[i] = wet_l;
      r[i] = wet_r;
      if (filtered < kToneOff) continue;
      for (auto& f : tone) {
        f.g = cutoff;
        f.k = target.k;
        f.h = 1.0f / (1.0f + cutoff * (cutoff + target.k));
      }
      l[i] += filtered * (tone[0].ProcessLow(wet_l) - wet_l);
      r[i] += filtered * (tone[1].ProcessLow(wet_r) - wet_r);
    }
  }
};

RingMod::RingMod() : impl_(std::make_unique<Impl>()) { impl_->Prepare(48000.0); }
RingMod::~RingMod() = default;

void RingMod::Reset(double sample_rate) { impl_->Prepare(sample_rate); }

int RingMod::LatencySamples() const { return impl_->latency; }

void RingMod::Process(const float* const* input, float* const* output, int num_frames) {
  if (num_frames <= 0) return;
  dspark::DenormalGuard guard;
  Impl& st = *impl_;
  for (int offset = 0; offset < num_frames; offset += kMaxBlock) {
    const int n = std::min(kMaxBlock, num_frames - offset);
    for (int ch = 0; ch < kChannels; ++ch) std::copy_n(input[ch] + offset, n, st.scratch_ptr[ch]);

    dspark::AudioBufferView<const float> in_view(const_cast<const float* const*>(st.scratch_ptr),
                                                 kChannels, n);
    dspark::AudioBufferView<float> up = st.os->upsample(in_view);
    st.ProcessHigh(up.getChannel(0), up.getChannel(1), n * st.oversample);
    dspark::AudioBufferView<float> out_view(st.scratch_ptr, kChannels, n);
    st.os->downsample(out_view);

    for (int ch = 0; ch < kChannels; ++ch) std::copy_n(st.scratch_ptr[ch], n, output[ch] + offset);
  }
}

int RingMod::ParamCount() { return kParamCount; }

const RingMod::ParamInfo& RingMod::GetParamInfo(int index) {
  return kParamInfo[static_cast<size_t>(index)];
}

float RingMod::GetParam(int index) const {
  if (index < 0 || index >= kParamCount) return 0.0f;
  return impl_->params[static_cast<size_t>(index)];
}

// Clamped here because nothing else does: a host's automation or a preset can
// hold any value.
void RingMod::SetParam(int index, float value) {
  if (index < 0 || index >= kParamCount) return;
  const ParamInfo& info = kParamInfo[index];
  impl_->params[static_cast<size_t>(index)] = std::clamp(value, info.min_value, info.max_value);
}

}  // namespace openaxe::dsp
