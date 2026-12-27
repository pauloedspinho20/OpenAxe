#include "openaxe/dsp/filter.h"

// Filter block (issue #619):
//   - Type 0 (Wah): ZDF TPT SVF resonant bandpass over a lowpass body, safe
//     for per-sample cutoff modulation.
//   - Type 1 (Envelope): the same SVF without the body, driven by a
//     stereo-linked envelope follower with an octave-based sweep.
//   - Type 2 (Ladder): 4-pole dspark::LadderFilter (24 dB/oct) with a saturating
//     loop input, and Pedal, Envelope and LFO modulation.
//   - Everything runs inside a polyphase IIR oversampler (4x, or 2x from
//     88.2 kHz up), which keeps the saturators' aliasing below -60 dBc and
//     delays the block by LatencySamples(). The engine delays the dry side of
//     the mix and parallel paths to match.
//   - Type changes crossfade, and a filter coming back in starts from rest.

#include <algorithm>
#include <array>
#include <cmath>
#include <iterator>
#include <memory>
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
constexpr int kDepthParam = 7;
constexpr int kEnvAttackParam = 8;
constexpr int kEnvReleaseParam = 9;
constexpr int kEnvDirectionParam = 10;
constexpr int kWahVoiceParam = 11;
constexpr int kSlopeParam = 12;
constexpr int kParamCount = 13;

constexpr int kMaxOversample = 4;
constexpr double kHighRateHz = 88000.0;  // base rates from here up need only 2x
constexpr int kChunk = 256;
constexpr float kTwoPi = 6.28318530718f;

// At full depth: the envelope's sweep when fully open, and the LFO's swing each
// way. The 0.5 default is 3 octaves and 1 octave.
constexpr float kEnvSweepOctaves = 6.0f;
constexpr float kLfoSweepOctaves = 2.0f;
// The LFO's swing at full depth when it only accents the Envelope type.
constexpr float kLfoAccentOctaves = 1.0f;

// Detector gain at full sensitivity: half open at 1/32 (-30 dBFS). Squared in
// the sensitivity, so the 0.5 default is half open at 1/8 (-18 dBFS) and 0 is
// no modulation at all.
constexpr float kMaxDetectorGain = 32.0f;

// Saturator gain at full drive, and the input peak (about -9 dBFS) whose level
// the drive leaves alone. Quieter playing comes up, louder playing is
// compressed.
constexpr float kMaxDriveGain = 5.0f;
constexpr float kDriveRefLevel = 0.35f;

// A bandpass passes less of a guitar's spectrum the narrower it is, so its peak
// rises with Q: +7 dB at Q 2, +12 dB at Q 10.
constexpr float kPeakGainAtRefQ = 2.2f;
constexpr float kPeakRefQ = 2.0f;
constexpr float kPeakGainExponent = 0.4f;

// Wah voices: how far the Q knob narrows the peak, and the lowpass level kept
// under it. Tuned by shape, not measured from any particular pedal.
struct WahVoice {
  float q_scale;
  float body;
};
constexpr WahVoice kWahVoices[] = {
    {1.0f, 0.25f},  // Classic: body at -12 dB
    {1.8f, 0.12f},  // Vocal: narrow, lean, talks more
    {0.6f, 0.5f},   // Full: broad peak over a thick low end
    {1.0f, 0.0f},   // Bandpass: the peak alone
};
constexpr int kWahVoiceCount = static_cast<int>(std::size(kWahVoices));

constexpr dspark::LadderFilter<float>::Mode kLadderSlopes[] = {
    dspark::LadderFilter<float>::Mode::LP12,
    dspark::LadderFilter<float>::Mode::LP18,
    dspark::LadderFilter<float>::Mode::LP24,
};
constexpr int kLadderSlopeCount = static_cast<int>(std::size(kLadderSlopes));

constexpr float kMaxLadderResonance = 0.9f;

// Crossfade between types and between ladder slopes.
constexpr float kFadeSeconds = 0.01f;
// Glide of the wah voice's shape.
constexpr float kVoiceGlideSeconds = 0.004f;

