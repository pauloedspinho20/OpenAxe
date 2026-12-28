#include "openaxe/dsp/rotary.h"

// Studio-grade Leslie 122-style Rotary Speaker DSP (issue #620):
//   - Phase-coherent LR2 crossover (inverted HP band -> exact allpass flat sum
//     at fc, zero midrange cancellation notch).
//   - Stereo miking, the two mics 0 to 180 deg apart, 180 by default (L/R Doppler +
//     directional HF beaming filter per mic + realistic AM).
//   - Doppler excursions that keep the pitch swing at Fast under 35 cents.
//   - A stopped rotor adds no Doppler, wherever it came to rest, so the horn and
//     drum line up again and the crossover stays flat.
//   - Asynchronous horn vs drum inertia (light horn spins up/down faster than
//     heavy wooden bass rotor).
//   - Tube preamp drive at 2x.

#include <algorithm>
#include <array>
#include <cmath>
#include <vector>

#include "Core/AudioBuffer.h"
#include "Core/AudioSpec.h"
#include "Core/DenormalGuard.h"
#include "Core/Oversampling.h"
#include "internal/biquad.h"
#include "internal/variable_delay.h"

namespace openaxe::dsp {

namespace {

constexpr int kSpeedParam = 0;
constexpr int kDriveParam = 1;
constexpr int kHornLevelParam = 2;
constexpr int kDrumLevelParam = 3;
constexpr int kMicDistParam = 4;
constexpr int kCrossoverParam = 5;
constexpr int kVelocityParam = 6;
// Hosts address params by index, so Mix keeps the slot it had when the engine
// appended it, and what came later goes after it. The engine applies Mix; this
// class only stores it.
constexpr int kMixParam = Rotary::kMixParam;
constexpr int kSpreadParam = kMixParam + 1;
constexpr int kParamCount = kSpreadParam + 1;
static_assert(kMixParam == kVelocityParam + 1);

const Rotary::ParamInfo kParamInfo[kParamCount] = {
#include "generated/rotary_params.inc"
};

// Asynchronous Leslie 122 spin-up / spin-down time constants (seconds).
constexpr float kHornTauUpS = 0.45f;
constexpr float kHornTauDownS = 0.65f;
constexpr float kDrumTauUpS = 0.85f;
constexpr float kDrumTauDownS = 1.20f;

constexpr float kVelocityOctaves = 2.0f;
constexpr float kColorCutoffHz = 250.0f;
constexpr float kColorBoost = 0.12f;

// Shared base delay: at Stop the two bands line up across the crossover.
constexpr float kBaseDelayMs = 6.0f;
constexpr float kHornExcursionMs = 0.45f;
constexpr float kDrumExcursionMs = 0.55f;

// Below this rotor speed the Doppler, beaming and tremolo fade out.
constexpr float kFullMotionHz = 0.5f;

constexpr int kOversampleFactor = 2;
// Drive fades the saturation in over this first part of its travel, so leaving 0
// does not step the level of a loud signal.
constexpr float kDriveFadeIn = 0.1f;
constexpr int kChunk = 256;
// Mic Spread moves the right side's delays, so it glides sample by sample.
constexpr float kSpreadGlideSeconds = 0.02f;
constexpr float kTwoPi = 6.28318530718f;

inline float FlushDenormal(float v) { return std::fabs(v) < 1e-20f ? 0.0f : v; }

}  // namespace

struct Rotary::Impl {
  float speed = 1.0f;  // 0 stop, 1 chorale, 2 tremolo
  float drive = 0.2f;
  float horn_level = 0.7f;
  float drum_level = 0.7f;
  float mic_distance = 0.3f;
  float crossover = 800.0f;
  float velocity = 0.5f;  // 0.5 = canonical mode rate
  float mix = 0.4f;
  float spread = 180.0f;  // degrees between the two mics
  float sr = 48000.0f;

  // Cosine and sine of `spread` as heard now; not set until the first Process().
  float turn_cos = -1.0f;
  float turn_sin = 0.0f;
  bool turned = false;

  float cached_xo = -1.0f;
  float cached_sr = -1.0f;

  internal::Biquad lp[2], hp[2];
  internal::VariableDelay horn_delay[2], drum_delay[2];

  float horn_phase = 0.0f;
  float drum_phase = 0.0f;
  float cur_horn_speed = 0.0f;
  float cur_drum_speed = 0.0f;

  // Per-mic rotating directional horn lowpass + static mic distance & wood EQ.
  float horn_beam_lp[2] = {0.0f, 0.0f};
  float mic_lp[2] = {0.0f, 0.0f};
  float color_lp[2] = {0.0f, 0.0f};

