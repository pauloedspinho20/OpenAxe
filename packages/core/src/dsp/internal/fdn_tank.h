#pragma once
// The late-reverb engine shared by the hall and room (issue #618):
//
//   Diffuser16 - three steps of 16 short delays + an orthogonal mix. Each step
//     multiplies the echo count by 16, so the tank is fed a dense burst rather
//     than a handful of repeats.
//   FdnTank - a 16-line feedback delay network. Every line has its own loop
//     gains, set from its own length, so the decay is the same number of
//     seconds in every line. Half the lines wander independently.
//
// Both are lossless apart from the loop gains: every mix is orthogonal and a
// delay change is a crossfade (a convex blend), so the loop gain stays below 1
// whatever the knobs do. Process-time code is real-time safe.
#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <vector>

#include "lagrange3.h"
#include "reverb_dsp.h"

namespace openaxe::dsp::internal {

inline constexpr int kTankLines = 16;
using TankFrame = std::array<float, kTankLines>;

// 16-channel delay over one interleaved power-of-two ring.
struct MultiDelay {
  std::vector<float> buf;
  int mask = 0;
  int pos = 0;

  // Not RT-safe (allocates).
  void Prepare(int max_delay_samps) {
    int n = 16;
    while (n < max_delay_samps + 4) n <<= 1;
    buf.assign(static_cast<size_t>(n) * kTankLines, 0.0f);
    mask = n - 1;
    pos = 0;
  }
  void Reset() {
    std::fill(buf.begin(), buf.end(), 0.0f);
    pos = 0;
  }
  inline void Write(const TankFrame& x) {
    std::copy(x.begin(), x.end(), buf.begin() + static_cast<std::ptrdiff_t>(pos) * kTankLines);
    pos = (pos + 1) & mask;
  }
  inline float At(int line, int p) const {
    return buf[static_cast<size_t>(p & mask) * kTankLines + static_cast<size_t>(line)];
  }
  // Read before this frame's Write(): a delay of 1 is the previous frame.
  inline float Read(int line, int delay_samps) const { return At(line, pos - delay_samps); }
  // Interpolated; needs delay_samps >= 3.
  inline float ReadSmooth(int line, float delay_samps) const {
    const float p = static_cast<float>(pos) - delay_samps;
    const int i = static_cast<int>(std::floor(p));
    return Lagrange3(At(line, i - 1), At(line, i), At(line, i + 1), At(line, i + 2),
                     p - static_cast<float>(i));
  }
};

// In-place orthogonal 16x16 mix: four passes of 2x2 rotations. At
// c == s == 1/sqrt(2) it is a Hadamard matrix (every input reaches every output
// equally); towards s == 0 the channels stay apart.
inline void Mix16(TankFrame& x, float c, float s) {
  for (int stride = 1; stride < kTankLines; stride <<= 1) {
    for (int base = 0; base < kTankLines; base += 2 * stride) {
      for (int k = base; k < base + stride; ++k) {
        const float a = x[static_cast<size_t>(k)];
        const float b = x[static_cast<size_t>(k + stride)];
        x[static_cast<size_t>(k)] = c * a + s * b;
        x[static_cast<size_t>(k + stride)] = s * a - c * b;
      }
    }
  }
}

inline constexpr float kSqrtHalf = 0.70710678118654752f;

// Fixed pseudo-random sequence, so a rig renders the same on every run.
struct Lcg {
  uint32_t state = 1;
  inline float Unit() {  // [0, 1)
    state = state * 1664525u + 1013904223u;
    return static_cast<float>(state >> 8) * (1.0f / 16777216.0f);
  }
};

struct Diffuser16 {
  static constexpr int kSteps = 3;
  std::array<MultiDelay, kSteps> delay;
  std::array<std::array<int, kTankLines>, kSteps> samps{};
  std::array<TankFrame, kSteps> sign{};
  float last_angle = 0.0f;  // trig only while the knob is moving
  float c = 1.0f;
  float s = 0.0f;

