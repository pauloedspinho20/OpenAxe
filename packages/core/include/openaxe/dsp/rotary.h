#pragma once

#include <memory>

namespace openaxe::dsp {

// Rotary (Leslie) — full mda/Faust Leslie per issue #268:
// wood cabinet + mic distance + acceleration, controls for
// slow/fast/stop + drive + horn/drum balance + mic distance + crossover.
//
// The input is driven, split at the crossover and sent to a horn and a drum rotor,
// each with its own inertia. Two mics, on opposite sides unless Mic Spread (#620)
// brings them closer together, hear them through a
// modulated delay (Doppler), a level swing and, for the horn, a moving low-pass.
// None of that is left once a rotor stops, so at Stop the two bands add up flat.
class Rotary {
 public:
  struct ParamInfo {
    const char* name;
    const char* symbol;
    float min_value;
    float max_value;
    const char* unit;
  };

  // Stored here but applied by the engine. Hosts address params by index, so it
  // keeps this slot and later params follow it.
  static constexpr int kMixParam = 7;

  enum class Speed { kStop = 0, kChorale = 1, kTremolo = 2 };

  Rotary();
  ~Rotary();
  Rotary(const Rotary&) = delete;
  Rotary& operator=(const Rotary&) = delete;

  void Reset(double sample_rate);
  void Process(const float* const* input, float* const* output, int num_frames);

  static int ParamCount();
  static const ParamInfo& GetParamInfo(int index);
  float GetParam(int index) const;
  void SetParam(int index, float value);

 private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

}  // namespace openaxe::dsp