  dspark::Oversampling<float> os{kOversampleFactor,
                                 dspark::Oversampling<float>::Quality::High,
                                 dspark::Oversampling<float>::Mode::PolyphaseIir};
  std::array<std::vector<float>, 2> drive_buf;
  float* drive_ptr[2] = {nullptr, nullptr};

  void Resize(float s) {
    sr = s > 0.0f ? s : 48000.0f;
    cached_xo = -1.0f;
    cached_sr = -1.0f;
    for (int ch = 0; ch < 2; ++ch) {
      horn_delay[ch].Prepare(sr, 20.0f);
      drum_delay[ch].Prepare(sr, 20.0f);
      lp[ch].Reset();
      hp[ch].Reset();
      horn_beam_lp[ch] = 0.0f;
      mic_lp[ch] = 0.0f;
      color_lp[ch] = 0.0f;
      drive_buf[ch].assign(static_cast<size_t>(kChunk), 0.0f);
      drive_ptr[ch] = drive_buf[ch].data();
    }
    horn_phase = 0.0f;
    drum_phase = 0.0f;
    cur_horn_speed = 0.0f;
    cur_drum_speed = 0.0f;
    turned = false;
    os.prepare(dspark::AudioSpec{sr, kChunk, 2});
  }
};

Rotary::Rotary() : impl_(std::make_unique<Impl>()) { impl_->Resize(48000.0f); }
Rotary::~Rotary() = default;

void Rotary::Reset(double sample_rate) { impl_->Resize(static_cast<float>(sample_rate)); }

void Rotary::Process(const float* const* input, float* const* output, int num_frames) {
  if (num_frames <= 0) return;
  dspark::DenormalGuard guard;
  Impl& st = *impl_;

  const float sr = st.sr;
  const int speed = static_cast<int>(st.speed);
  const float drive = std::clamp(st.drive, 0.0f, 1.0f);
  const float horn_level = std::clamp(st.horn_level, 0.0f, 1.0f);
  const float drum_level = std::clamp(st.drum_level, 0.0f, 1.0f);
  const float mic = std::clamp(st.mic_distance, 0.0f, 1.0f);
  const float xo = std::clamp(st.crossover, 400.0f, 1200.0f);
  const float velocity = std::clamp(st.velocity, 0.0f, 1.0f);
  // The right mic sees the rotor turned by this much. Exact at 180, where it is
  // simply the opposite of the left.
  const float spread_rad = st.spread * (kTwoPi / 360.0f);
  const float cos_target = st.spread >= 180.0f ? -1.0f : std::cos(spread_rad);
  const float sin_target = st.spread >= 180.0f ? 0.0f : std::sin(spread_rad);
  if (!st.turned) {
    st.turn_cos = cos_target;
    st.turn_sin = sin_target;
    st.turned = true;
  }
  const float turn_coeff = 1.0f - std::exp(-1.0f / (kSpreadGlideSeconds * sr));
  const float rate_mult = std::exp2((velocity - 0.5f) * kVelocityOctaves);

  float target_horn = 0.0f;
  float target_drum = 0.0f;
  if (speed == 1) {
    target_horn = 0.8f * rate_mult;
    target_drum = 0.7f * rate_mult;
  } else if (speed >= 2) {
    target_horn = 6.8f * rate_mult;
    target_drum = 5.4f * rate_mult;
  }

  // Asynchronous horn vs drum acceleration/deceleration coefficients.
  const float k_horn = 1.0f - std::exp(-1.0f / ((target_horn >= st.cur_horn_speed ? kHornTauUpS
                                                                                  : kHornTauDownS) *
                                                sr));
  const float k_drum = 1.0f - std::exp(-1.0f / ((target_drum >= st.cur_drum_speed ? kDrumTauUpS
                                                                                  : kDrumTauDownS) *
                                                sr));

  const float mic_cutoff = 9500.0f - mic * 6500.0f;
  const float mic_coeff = 1.0f - std::exp(-kTwoPi * mic_cutoff / sr);
  const float color_coeff = 1.0f - std::exp(-kTwoPi * kColorCutoffHz / sr);

  // Cache LR2 (Q = 0.5) crossover coefficients; only recompute when xo/sr changes.
  if (xo != st.cached_xo || sr != st.cached_sr) {
    for (int ch = 0; ch < 2; ++ch) {
      st.lp[ch].SetLowpass(xo, 0.5f, sr);
      st.hp[ch].SetHighpass(xo, 0.5f, sr);
    }
    st.cached_xo = xo;
    st.cached_sr = sr;
  }

  // Pre-compute directional horn beaming filter range (1.8 kHz off-axis .. 11 kHz on-axis).
  const float beam_min_c = 1.0f - std::exp(-kTwoPi * 1800.0f / sr);
  const float beam_max_c = 1.0f - std::exp(-kTwoPi * 11000.0f / sr);
  const float beam_mid_c = 0.5f * (beam_min_c + beam_max_c);
  const float beam_span_c = 0.5f * (beam_max_c - beam_min_c);

  const float drive_g = 1.0f + drive * 3.0f;
  const float drive_norm = (drive_g + 1.0f) * 0.5f;
  const float drive_amount = std::min(drive / kDriveFadeIn, 1.0f);

  for (int offset = 0; offset < num_frames; offset += kChunk) {
    const int n = std::min(kChunk, num_frames - offset);

    // The preamp drive. The oversampler runs even at Drive 0: switching it in
    // would add its delay in one step, which clicks.
    for (int ch = 0; ch < 2; ++ch) std::copy_n(input[ch] + offset, n, st.drive_ptr[ch]);
    dspark::AudioBufferView<float> up =
        st.os.upsample(dspark::AudioBufferView<const float>(st.drive_ptr, 2, n));
    if (drive > 0.0f) {
      for (int ch = 0; ch < 2; ++ch) {
        float* x = up.getChannel(ch);
        for (int i = 0; i < n * kOversampleFactor; ++i) {
          x[i] += drive_amount * (std::tanh(x[i] * drive_g) / drive_norm - x[i]);
        }
      }
    }
    st.os.downsample(dspark::AudioBufferView<float>(st.drive_ptr, 2, n));

    for (int i = 0; i < n; ++i) {
      st.cur_horn_speed += k_horn * (target_horn - st.cur_horn_speed);
      st.cur_drum_speed += k_drum * (target_drum - st.cur_drum_speed);

      const float inL = st.drive_ptr[0][i];
      const float inR = st.drive_ptr[1][i];

      // LR2 crossover with inverted high band -> exact allpass flat magnitude sum at fc.
      const float lowL = st.lp[0].Process(inL);
      const float lowR = st.lp[1].Process(inR);
      const float highL = -st.hp[0].Process(inL);
      const float highR = -st.hp[1].Process(inR);

      // Rotor phases: sin gives Doppler displacement, cos gives on-axis mic angle
      // (quadrature: maximum pitch shift occurs as the horn sweeps past the mic).
      const float horn_sin = std::sin(st.horn_phase);
      const float horn_cos = std::cos(st.horn_phase);
      const float drum_sin = std::sin(st.drum_phase);
      const float drum_cos = std::cos(st.drum_phase);

      st.horn_phase += kTwoPi * st.cur_horn_speed / sr;
      st.drum_phase += kTwoPi * st.cur_drum_speed / sr;
      if (st.horn_phase >= kTwoPi) st.horn_phase -= kTwoPi;
      if (st.drum_phase >= kTwoPi) st.drum_phase -= kTwoPi;

      // How much of the rotation is heard: none of it at Stop.
      const float rot_blend = std::clamp(st.cur_horn_speed / kFullMotionHz, 0.0f, 1.0f);
      const float drum_blend = std::clamp(st.cur_drum_speed / kFullMotionHz, 0.0f, 1.0f);

      const float turn_cos = st.turn_cos += turn_coeff * (cos_target - st.turn_cos);
      const float turn_sin = st.turn_sin += turn_coeff * (sin_target - st.turn_sin);
      const float horn_sin_r = horn_sin * turn_cos + horn_cos * turn_sin;
      const float horn_cos_r = horn_cos * turn_cos - horn_sin * turn_sin;
      const float drum_sin_r = drum_sin * turn_cos + drum_cos * turn_sin;
      const float drum_cos_r = drum_cos * turn_cos - drum_sin * turn_sin;

      // Stereo Doppler: at 180 deg the left mic approaches while the right recedes.
      const float horn_del_l = kBaseDelayMs + horn_sin * kHornExcursionMs * rot_blend;
      const float horn_del_r = kBaseDelayMs + horn_sin_r * kHornExcursionMs * rot_blend;
      const float drum_del_l = kBaseDelayMs + drum_sin * kDrumExcursionMs * drum_blend;
      const float drum_del_r = kBaseDelayMs + drum_sin_r * kDrumExcursionMs * drum_blend;

      st.horn_delay[0].Write(highL);
      st.horn_delay[1].Write(highR);
      st.drum_delay[0].Write(lowL);
      st.drum_delay[1].Write(lowR);

      float horn_outL = st.horn_delay[0].Read(horn_del_l, sr);
      float horn_outR = st.horn_delay[1].Read(horn_del_r, sr);
      const float drum_outL = st.drum_delay[0].Read(drum_del_l, sr);
      const float drum_outR = st.drum_delay[1].Read(drum_del_r, sr);

      // Rotating directional horn beaming filter (bright on-axis, warm off-axis).
      // Active whenever the horn is rotating (blended smoothly with speed so Stop
      // stays flat and uncolored at the crossover).
      const float beam_c_l = beam_mid_c + beam_span_c * horn_cos * rot_blend;
      const float beam_c_r = beam_mid_c + beam_span_c * horn_cos_r * rot_blend;
      st.horn_beam_lp[0] = FlushDenormal(st.horn_beam_lp[0] + beam_c_l * (horn_outL - st.horn_beam_lp[0]));
      st.horn_beam_lp[1] = FlushDenormal(st.horn_beam_lp[1] + beam_c_r * (horn_outR - st.horn_beam_lp[1]));
      horn_outL = horn_outL + rot_blend * (st.horn_beam_lp[0] - horn_outL);
      horn_outR = horn_outR + rot_blend * (st.horn_beam_lp[1] - horn_outR);

      // Rotational AM (depth scales out smoothly at Stop).
      const float horn_ampL = 1.0f + horn_cos * 0.35f * rot_blend;
      const float horn_ampR = 1.0f + horn_cos_r * 0.35f * rot_blend;
      const float drum_ampL = 1.0f + drum_cos * 0.25f * drum_blend;
      const float drum_ampR = 1.0f + drum_cos_r * 0.25f * drum_blend;

      float outL = horn_outL * horn_ampL * horn_level + drum_outL * drum_ampL * drum_level;
      float outR = horn_outR * horn_ampR * horn_level + drum_outR * drum_ampR * drum_level;

      // Mic distance air damping.
      st.mic_lp[0] = FlushDenormal(st.mic_lp[0] + mic_coeff * (outL - st.mic_lp[0]));
      st.mic_lp[1] = FlushDenormal(st.mic_lp[1] + mic_coeff * (outR - st.mic_lp[1]));
      outL = st.mic_lp[0];
      outR = st.mic_lp[1];

      // Mic distance width narrowing: close = wide stereo, far = narrower room blend.
      const float width = 1.0f - mic * 0.5f;
      const float mid = (outL + outR) * 0.5f;
      outL = mid + (outL - mid) * width;
      outR = mid + (outR - mid) * width;

      // Wood cabinet low-mid warmth.
      st.color_lp[0] = FlushDenormal(st.color_lp[0] + color_coeff * (outL - st.color_lp[0]));
      st.color_lp[1] = FlushDenormal(st.color_lp[1] + color_coeff * (outR - st.color_lp[1]));
      outL += kColorBoost * st.color_lp[0];
      outR += kColorBoost * st.color_lp[1];

      output[0][offset + i] = outL;
      output[1][offset + i] = outR;
    }
  }
}

int Rotary::ParamCount() { return kParamCount; }
const Rotary::ParamInfo& Rotary::GetParamInfo(int index) {
  return kParamInfo[static_cast<size_t>(index)];
}
float Rotary::GetParam(int index) const {
  switch (index) {
    case kSpeedParam: return impl_->speed;
    case kDriveParam: return impl_->drive;
    case kHornLevelParam: return impl_->horn_level;
    case kDrumLevelParam: return impl_->drum_level;
    case kMicDistParam: return impl_->mic_distance;
    case kCrossoverParam: return impl_->crossover;
    case kVelocityParam: return impl_->velocity;
    case kMixParam: return impl_->mix;
    case kSpreadParam: return impl_->spread;
    default: return 0.0f;
  }
}
void Rotary::SetParam(int index, float value) {
  switch (index) {
    case kSpeedParam: impl_->speed = std::clamp(std::round(value), 0.0f, 2.0f); break;
    case kDriveParam: impl_->drive = std::clamp(value, 0.0f, 1.0f); break;
    case kHornLevelParam: impl_->horn_level = std::clamp(value, 0.0f, 1.0f); break;
    case kDrumLevelParam: impl_->drum_level = std::clamp(value, 0.0f, 1.0f); break;
    case kMicDistParam: impl_->mic_distance = std::clamp(value, 0.0f, 1.0f); break;
    case kCrossoverParam: impl_->crossover = std::clamp(value, 400.0f, 1200.0f); break;
    case kVelocityParam: impl_->velocity = std::clamp(value, 0.0f, 1.0f); break;
    case kMixParam: impl_->mix = std::clamp(value, 0.0f, 1.0f); break;
    case kSpreadParam: impl_->spread = std::clamp(value, 0.0f, 180.0f); break;
    default: break;
  }
}

}  // namespace openaxe::dsp
