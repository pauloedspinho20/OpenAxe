#include "openaxe/dsp/filter.h"

// High-quality Filter block (issue #619):
//   - Type 0 (Wah): ZDF TPT SVF resonant wah (safe for per-sample modulation,
//     subtle lowpass body blend for CryBaby warmth, zero TDF-II zipper noise).
//   - Type 1 (Envelope): ZDF TPT SVF driven by stereo-linked guitar-DI-tuned
//     envelope follower with exponential (octave-based) cutoff sweep.
//   - Type 2 (Ladder): True 4-pole nonlinear dspark::LadderFilter (24 dB/oct)
//     supporting Pedal, Envelope, and LFO modulation modes.
//   - Pre-filter drive + nonlinear ladder run at 2x Polyphase IIR oversampling
//     (low latency, < -60 dBc aliasing) with unity small-signal level norm.

#include <algorithm>
#include <array>
#include <cmath>
#include <vector>

#include "Core/AudioBuffer.h"
#include "Core/AudioSpec.h"
#include "Core/DenormalGuard.h"
#include "Core/LadderFilter.h"
#include "Core/Oversampling.h"
#include "internal/envelope_follower.h"
#include "internal/svf_tpt.h"

namespace openaxe::dsp {

namespace {

constexpr int kTypeParam = 0;
constexpr int kFrequencyParam = 1;
constexpr int kQParam = 2;
constexpr int kDriveParam = 3;
constexpr int kSensitivityParam = 4;
constexpr int kModeParam = 5;
constexpr int kLfoRateParam = 6;
constexpr int kParamCount = 7;

constexpr int kOversampleFactor = 2;
constexpr int kChunk = 256;
constexpr float kTwoPi = 6.28318530718f;

const Filter::ParamInfo kParamInfo[kParamCount] = {
#include "generated/filter_params.inc"
};

}  // namespace

struct Filter::Impl {
  float type = 0.0f;         // 0 wah, 1 env, 2 ladder
  float frequency = 800.0f;  // Hz
  float q = 2.0f;
  float drive = 0.0f;
  float sensitivity = 0.5f;
  float mode = 0.0f;  // 0 pedal, 1 env, 2 lfo
  float lfo_rate = 1.0f;
  float sr = 48000.0f;

  // Stereo-linked envelope follower + shared quadrature LFO.
  internal::EnvelopeFollower env;
  float lfo_c = 1.0f;
  float lfo_s = 0.0f;

  // Per-channel ZDF SVF (Wah / Envelope) and 4-pole LadderFilter (Ladder).
  internal::SvfTPT svf[2];
  dspark::LadderFilter<float> ladder;

  // 2x Polyphase IIR oversampler for alias-free drive & nonlinear ladder.
  dspark::Oversampling<float> os{kOversampleFactor,
                                 dspark::Oversampling<float>::Quality::High,
                                 dspark::Oversampling<float>::Mode::PolyphaseIir};
  std::array<std::vector<float>, 2> scratch;
  float* scratch_ptr[2] = {nullptr, nullptr};

