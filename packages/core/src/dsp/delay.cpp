#include "openaxe/dsp/delay.h"

// Studio-grade Stereo / Ping-Pong Delay with Digital, Analog (BBD), and Tape
// models (issue #623):
//   - Non-resonant Butterworth (Q = 0.7071) feedback tone filter (replaces the
//     accidental Q = 1.0 resonant filter that peaked +1.25 dB per repeat and
//     rang at high feedback).
//   - Feedback HPF + 20 Hz DC blocker in Analog/Tape models so repeats thin
//     out naturally instead of accumulating low-end mud or DC offset.
//   - Truly transparent Digital model (zero coloration below +3.5 dBFS; soft
//     safety limiter only above 1.5x full scale).
//   - Authentic Tape model: quadrature slow wow + fast capstan flutter +
//     subtle ~100 Hz head bump + asymmetric tape saturation (DC-blocked).
//   - Per-sample smooth delay-time slewing (snapped on first frame after Reset
//     for sample-exact static onset, click-free glide when turning Time).
//   - Cached filter coefficients and zero-trig quadrature LFOs.

#include <algorithm>
#include <array>
#include <cmath>

#include "internal/biquad.h"
#include "internal/variable_delay.h"

namespace openaxe::dsp {

namespace {

constexpr int kTimeParam = 0;
constexpr int kFeedbackParam = 1;
constexpr int kToneParam = 2;
constexpr int kModelParam = 3;
constexpr int kWowDepthParam = 4;
constexpr int kWowRateParam = 5;
constexpr int kStereoModeParam = 6;
constexpr int kWidthParam = 7;
constexpr int kParamCount = 8;

// Generated from packages/core/param_schema.json (issue #51) - run
// scripts/gen-param-schema.mjs after editing the schema. Clamps below read their
// bounds from here so they can never drift from the schema.
const Delay::ParamInfo kParamInfo[kParamCount] = {
#include "generated/delay_params.inc"
};

// 1.1s of buffer, covering the 1000ms maximum delay plus the tape model's
// wow/flutter excursion.
constexpr float kMaxDelayMs = 1100.0f;

inline float ClampParam(int index, float value) {
  return std::clamp(value, kParamInfo[index].min_value, kParamInfo[index].max_value);
}
constexpr float kToneQ = 0.70710678f;  // non-resonant Butterworth
constexpr float kTwoPi = 6.28318530718f;
constexpr float kTimeSmoothTauS = 0.025f;
constexpr float kFlutterHz = 6.3f;
constexpr float kHeadBumpHz = 100.0f;
constexpr float kHeadBumpGain = 0.08f;

inline float FlushDenormal(float v) { return std::fabs(v) < 1e-20f ? 0.0f : v; }

// Digital safety limiter: completely transparent for |x| <= 1.5, soft-limits
// extreme peaks above 1.5 so self-oscillation never produces NaN/Inf.
inline float DigitalSafetyClip(float x) {
  const float ax = std::fabs(x);
  if (ax <= 1.5f) return x;
  return std::copysign(1.5f + 0.5f * std::tanh((ax - 1.5f) * 2.0f), x);
}

// Warm symmetric BBD soft saturation.
inline float AnalogSoftClip(float x) { return std::tanh(x * 1.35f) / 1.35f; }

// Warm asymmetric tape saturation (0 -> 0; followed by DC blocker).
inline float TapeSoftClip(float x) {
  constexpr float kBias = 0.12f;
  constexpr float kBiasTanh = 0.1194273f;  // tanh(0.12)
  return (std::tanh(x * 1.45f + kBias) - kBiasTanh) / 1.45f;
}

struct QuadOsc {
  float c = 1.0f;
  float s = 0.0f;
  float dc = 1.0f;
  float ds = 0.0f;

  void Reset(float phase_rad) {
    c = std::cos(phase_rad);
    s = std::sin(phase_rad);
  }

