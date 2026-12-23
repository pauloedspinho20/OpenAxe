#pragma once

#include <atomic>
#include <cstdint>

#include "openaxe/bar_clock.h"

struct OpenAxeMetronome;

namespace openaxe::core {

// Real-time sample-accurate click generator (issues #700).
// Runs in packages/core so both Web (WASM worklet) and Desktop (miniaudio)
// share identical click timing, feed OpenAxeGlobalMixer directly, and support
// multi-output cue routing.
//
// Threading contract:
//   Tier 1 (lock-free, safe from any thread): SetEnabled, IsEnabled, SetBpm,
//     SetTimeSignature, SetVolume, GetMeter.
//   Tier 2 (suspend audio around it): Reset.
class Metronome {
 public:
  void Reset(double sample_rate);

  void SetEnabled(bool enabled);
  bool IsEnabled() const;

  void SetBpm(float bpm);
  void SetTimeSignature(int numerator, int denominator);
  void SetVolume(float volume);

  float GetMeter() const;

  // The bar the clicks are on, for the Looper (issue #718). Audio thread only, and
  // before Render, which moves it on to the next buffer.
  BarClock& Clock() { return clock_; }

  // A plugin's host sets tempo, meter and place instead of the setters above. Audio
  // thread, before the buffer that starts at `quarters`, in a bar that began at
  // `bar_start` (both in quarter notes from the start of the song).
  void SetHost(bool playing, double bpm, int numerator, int denominator, double quarters, double bar_start);

  // Real-time safe, zero allocations. Overwrites out_l / out_r with the
  // mono-to-stereo click signal (either pointer may be null). Also clicks for the
  // Looper's count-in while disabled. Call it once per buffer, after the rig.
  void Render(float* out_l, float* out_r, int num_frames);

 private:
  void TriggerClick(bool accent);

  double sample_rate_ = 48000.0;

  std::atomic<bool> enabled_{false};
  std::atomic<float> bpm_{120.0f};
  std::atomic<int> numerator_{4};
  std::atomic<int> denominator_{4};
  std::atomic<float> volume_{0.5f};
  std::atomic<float> meter_{0.0f};

  // Audio-thread state (never touched off the audio thread after Reset).
  void ApplyMeter();
  BarClock clock_;
  bool host_ = false;

  // Active click oscillator + envelope state.
  int click_samples_left_ = 0;
  int click_sample_pos_ = 0;
  int click_attack_samples_ = 96;
  float click_decay_coeff_ = 0.998f;
  float click_env_ = 0.0f;
  float click_phase_ = 0.0f;
  float click_phase_inc_ = 0.0f;

  int meter_hold_ = 0;
};

// The clock behind the C handle.
BarClock& ClockOf(OpenAxeMetronome& metronome);

}  // namespace openaxe::core
