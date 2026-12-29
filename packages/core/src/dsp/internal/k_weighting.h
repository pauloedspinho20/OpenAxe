#pragma once

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace openaxe::dsp {

inline constexpr float kMinLoudnessDb = -120.0f;

struct KBiquad {
  double b0 = 1.0, b1 = 0.0, b2 = 0.0;
  double a1 = 0.0, a2 = 0.0;
  double z1 = 0.0, z2 = 0.0;

  double Process(double x) {
    const double y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b2 * x - a2 * y;
    return y;
  }
};

// ITU-R BS.1770-4 K-weighting: pre-filter high-shelf + RLB high-pass.
inline float ComputeKWeightedLoudness(const float* samples, int32_t len, double sample_rate) {
  if (!samples || len <= 0 || sample_rate <= 0.0) return kMinLoudnessDb;

  // Stage 1: +4 dB high-shelf at ~1681.97 Hz.
  const double f1 = 1681.974450955533;
  const double q1 = 0.7071752369554196;
  const double vh = 1.584864701130855;  // 10^(3.999843853973347 / 20)
  const double vb = std::pow(vh, 0.4996667741545416);
  const double k1 = std::tan(3.14159265358979323846 * f1 / sample_rate);
  const double a0_1 = 1.0 + k1 / q1 + k1 * k1;
  KBiquad shelf;
  shelf.b0 = (vh + vb * k1 / q1 + k1 * k1) / a0_1;
  shelf.b1 = 2.0 * (k1 * k1 - vh) / a0_1;
  shelf.b2 = (vh - vb * k1 / q1 + k1 * k1) / a0_1;
  shelf.a1 = 2.0 * (k1 * k1 - 1.0) / a0_1;
  shelf.a2 = (1.0 - k1 / q1 + k1 * k1) / a0_1;

  // Stage 2: RLB 2nd-order high-pass at ~38.135 Hz.
  const double f2 = 38.13547087602444;
  const double q2 = 0.5003270373238773;
  const double k2 = std::tan(3.14159265358979323846 * f2 / sample_rate);
  const double a0_2 = 1.0 + k2 / q2 + k2 * k2;
  KBiquad rlb;
  rlb.b0 = 1.0 / a0_2;
  rlb.b1 = -2.0 / a0_2;
  rlb.b2 = 1.0 / a0_2;
  rlb.a1 = 2.0 * (k2 * k2 - 1.0) / a0_2;
  rlb.a2 = (1.0 - k2 / q2 + k2 * k2) / a0_2;

  double sum_sq = 0.0;
  for (int32_t i = 0; i < len; ++i) {
    const double s = rlb.Process(shelf.Process(static_cast<double>(samples[i])));
    sum_sq += s * s;
  }
  const double mean_sq = sum_sq / static_cast<double>(len);
  if (mean_sq <= 1e-12) return kMinLoudnessDb;
  return std::max(static_cast<float>(-0.691 + 10.0 * std::log10(mean_sq)), kMinLoudnessDb);
}

}  // namespace openaxe::dsp