// Moves `value` towards `target` by at most `step`.
inline float Approach(float value, float target, float step) {
  return value < target ? std::min(value + step, target) : std::max(value - step, target);
}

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
  float depth = 0.5f;
  float env_attack = 4.0f;     // ms
  float env_release = 65.0f;   // ms
  float env_direction = 0.0f;  // 0 up, 1 down
  float wah_voice = 0.0f;      // index into kWahVoices
  float slope = 2.0f;          // index into kLadderSlopes
  float sr = 48000.0f;

  // Stereo-linked envelope follower + shared quadrature LFO.
  internal::EnvelopeFollower env;
  float lfo_c = 1.0f;
  float lfo_s = 0.0f;

  // Per-channel ZDF SVF (Wah / Envelope) and 4-pole ladder (both channels).
  internal::SvfTPT svf[2];
  // Two ladders, so a slope change can fade from one to the other.
  dspark::LadderFilter<float> ladder[2];

  // Rebuilt by Prepare: its factor depends on the sample rate.
  int oversample = kMaxOversample;
  std::unique_ptr<dspark::Oversampling<float>> os;
  std::array<std::vector<float>, 2> scratch;
  float* scratch_ptr[2] = {nullptr, nullptr};
  // Type crossfade: how much of the output is the ladder.
  float ladder_amount = 0.0f;
  // Slope crossfade, from the other ladder (0) to the current one (1).
  int current_ladder = 0;
  int ladder_slope[2] = {2, 2};
  float slope_fade = 1.0f;
  // The SVF's shape: gliding values of the current WahVoice.
  float q_scale = 1.0f;
  float body = 0.25f;
  // All of the above snap to the params on the first block after Prepare.
  bool snap = true;

  int latency = 0;  // of the oversampler, in base-rate samples

  // The engine re-applies every param each block, so only a change pays for the
  // exponentials.
  void SetEnvelopeTimes(float attack_ms, float release_ms) {
    attack_ms = std::clamp(attack_ms, 0.5f, 100.0f);
    release_ms = std::clamp(release_ms, 10.0f, 1000.0f);
    if (attack_ms == env_attack && release_ms == env_release) return;
    env_attack = attack_ms;
    env_release = release_ms;
    env.Prepare(sr * static_cast<float>(oversample), env_attack, env_release);
  }

  void Prepare(float sample_rate) {
    sr = sample_rate > 0.0f ? sample_rate : 48000.0f;
    oversample = sr >= kHighRateHz ? 2 : kMaxOversample;
    const float sr_hi = sr * static_cast<float>(oversample);
    snap = true;

    env.Prepare(sr_hi, env_attack, env_release);
    env.Reset();
    lfo_c = 1.0f;
    lfo_s = 0.0f;

    for (auto& s : svf) s.Reset();

    dspark::AudioSpec base_spec{sr, kChunk, 2};
    os = std::make_unique<dspark::Oversampling<float>>(
        oversample, dspark::Oversampling<float>::Quality::High,
        dspark::Oversampling<float>::Mode::PolyphaseIir);
    os->prepare(base_spec);
    latency = os->getLatency();

    dspark::AudioSpec hi_spec{sr_hi, kChunk * oversample, 2};
    for (auto& l : ladder) {
      l.prepare(hi_spec);
      // Constant cost at any cutoff and resonance, unlike the Stages model.
      l.setSaturation(dspark::LadderFilter<float>::Saturation::Input);
      l.reset();
    }

    for (int ch = 0; ch < 2; ++ch) {
      scratch[ch].assign(static_cast<size_t>(kChunk), 0.0f);
      scratch_ptr[ch] = scratch[ch].data();
    }
  }
};

Filter::Filter() : impl_(std::make_unique<Impl>()) { impl_->Prepare(48000.0f); }
Filter::~Filter() = default;

void Filter::Reset(double sample_rate) { impl_->Prepare(static_cast<float>(sample_rate)); }

