#pragma once

#include <memory>

namespace openaxe::dsp {

// Classic stereo flanger: a modulated delay line with strong feedback and
// shorter base delays than a chorus, creating the signature comb-filter
// sweep ("jet plane" or "through-zero" flange when delay approaches zero).
// Same delay-line backbone as Chorus but with shorter center delays
// (0.1–3 ms vs 5–30 ms), higher feedback (up to 0.9), and no stereo phase
// offset by default — a traditional flanger runs a single LFO across both channels.
//
// This is a from-scratch C++ implementation (see chorus.h's doc comment
// for why BYOD/LSP chorus/flanger code can't be compiled standalone).
//
// Parameters:
//   - Rate: 0.1-10 Hz - LFO speed
//   - Depth: 0.1-5 ms - how far the delay rises above its base
//   - Feedback: 0-0.9 - regeneration (higher = more metallic)
//   - Delay: 0.1-3 ms - the shortest delay of the sweep (shorter = brighter)
//   - Mix: stored here, applied by the engine
//   - Polarity: 0 positive, 1 negative feedback (hollow, odd-harmonic comb)
//   - Spread: 0-180 degrees - how far the right LFO runs ahead of the left
//   - Through-Zero: 0 off, 1 add, 2 cancel - see AlignDry
//
// The LFO is a rounded triangle and the delay moves exponentially with it, so
// the comb notches cover each octave in about the same time. The feedback loop
// damps the highs, soft-clips and blocks DC, which keeps high settings bounded.
//
// Like Chorus, this DSP always outputs the 100%-wet signal. BaseEffect
// handles dry/wet blend via its own mix knob.
class Flanger {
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
  static constexpr int kMixParam = 4;

  Flanger();
  ~Flanger();
  Flanger(const Flanger&) = delete;
  Flanger& operator=(const Flanger&) = delete;

  void Reset(double sample_rate);
  // Forget all audio, as after Reset, but at the same rate: the buffers keep their
  // size, so this does not allocate and is real-time safe.
  void Mute();
  void Process(const float* const* input, float* const* output, int num_frames);

  // Through-zero needs the dry sound late, and the engine owns that. It passes the
  // dry signal through here, in place, after each Process() of as many frames. Leaves
  // it alone while Through-Zero is off. The late dry is not reported as latency: it
  // follows the Delay and Depth knobs, by 5 ms at most.
  void AlignDry(float* left, float* right, int num_frames);

  static int ParamCount();
  static const ParamInfo& GetParamInfo(int index);
  float GetParam(int index) const;
  void SetParam(int index, float value);

 private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

}  // namespace openaxe::dsp
