#include "openaxe/dsp/spring_reverb.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <memory>
#include <vector>

#include "Core/Oversampling.h"
#include "internal/reverb_dsp.h"
#include "internal/variable_delay.h"

namespace openaxe::dsp {

namespace {

// Param indices, in the order generated from param_schema.json. The first
// seven symbols are chosen to match the engine's ReverbControl abstraction
// (see ReverbControlSymbols in engine.cpp) so the UI's roomSize/damping/
// width/predelay/spin/wander/dryLevel knobs map straight onto this algorithm;
// `drive` and `drip` are spring-specific.
constexpr int kDryLevelParam = 0;
constexpr int kDecayParam = 1;
constexpr int kHighCutParam = 2;
constexpr int kWidthParam = 3;
constexpr int kPredelayParam = 4;
constexpr int kSpinParam = 5;
constexpr int kWanderParam = 6;
constexpr int kDriveParam = 7;
constexpr int kLevelParam = 8;  // scales the tank, never the dry
constexpr int kDuckParam = 9;
constexpr int kDripParam = 10;
constexpr int kParamCount = 11;

// Number of parallel springs per channel.
constexpr int kNumSprings = 4;

// Frames per pass through the drive's oversampler.
constexpr int kChunk = 256;
constexpr int kMaxOversample = 4;
constexpr float kHighRateHz = 88200.0f;  // from here 2x reaches as far up as 4x at 48 kHz

// Drive fades the saturation in over this first part of its travel, so leaving 0
// does not step to the saturator's small-signal gain.
constexpr float kDriveFadeIn = 0.1f;
// Offsets the saturation curve at full Drive: the transducer's second harmonic.
constexpr float kDriveBias = 0.18f;

// What a tank's input transducer passes. It also keeps the drive's DC out of the
// loops, which would multiply it by up to 1 / (1 - fb).
constexpr float kTransducerHz = 85.0f;

// Dispersion stages per spring, each at a different share of the coefficient so
// the chain chirps instead of ringing at one pitch.
constexpr int kDispStages = 6;
constexpr float kDispRatios[kDispStages] = {1.00f, 0.87f, 0.75f, 0.64f, 0.54f, 0.45f};

const SpringReverb::ParamInfo kParamInfo[kParamCount] = {
#include "generated/spring_reverb_params.inc"
};

// The four springs' loop times in seconds - the time for one trip down the
// spring and back, i.e. one turn of the feedback loop. Deliberately
// incommensurate so the comb resonances scatter into the metallic "boing"
// instead of stacking into one ringing pitch: a real tank has springs of
// different lengths and tensions. Chosen around 25-70ms so the modes sit in
// the audible metallic range.
constexpr float kSpringTimesS[kNumSprings] = {0.028f, 0.039f, 0.053f, 0.071f};

// The right channel's springs are stretched slightly, so the two pickups hear
// combs at different frequencies. Together with the LFO phase offset
// this is what gives the tank a stereo image from a mono source - without it
// both channels are bit-identical and `width` has nothing to act on.
constexpr float kRightChannelStretch = 1.031f;

// Ceiling on the wander excursion, as a fraction of each spring's own length.
// 2% is a few cents of detune - a spring's natural warble - where the raw
// `wander` millisecond value would be a third of the shortest spring.
constexpr float kMaxWanderFraction = 0.02f;

// The longest spring tap reachable: the longest spring, stretched, plus the
// full wander excursion, plus slack.
constexpr float kMaxSpringMs = 130.0f;

// Maximum pre-delay the param schema allows.
constexpr float kMaxPredelayMs = 100.0f;

// Below this the feedback state is denormal and costs orders of magnitude more
// to multiply than it contributes; flush it.
constexpr float kDenormalFloor = 1e-20f;

inline float FlushDenormal(float v) { return std::fabs(v) < kDenormalFloor ? 0.0f : v; }

// One spring: a variable-delay line (read through Lagrange3 so the LFO wobble
// is a smooth glide, not a stepped tap) plus the two elements that make a
// spring sound like a spring rather than a digital delay:
//   - a one-pole damping lowpass *in the feedback path* (springs are lossy;
//     highs must die faster than lows, which only happens if the damping is
//     inside the loop), and
//   - a chain of allpass dispersion stages (#372, #621): a spring's round-trip
//     time depends on frequency, so each pass smears a transient a little more.
struct SpringLine {
  internal::VariableDelay line;
  float damp_state = 0.0f;
  std::array<float, kDispStages> allpass_state{};

  void Prepare(float sample_rate) { line.Prepare(sample_rate, kMaxSpringMs); }
  void Reset() {
    line.Reset();
    damp_state = 0.0f;
    allpass_state.fill(0.0f);
  }

