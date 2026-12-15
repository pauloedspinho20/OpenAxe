#pragma once

#include <memory>

namespace openaxe {
namespace dsp {

// Early reflections (issue #618): a tapped-delay cluster with no late tail;
// `program` 0-7 picks the reflection pattern. 9 parameters.
// Stereo only. Real-time safe after Reset(); Reset is the only allocating
// method; Mute() silences tails.
class EarlyReflections {
 public:
  struct ParamInfo {
    const char* name;
    const char* symbol;
    float min_value;
    float max_value;
    const char* unit;
  };

  EarlyReflections();
  ~EarlyReflections();
  EarlyReflections(const EarlyReflections&) = delete;
  EarlyReflections& operator=(const EarlyReflections&) = delete;

  void Reset(double sample_rate);
  void Process(const float* const* input, float* const* output, int num_frames);
  void Mute();

  static int ParamCount();
  static const ParamInfo& GetParamInfo(int index);
  float GetParam(int index) const;
  void SetParam(int index, float value);

 private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

}  // namespace dsp
}  // namespace openaxe
