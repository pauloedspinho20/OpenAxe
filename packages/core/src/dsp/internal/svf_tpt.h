#pragma once
// Phase 0 commons — TPT State-Variable Filter (zero-delay feedback)
// Based on Vadim Zavalishin's "The Art of VA Filter Design" (TPT SVF).
// Safe for per-sample cutoff/Q modulation (no TDF-II zipper/blowup artifacts).
#include <algorithm>
#include <cmath>

namespace openaxe::dsp::internal {

// TPT SVF with simultaneous lowpass, bandpass, and highpass outputs.
// Damping R = 1 / (2 * Q), k = 2 * R = 1 / Q.
//   h  = 1 / (1 + g * (g + 2*R))
//   yH = (x - (2*R + g) * s1 - s2) * h
//   yB = g * yH + s1
//   yL = g * yB + s2
struct SvfTPT {
  float g = 0.0f;
  float k = 1.41421356f;  // 2 * R = 1 / Q
  float h = 1.0f;
  float s1 = 0.0f;
  float s2 = 0.0f;

  void Reset() { s1 = s2 = 0.0f; }

  void SetLowpass(float cutoff, float q, float sr) {
    if (cutoff <= 0.0f || sr <= 0.0f) {
      g = 0.0f;
      k = 1.41421356f;
      h = 1.0f;
      return;
    }
    cutoff = std::clamp(cutoff, 20.0f, sr * 0.45f);
    g = std::tan(3.14159265359f * cutoff / sr);
    k = 1.0f / std::clamp(q, 0.1f, 20.0f);
    h = 1.0f / (1.0f + g * (g + k));
  }

  inline void ProcessAll(float x, float& yL, float& yB, float& yH) {
    yH = (x - (k + g) * s1 - s2) * h;
    yB = g * yH + s1;
    yL = g * yB + s2;
    s1 = g * yH + yB;
    s2 = g * yB + yL;
    if (std::fabs(s1) < 1e-20f) s1 = 0.0f;
    if (std::fabs(s2) < 1e-20f) s2 = 0.0f;
  }

  // Lowpass output (unity DC gain).
  inline float ProcessLow(float x) {
    float yL, yB, yH;
    ProcessAll(x, yL, yB, yH);
    return yL;
  }

  // Bandpass output with peak gain = Q at cutoff.
  inline float ProcessBand(float x) {
    float yL, yB, yH;
    ProcessAll(x, yL, yB, yH);
    return yB;
  }

  // Constant-0dB-peak-gain bandpass (k * yB = yB / Q), unity gain at cutoff.
  inline float ProcessBandNorm(float x) {
    float yL, yB, yH;
    ProcessAll(x, yL, yB, yH);
    return k * yB;
  }

  // Highpass output (unity Nyquist gain).
  inline float ProcessHigh(float x) {
    float yL, yB, yH;
    ProcessAll(x, yL, yB, yH);
    return yH;
  }
};

}  // namespace openaxe::dsp::internal
