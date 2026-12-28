#include "openaxe/dsp/flanger.h"

// Studio-grade Analog Flanger DSP (issue #624, closes #391):
//   - Clamped SetParam bounds (feedback in [-0.9, +0.9], safe delay/depth/rate).
//   - Bipolar feedback: positive for classic resonant jet sweep, negative for
//     hollow Electric Mistress / A/DA odd-harmonic comb notches.
//   - Exponential delay-time sweep (hoisted log-ratio per block) so comb
//     notches glide evenly across musical octaves instead of dwelling at lows.
//   - Warm feedback path: 7.5 kHz 1-pole HF damping + tanh soft saturation +
//     20 Hz DC blocker so high resonance stays musical and bounded.
//   - Zero-trig smoothed triangle LFO and Lagrange3 VariableDelay reads.

#include <algorithm>
#include <array>
#include <cmath>

#include "internal/variable_delay.h"

namespace openaxe::dsp {

namespace {

constexpr int kRateParam = 0;
constexpr int kDepthParam = 1;
constexpr int kFeedbackParam = 2;
constexpr int kDelayParam = 3;
// Hosts address params by index, so Mix keeps the slot it had when the engine
// appended it, and what came later goes after it. The engine applies Mix; this
// class only stores it.
constexpr int kMixParam = Flanger::kMixParam;
constexpr int kPolarityParam = kMixParam + 1;  // 0 = positive, 1 = negative
constexpr int kSpreadParam = kPolarityParam + 1;       // degrees the right LFO runs ahead
constexpr int kThroughZeroParam = kPolarityParam + 2;  // 0 = off, 1 = add, 2 = cancel
constexpr int kParamCount = kThroughZeroParam + 1;
static_assert(kMixParam == kDelayParam + 1);

const Flanger::ParamInfo kParamInfo[kParamCount] = {
#include "generated/flanger_params.inc"
};

// The longest tap the params can ask for is 8 ms (Delay's 3 plus Depth's 5).
// Sized once in Reset rather than per knob position - see chorus.cpp's note.
constexpr float kMaxDelayMs = 8.5f;
constexpr float kMaxFeedback = 0.9f;
// Flipping the polarity glides through zero feedback instead of clicking.
constexpr float kFeedbackGlideSeconds = 0.02f;
constexpr float kFeedbackLpHz = 7500.0f;
constexpr float kTwoPi = 6.28318530718f;

inline float FlushDenormal(float v) { return std::fabs(v) < 1e-20f ? 0.0f : v; }

// Smoothly rounded unipolar triangle in [0, 1] for phase in [0, 1).
inline float UnipolarSmoothTriangle(float phase) {
  const float tri = phase < 0.5f ? (phase * 2.0f) : (2.0f - phase * 2.0f);
  // Smoothstep-blended triangle: constant glide through middle, soft peaks.
  const float smooth = tri * tri * (3.0f - 2.0f * tri);
  return 0.65f * tri + 0.35f * smooth;
}

struct Channel {
  internal::VariableDelay line;
  float phase = 0.0f;
  float fb_lp = 0.0f;
  float dc_x1 = 0.0f;
  float dc_y1 = 0.0f;
  float fb = 0.0f;  // signed feedback, easing towards the params
  float flipped = 0.0f;  // of the wet output: eases to 1 for Cancel
  internal::VariableDelay dry;
  float dry_late = 0.0f;  // how much of the dry sound is the delayed copy

  void Prepare(float sr, float feedback, float flip, float late) {
    line.Prepare(sr, kMaxDelayMs);
    dry.Prepare(sr, kMaxDelayMs);
    flipped = flip;
    dry_late = late;
    phase = 0.0f;
    fb_lp = 0.0f;
    dc_x1 = 0.0f;
    dc_y1 = 0.0f;
    fb = feedback;
  }
};

}  // namespace

struct Flanger::Impl {
  std::array<Channel, 2> channels;
  float rate = 0.2f;
  float depth = 0.4f;
  float feedback = 0.25f;
  float delay = 0.3f;
  float mix = 0.4f;
  float polarity = 0.0f;
  float spread = 0.0f;
  int through_zero = 0;
  float sample_rate = 48000.0f;

  float SignedFeedback() const { return polarity >= 0.5f ? -feedback : feedback; }

  void ApplySampleRate() {
    for (auto& ch : channels) {
      ch.Prepare(sample_rate, SignedFeedback(), Flip(), through_zero != 0 ? 1.0f : 0.0f);
    }
  }

  float Flip() const { return through_zero == 2 ? 1.0f : 0.0f; }

