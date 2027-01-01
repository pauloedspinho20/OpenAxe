#pragma once

#include <memory>

#include "openaxe/dsp/dspark_param.h"

namespace openaxe::dsp {

// Ring modulator: a sine carrier multiplies the input, a saturation stage adds
// grit, and a lowpass takes the edge off. Oversampled, since both the multiply
// and the saturation create frequencies above the input's (issue #318).
//
// Not backed by dspark::RingModulator: it does not oversample, its carrier is
// less accurate, and it has no drive in the mode that would fit.
//
// Parameters (see ring_mod.cpp):
//   frequency  1-4000 Hz carrier. Below about 20 Hz it is heard as a tremolo.
//   drive      0-1 saturation. Changes the character, not the level.
//   tone       500-20000 Hz lowpass on the effect, off at the top.
//   width      0-1 carrier offset between left and right, up to 90 degrees.
class RingMod {
 public:
  using ParamInfo = DsparkParamInfo;

  RingMod();
  ~RingMod();
  RingMod(const RingMod&) = delete;
  RingMod& operator=(const RingMod&) = delete;

  void Reset(double sample_rate);
  void Process(const float* const* input, float* const* output, int num_frames);

  // Output delay in samples (the oversampler's), current after Reset.
  int LatencySamples() const;

  static int ParamCount();
  static const ParamInfo& GetParamInfo(int index);
  float GetParam(int index) const;
  void SetParam(int index, float value);

 private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

}  // namespace openaxe::dsp
