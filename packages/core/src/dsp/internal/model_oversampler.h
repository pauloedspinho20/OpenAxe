// Runs a capture at twice its sample rate (issue #574), so that the harmonics it makes
// above 24 kHz stay there to be filtered out, and do not fold down as aliasing.
//
// A capture's layers look back a fixed number of samples, so it cannot simply be run
// faster. Two copies take turns instead: one plays the samples as they are, the other
// the points halfway between them. Each still sees its own rate, and together their
// outputs are the capture at twice the rate.
//
// The filters are linear-phase half-bands, so a capture keeps its phase against others
// it is mixed with. The band from 20 to 28 kHz (at 48 kHz) is their transition: what
// folds from it lands above 20 kHz.
#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <vector>

namespace openaxe::dsp {

class ModelOversampler {
 public:
  // Of a round trip, in samples at the capture's rate: 0.5 ms at 48 kHz. As an engine at
  // 44.1 kHz counts it, this is 22.97 samples, so rounding costs next to nothing.
  static constexpr int kLatency = 25;

  explicit ModelOversampler(int max_frames)
      : in_(Size(max_frames)), between_out_(Size(max_frames)), at_out_(Size(max_frames)), max_frames_(max_frames) {}

  // `at` and `between` play (input, output, frames), each through a copy of its own.
  template <typename At, typename Between>
  void Process(const float* input, float* output, int frames, At&& at, Between&& between) {
    for (int done = 0; done < frames;) {
      const int n = std::min(frames - done, max_frames_);
      std::copy_n(input + done, n, &in_[kHistory]);
      // The points halfway, kCentre + 0.5 samples late, and the samples, kCentre late.
      Interpolate(in_, output + done, n);
      between(output + done, &between_out_[kHistory], n);
      at(&in_[kHistory - kCentre], &at_out_[kHistory], n);
      // Down again: the half-band's even taps fall on one copy, its middle on the other.
      Interpolate(between_out_, output + done, n);
      const float* const middle = &at_out_[kHistory - kCentre - 1];
      for (int i = 0; i < n; ++i) output[done + i] = 0.5f * (output[done + i] + middle[i]);
      for (auto* buffer : {&in_, &between_out_, &at_out_}) {
        std::copy_n(buffer->begin() + n, kHistory, buffer->begin());
      }
      done += n;
    }
  }

 private:
  static constexpr int kPairs = 13;
  static constexpr int kHistory = 2 * kPairs - 1;
  static constexpr int kCentre = kPairs - 1;
  static_assert(kLatency == 2 * kCentre + 1);

  static size_t Size(int max_frames) { return static_cast<size_t>(kHistory + max_frames); }

  // Half of a symmetric filter that delays by half a sample more than kCentre.
  static const std::array<float, kPairs>& Taps() {
    static const std::array<float, kPairs> taps = [] {
      constexpr double kPi = 3.14159265358979323846;
      constexpr double kBeta = 6.2;  // Kaiser: -68 dB
      const auto bessel = [](double x) {
        double sum = 1.0, term = 1.0;
        for (int k = 1; k < 30; ++k) sum += term *= (x / (2 * k)) * (x / (2 * k));
        return sum;
      };
      std::array<double, kPairs> exact{};
      double total = 0.0;
      for (int i = 0; i < kPairs; ++i) {
        const double t = i - (kPairs - 0.5);
        const double edge = t / kPairs;
        exact[static_cast<size_t>(i)] =
            std::sin(kPi * t) / (kPi * t) * bessel(kBeta * std::sqrt(1.0 - edge * edge)) / bessel(kBeta);
        total += 2.0 * exact[static_cast<size_t>(i)];
      }
      std::array<float, kPairs> out{};
      for (size_t i = 0; i < out.size(); ++i) out[i] = static_cast<float>(exact[i] / total);
      return out;
    }();
    return taps;
  }

  // Tap by tap, not sample by sample: the compiler vectorises this.
  static void Interpolate(const std::vector<float>& from, float* to, int n) {
    std::fill_n(to, n, 0.0f);
    const auto& taps = Taps();
    for (int k = 0; k < kPairs; ++k) {
      const float tap = taps[static_cast<size_t>(k)];
      const float* const newer = &from[static_cast<size_t>(kHistory - k)];
      const float* const older = &from[static_cast<size_t>(k)];
      for (int i = 0; i < n; ++i) to[i] += tap * (newer[i] + older[i]);
    }
  }

  // Each starts with the kHistory samples before the buffer.
  std::vector<float> in_, between_out_, at_out_;
  int max_frames_;
};

}  // namespace openaxe::dsp
