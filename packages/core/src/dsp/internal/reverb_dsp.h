#pragma once
// Shared DSP building blocks for OpenAxe's algorithmic reverbs (issue #618):
//   - FlushDenormal: prevents subnormal CPU stalls in recursive feedback loops
//   - Hadamard8: fast orthogonal 8x8 FDN mixing matrix (24 adds + 8 muls)
//   - QuadLfo: zero-trig per-sample quadrature oscillator (sin + cos)
//   - AllpassStage: canonical lattice Schroeder allpass over VariableDelay
//   - SmoothValue: per-sample one-pole parameter smoother
//
// All methods called from Process() are strictly real-time safe (no allocation,
// no locks, no libm trig/pow inside sample loops).
#include <algorithm>
#include <cmath>

#include "variable_delay.h"

namespace openaxe::dsp::internal {

inline constexpr float kReverbDenormalFloor = 1e-20f;
inline constexpr float kReverbTwoPi = 6.28318530718f;

inline float FlushDenormal(float v) {
  return std::fabs(v) < kReverbDenormalFloor ? 0.0f : v;
}

// Fast normalized 8x8 Walsh-Hadamard transform (in-place).
// Orthogonal (||H*x||_2 == ||x||_2), so an 8-channel FDN using this mixing
// matrix is guaranteed stable whenever every per-channel loop gain |g_i| < 1.
inline void Hadamard8(float x[8]) {
  // Stage 1: stride 1
  float a0 = x[0] + x[1], a1 = x[0] - x[1];
  float a2 = x[2] + x[3], a3 = x[2] - x[3];
  float a4 = x[4] + x[5], a5 = x[4] - x[5];
  float a6 = x[6] + x[7], a7 = x[6] - x[7];
  // Stage 2: stride 2
  float b0 = a0 + a2, b2 = a0 - a2;
  float b1 = a1 + a3, b3 = a1 - a3;
  float b4 = a4 + a6, b6 = a4 - a6;
  float b5 = a5 + a7, b7 = a5 - a7;
  // Stage 3: stride 4, normalized by 1/sqrt(8)
  constexpr float kNorm = 0.35355339059327376f;  // 1 / sqrt(8)
  x[0] = (b0 + b4) * kNorm;
  x[4] = (b0 - b4) * kNorm;
  x[1] = (b1 + b5) * kNorm;
  x[5] = (b1 - b5) * kNorm;
  x[2] = (b2 + b6) * kNorm;
  x[6] = (b2 - b6) * kNorm;
  x[3] = (b3 + b7) * kNorm;
  x[7] = (b3 - b7) * kNorm;
}

// Rotating quadrature oscillator: produces sin & cos simultaneously with 4
// flops per sample and zero std::sin/std::cos calls in the inner loop.
// Call SetFreq() once per block (which also renormalizes amplitude to 1.0).
struct QuadLfo {
  float c = 1.0f;  // cos(phase)
  float s = 0.0f;  // sin(phase)
  float dc = 1.0f;
  float ds = 0.0f;

  void Reset(float phase_rad = 0.0f) {
    c = std::cos(phase_rad);
    s = std::sin(phase_rad);
    dc = 1.0f;
    ds = 0.0f;
  }

  void SetFreq(float hz, float sr) {
    const float w = kReverbTwoPi * std::max(hz, 0.0f) / std::max(sr, 1.0f);
    dc = std::cos(w);
    ds = std::sin(w);
    // Renormalize once per block so floating-point drift never grows/decays.
    const float mag = std::sqrt(c * c + s * s);
    if (mag > 1e-6f) {
      const float inv = 1.0f / mag;
      c *= inv;
      s *= inv;
    } else {
      c = 1.0f;
      s = 0.0f;
    }
  }

  inline void Step() {
    const float nc = c * dc - s * ds;
    const float ns = s * dc + c * ds;
    c = nc;
    s = ns;
  }
};

// Canonical lattice Schroeder allpass stage over VariableDelay:
//   H(z) = (-g + z^-D) / (1 - g * z^-D), |H(e^jw)| == 1 for all w.
struct AllpassStage {
  VariableDelay line;

  void Prepare(float sr, float max_ms) { line.Prepare(sr, max_ms); }
  void Reset() { line.Reset(); }

  inline float Process(float x, float delay_samps, float g) {
    const float tap = line.ReadSamples(delay_samps);
    const float y = -g * x + tap;
    line.Write(FlushDenormal(x + g * y));
    return y;
  }
};

// Per-sample one-pole parameter smoother. The first Step() after Reset() lands
// on the target. It also lands once it is inaudibly close: a one-pole never
// reaches 0 on its own (it sticks at a subnormal), which would keep "is this
// filter off?" checks from ever turning true again.
struct SmoothValue {
  float current = 0.0f;
  bool initialized = false;

  void Reset() { initialized = false; }

  inline float Step(float target, float coeff) {
    if (!initialized) {
      current = target;
      initialized = true;
      return current;
    }
    const float diff = target - current;
    current = std::fabs(diff) < 1e-6f ? target : current + coeff * diff;
    return current;
  }
};

// One-pole cutoff coefficient: 1 - exp(-2*pi*fc/sr), clamped to [0, 1].
inline float OnePoleCoeff(float fc_hz, float sr) {
  if (fc_hz <= 0.0f || sr <= 0.0f) return 0.0f;
  const float x = kReverbTwoPi * fc_hz / sr;
  return x >= 20.0f ? 1.0f : (1.0f - std::exp(-x));
}

// Per-sample smoothing coefficient for time constant tau_s.
inline float SmoothCoeff(float tau_s, float sr) {
  if (tau_s <= 0.0f || sr <= 0.0f) return 1.0f;
  return 1.0f - std::exp(-1.0f / (tau_s * sr));
}

// Smooth fractional pre-delay read: blends continuously from 0 samples up to
// the full pre-delay without a hard branch jump at 1.0 sample.
inline float ReadPredelay(VariableDelay& line, float in, float delay_samps) {
  line.Write(in);
  if (delay_samps <= 1e-4f) return in;
  if (delay_samps < 2.0f) {
    // Linear crossfade between dry (0 samples) and the 2-sample tap so
    // sweeping predelay down to 0 never clicks or hits Lagrange3's forward tap.
    const float t = delay_samps * 0.5f;
    const float delayed = line.ReadSamples(2.0f);
    return in + t * (delayed - in);
  }
  return line.ReadSamples(delay_samps);
}

}  // namespace openaxe::dsp::internal