  // Advance one sample and return the dispersed tap. `input` is expected to be
  // pre-scaled by sqrt(1 - fb_gain^2) by the caller so the tank's output power
  // stays put as the decay lengthens. RT-safe.
  float Process(float input, float delay_samps, float damp_coeff, float disp_coeff,
                float fb_gain) {
    float sig = line.ReadSamples(delay_samps);
    // First-order allpasses, y = -a*x + x1 + a*y1: unit gain, phase only.
    for (size_t k = 0; k < allpass_state.size(); ++k) {
      const float a = disp_coeff * kDispRatios[k];
      const float y = -a * sig + allpass_state[k];
      allpass_state[k] = FlushDenormal(sig + a * y);
      sig = y;
    }
    // Damping sits inside the loop, so each turn loses more high end than low
    // and the tail darkens as it decays. The one-pole is DC-unity, so it does
    // not change the low-frequency RT60 that `fb_gain` sets.
    damp_state = FlushDenormal(damp_state + damp_coeff * (sig - damp_state));
    line.Write(input + damp_state * fb_gain);
    return sig;
  }
};

// The drip: a transient reaches the far end of a real spring as a chirp, lows
// first and the range just below 4 kHz last. A long chain of allpasses, each
// stretched so its slow spot sits there (Valimaki, Parker and Abel, "Parametric
// spring reverberation effect", 2010). It feeds the tank, so it moves neither the
// decay time nor the level, and Drip sets how much of the chain is in use.
struct Chirp {
  static constexpr int kStages = 80;
  static constexpr float kCoeff = 0.62f;
  static constexpr float kTopHz = 4300.0f;
  // From none to all in 0.1 s: slow enough for a turn of Drip to glide.
  static constexpr float kGlideS = 0.1f;

  std::vector<float> state;
  int stretch = 1;
  int pos = 0;
  int running = 0;   // stages holding sound
  float amount = 0;  // stages running: the last one is still silent, filling up

  // Off is none at all. Anything else runs one stage more than is heard, so a
  // stage has sound in it before it fades in.
  static float StagesFor(float drip) { return drip > 0.0f ? 1.0f + drip * kStages : 0.0f; }

  void Prepare(float sample_rate) {
    stretch = std::max(1, static_cast<int>(std::lround(sample_rate / (2.0f * kTopHz))));
    state.assign(static_cast<size_t>(kStages * stretch), 0.0f);
  }

  void Reset(float drip) {
    std::fill(state.begin(), state.end(), 0.0f);
    pos = 0;
    amount = StagesFor(drip);
    running = std::min(static_cast<int>(std::ceil(amount)), kStages);
  }