  void Prepare(float sample_rate) {
    sr = sample_rate > 0.0f ? sample_rate : 48000.0f;
    const float sr_hi = sr * static_cast<float>(kOversampleFactor);

    env.Prepare(sr_hi, 4.0f, 65.0f);
    env.Reset();
    lfo_c = 1.0f;
    lfo_s = 0.0f;

    for (auto& s : svf) s.Reset();

    dspark::AudioSpec base_spec{sr, kChunk, 2};
    os.prepare(base_spec);

    dspark::AudioSpec hi_spec{sr_hi, kChunk * kOversampleFactor, 2};
    ladder.prepare(hi_spec);
    ladder.setMode(dspark::LadderFilter<float>::Mode::LP24);
    ladder.reset();

    for (int ch = 0; ch < 2; ++ch) {
      scratch[ch].assign(static_cast<size_t>(kChunk), 0.0f);
      scratch_ptr[ch] = scratch[ch].data();
    }
  }
};

Filter::Filter() : impl_(std::make_unique<Impl>()) { impl_->Prepare(48000.0f); }
Filter::~Filter() = default;

void Filter::Reset(double sample_rate) { impl_->Prepare(static_cast<float>(sample_rate)); }

void Filter::Process(const float* const* input, float* const* output, int num_frames) {
  if (num_frames <= 0) return;
  dspark::DenormalGuard guard;
  Impl& st = *impl_;

  const int type = static_cast<int>(st.type);
  const int mode = static_cast<int>(st.mode);
  const float base_freq = std::clamp(st.frequency, 20.0f, st.sr * 0.45f);
  const float q = std::clamp(st.q, 0.5f, 10.0f);
  const float drive = std::clamp(st.drive, 0.0f, 1.0f);
  const float sens = std::clamp(st.sensitivity, 0.0f, 1.0f);
  const float lfo_rate = std::clamp(st.lfo_rate, 0.1f, 10.0f);

  const float sr_hi = st.sr * static_cast<float>(kOversampleFactor);
  const float max_cutoff = std::min(16000.0f, st.sr * 0.45f);

  // Quadrature LFO increment at oversampled rate + per-block renormalization.
  const float w = kTwoPi * lfo_rate / sr_hi;
  const float dc = std::cos(w);
  const float ds = std::sin(w);
  const float mag = std::sqrt(st.lfo_c * st.lfo_c + st.lfo_s * st.lfo_s);
  if (mag > 1e-6f) {
    st.lfo_c /= mag;
    st.lfo_s /= mag;
  } else {
    st.lfo_c = 1.0f;
    st.lfo_s = 0.0f;
  }

  // Ladder resonance mapped musically from Q [0.5..10] -> [0..0.90] (no +40 dB blowup).
  if (type == 2) {
    const float res = std::clamp((q - 0.5f) / 9.5f * 0.90f, 0.0f, 0.90f);
    st.ladder.setResonance(res);
    st.ladder.setDrive(1.0f + drive * 2.5f);
  }

  const float drive_gain = 1.0f + drive * 4.0f;
  const float drive_inv = 1.0f / drive_gain;  // unity small-signal gain

  for (int offset = 0; offset < num_frames; offset += kChunk) {
    const int n = std::min(kChunk, num_frames - offset);
    for (int ch = 0; ch < 2; ++ch) {
      std::copy_n(input[ch] + offset, n, st.scratch[ch].data());
    }

    dspark::AudioBufferView<const float> in_view(
        const_cast<const float* const*>(st.scratch_ptr), 2, n);
    dspark::AudioBufferView<float> up = st.os.upsample(in_view);
    float* up_l = up.getChannel(0);
    float* up_r = up.getChannel(1);
    const int up_n = n * kOversampleFactor;

    float last_cutoff = -1.0f;
    for (int i = 0; i < up_n; ++i) {
      const float in_l = up_l[i];
      const float in_r = up_r[i];

      // Advance quadrature LFO.
      const float lfo = st.lfo_s;
      const float nc = st.lfo_c * dc - st.lfo_s * ds;
      const float ns = st.lfo_s * dc + st.lfo_c * ds;
      st.lfo_c = nc;
      st.lfo_s = ns;

      // Stereo-linked envelope follower tuned for guitar DI levels (-30..0 dBFS).
      const float env_raw = st.env.Process(std::max(std::fabs(in_l), std::fabs(in_r)));
      const float env_norm = std::clamp(env_raw * (1.5f + sens * 8.5f), 0.0f, 1.0f);

      // Exponential (octave-based) cutoff modulation across ALL filter types.
      float mod_freq = base_freq;
      if (type == 1) {
        // Envelope filter: always envelope-driven, with optional LFO accent in mode 2.
        const float oct = env_norm * (1.5f + sens * 2.5f) + (mode == 2 ? lfo * 0.5f : 0.0f);
        mod_freq = base_freq * std::exp2(oct);
      } else {
        // Wah (type 0) and Ladder (type 2) both honor mode (0=Pedal, 1=Env, 2=LFO).
        if (mode == 1) {
          mod_freq = base_freq * std::exp2(env_norm * (1.5f + sens * 2.5f));
        } else if (mode == 2) {
          mod_freq = base_freq * std::exp2(lfo * (0.4f + sens * 1.6f));
        }
      }
      mod_freq = std::clamp(mod_freq, 30.0f, max_cutoff);

      // Pre-filter drive (at 2x oversampled rate for alias-free saturation).
      float x_l = in_l;
      float x_r = in_r;
      if (drive > 0.001f) {
        x_l = std::tanh(x_l * drive_gain) * drive_inv;
        x_r = std::tanh(x_r * drive_gain) * drive_inv;
      }

      if (type == 2) {
        if (std::fabs(mod_freq - last_cutoff) > 1e-4f * last_cutoff) {
          st.ladder.setCutoff(mod_freq);
          last_cutoff = mod_freq;
        }
        up_l[i] = st.ladder.processSample(x_l, 0);
        up_r[i] = st.ladder.processSample(x_r, 1);
      } else {
        // ZDF TPT SVF: click-free per-sample modulation, subtle low-end body in Wah.
        if (std::fabs(mod_freq - last_cutoff) > 1e-4f * last_cutoff) {
          st.svf[0].SetLowpass(mod_freq, q, sr_hi);
          st.svf[1].SetLowpass(mod_freq, q, sr_hi);
          last_cutoff = mod_freq;
        }
        float lL, bL, hL, lR, bR, hR;
        st.svf[0].ProcessAll(x_l, lL, bL, hL);
        st.svf[1].ProcessAll(x_r, lR, bR, hR);
        const float bp_l = st.svf[0].k * bL;
        const float bp_r = st.svf[1].k * bR;
        if (type == 0) {
          // Wah: crisp resonant bandpass with subtle CryBaby low-mid body.
          up_l[i] = 0.94f * bp_l + 0.06f * lL;
          up_r[i] = 0.94f * bp_r + 0.06f * lR;
        } else {
          up_l[i] = bp_l;
          up_r[i] = bp_r;
        }
      }
    }

    dspark::AudioBufferView<float> out_view(st.scratch_ptr, 2, n);
    st.os.downsample(out_view);
    for (int ch = 0; ch < 2; ++ch) {
      std::copy_n(st.scratch[ch].data(), n, output[ch] + offset);
    }
  }
}

int Filter::ParamCount() { return kParamCount; }
const Filter::ParamInfo& Filter::GetParamInfo(int index) {
  return kParamInfo[static_cast<size_t>(index)];
}
float Filter::GetParam(int index) const {
  switch (index) {
    case kTypeParam: return impl_->type;
    case kFrequencyParam: return impl_->frequency;
    case kQParam: return impl_->q;
    case kDriveParam: return impl_->drive;
    case kSensitivityParam: return impl_->sensitivity;
    case kModeParam: return impl_->mode;
    case kLfoRateParam: return impl_->lfo_rate;
    default: return 0.0f;
  }
}
void Filter::SetParam(int index, float value) {
  switch (index) {
    case kTypeParam: impl_->type = std::clamp(std::round(value), 0.0f, 2.0f); break;
    case kFrequencyParam: impl_->frequency = std::clamp(value, 350.0f, 2200.0f); break;
    case kQParam: impl_->q = std::clamp(value, 0.5f, 10.0f); break;
    case kDriveParam: impl_->drive = std::clamp(value, 0.0f, 1.0f); break;
    case kSensitivityParam: impl_->sensitivity = std::clamp(value, 0.0f, 1.0f); break;
    case kModeParam: impl_->mode = std::clamp(std::round(value), 0.0f, 2.0f); break;
    case kLfoRateParam: impl_->lfo_rate = std::clamp(value, 0.1f, 10.0f); break;
    default: break;
  }
}

}  // namespace openaxe::dsp
