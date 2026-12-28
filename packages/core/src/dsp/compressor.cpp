#include "openaxe/dsp/compressor.h"

#include <algorithm>
#include <cmath>

#include "Effects/Compressor.h"
#include "internal/dspark_wrapper.h"

namespace openaxe::dsp {

namespace {

constexpr int kThresholdParam = 0;
constexpr int kRatioParam = 1;
constexpr int kAttackParam = 2;
constexpr int kReleaseParam = 3;
constexpr int kKneeParam = 4;
constexpr int kMakeupParam = 5;
constexpr int kCharacterParam = 6;
constexpr int kMixParam = 7;
constexpr int kSidechainHpfParam = 8;
constexpr int kParamCount = 9;

// Generated from packages/core/param_schema.json (issue #51) - run
// scripts/gen-param-schema.mjs after editing the schema.
const DsparkParamInfo kParamInfo[kParamCount] = {
#include "generated/compressor_params.inc"
};

// A transparent 4:1 starting point (hard knee, no makeup, fully wet, Clean
// character) - deliberately closer to "levelling" than "pumping", since the
// character models below are what the user reaches for when they want colour.
constexpr float kDefaults[kParamCount] = {
    -18.0f,  // threshold
    4.0f,    // ratio
    5.0f,    // attack
    100.0f,  // release
    0.0f,    // knee
    0.0f,    // makeup
    0.0f,    // character (Clean)
    1.0f,    // mix (fully wet)
    20.0f,   // sidechain_hpf: off at range min
};

using Character = dspark::Compressor<float>::Character;

// The policy DsparkEffect<> needs: param table, defaults, and how each param
// index maps onto the vendored compressor's setters. Threshold/knee/makeup are
// dB, ratio is :1, attack/release are ms, mix is 0..1.
struct CompressorTraits {
  static constexpr int kParamCount = 9;
  static constexpr const DsparkParamInfo* kInfo = kParamInfo;
  static constexpr const float* kDefaults = openaxe::dsp::kDefaults;

  static void Apply(dspark::Compressor<float>& proc, const float* values, int index, float value) {
    (void)values;
    switch (index) {
      case kThresholdParam:
        proc.setThreshold(value);
        break;
      case kRatioParam:
        proc.setRatio(value);
        break;
      case kAttackParam:
        proc.setAttack(value);
        break;
      case kReleaseParam:
        proc.setRelease(value);
        break;
      case kKneeParam:
        proc.setKnee(value);
        break;
      case kMakeupParam:
        proc.setMakeupGain(value);
        break;
      case kCharacterParam:
        proc.setCharacter(static_cast<Character>(static_cast<int>(value)));
        break;
      case kMixParam:
        proc.setMix(value);
        break;
      case kSidechainHpfParam:
        // Compressor::Impl glides to it.
        break;
      default:
        break;
    }
  }
};

}  // namespace

// Pimpl so the vendored dspark:: types stay out of the public header.
struct Compressor::Impl {
  // Where the sidechain high-pass passes everything. It is switched in and out
  // here, never at the cutoff asked for: DSPark's switch is a hard one and keeps
  // the filter's old memory, and the jump in detected level would click.
  static constexpr double kOpenHz = 1.0;
  static constexpr double kGlideSeconds = 0.02;
  static constexpr int kGlideFrames = 32;
  // How long it stays open before it is switched out: at 1 Hz a transient takes
  // this long to leave the memory it comes back with.
  static constexpr double kSettleSeconds = 1.0;

  DsparkEffect<dspark::Compressor<float>, CompressorTraits> dsp;
  double sample_rate = 48000.0;
  double sidechain_hz = kOpenHz;  // what the filter runs at now
  int settle_frames = 0;          // left before an open filter is switched out
  bool keyed = false;

  // Each character holds its gain reduction differently, so changing it makes the
  // gain jump. What plays then is the input at the gain last heard, fading into
  // the new character while that one settles.
  static constexpr double kSwitchSeconds = 0.02;
  int character = -1;  // playing now; -1 before the first Process()
  int fade_left = 0;
  int fade_frames = 1;
  float last_gain = 1.0f;  // of the last sample heard
  float held_gain = 1.0f;

  void StartSwitch() {
    const int wanted = static_cast<int>(dsp.GetParam(kCharacterParam));
    if (wanted == character) return;
    if (character >= 0) {
      held_gain = last_gain;
      fade_frames = std::max(1, static_cast<int>(kSwitchSeconds * sample_rate));
      fade_left = fade_frames;
    }
    character = wanted;
  }

  void FinishSwitch(const float* const* input, float* const* output, int num_frames) {
    for (int i = 0; i < num_frames && fade_left > 0; ++i, --fade_left) {
      const float t = static_cast<float>(fade_left) / static_cast<float>(fade_frames);
      const float held = t * t * (3.0f - 2.0f * t);
      for (int ch = 0; ch < 2; ++ch) output[ch][i] += held * (held_gain * input[ch][i] - output[ch][i]);
    }
    // The channels are linked, so they share one gain. Silence tells nothing.
    for (int i = num_frames - 1; i >= 0; --i) {
      const float energy = input[0][i] * input[0][i] + input[1][i] * input[1][i];
      if (energy < 1e-20f) continue;
      last_gain = (input[0][i] * output[0][i] + input[1][i] * output[1][i]) / energy;
      break;
    }
  }

