// CPU of the Looper in every state, and the memory it reserves (issue #715).
// Not part of any build: compile it against libopenaxe_core.a.
#include "openaxe/dsp/looper.h"

#include <sys/resource.h>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>

using openaxe::dsp::Looper;
using C = openaxe::dsp::LooperCommand;
constexpr int kFrames = 128;
constexpr double kRate = 48000.0;

struct Bench {
  Looper looper;
  float in[kFrames], l[kFrames], r[kFrames];
  Bench() {
    looper.Reset(kRate);
    for (int i = 0; i < kFrames; ++i) in[i] = 0.2f * std::sin(0.03f * static_cast<float>(i));
  }
  void Run(int buffers) {
    const float* ins[2] = {in, in};
    float* outs[2] = {l, r};
    for (int b = 0; b < buffers; ++b) looper.Process(ins, outs, kFrames);
  }
  // The mean load over 5 s of audio (best of 5) and the slowest single buffer,
  // both as a share of real time.
  void Report(const char* name) {
    using Clock = std::chrono::steady_clock;
    const double budget = kFrames / kRate;
    double best = 1e9, worst = 1e9;
    for (int rep = 0; rep < 5; ++rep) {
      double total = 0.0, slowest = 0.0;
      for (int b = 0; b < 1875; ++b) {
        const auto t0 = Clock::now();
        Run(1);
        const double s = std::chrono::duration<double>(Clock::now() - t0).count();
        total += s;
        slowest = std::max(slowest, s);
      }
      best = std::min(best, total / (1875 * budget));
      worst = std::min(worst, slowest / budget);
    }
    std::printf("%-28s %6.3f %% mean, %6.3f %% slowest buffer\n", name, 100.0 * best, 100.0 * worst);
  }
};

int main() {
  rusage before{}, after{};
  getrusage(RUSAGE_SELF, &before);
  Bench bench;
  getrusage(RUSAGE_SELF, &after);
  std::printf("reserved %.1f MB\n", static_cast<double>(after.ru_maxrss - before.ru_maxrss) / 1e6);
  bench.Report("empty");
  bench.looper.Command(0, C::kRecord);
  bench.Report("recording");
  bench.Run(13000);
  bench.looper.Command(0, C::kPlay);
  bench.Report("playing");
  bench.looper.Command(0, C::kOverdub);
  bench.Report("overdubbing");
  bench.looper.Command(0, C::kPlay);
  bench.looper.Command(0, C::kHalfSpeed);
  bench.Report("half speed");
  bench.looper.Command(0, C::kReverse);
  bench.Report("half speed and reverse");
  bench.looper.Command(0, C::kHalfSpeed);
  bench.looper.Command(0, C::kReverse);
  // Overdubbing straight over an undone layer that spans the whole loop.
  bench.looper.Command(0, C::kOverdub);
  bench.Run(48000);
  bench.looper.Command(0, C::kUndo);
  bench.Run(20);
  const auto t0 = std::chrono::steady_clock::now();
  bench.looper.Command(0, C::kOverdub);
  bench.Run(1);
  std::printf("overdub over an undone layer: %.1f us of a %.0f us buffer\n",
              1e6 * std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count(), 1e6 * kFrames / kRate);
}
