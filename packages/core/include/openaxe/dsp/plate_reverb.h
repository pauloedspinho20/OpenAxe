#pragma once

#include <memory>

namespace openaxe {
namespace dsp {

// Plate reverb (issue #618): Jon Dattorro's figure-8 plate - cascaded input
// diffusers into a cross-coupled, modulated stereo tank - with three voicings
// (algorithm 0/1/2). 11 parameters.
// Stereo only. Real-time safe after Reset(); Reset is the only allocating
// method; Mute() silences tails.
class PlateReverb {
 public:
  struct ParamInfo {
    const char* name;
    const char* symbol;
    float min_value;
    float max_value;
    const char* unit;
  };

  PlateReverb();
  ~PlateReverb();
  PlateReverb(const PlateReverb&) = delete;
  PlateReverb& operator=(const PlateReverb&) = delete;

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