  double SidechainTarget() const {
    const float hz = dsp.GetParam(kSidechainHpfParam);
    return hz > kDefaults[kSidechainHpfParam] ? static_cast<double>(hz) : kOpenHz;
  }

  void SetSidechain(double hz, bool enabled) {
    sidechain_hz = hz;
    dsp.processor().setSidechainHPF(enabled, static_cast<float>(hz));
  }

  // No glide and no memory: for Reset().
  void SnapSidechain() {
    settle_frames = 0;
    SetSidechain(SidechainTarget(), SidechainTarget() != kOpenHz);
  }

  void Process(const float* const* input, const float* const* key, float* const* output, int num_frames) {
    StartSwitch();
    if (keyed != (key != nullptr)) {
      keyed = key != nullptr;
      // FET listens to its own output, and to a key only when told to.
      dsp.processor().setFeedbackKeyed(keyed);
    }
    const double target = SidechainTarget();
    int done = 0;
    while (done < num_frames && sidechain_hz != target) {
      const int n = std::min(num_frames - done, kGlideFrames);
      const double left = std::log(sidechain_hz / target) * std::exp(-n / (kGlideSeconds * sample_rate));
      SetSidechain(std::fabs(left) < 0.01 ? target : target * std::exp(left), true);
      settle_frames = static_cast<int>(kSettleSeconds * sample_rate);
      ProcessSlice(input, key, output, done, n);
      done += n;
    }
    if (target == kOpenHz && settle_frames > 0) {
      const int n = std::min(num_frames - done, settle_frames);
      ProcessSlice(input, key, output, done, n);
      done += n;
      settle_frames -= n;
      if (settle_frames == 0) SetSidechain(kOpenHz, false);
    }
    ProcessSlice(input, key, output, done, num_frames - done);
    FinishSwitch(input, output, num_frames);
  }

  void ProcessSlice(const float* const* input, const float* const* key, float* const* output, int offset, int n) {
    const float* in[2] = {input[0] + offset, input[1] + offset};
    float* out[2] = {output[0] + offset, output[1] + offset};
    if (key) {
      const float* key_in[2] = {key[0] + offset, key[1] + offset};
      dsp.Process(in, out, n, key_in);
    } else {
      dsp.Process(in, out, n);
    }
  }
};

Compressor::Compressor() : impl_(std::make_unique<Impl>()) {}
Compressor::~Compressor() = default;

// Re-prepare for a new sample rate (the attack/release ballistics are derived
// from it) and re-seed every param. Allocates; not real-time safe.
void Compressor::Reset(double sample_rate) {
  impl_->sample_rate = sample_rate;
  impl_->SnapSidechain();
  impl_->character = -1;
  impl_->fade_left = 0;
  impl_->last_gain = 1.0f;
  impl_->dsp.Reset(sample_rate);
}

// Feed-forward compressor: a level detector drives gain reduction above the
// threshold at the configured ratio, smoothed by the attack/release times and
// softened around the threshold by the knee, then makeup gain and the dry/wet
// mix (for parallel compression) are applied. `character` swaps the detector/
// ballistics model - Clean, Opto, FET, Varimu. Real-time safe.
void Compressor::Process(const float* const* input, float* const* output, int num_frames) {
  impl_->Process(input, nullptr, output, num_frames);
}

void Compressor::Process(const float* const* input, const float* const* key, float* const* output, int num_frames) {
  impl_->Process(input, key, output, num_frames);
}

// Param surface: threshold (dB), ratio (:1), attack (ms), release (ms), knee
// (dB), makeup (dB), character (0=Clean, 1=Opto, 2=FET, 3=Varimu), mix (0..1),
// sidechain_hpf (Hz, off at 20).
int Compressor::ParamCount() {
  return DsparkEffect<dspark::Compressor<float>, CompressorTraits>::ParamCount();
}

// Name/symbol/range/unit for one param index.
const Compressor::ParamInfo& Compressor::GetParamInfo(int index) {
  return DsparkEffect<dspark::Compressor<float>, CompressorTraits>::GetParamInfo(index);
}

// Current value of one param, from DsparkEffect's mirror of what it pushed
// into the processor (the vendored types expose no getters).
float Compressor::GetParam(int index) const { return impl_->dsp.GetParam(index); }

// Store one param and push it into the processor. Real-time safe.
void Compressor::SetParam(int index, float value) { impl_->dsp.SetParam(index, value); }

float Compressor::GetGainReductionDb() const { return impl_->dsp.GetGainReductionDb(); }

}  // namespace openaxe::dsp