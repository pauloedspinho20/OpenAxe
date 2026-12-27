#pragma once

#include <memory>

#include "openaxe/dsp/dspark_param.h"

namespace openaxe::dsp {

// Multiband compressor block (kMultibandCompressor, issue #796), backed by
// dspark::MultibandCompressor: a Linkwitz-Riley crossover splits the signal in
// three, and each band has the same compressor as the kCompressor block, so a
// loud low note does not turn the highs down. No added latency.
//
// Parameters (see kParamInfo in multiband_compressor.cpp):
//   - Low / High Split: where the bands meet. Their ranges do not overlap, so the
//     splits cannot cross (DSPark would reorder them, and swap the two knobs).
//   - Per band: Threshold, Ratio, Attack, Release, Gain (static, after the
//     compression) and On. An off band is not compressed, but still plays.
//   - Knee, Character and Mix are shared by the bands.
//
// Mix is DSPark's own, inside each band. The crossover shifts phase, so blending
// its output with the block's dry input would cut a deep notch at each split: this
// kind must stay out of NeedsEngineMix().
class MultibandCompressor {
 public:
  using ParamInfo = DsparkParamInfo;

  static constexpr int kBandCount = 3;

  MultibandCompressor();
  ~MultibandCompressor();
  MultibandCompressor(const MultibandCompressor&) = delete;
  MultibandCompressor& operator=(const MultibandCompressor&) = delete;

  void Reset(double sample_rate);
  void Process(const float* const* input, float* const* output, int num_frames);

  static int ParamCount();
  static const ParamInfo& GetParamInfo(int index);
  float GetParam(int index) const;
  void SetParam(int index, float value);

  // One band's gain reduction in dB (≤0, 0 = none), 0 for a band that is off or
  // does not exist. Tier 1, safe from any thread.
  float GetBandGainReductionDb(int band) const;
  // The band that is turned down the most, for a meter that has one bar.
  float GetGainReductionDb() const;

 private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

}  // namespace openaxe::dsp