int Filter::LatencySamples() const { return impl_->latency; }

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
  const float depth = std::clamp(st.depth, 0.0f, 1.0f);

  const float sr_hi = st.sr * static_cast<float>(st.oversample);
  const float max_cutoff = std::min(16000.0f, st.sr * 0.45f);

  const int voice = std::clamp(static_cast<int>(st.wah_voice), 0, kWahVoiceCount - 1);
  const int slope = std::clamp(static_cast<int>(st.slope), 0, kLadderSlopeCount - 1);
  const float ladder_target = type == 2 ? 1.0f : 0.0f;
  // Only the wah has voices; the envelope filter is the bare bandpass.
  const float q_scale_target = type == 0 ? kWahVoices[voice].q_scale : 1.0f;
  const float body_target = type == 0 ? kWahVoices[voice].body : 0.0f;
  if (st.snap) {
    st.ladder_amount = ladder_target;
    st.ladder_slope[st.current_ladder] = slope;
    st.slope_fade = 1.0f;
    st.q_scale = q_scale_target;
    st.body = body_target;
    st.snap = false;
  }
  const float fade_step = 1.0f / (kFadeSeconds * sr_hi);
  const float glide = 1.0f - std::exp(-1.0f / (kVoiceGlideSeconds * sr_hi));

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

  // Resonance takes 1 / (1 + 4 * res) off the ladder's passband. Half of that
  // (in dB) is given back ahead of the loop, where its saturator also holds the
  // resonant peak in check.
  const float res = (q - 0.5f) / 9.5f * kMaxLadderResonance;
  const float ladder_gain = std::sqrt(1.0f + 4.0f * res);
  for (auto& ladder : st.ladder) {
    ladder.setResonance(res);
    ladder.setDrive(1.0f + drive * 2.5f);
  }

  float svf_q = 0.0f;
  float peak_gain = 0.0f;
  const auto shape_svf = [&] {
    svf_q = std::clamp(q * st.q_scale, 0.5f, 18.0f);
    peak_gain = kPeakGainAtRefQ * std::pow(svf_q / kPeakRefQ, kPeakGainExponent);
  };
  shape_svf();

  // tanh(g*x) scaled so a kDriveRefLevel peak keeps its level. Tends to the
  // identity as the drive goes to 0, so the knob starts without a step.
  const bool driven = drive > 0.001f;
  const float drive_gain = kMaxDriveGain * drive;
  const float drive_makeup =
      driven ? kDriveRefLevel / std::tanh(kDriveRefLevel * drive_gain) : 1.0f;

  const float detector_gain = kMaxDetectorGain * sens * sens;
  const float env_depth =
      kEnvSweepOctaves * depth * (st.env_direction >= 0.5f ? -1.0f : 1.0f);
  const float lfo_depth = depth * (type == 1 ? kLfoAccentOctaves : kLfoSweepOctaves);

  for (int offset = 0; offset < num_frames; offset += kChunk) {
    const int n = std::min(kChunk, num_frames - offset);
    for (int ch = 0; ch < 2; ++ch) {
      // One NaN or Inf would stay in the recursive filters for good.
      std::transform(input[ch] + offset, input[ch] + offset + n, st.scratch[ch].data(),
                     [](float x) { return std::isfinite(x) ? x : 0.0f; });
    }

    dspark::AudioBufferView<const float> in_view(
        const_cast<const float* const*>(st.scratch_ptr), 2, n);
    dspark::AudioBufferView<float> up = st.os->upsample(in_view);
    float* up_l = up.getChannel(0);
    float* up_r = up.getChannel(1);
    const int up_n = n * st.oversample;

    float svf_cutoff = -1.0f;
    float ladder_cutoff = -1.0f;
    for (int i = 0; i < up_n; ++i) {
      const float in_l = up_l[i];
      const float in_r = up_r[i];

      // Advance quadrature LFO.
      const float lfo = st.lfo_s;
      const float nc = st.lfo_c * dc - st.lfo_s * ds;
      const float ns = st.lfo_s * dc + st.lfo_c * ds;
      st.lfo_c = nc;
      st.lfo_s = ns;

      // Stereo-linked envelope. x / (1 + x) is an S-curve over the level in
      // dB: it opens gradually across about 40 dB and never hits a hard stop,
      // so picking dynamics still move the filter on hot signals.
      const float env = st.env.Process(std::max(std::fabs(in_l), std::fabs(in_r)));
      const float env_in = env * detector_gain;
      const float env_octaves = env_depth * env_in / (1.0f + env_in);

      // Exponential (octave-based) cutoff modulation for every filter type.
      float octaves = 0.0f;
      if (type == 1) {
        // Always envelope-driven, with an LFO accent in mode 2.
        octaves = env_octaves + (mode == 2 ? lfo * lfo_depth : 0.0f);
      } else if (mode == 1) {
        octaves = env_octaves;
      } else if (mode == 2) {
        octaves = lfo * lfo_depth;
      }
      float mod_freq = octaves != 0.0f ? base_freq * std::exp2(octaves) : base_freq;
      mod_freq = std::clamp(mod_freq, 30.0f, max_cutoff);

      // Pre-filter drive (at the oversampled rate).
      float x_l = in_l;
      float x_r = in_r;
      if (driven) {
        x_l = std::tanh(x_l * drive_gain) * drive_makeup;
        x_r = std::tanh(x_r * drive_gain) * drive_makeup;
      }

      // Only the filters that are heard run; both do during a type crossfade.
      const float previous = st.ladder_amount;
      st.ladder_amount = Approach(previous, ladder_target, fade_step);
      const float ladder_amount = st.ladder_amount;

      float y_l = 0.0f;
      float y_r = 0.0f;
      if (ladder_amount < 1.0f) {
        if (previous >= 1.0f) {
          for (auto& svf : st.svf) svf.Reset();
        }
        if (st.q_scale != q_scale_target) {
          st.q_scale += glide * (q_scale_target - st.q_scale);
          if (std::fabs(st.q_scale - q_scale_target) < 1e-4f) st.q_scale = q_scale_target;
          shape_svf();
          svf_cutoff = -1.0f;  // new Q: the coefficients are due
        }
        if (st.body != body_target) {
          st.body += glide * (body_target - st.body);
          if (std::fabs(st.body - body_target) < 1e-5f) st.body = body_target;
        }
        if (std::fabs(mod_freq - svf_cutoff) > 1e-4f * svf_cutoff) {
          st.svf[0].SetLowpass(mod_freq, svf_q, sr_hi);
          st.svf[1].SetLowpass(mod_freq, svf_q, sr_hi);
          svf_cutoff = mod_freq;
        }
        float low, band, high;
        const float band_gain = peak_gain * st.svf[0].k;
        const float body = st.body;
        const float amount = 1.0f - ladder_amount;
        st.svf[0].ProcessAll(x_l, low, band, high);
        y_l = amount * (band_gain * band + body * low);
        st.svf[1].ProcessAll(x_r, low, band, high);
        y_r = amount * (band_gain * band + body * low);
      }
      if (ladder_amount > 0.0f) {
        if (previous <= 0.0f) {
          for (auto& ladder : st.ladder) ladder.reset();
          st.ladder_slope[st.current_ladder] = slope;
          st.slope_fade = 1.0f;
        } else if (st.slope_fade >= 1.0f && st.ladder_slope[st.current_ladder] != slope) {
          // Bring in the other ladder from rest. A change during a fade waits
          // for it to finish.
          st.current_ladder ^= 1;
          st.ladder_slope[st.current_ladder] = slope;
          st.ladder[st.current_ladder].reset();
          st.slope_fade = 0.0f;
          ladder_cutoff = -1.0f;
        }
        st.slope_fade = Approach(st.slope_fade, 1.0f, fade_step);

        const bool new_cutoff = std::fabs(mod_freq - ladder_cutoff) > 1e-4f * ladder_cutoff;
        if (new_cutoff) ladder_cutoff = mod_freq;
        const auto run_ladder = [&](int index, float amount) {
          auto& ladder = st.ladder[index];
          if (new_cutoff) ladder.setCutoff(mod_freq);
          ladder.setMode(kLadderSlopes[st.ladder_slope[index]]);
          y_l += amount * ladder.processSample(x_l * ladder_gain, 0);
          y_r += amount * ladder.processSample(x_r * ladder_gain, 1);
        };
        run_ladder(st.current_ladder, ladder_amount * st.slope_fade);
        if (st.slope_fade < 1.0f) {
          run_ladder(st.current_ladder ^ 1, ladder_amount * (1.0f - st.slope_fade));
        }
      }
      up_l[i] = y_l;
      up_r[i] = y_r;
    }

    dspark::AudioBufferView<float> out_view(st.scratch_ptr, 2, n);
    st.os->downsample(out_view);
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
    case kDepthParam: return impl_->depth;
    case kEnvAttackParam: return impl_->env_attack;
    case kEnvReleaseParam: return impl_->env_release;
    case kEnvDirectionParam: return impl_->env_direction;
    case kWahVoiceParam: return impl_->wah_voice;
    case kSlopeParam: return impl_->slope;
    default: return 0.0f;
  }
}
void Filter::SetParam(int index, float value) {
  switch (index) {
    case kTypeParam: impl_->type = std::clamp(std::round(value), 0.0f, 2.0f); break;
    case kFrequencyParam: impl_->frequency = std::clamp(value, 80.0f, 12000.0f); break;
    case kQParam: impl_->q = std::clamp(value, 0.5f, 10.0f); break;
    case kDriveParam: impl_->drive = std::clamp(value, 0.0f, 1.0f); break;
    case kSensitivityParam: impl_->sensitivity = std::clamp(value, 0.0f, 1.0f); break;
    case kModeParam: impl_->mode = std::clamp(std::round(value), 0.0f, 2.0f); break;
    case kLfoRateParam: impl_->lfo_rate = std::clamp(value, 0.1f, 10.0f); break;
    case kDepthParam: impl_->depth = std::clamp(value, 0.0f, 1.0f); break;
    case kEnvAttackParam: impl_->SetEnvelopeTimes(value, impl_->env_release); break;
    case kEnvReleaseParam: impl_->SetEnvelopeTimes(impl_->env_attack, value); break;
    case kEnvDirectionParam: impl_->env_direction = std::clamp(std::round(value), 0.0f, 1.0f); break;
    case kWahVoiceParam: impl_->wah_voice = std::clamp(std::round(value), 0.0f, kWahVoiceCount - 1.0f); break;
    case kSlopeParam: impl_->slope = std::clamp(std::round(value), 0.0f, kLadderSlopeCount - 1.0f); break;
    default: break;
  }
}

}  // namespace openaxe::dsp