  void SetFreq(float hz, float sr) {
    const float w = kTwoPi * std::max(hz, 0.0f) / std::max(sr, 1.0f);
    dc = std::cos(w);
    ds = std::sin(w);
    const float mag = std::sqrt(c * c + s * s);
    if (mag > 1e-6f) {
      c /= mag;
      s /= mag;
    } else {
      c = 1.0f;
      s = 0.0f;
    }
  }

  inline float Step() {
    const float out = s;
    const float nc = c * dc - s * ds;
    const float ns = s * dc + c * ds;
    c = nc;
    s = ns;
    return out;
  }
};

struct Channel {
  internal::VariableDelay line;
  QuadOsc wow_osc;
  QuadOsc flutter_osc;
  internal::Biquad tone_lp;
  float fb_hp = 0.0f;
  float bump_lp = 0.0f;
  float dc_x1 = 0.0f;
  float dc_y1 = 0.0f;

  void Resize(float sample_rate, float wow_phase_rad, float flutter_phase_rad) {
    line.Prepare(sample_rate, kMaxDelayMs);
    wow_osc.Reset(wow_phase_rad);
    flutter_osc.Reset(flutter_phase_rad);
    ResetFilters();
  }

  void ResetFilters() {
    tone_lp.Reset();
    fb_hp = 0.0f;
    bump_lp = 0.0f;
    dc_x1 = 0.0f;
    dc_y1 = 0.0f;
  }
};

inline float Regenerate(Channel& ch, float tap, Delay::Model model, float feedback,
                        float hp_coeff, float bump_coeff, float dc_r) {
  if (model == Delay::Model::kDigital) {
    return DigitalSafetyClip(tap) * feedback;
  }

  // Butterworth lowpass tone filter in the feedback loop (no resonant peak).
  float sig = FlushDenormal(ch.tone_lp.Process(tap));
  ch.tone_lp.z1 = FlushDenormal(ch.tone_lp.z1);
  ch.tone_lp.z2 = FlushDenormal(ch.tone_lp.z2);

  // Feedback HPF thins low-end mud on successive BBD/tape repeats.
  ch.fb_hp = FlushDenormal(ch.fb_hp + hp_coeff * (sig - ch.fb_hp));
  sig -= ch.fb_hp;

  if (model == Delay::Model::kTape) {
    // Subtle ~100 Hz tape head-bump warmth.
    ch.bump_lp = FlushDenormal(ch.bump_lp + bump_coeff * (sig - ch.bump_lp));
    sig += kHeadBumpGain * ch.bump_lp;
    sig = TapeSoftClip(sig);
  } else {
    sig = AnalogSoftClip(sig);
  }

  // 20 Hz DC blocker prevents any saturation asymmetry from accumulating.
  const float dc_out = FlushDenormal(sig - ch.dc_x1 + dc_r * ch.dc_y1);
  ch.dc_x1 = sig;
  ch.dc_y1 = dc_out;
  return dc_out * feedback;
}

}  // namespace

struct Delay::Impl {
  std::array<Channel, 2> channels;
  float time_ms = 300.0f;
  float smooth_time_ms = 300.0f;
  bool time_initialized = false;
  float feedback = 0.4f;
  float tone = 6000.0f;
  Model model = Model::kDigital;
  float wow_depth = 1.5f;
  float wow_rate = 0.5f;
  StereoMode stereo_mode = StereoMode::kStereo;
  float width = 1.0f;
  float sample_rate = 48000.0f;

  float cached_tone = -1.0f;
  float cached_sr = -1.0f;

