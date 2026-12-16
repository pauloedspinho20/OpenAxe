#pragma once
// Stereo 12 dB/oct Butterworth low cut or high cut that can be moved and
// switched while audio plays (issue #644). Shared by the EQ and the cab.
//
// - The cutoff glides on a log scale instead of jumping.
// - Switching in or out is a short dry/filtered crossfade.
// - Fully out, the stage is skipped (output bit-identical to its input) and its
//   memory is cleared, so switching it back in cannot replay old audio.
//
// RT-safe: no allocation; coefficients are only recomputed while the cutoff moves.
#include <algorithm>
#include <cmath>

#include "biquad.h"

namespace openaxe::dsp::internal {

class SmoothedCut {
 public:
  enum class Type { kLowCut, kHighCut };

  explicit SmoothedCut(Type type) : type_(type) {}

  // Clears the memory. The next Process() starts settled on whatever target is
  // set by then, so a freshly loaded rig does not fade its cuts in.
  void Reset(double sample_rate) {
    sample_rate_ = static_cast<float>(sample_rate);
    glide_coef_ =
        1.0f - std::exp(-static_cast<float>(kGlideStep) / (kGlideSeconds * sample_rate_));
    fade_step_ = 1.0f / std::max(1.0f, kFadeSeconds * sample_rate_);
    snap_ = true;
    ClearMemory();
  }

  // `engaged` false means the knob is at its end stop: the stage fades out at
  // the cutoff it already had rather than sweeping away.
  void SetTarget(float freq_hz, bool engaged) {
    engaged_ = engaged;
    if (engaged && freq_hz > 0.0f && freq_hz != target_hz_) {
      target_hz_ = freq_hz;
      target_log_ = std::log2(freq_hz);
    }
  }

  void Process(float* left, float* right, int num_frames) {
    if (num_frames <= 0) return;
    if (snap_) {
      snap_ = false;
      fade_ = engaged_ ? 1.0f : 0.0f;
      LandOnTarget();
    }
    if (fade_ <= 0.0f) {
      if (!engaged_) return;
      LandOnTarget();  // coming in from silence: no glide from an old cutoff
    }
    int n = 0;
    for (int start = 0; start < num_frames; start += n) {
      n = num_frames - start;
      if (log_now_ != target_log_) {
        n = std::min(n, kGlideStep);
        Glide(n);
      }
      const float target_fade = engaged_ ? 1.0f : 0.0f;
      if (fade_ == target_fade && fade_ >= 1.0f) {
        for (int i = start; i < start + n; ++i) {
          left[i] = filter_[0].Process(left[i]);
          right[i] = filter_[1].Process(right[i]);
        }
        continue;
      }
      for (int i = start; i < start + n; ++i) {
        fade_ = engaged_ ? std::min(1.0f, fade_ + fade_step_) : std::max(0.0f, fade_ - fade_step_);
        // Smoothstep: no corner at either end of the fade.
        const float wet = fade_ * fade_ * (3.0f - 2.0f * fade_);
        left[i] += wet * (filter_[0].Process(left[i]) - left[i]);
        right[i] += wet * (filter_[1].Process(right[i]) - right[i]);
      }
      if (fade_ <= 0.0f) {
        ClearMemory();
        return;  // fully out: the rest of the buffer passes untouched
      }
    }
    // A bad sample from upstream must not stay in the feedback path forever.
    for (Biquad& f : filter_) {
      if (!std::isfinite(f.z1) || !std::isfinite(f.z2)) f.Reset();
    }
  }

  // The filter this cut settles on at `freq_hz`.
  static Biquad Design(Type type, float freq_hz, float sample_rate) {
    Biquad design;
    if (type == Type::kLowCut) {
      design.SetHighpass(freq_hz, kQ, sample_rate);
    } else {
      design.SetLowpass(freq_hz, kQ, sample_rate);
    }
    return design;
  }

 private:
  static constexpr int kGlideStep = 4;  // samples between coefficient updates while moving
  static constexpr float kGlideSeconds = 0.008f;
  static constexpr float kFadeSeconds = 0.010f;
  static constexpr float kQ = 0.707f;
  static constexpr float kSettledOctaves = 1e-4f;

  void ClearMemory() {
    for (Biquad& f : filter_) f.Reset();
  }

  void LandOnTarget() {
    log_lead_ = log_now_ = target_log_;
    SetCoefficients(target_hz_);
  }

  // Two one-poles in a row, so the sweep also starts gently. `n` is kGlideStep
  // except at the end of a buffer, where a shorter step keeps the speed even.
  void Glide(int n) {
    const float coef = glide_coef_ * static_cast<float>(n) / static_cast<float>(kGlideStep);
    log_lead_ += coef * (target_log_ - log_lead_);
    log_now_ += coef * (log_lead_ - log_now_);
    if (std::fabs(target_log_ - log_now_) < kSettledOctaves &&
        std::fabs(target_log_ - log_lead_) < kSettledOctaves) {
      LandOnTarget();
    } else {
      SetCoefficients(std::exp2(log_now_));
    }
  }

  void SetCoefficients(float freq_hz) {
    Biquad design = Design(type_, freq_hz, sample_rate_);
    for (Biquad& f : filter_) {
      design.z1 = f.z1;
      design.z2 = f.z2;
      f = design;
    }
  }

  Type type_;
  Biquad filter_[2];
  float sample_rate_ = 48000.0f;
  float glide_coef_ = 1.0f;
  float fade_step_ = 1.0f;
  float target_hz_ = 1000.0f;
  float target_log_ = 9.965784f;  // log2(1000)
  float log_lead_ = 9.965784f;
  float log_now_ = 9.965784f;
  float fade_ = 0.0f;  // 0 = out, 1 = fully in
  bool engaged_ = false;
  bool snap_ = true;
};

}  // namespace openaxe::dsp::internal
