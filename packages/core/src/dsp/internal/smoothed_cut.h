#pragma once
// Stereo 12 or 24 dB/oct Butterworth low cut or high cut that can be moved and
// switched while audio plays (issue #644). Shared by the EQ and the cab.
//
// - The cutoff glides on a log scale instead of jumping.
// - Switching in or out is a short dry/filtered crossfade.
// - A slope change crossfades between two filters; the one not in use is cleared.
// - Fully out, the stage is skipped (output bit-identical to its input) and its
//   memory is cleared, so switching it back in cannot replay old audio.
//
// RT-safe: no allocation; coefficients are only recomputed while the cutoff moves.
#include <algorithm>
#include <array>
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
  // the cutoff it already had rather than sweeping away. `steep` is 24 dB/oct.
  void SetTarget(float freq_hz, bool engaged, bool steep = false) {
    engaged_ = engaged;
    steep_target_ = steep ? 1.0f : 0.0f;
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
      steep_ = steep_target_;
      LandOnTarget();
    }
    if (fade_ <= 0.0f) {
      if (!engaged_) return;
      steep_ = steep_target_;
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
      if (fade_ == target_fade && fade_ >= 1.0f && steep_ == steep_target_) {
        if (steep_ >= 1.0f) {
          for (int i = start; i < start + n; ++i) {
            left[i] = steep_filter_[0][1].Process(steep_filter_[0][0].Process(left[i]));
            right[i] = steep_filter_[1][1].Process(steep_filter_[1][0].Process(right[i]));
          }
        } else {
          for (int i = start; i < start + n; ++i) {
            left[i] = filter_[0].Process(left[i]);
            right[i] = filter_[1].Process(right[i]);
          }
        }
        continue;
      }
      for (int i = start; i < start + n; ++i) {
        fade_ = engaged_ ? std::min(1.0f, fade_ + fade_step_) : std::max(0.0f, fade_ - fade_step_);
        // Smoothstep: no corner at either end of the fade.
        const float wet = Smoothstep(fade_);
        left[i] += wet * (Filtered(0, left[i]) - left[i]);
        right[i] += wet * (Filtered(1, right[i]) - right[i]);
        if (steep_ != steep_target_) StepSlope();
      }
      if (fade_ <= 0.0f) {
        ClearMemory();
        return;  // fully out: the rest of the buffer passes untouched
      }
    }
    // A bad sample from upstream must not stay in the feedback path forever.
    ForEach([](Biquad& f) {
      if (!std::isfinite(f.z1) || !std::isfinite(f.z2)) f.Reset();
    });
  }

  // The filter this cut settles on at `freq_hz`: these two sections in series. The
  // second passes audio unchanged at 12 dB/oct.
  static std::array<Biquad, 2> Design(Type type, float freq_hz, bool steep, float sample_rate) {
    std::array<Biquad, 2> design;
    for (int s = 0; s < (steep ? 2 : 1); ++s) {
      const float q = steep ? kSteepQ[s] : kQ;
      if (type == Type::kLowCut) {
        design[s].SetHighpass(freq_hz, q, sample_rate);
      } else {
        design[s].SetLowpass(freq_hz, q, sample_rate);
      }
    }
    return design;
  }

 private:
  static constexpr int kGlideStep = 4;  // samples between coefficient updates while moving
  static constexpr float kGlideSeconds = 0.008f;
  static constexpr float kFadeSeconds = 0.010f;
  static constexpr float kQ = 0.707f;
  static constexpr float kSteepQ[2] = {0.54119610f, 1.30656296f};  // 4th-order Butterworth
  static constexpr float kSettledOctaves = 1e-4f;

  static float Smoothstep(float x) { return x * x * (3.0f - 2.0f * x); }

  template <typename Fn>
  void ForEach(Fn fn) {
    for (int ch = 0; ch < 2; ++ch) {
      fn(filter_[ch]);
      for (Biquad& f : steep_filter_[ch]) fn(f);
    }
  }

  void ClearMemory() {
    ForEach([](Biquad& f) { f.Reset(); });
  }

  // One sample through the slope in use, or through both while they crossfade.
  float Filtered(int ch, float x) {
    if (steep_ <= 0.0f && steep_target_ <= 0.0f) return filter_[ch].Process(x);
    const float steep = steep_filter_[ch][1].Process(steep_filter_[ch][0].Process(x));
    if (steep_ >= 1.0f && steep_target_ >= 1.0f) return steep;
    const float gentle = filter_[ch].Process(x);
    return gentle + Smoothstep(steep_) * (steep - gentle);
  }

  void StepSlope() {
    steep_ = steep_target_ > steep_ ? std::min(1.0f, steep_ + fade_step_)
                                    : std::max(0.0f, steep_ - fade_step_);
    if (steep_ != steep_target_) return;
    for (int ch = 0; ch < 2; ++ch) {  // the slope that dropped out forgets its audio
      if (steep_ >= 1.0f) {
        filter_[ch].Reset();
      } else {
        for (Biquad& f : steep_filter_[ch]) f.Reset();
      }
    }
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
    const auto retune = [](Biquad& f, Biquad design) {
      design.z1 = f.z1;
      design.z2 = f.z2;
      f = design;
    };
    const auto gentle = Design(type_, freq_hz, false, sample_rate_);
    const auto steep = Design(type_, freq_hz, true, sample_rate_);
    for (int ch = 0; ch < 2; ++ch) {
      retune(filter_[ch], gentle[0]);
      for (int s = 0; s < 2; ++s) retune(steep_filter_[ch][s], steep[static_cast<size_t>(s)]);
    }
  }

  Type type_;
  Biquad filter_[2];           // 12 dB/oct, per channel
  Biquad steep_filter_[2][2];  // 24 dB/oct, per channel and section
  float sample_rate_ = 48000.0f;
  float glide_coef_ = 1.0f;
  float fade_step_ = 1.0f;
  float target_hz_ = 1000.0f;
  float target_log_ = 9.965784f;  // log2(1000)
  float log_lead_ = 9.965784f;
  float log_now_ = 9.965784f;
  float fade_ = 0.0f;  // 0 = out, 1 = fully in
  float steep_ = 0.0f;  // 0 = 12 dB/oct, 1 = 24 dB/oct
  float steep_target_ = 0.0f;
  bool engaged_ = false;
  bool snap_ = true;
};

}  // namespace openaxe::dsp::internal
