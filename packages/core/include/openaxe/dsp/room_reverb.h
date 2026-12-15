#pragma once

#include <memory>

namespace openaxe {
namespace dsp {

// Room reverb (issue #618): a compact 8-channel Hadamard feedback delay network,
// voiced smaller and tighter than the hall, with separate early/late damping
// and a low-frequency boost. 18 parameters.
// Stereo only. Real-time safe after Reset(); Reset is the only allocating
// method; Mute() silences tails.
class RoomReverb {
 public:
  struct ParamInfo {
    const char* name;
    const char* symbol;
    float min_value;
    float max_value;
    const char* unit;
  };

  RoomReverb();
  ~RoomReverb();
  RoomReverb(const RoomReverb&) = delete;
  RoomReverb& operator=(const RoomReverb&) = delete;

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