  float Process(float x, float target, float step) {
    amount += std::clamp(target - amount, -step, step);
    const int used = std::min(static_cast<int>(std::ceil(amount)), kStages);
    // A stage that leaves is emptied, ready for the next time.
    for (; running > used; --running) {
      std::fill_n(state.begin() + (running - 1) * stretch, stretch, 0.0f);
    }
    running = used;
    for (int k = 0; k < used; ++k) {
      float& held = state[static_cast<size_t>(k * stretch + pos)];
      const float y = kCoeff * x + held;
      held = FlushDenormal(x - kCoeff * y);
      const float in = std::clamp(amount - 1.0f - static_cast<float>(k), 0.0f, 1.0f);
      x += in * in * (3.0f - 2.0f * in) * (y - x);
    }
    if (++pos == stretch) pos = 0;
    return x;
  }
};

// Writes `in`, then reads `delay_samps` behind it. The interpolator cannot read
// closer than 2, so below that this fades to the input itself.
inline float ProcessPredelay(internal::VariableDelay& line, float in, float delay_samps) {
  line.Write(in);
  if (delay_samps >= 2.0f) return line.ReadSamples(delay_samps);
  return in + 0.5f * delay_samps * (line.ReadSamples(2.0f) - in);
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
  float level = 100.0f;      // %
  float duck = 0.0f;         // %
  float drip = 0.0f;         // 0..1

  float sr = 48000.0f;

  // One pre-delay line per channel. A single shared line would be written
  // twice per block by a channel-outer loop and read across channels.
  std::array<internal::VariableDelay, 2> predelay_line;
  // Per-channel springs: the right tank is stretched (kRightChannelStretch)
  // so the two channels comb at different frequencies.
  std::array<std::array<SpringLine, kNumSprings>, 2> springs;

  std::unique_ptr<dspark::Oversampling<float>> os;
  std::array<std::vector<float>, 2> scratch;
  std::array<float, 2> low{};  // below kTransducerHz, taken out of the tank's input

  std::array<Chirp, 2> chirp;

  internal::Ducker ducker;

  // LFO phase in cycles [0,1), advanced once per frame - never per channel.
  float lfo_phase = 0.0f;

  void Resize(float sample_rate) {
    sr = sample_rate;
    for (auto& p : predelay_line) p.Prepare(sample_rate, kMaxPredelayMs);
    for (auto& tank : springs)
      for (auto& s : tank) s.Prepare(sample_rate);
    for (auto& c : chirp) c.Prepare(sample_rate);
    ducker.Prepare(sample_rate);
    os = std::make_unique<dspark::Oversampling<float>>(
        sample_rate >= kHighRateHz ? kMaxOversample / 2 : kMaxOversample,
        dspark::Oversampling<float>::Quality::High,
        dspark::Oversampling<float>::Mode::PolyphaseIir);
    os->prepare(dspark::AudioSpec{sample_rate, kChunk, 2});
    for (auto& s : scratch) s.assign(static_cast<size_t>(kChunk), 0.0f);
    Silence();
  }

  void Silence() {
    for (auto& p : predelay_line) p.Reset();
    for (auto& tank : springs)
      for (auto& s : tank) s.Reset();
    os->reset();
    low.fill(0.0f);
    for (auto& c : chirp) c.Reset(drip);
    ducker.Reset();
    lfo_phase = 0.0f;
  }

  // Input-drive saturation in place, oversampled. Asymmetric, for the "crunch" a
  // real transducer has at high levels (#372), and normalised so the knob changes
  // character rather than level. It always runs, so Drive never switches a delay in.
  void Drive(float drive, int n) {
    float* channels[2] = {scratch[0].data(), scratch[1].data()};
    dspark::AudioBufferView<float> up =
        os->upsample(dspark::AudioBufferView<const float>(channels, 2, n));
    if (drive > 0.0f) {
      const float gain = 1.0f + drive * 3.0f;
      const float bias = kDriveBias * drive;
      const float offset = std::tanh(bias);
      const float norm = 1.0f / (std::tanh(gain) + 0.15f * drive);
      const float amount = std::min(drive / kDriveFadeIn, 1.0f);
      for (int ch = 0; ch < 2; ++ch) {
        float* x = up.getChannel(ch);
        for (int i = 0; i < n * os->getFactor(); ++i) {
          const float wet = (std::tanh(x[i] * gain + bias) - offset) * norm;
          x[i] += amount * (wet - x[i]);
        }
      }
    }
    os->downsample(dspark::AudioBufferView<float>(channels, 2, n));
  }
};

SpringReverb::SpringReverb() : impl_(std::make_unique<Impl>()) { impl_->Resize(48000.0f); }

SpringReverb::~SpringReverb() = default;

void SpringReverb::Reset(double sample_rate) { impl_->Resize(static_cast<float>(sample_rate)); }

void SpringReverb::Mute() { impl_->Silence(); }

// A spring tank: the input drives four springs per channel, each sustaining
// itself through its damped, dispersed feedback (the RT60 `decay` sets the
// loop gain), and the two channels tap tanks of slightly different length with
// complementary weights (`width`) for the stereo spread. A slow LFO wobbles
// the taps (spin/wander) and an input-drive saturation adds the transducer
// "crunch". The algorithm owns its dry/wet blend via `dry_level`, like the
// rest of the reverb family.
//
// The pre-delay lines, the drive and the LFO advance exactly once per frame, so the output does not depend on the host's block size.
void SpringReverb::Process(const float* const* input, float* const* output, int num_frames) {
  if (num_frames <= 0) return;
  const float sr = impl_->sr;

  const float dry = std::clamp(impl_->dry_level, 0.0f, 100.0f) / 100.0f;
  // Additive like the rest of the reverb family (hall/room/plate/ER all run
  // dry*in + full wet): the Dry knob preserves dry signal alongside the tank,
  // it must never duck the effect itself. A crossfade here made Dry=100%
  // (the default) come out as pure dry with no audible reverb at all.

  const float level = std::clamp(impl_->level, 0.0f, 150.0f) / 100.0f;
  const float duck = std::clamp(impl_->duck, 0.0f, 100.0f) / 100.0f;

  const float damp_cutoff = std::clamp(impl_->high_cut, 1000.0f, 16000.0f);
  const float damp_coeff = 1.0f - std::exp(-6.28318530718f * damp_cutoff / sr);
  // Tension: longer dwells run higher dispersion, so a 10 s tank chirps harder
  // than a 0.5 s one - the premium "boing" gradient (issue #372). The range
  // 0.52-0.68 keeps both allpass stages stable (|a| < 1) at every decay.
  const float disp_coeff = 0.52f + 0.16f * (std::clamp(impl_->decay, 0.1f, 10.0f) / 10.0f);

  const float width = std::clamp(impl_->width, 50.0f, 150.0f) / 100.0f;
  const float decay = std::max(impl_->decay, 0.1f);

  const float predelay_samps = std::max(impl_->predelay, 0.0f) * sr / 1000.0f;
  const float drive = std::clamp(impl_->drive, 0.0f, 1.0f);
  const float low_coeff = 1.0f - std::exp(-6.28318530718f * kTransducerHz / sr);

  const float chirp_target = Chirp::StagesFor(impl_->drip);
  const float chirp_step = Chirp::kStages / (Chirp::kGlideS * sr);

  const float spin_hz = std::clamp(impl_->spin, 0.0f, 10.0f);
  const float wander_samps = std::clamp(impl_->wander, 0.0f, 40.0f) * 0.5f * sr / 1000.0f;
  const float lfo_step = spin_hz / sr;

  // Per-spring loop gain for the RT60: one turn of the loop takes the spring's
  // own time t, so decaying 60 dB over `decay` seconds needs fb = 10^(-3t/decay).
  // The matching input scale sqrt(1 - fb^2) is the energy normaliser for a
  // recirculating comb: it holds the tank's output power roughly constant as
  // the decay lengthens, instead of a 10-second decay arriving 25 dB hotter
  // than a 1-second one. (The tighter 1 - fb normalises the resonant peaks to
  // unity but costs ~18 dB of level between them, which reads as "too quiet".)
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

  // Complementary output weights: the left pickup favours the even springs,
  // the right the odd ones, by `width`. Normalised so the summed level is
  // independent of both the width setting and the spring count.
  const float w_even[2] = {1.0f, width};
  const float w_odd[2] = {width, 1.0f};
  const float weight_norm = 1.0f / (2.0f * (1.0f + width));

  for (int start = 0; start < num_frames; start += kChunk) {
    const int n = std::min(kChunk, num_frames - start);
    for (size_t ch = 0; ch < 2; ++ch) {
      for (int i = 0; i < n; ++i) {
        impl_->scratch[ch][static_cast<size_t>(i)] =
            ProcessPredelay(impl_->predelay_line[ch], input[ch][start + i], predelay_samps);
      }
    }
    impl_->Drive(drive, n);

    for (int i = 0; i < n; ++i) {
      const float in[2] = {input[0][start + i], input[1][start + i]};
      // Each spring wobbles a quarter cycle from the next, and the right channel
      // a quarter cycle from the left, so they never bend together. Quarter
      // cycles only need one sine and one cosine.
      const float phase = 6.28318530718f * impl_->lfo_phase;
      const float sine = std::sin(phase);
      const float cosine = std::cos(phase);
      const float quarters[4] = {sine, cosine, -sine, -cosine};

      const float wet_gain = level * impl_->ducker.Process(in[0], in[1], duck);

      for (int ch = 0; ch < 2; ++ch) {
        const size_t c = static_cast<size_t>(ch);
        const float driven = impl_->scratch[c][static_cast<size_t>(i)];
        impl_->low[c] = FlushDenormal(impl_->low[c] + low_coeff * (driven - impl_->low[c]));
        const float x = impl_->chirp[c].Process(driven - impl_->low[c], chirp_target, chirp_step);

        auto& tank = impl_->springs[c];
        float out = 0.0f;
        for (int s = 0; s < kNumSprings; ++s) {
          // Wander is capped at kMaxWanderFraction of each spring's own length.
          // The param is nominally in ms (it shares the hall's `wander`
          // range), but a spring is only 28-73ms long, so the raw millisecond
          // value would detune the shortest spring by a third and turn a steady
          // note into a warble 22 dB below where it started.
          const float excursion = std::min(wander_samps, delay_base[ch][s] * kMaxWanderFraction) *
                                  quarters[(s + ch) % 4];
          const float delay_samps = std::max(delay_base[ch][s] + excursion, 4.0f);
          const float tap = tank[static_cast<size_t>(s)].Process(
              x * in_scale[ch][s], delay_samps, damp_coeff, disp_coeff, fb[ch][s]);
          out += tap * ((s % 2 == 0) ? w_even[ch] : w_odd[ch]);
        }

        output[ch][start + i] = dry * in[ch] + out * weight_norm * wet_gain;
      }

      impl_->lfo_phase += lfo_step;
      if (impl_->lfo_phase >= 1.0f) impl_->lfo_phase -= 1.0f;
    }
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
    case kLevelParam: return impl_->level;
    case kDuckParam: return impl_->duck;
    case kDripParam: return impl_->drip;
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
    case kLevelParam: impl_->level = std::clamp(value, 0.0f, 150.0f); break;
    case kDuckParam: impl_->duck = std::clamp(value, 0.0f, 100.0f); break;
    case kDripParam: impl_->drip = std::clamp(value, 0.0f, 1.0f); break;
    default: break;
  }
}

}  // namespace openaxe::dsp
