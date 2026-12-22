#pragma once

#include <memory>

namespace openaxe::dsp {

// Classic stereo chorus: a modulated delay line whose read tap position is
// swept by an LFO, creating the signature pitch-wavering and stereo
// widening. Each stereo channel has its own independent delay line.
//
// Native implementation (issue #622) built on internal::VariableDelay: cubic
// interpolated taps, a rounded-triangle LFO, and a lowpassed, soft-clipped
// feedback path. The delay lines are sized from the sample rate, so the full
// delay + depth range is available at any rate.
//
// Parameters (see chorus.cpp's kParamInfo):
//   - Rate: 0.1–10 Hz, default 0.2 — LFO speed
//   - Depth: 0.2–10 ms, default 0.8 — modulation deviation from center delay,
//     capped just below the delay so the tap never reaches the write head.
//   - Delay: 5–30 ms, default 5.5 — center delay time (classic chorus ~7–8 ms)
//   - Feedback: 0–0.5, default 0.15 — output fed back into the buffer
//   - Stereo: 0/1, default 1 — the right channel's LFO runs a constant 90
//     degrees ahead of the left; off puts both in phase for a mono chorus that
//     stays put in the image in front of an amp. Toggling crossfades.
//
// The BaseEffect layer in the web app (apps/web/src/effects/Effect.ts)
// handles the dry/wet crossfade via its own mix knob — this DSP always
// outputs the 100%-wet modulated signal so BaseEffect can blend it cleanly
// against the original dry input. At mix=1.0 (fully wet), the effect is
// vibrato-like; blend back with the dry signal for classic chorus.
class Chorus {
 public:
  struct ParamInfo {
    const char* name;
    const char* symbol;
    float min_value;
    float max_value;
    const char* unit;
  };

  Chorus();
  ~Chorus();
  Chorus(const Chorus&) = delete;
  Chorus& operator=(const Chorus&) = delete;

  // (Re)allocates the delay lines for the given sample rate. Must be
  // called at least once before Process().
  void Reset(double sample_rate);
  // Forget all audio, as after Reset, but at the same rate: the buffers keep their
  // size, so this does not allocate and is real-time safe.
  void Mute();

  // Real-time safe (no allocation). input/output are interleaved stereo
  // float buffers of num_frames samples each.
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