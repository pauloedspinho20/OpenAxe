#pragma once

// Checks for faults a golden fingerprint does not show (issue #723). The golden
// harness renders full-scale stimuli through a freshly reset block at 100% mix;
// these look at the places it skips: quiet signals, a partial Mix, a block that
// has run and then settled, and a param crossing the value that switches a stage.
//
// Everything runs through AudioEngine, so the engine's Mix is part of the test.

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstring>
#include <optional>
#include <string>
#include <vector>

#include "openaxe/engine.h"

namespace openaxe::test {

inline constexpr double kQualityRate = 48000.0;
inline constexpr int kQualityBlock = 128;

inline double ToDb(double gain) { return 20.0 * std::log10(std::max(gain, 1e-9)); }

inline std::vector<float> QualitySine(double freq, double amplitude, int frames) {
  std::vector<float> x(static_cast<size_t>(frames));
  for (int i = 0; i < frames; ++i) {
    x[static_cast<size_t>(i)] =
        static_cast<float>(amplitude * std::sin(2.0 * M_PI * freq * i / kQualityRate));
  }
  return x;
}

inline double RmsOf(const std::vector<float>& x) {
  double energy = 0.0;
  for (float v : x) energy += static_cast<double>(v) * v;
  return x.empty() ? 0.0 : std::sqrt(energy / static_cast<double>(x.size()));
}

inline double MeanOf(const std::vector<float>& x) {
  double sum = 0.0;
  for (float v : x) sum += v;
  return x.empty() ? 0.0 : sum / static_cast<double>(x.size());
}

// What is left, in dB below the whole signal, once DC and every harmonic of
// `freq` are fitted and removed: noise and aliasing, but not the distortion a
// drive stage is meant to add. `x` must hold whole periods of `freq`, and `freq`
// must not divide the sample rate, or aliases would land on its harmonics.
inline double ResidueDb(const std::vector<float>& x, double freq) {
  const double total = RmsOf(x);
  if (!(total > 0.0)) return 0.0;
  const auto n = static_cast<double>(x.size());
  std::vector<double> rest(x.begin(), x.end());
  for (int h = 0; h * freq < kQualityRate * 0.5; ++h) {
    const double w = 2.0 * M_PI * h * freq / kQualityRate;
    double c = 0.0, s = 0.0;
    for (size_t i = 0; i < rest.size(); ++i) {
      c += rest[i] * std::cos(w * static_cast<double>(i));
      s += rest[i] * std::sin(w * static_cast<double>(i));
    }
    c *= (h == 0 ? 1.0 : 2.0) / n;
    s *= 2.0 / n;
    for (size_t i = 0; i < rest.size(); ++i) {
      rest[i] -= c * std::cos(w * static_cast<double>(i)) + s * std::sin(w * static_cast<double>(i));
    }
  }
  double energy = 0.0;
  for (double v : rest) energy += v * v;
  return ToDb(std::sqrt(energy / n) / total);
}

// The largest bend in the waveform. A step or a click stands out from a low sine.
inline double PeakCurvature(const std::vector<float>& x) {
  double peak = 0.0;
  for (size_t i = 2; i < x.size(); ++i) {
    peak = std::max(peak, std::fabs(static_cast<double>(x[i]) - 2.0 * x[i - 1] + x[i - 2]));
  }
  return peak;
}

struct QualityParam {
  const char* symbol;
  float value;
};

// One block between IN and OUT.
class BlockRig {
 public:
  BlockRig(graph::BlockKind kind, const std::vector<QualityParam>& params,
           std::optional<engine::ReverbAlgorithm> algorithm = std::nullopt) {
    id_ = engine_.AddBlock(kind, 0, 0);
    engine_.Connect(engine::kInRailId, 0, id_, 0);
    engine_.Connect(id_, 0, engine::kOutRailId, 0);
    engine_.Reset(kQualityRate, kQualityBlock);
    if (algorithm) engine_.SetReverbAlgorithm(id_, *algorithm);
    for (const QualityParam& p : params) ok_ = Set(p.symbol, p.value) && ok_;
    Silence(0.7);  // the engine's param ramps
  }

  // False if a param name was wrong, which would make a check pass for nothing.
  bool ok() const { return ok_; }

  bool Set(const char* symbol, float value) {
    for (int i = 0; i < engine_.ParamCount(id_); ++i) {
      const auto info = engine_.ParamInfo(id_, i);
      if (info && info->symbol && std::strcmp(info->symbol, symbol) == 0) {
        engine_.SetParam(id_, i, value);
        return true;
      }
    }
    return false;
  }

  void Silence(double seconds) {
    Run(std::vector<float>(static_cast<size_t>(seconds * kQualityRate), 0.0f));
  }

  // The left output for a mono input.
  std::vector<float> Run(const std::vector<float>& input) {
    std::vector<float> out(input.size()), right(kQualityBlock);
    for (size_t pos = 0; pos < input.size(); pos += kQualityBlock) {
      const int n = static_cast<int>(std::min<size_t>(kQualityBlock, input.size() - pos));
      const float* in_ptrs[1] = {&input[pos]};
      float* out_ptrs[2] = {&out[pos], right.data()};
      engine_.Process(in_ptrs, 1, out_ptrs, 2, n);
    }
    return out;
  }

  // The last `seconds` of a sine played for `settle` seconds longer than that.
  std::vector<float> Settled(double freq, double amplitude, double settle, double seconds) {
    const auto out = Run(QualitySine(freq, amplitude,
                                     static_cast<int>((settle + seconds) * kQualityRate)));
    return {out.end() - static_cast<std::ptrdiff_t>(seconds * kQualityRate), out.end()};
  }

  // Average level at `freq`, relative to the input.
  double GainDb(double freq, double settle = 0.5, double seconds = 1.0) {
    return ToDb(RmsOf(Settled(freq, 0.2, settle, seconds)) / (0.2 / std::sqrt(2.0)));
  }

 private:
  engine::AudioEngine engine_;
  engine::BlockId id_ = -1;
  bool ok_ = true;
};

}  // namespace openaxe::test
