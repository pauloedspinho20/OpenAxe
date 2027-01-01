#pragma once

// What the polyphonic synths' voices share (poly_synth.cpp, fm_synth.cpp): a
// 24 dB ladder low-pass, an ADSR and the small helpers around them.

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <iterator>

namespace openaxe::dsp::internal {

inline uint32_t XorShift(uint32_t& s) {
  s ^= s << 13;
  s ^= s >> 17;
  s ^= s << 5;
  return s;
}
inline float Uniform(uint32_t& s) { return static_cast<float>(XorShift(s) >> 8) * (2.0f / 16777216.0f) - 1.0f; }

// tanh to within 3%, bounded to +-1.
inline float Saturate(float x) {
  x = std::clamp(x, -3.0f, 3.0f);
  const float x2 = x * x;
  return x * (27.0f + x2) / (27.0f + 9.0f * x2);
}

inline float Coeff(double seconds, double rate) {
  return seconds <= 0.0 ? 1.0f : static_cast<float>(1.0 - std::exp(-1.0 / (seconds * rate)));
}

// Four one-pole low-passes in a zero-delay feedback loop. The input stage
// saturates, which bounds self-oscillation; the lows thin out as the resonance
// rises, only partly made up for, as in the four-pole chips of the time.
struct Ladder {
  float s[4] = {};

  float Next(float in, float g, float k) {
    const float G = g / (1.0f + g);
    const float a = 1.0f - G;  // each stage: y = G * x + a * s
    const float state = a * (s[3] + G * (s[2] + G * (s[1] + G * s[0])));
    const float G2 = G * G;
    float x = Saturate((in * (1.0f + 0.25f * k) - k * state) / (1.0f + k * G2 * G2));
    for (float& z : s) {
      const float v = (x - z) * G;
      x = v + z;
      z = x + v;
    }
    return x;
  }
  void Clear() { std::fill(std::begin(s), std::end(s), 0.0f); }
};

struct EnvRates {
  float attack = 1.0f, decay = 1.0f, sustain = 1.0f, release = 1.0f;
};

// Exponential segments: the attack aims past the top and is cut off there, so
// it lasts exactly its time; decay and release are within 1% after theirs.
struct Envelope {
  enum Stage : uint8_t { kIdle, kAttack, kDecay, kRelease } stage = kIdle;
  float value = 0.0f;

  void On() { stage = kAttack; }  // from wherever it is, so a stolen voice doesn't click
  void Off() {
    if (stage != kIdle) stage = kRelease;
  }
  float Tick(const EnvRates& r) {
    switch (stage) {
      case kIdle: break;
      case kAttack:
        value += r.attack * (1.5819767f - value);
        if (value >= 1.0f) {
          value = 1.0f;
          stage = kDecay;
        }
        break;
      case kDecay: value += r.decay * (r.sustain - value); break;
      case kRelease:
        value -= r.release * value;
        if (value < 1e-4f) {
          value = 0.0f;
          stage = kIdle;
        }
        break;
    }
    return value;
  }
};

}  // namespace openaxe::dsp::internal
