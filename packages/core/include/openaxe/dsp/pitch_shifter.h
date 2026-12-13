#pragma once

#include <memory>

namespace openaxe::dsp {

// Pitch shifter with Whammy + Detune modes (issue #268), backed by Signalsmith
// Stretch's phase vocoder (issue #320).
// Whammy: +-12 semitones; the expression pedal is first-class via the smoothed
// `pitch` param. Detune: two voices at +-`detune_cents`, a genuine pitch offset
// rather than a modulated delay.
//
// Latency is fixed by the vocoder's analysis block (about 40 ms, 50 ms in the
// WASM build), identical in both modes and at unity pitch, and reported by
// LatencySamples(). The wet signal is the only thing delayed here: the engine
// delays the block's dry side by the same amount before blending, so the mix
// control does not comb-filter.
class PitchShifter {
 public:
  struct ParamInfo {
    const char* name;
    const char* symbol;
    float min_value;
    float max_value;
    const char* unit;
  };

  enum class Mode { kDetune = 0, kWhammy = 1 };

  PitchShifter();
  ~PitchShifter();
  PitchShifter(const PitchShifter&) = delete;
  PitchShifter& operator=(const PitchShifter&) = delete;

  void Reset(double sample_rate);
  void Process(const float* const* input, float* const* output, int num_frames);
  // Samples the wet output lags the input by. Valid after Reset().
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
