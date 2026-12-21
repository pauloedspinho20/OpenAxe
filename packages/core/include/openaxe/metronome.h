#pragma once

#include <atomic>
#include <cstdint>

namespace openaxe::core {

// Real-time sample-accurate click generator (issues #700, #701 M2).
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

  // Real-time safe, zero allocations. Overwrites out_l / out_r with the
  // mono-to-stereo click signal (either pointer may be null).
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
  bool was_enabled_ = false;
  int beat_index_ = 0;
  double samples_until_beat_ = 0.0;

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

}  // namespace openaxe::core