  // `step_ms` is each step's spread; a channel's delay falls at random inside
  // its own 1/16th of it, so echoes never bunch up. Not RT-safe.
  void Prepare(float sr, const std::array<float, kSteps>& step_ms, uint32_t seed) {
    Lcg rng{seed};
    for (size_t st = 0; st < kSteps; ++st) {
      const float span = step_ms[st] * sr / 1000.0f;
      std::array<int, kTankLines> order{};
      for (int i = 0; i < kTankLines; ++i) order[static_cast<size_t>(i)] = i;
      for (int i = kTankLines - 1; i > 0; --i)
        std::swap(order[static_cast<size_t>(i)],
                  order[static_cast<size_t>(rng.Unit() * static_cast<float>(i + 1))]);
      for (size_t i = 0; i < kTankLines; ++i) {
        const float slot = (static_cast<float>(order[i]) + rng.Unit()) / kTankLines;
        samps[st][i] = 1 + static_cast<int>(slot * span);
        sign[st][i] = rng.Unit() < 0.5f ? -1.0f : 1.0f;
      }
      delay[st].Prepare(static_cast<int>(span) + 2);
    }
  }
  void Reset() {
    for (auto& d : delay) d.Reset();
  }
  // `angle` 0 keeps the channels apart, pi/4 mixes them fully (see Mix16).
  inline void Process(TankFrame& x, float angle) {
    if (angle != last_angle) {
      last_angle = angle;
      c = std::cos(angle);
      s = std::sin(angle);
    }
    for (size_t st = 0; st < kSteps; ++st) {
      TankFrame y;
      for (size_t i = 0; i < kTankLines; ++i)
        y[i] = sign[st][i] * delay[st].Read(static_cast<int>(i), samps[st][i]);
      delay[st].Write(x);
      Mix16(y, c, s);
      x = y;
    }
  }
};

// Independent slow random movement per voice: each eases between random points
// at its own pace, so no pattern repeats and the voices never line up.
template <int N>
struct Wander {
  std::array<float, N> phase{}, rate{}, a{}, b{};
  Lcg rng;

  void Reset() {
    rng.state = 7;
    for (size_t i = 0; i < N; ++i) {
      phase[i] = rng.Unit();
      rate[i] = 0.7f + 0.6f * rng.Unit();
      a[i] = 2.0f * rng.Unit() - 1.0f;
      b[i] = 2.0f * rng.Unit() - 1.0f;
    }
  }
  // `step` is cycles per sample. Writes values in [-1, 1].
  inline void Step(float step, std::array<float, N>& out) {
    for (size_t i = 0; i < N; ++i) {
      phase[i] += step * rate[i];
      if (phase[i] >= 1.0f) {
        phase[i] -= 1.0f;
        a[i] = b[i];
        b[i] = 2.0f * rng.Unit() - 1.0f;
      }
      const float p = phase[i];
      out[i] = a[i] + (b[i] - a[i]) * p * p * (3.0f - 2.0f * p);
    }
  }
};

// Largest wander depth (ms) that keeps one pass through a line within
// kMaxDetune of pitch at `hz`: the steepest Wander slope is 1.5 * 2 * 1.3 * hz.
inline float WanderDepthMs(float depth_ms, float hz) {
  constexpr float kMaxDetune = 0.004f;  // ~7 cents
  return hz <= 0.0f ? depth_ms : std::min(depth_ms, 1000.0f * kMaxDetune / (3.9f * hz));
}

struct FdnTank {
  static constexpr int kMoving = kTankLines / 2;

  MultiDelay line;
  TankFrame base_ms{};
  float sr = 48000.0f;
  Crossfade size;
  std::array<float, kTankLines> from_samps{}, to_samps{};
  Wander<kMoving> wander;
  TankFrame low{}, high{};                 // crossover states
  TankFrame g_low{}, g_mid{}, g_high{};    // smoothed loop gains
  TankFrame t_low{}, t_mid{}, t_high{};    // their targets
  bool gains_set = false;
  float input_gain = 1.0f;  // energy normaliser, see SetDecay

  // Not RT-safe. `max_size` is the largest size scale Process() will see.
  void Prepare(float sample_rate, const TankFrame& lengths_ms, float max_size) {
    sr = sample_rate;
    base_ms = lengths_ms;
    const float longest = *std::max_element(base_ms.begin(), base_ms.end());
    line.Prepare(static_cast<int>((longest * max_size + 3.0f) * sr / 1000.0f));
    Reset();
  }
  void Reset() {
    line.Reset();
    size.Reset();
    wander.Reset();
    low.fill(0.0f);
    high.fill(0.0f);
    gains_set = false;
  }

