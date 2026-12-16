#pragma once
// Shared DSP building blocks for OpenAxe's algorithmic reverbs (issue #618):
//   - FlushDenormal: prevents subnormal CPU stalls in recursive feedback loops
//   - QuadLfo: zero-trig per-sample quadrature oscillator (sin + cos)
//   - AllpassStage: canonical lattice Schroeder allpass over VariableDelay
//   - SmoothValue: per-sample one-pole parameter smoother
//   - LowCut: 12 dB/oct highpass
//   - Crossfade / Predelay: delay times that change without bending pitch
//   - Ducker: turns the reverb down while the input is playing
//
// All methods called from Process() are strictly real-time safe (no allocation,
// no locks, no libm trig/pow inside sample loops).
#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>

#include "variable_delay.h"

namespace openaxe::dsp::internal {

inline constexpr float kReverbDenormalFloor = 1e-20f;
inline constexpr float kReverbTwoPi = 6.28318530718f;

inline float FlushDenormal(float v) {
  return std::fabs(v) < kReverbDenormalFloor ? 0.0f : v;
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

// 12 dB/oct Butterworth highpass (trapezoidal state-variable filter, so the
// cutoff can move every sample). It always runs: an "off" low cut sits at
// kOffHz, which also keeps DC out of the tank.
struct LowCut {
  static constexpr float kOffHz = 5.0f;
  float s1 = 0.0f;
  float s2 = 0.0f;

  void Reset() { s1 = s2 = 0.0f; }
  // Coefficient to smooth and hand to Process(). Once per block.
  static float Coeff(float hz, float sr) {
    return std::tan(0.5f * kReverbTwoPi * std::max(hz, kOffHz) / sr);
  }
  inline float Process(float x, float g) {
    constexpr float k = 1.41421356f;
    const float hp = (x - (k + g) * s1 - s2) / (1.0f + g * (g + k));
    const float bp = g * hp + s1;
    s1 = FlushDenormal(g * hp + bp);
    const float lp = g * bp + s2;
    s2 = FlushDenormal(g * bp + lp);
    return hp;
  }
};

// Turns the reverb down while the input plays and lets it bloom in the gaps.
// Returns the wet gain; amount 1 ducks by up to 20 dB.
struct Ducker {
  float env = 0.0f;
  float up = 0.0f;
  float down = 0.0f;

  void Prepare(float sr);
  void Reset() { env = 0.0f; }
  inline float Process(float in_l, float in_r, float amount) {
    const float peak = std::max(std::fabs(in_l), std::fabs(in_r));
    env = FlushDenormal(env + (peak > env ? up : down) * (peak - env));
    // Half depth at about -32 dBFS, so it follows playing at any sane level
    // rather than needing a threshold knob.
    constexpr float kKnee = 0.025f;
    return 1.0f - 0.9f * amount * env / (env + kKnee);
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

inline void Ducker::Prepare(float sr) {
  up = SmoothCoeff(0.005f, sr);
  down = SmoothCoeff(0.250f, sr);
}

// A value that changes by crossfade: while `t` < 1 the reader blends what it
// gets at `from` with what it gets at `to`. Gliding a delay time instead bends
// the pitch of everything in the line. A change during a fade waits for it.
struct Crossfade {
  float from = 0.0f;
  float to = 0.0f;
  float t = 1.0f;
  bool initialized = false;

  void Reset() { initialized = false; }
  inline bool Fading() const { return t < 1.0f; }
  // True when a new fade has just begun (or on the first call).
  inline bool Step(float target, float step) {
    if (!initialized) {
      from = to = target;
      t = 1.0f;
      initialized = true;
      return true;
    }
    if (t < 1.0f) t = std::min(t + step, 1.0f);
    if (t >= 1.0f && std::fabs(target - to) > 1e-4f) {
      from = to;
      to = target;
      t = 0.0f;
      return true;
    }
    return false;
  }
  inline float Blend(float at_from, float at_to) const { return at_from + t * (at_to - at_from); }
};
inline constexpr float kDelayFadeS = 0.040f;

// The sample written `delay` frames before the latest Write() (0 = the latest).
inline float ReadTap(const VariableDelay& v, int delay) {
  return v.line.buf[static_cast<size_t>((v.line.write_pos - 1 - delay) & v.line.mask)];
}

// Stereo pre-delay, 0 ms and up, crossfaded.
struct Predelay {
  std::array<VariableDelay, 2> line;
  Crossfade time;

  void Prepare(float sr, float max_ms) {
    for (auto& l : line) l.Prepare(sr, max_ms);
  }
  void Reset() {
    for (auto& l : line) l.Reset();
    time.Reset();
  }
  inline void Process(float& l, float& r, float delay_samps, float fade_step) {
    time.Step(std::round(delay_samps), fade_step);
    float* x[2] = {&l, &r};
    for (size_t ch = 0; ch < 2; ++ch) {
      line[ch].Write(*x[ch]);
      const float now = ReadTap(line[ch], static_cast<int>(time.to));
      *x[ch] = time.Fading() ? time.Blend(ReadTap(line[ch], static_cast<int>(time.from)), now) : now;
    }
  }
};

}  // namespace openaxe::dsp::internal
