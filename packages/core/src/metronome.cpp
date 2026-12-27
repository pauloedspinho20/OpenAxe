#include "openaxe/metronome.h"

#include <algorithm>
#include <cmath>

namespace openaxe::core {
namespace {

constexpr float kTwoPi = 6.28318530717958647692f;
constexpr float kAccentFreqHz = 1500.0f;
constexpr float kNormalFreqHz = 1000.0f;
constexpr float kAttackSeconds = 0.002f;
constexpr float kDecaySeconds = 0.040f;
constexpr float kTotalClickSeconds = 0.045f;
constexpr double kMeterHoldSeconds = 0.12;

}  // namespace

void Metronome::Reset(double sample_rate) {
  sample_rate_ = sample_rate > 0.0 ? sample_rate : 48000.0;
  clock_.Reset(sample_rate_);
  ApplyMeter();
  click_samples_left_ = 0;
  click_sample_pos_ = 0;
  click_env_ = 0.0f;
  click_phase_ = 0.0f;
  meter_hold_ = 0;
  meter_.store(0.0f, std::memory_order_relaxed);
}

void Metronome::ApplyMeter() {
  if (host_) return;
  clock_.SetMeter(bpm_.load(std::memory_order_relaxed), numerator_.load(std::memory_order_relaxed),
                  denominator_.load(std::memory_order_relaxed));
}

void Metronome::SetHost(bool playing, double bpm, int numerator, int denominator, double quarters,
                        double bar_start) {
  // A host that leaves something out leaves it as it was.
  host_ = true;
  if (!std::isfinite(bpm) || bpm <= 0.0) bpm = 60.0 / clock_.BeatFrames() * 4.0 / clock_.BeatUnit() * sample_rate_;
  if (numerator < 1 || denominator < 1) {
    numerator = clock_.Beats();
    denominator = clock_.BeatUnit();
  }
  clock_.SetMeter(bpm, std::min(numerator, 64), std::min(denominator, 64));
  const double into = quarters - bar_start;
  clock_.SetHost(playing && std::isfinite(into), into);
}

void Metronome::SetEnabled(bool enabled) {
  enabled_.store(enabled, std::memory_order_relaxed);
}

bool Metronome::IsEnabled() const {
  return enabled_.load(std::memory_order_relaxed);
}

void Metronome::SetBpm(float bpm) {
  if (!std::isfinite(bpm)) bpm = 120.0f;
  bpm_.store(std::clamp(bpm, 30.0f, 300.0f), std::memory_order_relaxed);
}

void Metronome::SetTimeSignature(int numerator, int denominator) {
  numerator_.store(std::clamp(numerator, 1, 64), std::memory_order_relaxed);
  denominator_.store(std::clamp(denominator, 1, 64), std::memory_order_relaxed);
}

void Metronome::SetVolume(float volume) {
  if (!std::isfinite(volume)) volume = 0.5f;
  volume_.store(std::clamp(volume, 0.0f, 1.5f), std::memory_order_relaxed);
}

float Metronome::GetMeter() const {
  return meter_.load(std::memory_order_relaxed);
}

void Metronome::TriggerClick(bool accent) {
  const float freq = accent ? kAccentFreqHz : kNormalFreqHz;
  click_phase_ = 0.0f;
  click_phase_inc_ = kTwoPi * freq / static_cast<float>(sample_rate_);
  click_attack_samples_ = std::max(1, static_cast<int>(kAttackSeconds * sample_rate_));
  click_samples_left_ = std::max(click_attack_samples_ + 1,
                                 static_cast<int>(kTotalClickSeconds * sample_rate_));
  click_sample_pos_ = 0;
  // Exponential decay reaching ~1e-4 at kDecaySeconds (matches Web Audio ramp).
  const float decay_samples = std::max(1.0f, static_cast<float>(kDecaySeconds * sample_rate_));
  click_decay_coeff_ = std::pow(0.0001f, 1.0f / decay_samples);
  click_env_ = 1.0f;
}

void Metronome::Render(float* out_l, float* out_r, int num_frames) {
  if (num_frames <= 0) return;

  const bool enabled = enabled_.load(std::memory_order_relaxed);
  const float volume = volume_.load(std::memory_order_relaxed);

  if (!clock_.Running()) {
    ApplyMeter();
    if (enabled) clock_.StartAt(0);
  }

  float peak = 0.0f;
  for (int i = 0; i < num_frames; ++i) {
    if (clock_.Running()) {
      const int starts = clock_.Tick();
      if (starts > 0 && (enabled || clock_.Counts(i))) TriggerClick(starts == 2);
    }

    float sample = 0.0f;
    if (click_samples_left_ > 0) {
      float env = 0.0f;
      if (click_sample_pos_ < click_attack_samples_) {
        env = static_cast<float>(click_sample_pos_ + 1) /
              static_cast<float>(click_attack_samples_);
      } else {
        click_env_ *= click_decay_coeff_;
        env = click_env_;
      }
      sample = std::sin(click_phase_) * env * volume;
      click_phase_ += click_phase_inc_;
      if (click_phase_ >= kTwoPi) click_phase_ -= kTwoPi;
      ++click_sample_pos_;
      --click_samples_left_;
    }

    if (out_l) out_l[i] = sample;
    if (out_r) out_r[i] = sample;
    const float a = std::abs(sample);
    if (a > peak) peak = a;
  }

  clock_.EndBuffer(enabled);
  // Not sooner: this buffer's bar lines are where the Looper found them.
  ApplyMeter();

  const int meter_window = static_cast<int>(kMeterHoldSeconds * sample_rate_);
  const float held = meter_.load(std::memory_order_relaxed);
  if (peak >= held || meter_hold_ >= meter_window) {
    meter_.store(peak, std::memory_order_relaxed);
    meter_hold_ = 0;
  } else {
    meter_hold_ += num_frames;
  }
}

}  // namespace openaxe::core
