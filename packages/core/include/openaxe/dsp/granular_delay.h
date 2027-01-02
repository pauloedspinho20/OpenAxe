#pragma once

#include <memory>

#include "openaxe/dsp/dspark_param.h"

namespace openaxe::dsp {

// Granular delay: repeats made of short overlapping grains, which can be shifted,
// scattered and panned on their own. The grains read one buffer that also holds
// the feedback (src/dsp/internal/grain_cloud.h), so
//   * `time` is exact: a grain starts that far behind the input,
//   * every repeat goes through the grains again, so with `pitch` set it climbs
//     or falls by that much each time,
//   * `freeze` stops recording and scans slowly over the last sound.
//
// `density` times `grain_size` is how many grains play at once. Below one there
// are gaps, on purpose. From one up the cloud is as loud as its input.
//
// Parameters (see granular_delay.cpp):
//   time 10-2000ms, grain_size 10-500ms, density 1-50Hz, pitch -12..12st,
//   jitter 0-1, feedback 0-0.9, spread 0-1, character 0-1, freeze 0/1
class GranularDelay {
 public:
  using ParamInfo = DsparkParamInfo;

  GranularDelay();
  ~GranularDelay();
  GranularDelay(const GranularDelay&) = delete;
  GranularDelay& operator=(const GranularDelay&) = delete;

  void Reset(double sample_rate);
  void Process(const float* const* input, float* const* output, int num_frames);

  static int ParamCount();
  static const ParamInfo& GetParamInfo(int index);
  // Set to hold its texture, so it will never go quiet.
  bool IsFrozen() const;
  float GetParam(int index) const;
  void SetParam(int index, float value);

 private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

}  // namespace openaxe::dsp