  void ApplySampleRate() {
    channels[0].Resize(sample_rate, 0.0f, 0.0f);
    channels[1].Resize(sample_rate, 1.57079632679f, 2.0943951f);
    time_initialized = false;
    cached_tone = -1.0f;
    cached_sr = -1.0f;
  }
};

Delay::Delay() : impl_(std::make_unique<Impl>()) { impl_->ApplySampleRate(); }

Delay::~Delay() = default;

// Adopt a new sample rate and re-allocate the delay lines. Delay times are
// held in milliseconds, so the params themselves carry over. Buffers are
// allocated here and in the constructor, never in Process(). Not real-time safe.
void Delay::Reset(double sample_rate) {
  impl_->sample_rate = static_cast<float>(sample_rate > 0.0 ? sample_rate : 48000.0);
  impl_->ApplySampleRate();
}

void Delay::Mute() { impl_->ApplySampleRate(); }

// Switch model (Digital / Analog / Tape). Clears the filters so the previous
// model's state can't ring into the new one; the delay buffer contents are
// deliberately kept, so switching mid-repeat doesn't cut the tail.
void Delay::SetModel(Model model) {
  if (model != impl_->model) {
    impl_->model = model;
    for (auto& ch : impl_->channels) ch.ResetFilters();
  }
}

Delay::Model Delay::GetModel() const { return impl_->model; }

// Feedback delay with three models differing only in the feedback loop:
// Digital (clean, safety limiter only), Analog (BBD: Butterworth tone lowpass,
// HPF, soft clip, DC blocker) and Tape (Analog plus wow/flutter and head bump).
// Output is wet-only; the dry/wet mix belongs to the caller.
void Delay::Process(const float* const* input, float* const* output, int num_frames) {
  if (num_frames <= 0) return;
  Impl& st = *impl_;
  const float sr = st.sample_rate;
  const float fb = ClampParam(kFeedbackParam, st.feedback);
  const float target_time = ClampParam(kTimeParam, st.time_ms);
  const Model model = st.model;
  const float wow_depth = ClampParam(kWowDepthParam, st.wow_depth);
  const float wow_rate = ClampParam(kWowRateParam, st.wow_rate);
  const bool tape = (model == Model::kTape);
  const bool ping_pong = (st.stereo_mode == StereoMode::kPingPong);
  const float width = ClampParam(kWidthParam, st.width);

  // Cache Butterworth tone lowpass coefficients.
  const float tone = ClampParam(kToneParam, st.tone);
  if (tone != st.cached_tone || sr != st.cached_sr) {
    st.channels[0].tone_lp.SetLowpass(tone, kToneQ, sr);
    st.channels[1].tone_lp.SetLowpass(tone, kToneQ, sr);
    st.cached_tone = tone;
    st.cached_sr = sr;
  }

  const float time_alpha = 1.0f - std::exp(-1.0f / (kTimeSmoothTauS * sr));
  const float hp_hz = tape ? 110.0f : 90.0f;
  const float hp_coeff = 1.0f - std::exp(-kTwoPi * hp_hz / sr);
  const float bump_coeff = 1.0f - std::exp(-kTwoPi * kHeadBumpHz / sr);
  const float dc_r = std::exp(-kTwoPi * 20.0f / sr);

  Channel& left = st.channels[0];
  Channel& right = st.channels[1];
  if (tape) {
    left.wow_osc.SetFreq(wow_rate, sr);
    right.wow_osc.SetFreq(wow_rate, sr);
    left.flutter_osc.SetFreq(kFlutterHz, sr);
    right.flutter_osc.SetFreq(kFlutterHz * 1.07f, sr);
  }
  const float flutter_depth = wow_depth * 0.14f;

  for (int i = 0; i < num_frames; ++i) {
    const float in_l = input[0][i];
    const float in_r = input[1][i];

    // Digital is documented as transparent: it jumps to a new time (as it did
    // before #623); only the analog/tape models glide, like a BBD / tape head.
    if (!st.time_initialized || model == Model::kDigital) {
      st.smooth_time_ms = target_time;
      st.time_initialized = true;
    } else {
      st.smooth_time_ms += time_alpha * (target_time - st.smooth_time_ms);
    }

    float left_ms = st.smooth_time_ms;
    float right_ms = st.smooth_time_ms;
    if (tape) {
      left_ms += wow_depth * left.wow_osc.Step() + flutter_depth * left.flutter_osc.Step();
      right_ms += wow_depth * right.wow_osc.Step() + flutter_depth * right.flutter_osc.Step();
      left_ms = std::clamp(left_ms, 1.0f, kMaxDelayMs - 2.0f);
      right_ms = std::clamp(right_ms, 1.0f, kMaxDelayMs - 2.0f);
    }

    float left_tap = left.line.Read(left_ms, sr);
    float right_tap = right.line.Read(right_ms, sr);

    if (ping_pong) {
      // A true cross-feed: the input enters the left line, the left line's
      // output feeds the right, and the right's feeds back into the left, so
      // repeats alternate L, R, L, R. The input is summed to mono first so a
      // stereo source doesn't lose its right channel; the engine mixes the dry
      // signal back around this wet-only output. Width collapses the two taps
      // toward their mean (1 = hard L/R, 0 = mono echo).
      const float in_mono = (in_l + in_r) * 0.5f;
      const float from_right =
          Regenerate(right, right_tap, model, fb, hp_coeff, bump_coeff, dc_r);
      const float from_left =
          Regenerate(left, left_tap, model, fb, hp_coeff, bump_coeff, dc_r);
      left.line.Write(FlushDenormal(in_mono + from_right));
      right.line.Write(FlushDenormal(from_left));

      if (model == Model::kDigital) {
        left_tap = DigitalSafetyClip(left_tap);
        right_tap = DigitalSafetyClip(right_tap);
      }
      const float centre = (left_tap + right_tap) * 0.5f;
      output[0][i] = centre + (left_tap - centre) * width;
      output[1][i] = centre + (right_tap - centre) * width;
    } else {
      left.line.Write(
          FlushDenormal(in_l + Regenerate(left, left_tap, model, fb, hp_coeff, bump_coeff, dc_r)));
      right.line.Write(FlushDenormal(
          in_r + Regenerate(right, right_tap, model, fb, hp_coeff, bump_coeff, dc_r)));
      output[0][i] = model == Model::kDigital ? DigitalSafetyClip(left_tap) : left_tap;
      output[1][i] = model == Model::kDigital ? DigitalSafetyClip(right_tap) : right_tap;
    }
  }
}

int Delay::ParamCount() { return kParamCount; }

const Delay::ParamInfo& Delay::GetParamInfo(int index) {
  return kParamInfo[static_cast<size_t>(index)];
}

float Delay::GetParam(int index) const {
  switch (index) {
    case kTimeParam: return impl_->time_ms;
    case kFeedbackParam: return impl_->feedback;
    case kToneParam: return impl_->tone;
    case kModelParam: return static_cast<float>(impl_->model);
    case kWowDepthParam: return impl_->wow_depth;
    case kWowRateParam: return impl_->wow_rate;
    case kStereoModeParam: return static_cast<float>(impl_->stereo_mode);
    case kWidthParam: return impl_->width;
    default: return 0.0f;
  }
}

void Delay::SetParam(int index, float value) {
  switch (index) {
    case kTimeParam: impl_->time_ms = ClampParam(kTimeParam, value); break;
    case kFeedbackParam: impl_->feedback = ClampParam(kFeedbackParam, value); break;
    case kToneParam: impl_->tone = ClampParam(kToneParam, value); break;
    case kModelParam:
      impl_->model = static_cast<Model>(std::clamp(static_cast<int>(std::round(value)), 0, 2));
      break;
    case kWowDepthParam: impl_->wow_depth = ClampParam(kWowDepthParam, value); break;
    case kWowRateParam: impl_->wow_rate = ClampParam(kWowRateParam, value); break;
    case kStereoModeParam:
      impl_->stereo_mode =
          static_cast<StereoMode>(std::clamp(static_cast<int>(std::round(value)), 0, 1));
      break;
    case kWidthParam: impl_->width = ClampParam(kWidthParam, value); break;
    default: return;
  }
}

}  // namespace openaxe::dsp
