#include "openaxe/dsp/multiband_compressor.h"

#include <algorithm>

#include "Effects/MultibandCompressor.h"
#include "internal/dspark_wrapper.h"

namespace openaxe::dsp {

namespace {

constexpr int kBands = MultibandCompressor::kBandCount;

constexpr int kLowSplitParam = 0;
constexpr int kHighSplitParam = 1;
// Each band's params, one band after the other.
constexpr int kFirstBandParam = 2;
enum BandParam { kThreshold, kRatio, kAttack, kRelease, kGain, kOn, kBandParamCount };
constexpr int kKneeParam = kFirstBandParam + kBands * kBandParamCount;
constexpr int kCharacterParam = kKneeParam + 1;
constexpr int kMixParam = kCharacterParam + 1;
constexpr int kParamCount = kMixParam + 1;

constexpr int BandParamIndex(int band, BandParam param) {
  return kFirstBandParam + band * kBandParamCount + param;
}

// Generated from packages/core/param_schema.json - run
// scripts/gen-param-schema.mjs after editing the schema.
const DsparkParamInfo kParamInfo[kParamCount] = {
#include "generated/multiband_compressor_params.inc"
};

// Keep in step with paramSchema.ts, which is what a new block in the app starts from.
constexpr float kDefaults[kParamCount] = {
    200.0f, 2000.0f,  // splits
    // threshold, ratio, attack, release, gain, on
    -24.0f, 3.0f, 20.0f, 200.0f, 0.0f, 1.0f,  // low: slow, or it bends the waveform of low notes
    -24.0f, 3.0f, 10.0f, 120.0f, 0.0f, 1.0f,  // mid
    -24.0f, 3.0f, 5.0f, 80.0f, 0.0f, 1.0f,    // high
    6.0f,  // knee
    0.0f,  // character (Clean)
    1.0f,  // mix (fully wet)
};

// Three bands at most: DSPark's own default would prepare twelve compressors.
using Processor = dspark::MultibandCompressor<float, kBands>;
using Character = dspark::Compressor<float>::Character;

struct MultibandTraits {
  static constexpr int kParamCount = openaxe::dsp::kParamCount;
  static constexpr const DsparkParamInfo* kInfo = kParamInfo;
  static constexpr const float* kDefaults = openaxe::dsp::kDefaults;

  static void Configure(Processor& proc) { proc.setNumBands(kBands); }

  static void Apply(Processor& proc, const float* values, int index, float value) {
    if (index == kLowSplitParam || index == kHighSplitParam) {
      proc.setCrossoverFrequency(index, value);
      return;
    }
    if (index >= kKneeParam) {
      if (index == kMixParam) proc.setMix(value);
      for (int b = 0; b < kBands; ++b) {
        auto& band = proc.getBandCompressor(b);
        if (index == kKneeParam) band.setKnee(value);
        if (index == kCharacterParam) band.setCharacter(static_cast<Character>(static_cast<int>(value)));
      }
      return;
    }
    const int band = (index - kFirstBandParam) / kBandParamCount;
    switch ((index - kFirstBandParam) % kBandParamCount) {
      case kThreshold:
        proc.setBandThreshold(band, value);
        break;
      case kRatio:
      case kOn:
        // Off is a ratio of 1:1. The engine eases On from 0 to 1, and the ratio
        // with it: all characters but Clean follow a sudden change of ratio at once,
        // which clicks.
        proc.setBandRatio(band, 1.0f + (values[BandParamIndex(band, kRatio)] - 1.0f) *
                                           values[BandParamIndex(band, kOn)]);
        break;
      case kAttack:
        proc.setBandAttack(band, value);
        break;
      case kRelease:
        proc.setBandRelease(band, value);
        break;
      case kGain:
        proc.getBandCompressor(band).setMakeupGain(value);
        break;
      default:
        break;
    }
  }
};

using Adapter = DsparkEffect<Processor, MultibandTraits>;

}  // namespace

// Pimpl so the vendored dspark:: types stay out of the public header.
struct MultibandCompressor::Impl {
  Adapter dsp;
};

MultibandCompressor::MultibandCompressor() : impl_(std::make_unique<Impl>()) {}
MultibandCompressor::~MultibandCompressor() = default;

// Allocates; not real-time safe.
void MultibandCompressor::Reset(double sample_rate) { impl_->dsp.Reset(sample_rate); }

// Split, compress each band, add them up again. Real-time safe.
void MultibandCompressor::Process(const float* const* input, float* const* output, int num_frames) {
  impl_->dsp.Process(input, output, num_frames);
}

int MultibandCompressor::ParamCount() { return kParamCount; }

const MultibandCompressor::ParamInfo& MultibandCompressor::GetParamInfo(int index) {
  return Adapter::GetParamInfo(index);
}

float MultibandCompressor::GetParam(int index) const { return impl_->dsp.GetParam(index); }

// Real-time safe.
void MultibandCompressor::SetParam(int index, float value) { impl_->dsp.SetParam(index, value); }

float MultibandCompressor::GetBandGainReductionDb(int band) const {
  if (band < 0 || band >= kBands) return 0.0f;
  if (impl_->dsp.GetParam(BandParamIndex(band, kOn)) < 0.5f) return 0.0f;
  return std::min(0.0f, impl_->dsp.processor().getBandGainReductionDb(band));
}

float MultibandCompressor::GetGainReductionDb() const {
  float deepest = 0.0f;
  for (int b = 0; b < kBands; ++b) deepest = std::min(deepest, GetBandGainReductionDb(b));
  return deepest;
}

}  // namespace openaxe::dsp
