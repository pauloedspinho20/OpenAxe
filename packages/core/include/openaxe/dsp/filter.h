#pragma once

#include <memory>

namespace openaxe::dsp {

// Filter block with three types (issues #268, #619): Wah and Envelope are a
// resonant bandpass, Ladder is a 4-pole Moog-style lowpass. All share one param
// surface.
//
// Parameters (see filter.cpp):
//   type           0 Wah, 1 Envelope, 2 Ladder
//   frequency      80-12000 Hz, where the sweep starts
//   q              0.5-10
//   drive          0-1
//   sensitivity    0-1, how easily playing opens the envelope (0 = never)
//   mode           0 pedal (frequency only), 1 envelope, 2 LFO. The Envelope
//                  type always follows the envelope; LFO adds an accent to it.
//   lfo_rate       0.1-10 Hz
//   depth          0-1, how far the envelope (up to 6 octaves) or the LFO (up
//                  to 2 each way) moves the cutoff
//   env_attack     0.5-100 ms
//   env_release    10-1000 ms
//   env_direction  0 up, 1 down
//   wah_voice      0 Classic, 1 Vocal, 2 Full, 3 Bandpass (Wah only)
//   slope          0 12, 1 18, 2 24 dB/oct (Ladder only)
class Filter {
 public:
  struct ParamInfo {
    const char* name;
    const char* symbol;
    float min_value;
    float max_value;
    const char* unit;
  };

  enum class Type { kWah = 0, kEnvelope = 1, kLadder = 2 };
  enum class ModMode { kPedal = 0, kEnv = 1, kLfo = 2 };

  Filter();
  ~Filter();
  Filter(const Filter&) = delete;
  Filter& operator=(const Filter&) = delete;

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
