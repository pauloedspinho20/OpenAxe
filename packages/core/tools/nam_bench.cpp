// CPU time of NAM models per audio buffer, full size and slimmed (issue #559).
// Built with the tests; scripts/android-core-test.sh --bench runs it on a phone.
//   nam_bench <example_models dir>
#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <string>
#include <vector>

#include "openaxe/dsp/nam_amp.h"

namespace {

constexpr double kRate = 48000.0;

struct Times {
  double median_us;
  double p99_us;
};

Times Measure(openaxe::dsp::NamAmp& amp, int frames) {
  std::vector<float> in(frames), out(frames);
  double phase = 0.0;
  auto process = [&] {
    for (float& v : in) v = 0.2f * static_cast<float>(std::sin(phase += 0.03));
    const auto start = std::chrono::steady_clock::now();
    amp.Process(in.data(), out.data(), frames);
    return std::chrono::duration<double, std::micro>(std::chrono::steady_clock::now() - start).count();
  };
  const int buffers = static_cast<int>(3.0 * kRate) / frames;
  // Half a second first, so the CPU governor has settled on a clock speed.
  for (int i = 0; i < buffers / 6; ++i) process();
  std::vector<double> us(buffers);
  for (double& t : us) t = process();
  std::sort(us.begin(), us.end());
  return {us[us.size() / 2], us[us.size() * 99 / 100]};
}

}  // namespace

int main(int argc, char** argv) {
  if (argc != 2) {
    std::fprintf(stderr, "usage: nam_bench <example_models dir>\n");
    return 2;
  }
  std::printf("%-26s %5s %6s %10s %10s %11s\n", "model", "slim", "frames", "median us", "p99 us",
              "% realtime");
  for (const char* name : {"wavenet_a1_standard.nam", "A2.nam", "lstm.nam"}) {
    openaxe::dsp::NamAmp amp;
    if (amp.LoadModel(std::string(argv[1]) + "/" + name)) {
      std::fprintf(stderr, "cannot load %s\n", name);
      return 1;
    }
    std::vector<double> sizes = {1.0};
    if (amp.ModelInfo().is_slimmable) sizes.push_back(0.0);  // the smallest it goes
    for (double slim : sizes) {
      for (int frames : {64, 128, 256}) {
        amp.SetSlimSize(slim);
        amp.Reset(kRate, frames);
        const Times t = Measure(amp, frames);
        std::printf("%-26s %5.1f %6d %10.1f %10.1f %10.1f%%\n", name, slim, frames, t.median_us,
                    t.p99_us, 100.0 * t.median_us * kRate / (frames * 1e6));
      }
    }
  }
  return 0;
}