  float LongestMs() const { return std::min(delay + depth, kMaxDelayMs - 0.2f); }
  // The sweep covers octaves evenly, so its middle is the geometric one.
  float MiddleMs() const { return std::sqrt(delay * std::max(LongestMs(), delay)); }
};

Flanger::Flanger() : impl_(std::make_unique<Impl>()) { impl_->ApplySampleRate(); }

Flanger::~Flanger() = default;

void Flanger::Reset(double sample_rate) {
  impl_->sample_rate = static_cast<float>(sample_rate > 0.0 ? sample_rate : 48000.0);
  impl_->ApplySampleRate();
}

// The buffers keep their size, so this does not allocate.
void Flanger::Mute() { impl_->ApplySampleRate(); }

// Both channels share one LFO phase unless Spread moves the right one ahead: a
// phase-split flanger smears the comb into something much less characteristic. Output is wet-only; the engine owns the mix.
void Flanger::Process(const float* const* input, float* const* output, int num_frames) {
  if (num_frames <= 0) return;
  const float sr = impl_->sample_rate;
  const float fb_target = impl_->SignedFeedback();
  const float fb_coeff = 1.0f - std::exp(-1.0f / (kFeedbackGlideSeconds * sr));
  const float min_delay = impl_->delay;
  const float max_delay = impl_->LongestMs();
  const float log_ratio = std::log(std::max(max_delay / min_delay, 1.0f));
  const float phase_step = impl_->rate / sr;
  const float flip = impl_->Flip();
  const float flip_step = 1.0f / (kFeedbackGlideSeconds * sr);
  const float ahead[2] = {0.0f, impl_->spread / 360.0f};

  const float lp_coeff = 1.0f - std::exp(-kTwoPi * kFeedbackLpHz / sr);
  const float dc_r = std::exp(-kTwoPi * 20.0f / sr);

  for (int ch = 0; ch < 2; ++ch) {
    Channel& c = impl_->channels[static_cast<size_t>(ch)];
    float phase = c.phase;
    for (int i = 0; i < num_frames; ++i) {
      const float in = input[ch][i];
      float at = phase + ahead[ch];
      if (at >= 1.0f) at -= 1.0f;
      const float u = UnipolarSmoothTriangle(at);
      // Exponential delay sweep: glides comb notches evenly across octaves.
      const float delay_ms = min_delay * std::exp(u * log_ratio);
      const float wet = c.line.Read(delay_ms, sr);

      // The loop: damp the highs, soft-clip, block DC, then feed back.
      c.fb_lp = FlushDenormal(c.fb_lp + lp_coeff * (wet - c.fb_lp));
      const float sat = std::tanh(c.fb_lp * 1.25f) / 1.25f;
      const float dc_out = FlushDenormal(sat - c.dc_x1 + dc_r * c.dc_y1);
      c.dc_x1 = sat;
      c.dc_y1 = dc_out;
      c.fb = FlushDenormal(c.fb + fb_coeff * (fb_target - c.fb));

      c.line.Write(FlushDenormal(in + dc_out * c.fb));
      // Through silence, not in one jump, and with no corner at either end.
      c.flipped += std::clamp(flip - c.flipped, -flip_step, flip_step);
      output[ch][i] = wet * (1.0f - 2.0f * c.flipped * c.flipped * (3.0f - 2.0f * c.flipped));

      phase += phase_step;
      if (phase >= 1.0f) phase -= 1.0f;
    }
    c.phase = phase;
  }
}

// Through-zero: hold the dry sound back to the middle of the sweep, so that the
// wet one starts behind it, catches up, and passes it, as with two tape machines.
void Flanger::AlignDry(float* left, float* right, int num_frames) {
  float* planes[2] = {left, right};
  const float sr = impl_->sample_rate;
  const float middle_ms = impl_->MiddleMs();
  const float target = impl_->through_zero != 0 ? 1.0f : 0.0f;
  const float step = 1.0f / (kFeedbackGlideSeconds * sr);
  for (size_t ch = 0; ch < 2; ++ch) {
    Channel& c = impl_->channels[ch];
    for (int i = 0; i < num_frames; ++i) {
      float& x = planes[ch][i];
      c.dry.Write(x);  // even when off, so there is something to fade to
      c.dry_late += std::clamp(target - c.dry_late, -step, step);
      if (c.dry_late > 0.0f) x += c.dry_late * (c.dry.Read(middle_ms, sr) - x);
    }
  }
}

int Flanger::ParamCount() { return kParamCount; }

const Flanger::ParamInfo& Flanger::GetParamInfo(int index) {
  return kParamInfo[static_cast<size_t>(index)];
}

float Flanger::GetParam(int index) const {
  switch (index) {
    case kRateParam: return impl_->rate;
    case kDepthParam: return impl_->depth;
    case kFeedbackParam: return impl_->feedback;
    case kDelayParam: return impl_->delay;
    case kMixParam: return impl_->mix;
    case kPolarityParam: return impl_->polarity;
    case kSpreadParam: return impl_->spread;
    case kThroughZeroParam: return static_cast<float>(impl_->through_zero);
    default: return 0.0f;
  }
}

// Clamped: hosts, presets and direct callers can send anything, and a feedback of
// 1 or more would never stop growing (#391).
void Flanger::SetParam(int index, float value) {
  switch (index) {
    case kRateParam: impl_->rate = std::clamp(value, 0.1f, 10.0f); break;
    case kDepthParam: impl_->depth = std::clamp(value, 0.1f, 5.0f); break;
    case kFeedbackParam: impl_->feedback = std::clamp(value, 0.0f, kMaxFeedback); break;
    case kDelayParam: impl_->delay = std::clamp(value, 0.1f, 3.0f); break;
    case kMixParam: impl_->mix = std::clamp(value, 0.0f, 1.0f); break;
    case kPolarityParam: impl_->polarity = std::clamp(value, 0.0f, 1.0f); break;
    case kSpreadParam: impl_->spread = std::clamp(value, 0.0f, 180.0f); break;
    case kThroughZeroParam:
      impl_->through_zero = static_cast<int>(std::lround(std::clamp(value, 0.0f, 2.0f)));
      break;
    default: return;
  }
}

}  // namespace openaxe::dsp
