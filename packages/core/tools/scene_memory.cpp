// What several NAM amps in one preset cost with scenes on (issue #711): memory
// per amp, and the CPU of playing one while the others are bypassed. Not a test.
//   scene_memory <model.nam> [amps]
// Native:
//   clang++ -std=c++20 -O3 -DNDEBUG -Iinclude tools/scene_memory.cpp \
//     -Wl,-force_load,build/libopenaxe_core.a -o scene_memory
#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iterator>
#include <string>
#include <vector>

#include "openaxe/engine.h"
#ifdef __EMSCRIPTEN__
#include <malloc.h>
#else
#include <malloc/malloc.h>  // macOS
#endif

using namespace openaxe::engine;
using openaxe::graph::BlockKind;

namespace {
double UsedMb() {
#ifdef __EMSCRIPTEN__
  return static_cast<double>(mallinfo().uordblks) / 1048576.0;
#else
  malloc_statistics_t s;
  malloc_zone_statistics(nullptr, &s);
  return static_cast<double>(s.size_in_use) / 1048576.0;
#endif
}
}  // namespace

int main(int argc, char** argv) {
  if (argc < 2) return 1;
  const int amps = argc > 2 ? std::atoi(argv[2]) : 8;
  std::ifstream file(argv[1], std::ios::binary);
  const std::string model((std::istreambuf_iterator<char>(file)), std::istreambuf_iterator<char>());
  constexpr int kFrames = 128;
  AudioEngine engine;
  engine.Reset(48000.0, kFrames);
  engine.EnableScenes();
  std::vector<float> in(kFrames, 0.05f), l(kFrames), r(kFrames);
  const float* inputs[] = {in.data()};
  float* outputs[] = {l.data(), r.data()};
  const auto load = [&] {  // best of several, as a share of real time
    double best = 1e9;
    for (int run = 0; run < 8; ++run) {
      const auto start = std::chrono::steady_clock::now();
      for (int i = 0; i < 50; ++i) engine.Process(inputs, 1, outputs, 2, kFrames);
      best = std::min(best, std::chrono::duration<double>(std::chrono::steady_clock::now() - start).count());
    }
    return 100.0 * best / (50.0 * kFrames / 48000.0);
  };
  const double start = UsedMb();
  std::vector<BlockId> ids;
  BlockId last = kInRailId;
  for (int i = 0; i < amps; ++i) {
    ids.push_back(engine.AddBlock(BlockKind::kAmp, i / 10, i % 10));
    if (engine.LoadNamModelJson(ids.back(), model)) {
      std::printf("the model did not load\n");
      return 1;
    }
    engine.Connect(last, 0, ids.back(), 0);
    last = ids.back();
    if (i > 0) engine.SetBypass(ids.back(), true);
    if (i == 0 || i == amps - 1) {
      std::printf("%2d amps: %6.1f MB, one playing %5.2f%% of real time\n", i + 1, UsedMb() - start, load());
    }
  }
  engine.Connect(last, 0, kOutRailId, 0);
  std::printf("file %.2f MB, per amp %.1f MB\n", static_cast<double>(model.size()) / 1048576.0,
              (UsedMb() - start) / amps);
}