  // Once per block. RT60 in seconds for the three bands; the gains follow from
  // each line's own length.
  void SetDecay(float size_scale, float low_s, float mid_s, float high_s) {
    float lost = 0.0f;
    for (size_t i = 0; i < kTankLines; ++i) {
      const float t = -3.0f * base_ms[i] * size_scale / 1000.0f;
      t_low[i] = std::min(std::pow(10.0f, t / low_s), 0.9995f);
      t_mid[i] = std::min(std::pow(10.0f, t / mid_s), 0.9995f);
      t_high[i] = std::min(std::pow(10.0f, t / high_s), 0.9995f);
      lost += 1.0f - t_mid[i] * t_mid[i];
    }
    if (!gains_set) {
      g_low = t_low;
      g_mid = t_mid;
      g_high = t_high;
      gains_set = true;
    }
    // What goes in must equal what the loop loses, or longer decays get louder.
    input_gain = std::sqrt(lost / kTankLines);
  }

  // One frame: returns the line outputs, then mixes them back with `in`.
  inline TankFrame Process(const TankFrame& in, float size_target, float wander_samps,
                           float wander_step, float low_t, float high_t, float smooth_a) {
    if (size.Step(size_target, 1.0f / (kDelayFadeS * sr))) {
      for (size_t i = 0; i < kTankLines; ++i) {
        from_samps[i] = std::round(base_ms[i] * size.from * sr / 1000.0f);
        to_samps[i] = std::round(base_ms[i] * size.to * sr / 1000.0f);
      }
    }
    std::array<float, kMoving> move;
    wander.Step(wander_step, move);

    TankFrame raw;
    for (int i = 0; i < kTankLines; ++i) {
      const size_t u = static_cast<size_t>(i);
      // Every other pair moves; the rest sit on whole samples, where reading
      // the line costs no high end.
      const bool moving = (i & 2) != 0;
      const float m = moving ? wander_samps * move[u / 4 * 2 + (u & 1)] : 0.0f;
      const auto read = [&](float d) {
        return moving ? line.ReadSmooth(i, std::max(d + m, 4.0f))
                      : line.Read(i, std::max(static_cast<int>(d), 1));
      };
      raw[u] = size.Fading() ? size.Blend(read(from_samps[u]), read(to_samps[u]))
                             : read(to_samps[u]);
    }

    TankFrame fb;
    for (size_t i = 0; i < kTankLines; ++i) {
      g_low[i] += smooth_a * (t_low[i] - g_low[i]);
      g_mid[i] += smooth_a * (t_mid[i] - g_mid[i]);
      g_high[i] += smooth_a * (t_high[i] - g_high[i]);
      low[i] = FlushDenormal(low[i] + low_t * (raw[i] - low[i]));
      high[i] = FlushDenormal(high[i] + high_t * (raw[i] - high[i]));
      fb[i] = low[i] * g_low[i] + (high[i] - low[i]) * g_mid[i] + (raw[i] - high[i]) * g_high[i];
    }
    Mix16(fb, kSqrtHalf, kSqrtHalf);
    for (size_t i = 0; i < kTankLines; ++i) fb[i] = FlushDenormal(fb[i] + in[i]);
    line.Write(fb);
    return raw;
  }
};

// Feed a stereo pair to the 16 channels (even = left, odd = right) at unit
// power, and fold them back the same way.
inline TankFrame Spread(float l, float r) {
  TankFrame x;
  for (size_t i = 0; i < kTankLines; i += 2) {
    x[i] = l * 0.35355339f;
    x[i + 1] = r * 0.35355339f;
  }
  return x;
}
inline void Fold(const TankFrame& x, float& l, float& r) {
  l = r = 0.0f;
  for (size_t i = 0; i < kTankLines; i += 2) {
    const float s = (i & 4) != 0 ? -0.35355339f : 0.35355339f;
    l += s * x[i];
    r += s * x[i + 1];
  }
}

}  // namespace openaxe::dsp::internal
