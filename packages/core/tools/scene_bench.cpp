// CPU and memory of scenes using several reverb algorithms / delay models (issue #711).
// Not part of any build: compile it against libopenaxe_core.a, natively or with
// em++ for node.
#include "openaxe/engine.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <new>
#include <vector>

static long g_bytes = 0;
void* operator new(std::size_t n) {
  g_bytes += static_cast<long>(n);
  if (void* p = std::malloc(n ? n : 1)) return p;
  throw std::bad_alloc();
}
void operator delete(void* p) noexcept { std::free(p); }
void operator delete(void* p, std::size_t) noexcept { std::free(p); }

using namespace openaxe::engine;
using openaxe::graph::BlockKind;
constexpr int kFrames = 128;
constexpr double kRate = 48000.0;

struct Rig {
  AudioEngine e;
  BlockId id;
  double phase = 0;
  explicit Rig(BlockKind k) {
    id = e.AddBlock(k, 0, 0);
    e.Connect(kInRailId, 0, id, 0);
    e.Connect(id, 0, kOutRailId, 0);
    e.Reset(kRate, kFrames);
  }
  void Buffer() {
    float i[kFrames], o[kFrames], o2[kFrames];
    for (float& v : i) v = 0.2f * static_cast<float>(std::sin(phase += 0.03));
    const float* in[1] = {i};
    float* out[2] = {o, o2};
    e.Process(in, 1, out, 2, kFrames);
  }
  // Percent of real time for `ms` of audio: the best of `reps`, since anything
  // slower is other programs' load.
  double Load(int ms, int reps) {
    const int buffers = std::max(1, static_cast<int>(ms * kRate / 1000 / kFrames));
    double best = 1e9;
    for (int r = 0; r < reps; ++r) {
      const auto t0 = std::chrono::steady_clock::now();
      for (int b = 0; b < buffers; ++b) Buffer();
      const double s = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
      best = std::min(best, 100.0 * s * kRate / (buffers * kFrames));
    }
    return best;
  }
};

int main() {
  const char* reverbs[] = {"hall", "room", "plate", "early", "spring"};
  const char* delays[] = {"digital", "analog", "tape"};
  for (const bool reverb : {true, false}) {
    const BlockKind kind = reverb ? BlockKind::kReverb : BlockKind::kDelay;
    const int count = reverb ? 5 : 3;
    std::printf("%s\n", reverb ? "REVERB" : "DELAY");
    for (int v = 0; v < count; ++v) {
      Rig rig(kind);
      rig.e.EnableScenes();
      const long before = g_bytes;
      const auto t0 = std::chrono::steady_clock::now();
      if (v > 0) rig.e.SetBlockType(rig.id, v);
      const double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
      const long bytes = g_bytes - before;
      rig.e.SetBlockType(rig.id, v);
      for (int i = 0; i < 40 * 375 && (i < 400 || rig.e.RunningLanes(rig.id) > 1); ++i) rig.Buffer();
      std::printf("  %-8s alone %.3f%%  (%d running)", reverb ? reverbs[v] : delays[v], rig.Load(200, 15),
                  rig.e.RunningLanes(rig.id));
      if (v > 0) std::printf("  +%.2f MB, prepared in %.2f ms", static_cast<double>(bytes) / 1048576.0, ms);
      std::printf("\n");
    }
    Rig rig(kind);
    for (int i = 0; i < 400; ++i) rig.Buffer();
    const double plain = rig.Load(200, 15);
    const long before = g_bytes;
    rig.e.EnableScenes();
    for (int v = count - 1; v >= 0; --v) {
      rig.e.RecallScene(v);
      rig.e.SetBlockType(rig.id, v);
    }
    const double mb = static_cast<double>(g_bytes - before) / 1048576.0;
    const double idle = rig.Load(200, 15);
    // Walk through every type while playing, so all of them ring at once.
    for (int v = 1; v <= count; ++v) {
      rig.e.SetBlockType(rig.id, v % count);
      for (int i = 0; i < 20; ++i) rig.Buffer();
    }
    const double all = rig.Load(20, 10);
    std::printf("  first type, nothing prepared %.3f%%; all prepared and silent %.3f%% (+%.2f MB); all %d ringing %.3f%%\n",
                plain, idle, mb, rig.e.RunningLanes(rig.id), all);
  }

  // A full grid: what scenes cost standing still, and the worst single buffer
  // while every block changes at once. The amps have no model loaded.
  const BlockKind row[] = {BlockKind::kNoiseGate, BlockKind::kCompressor, BlockKind::kAmp,   BlockKind::kCab,
                           BlockKind::kEq,        BlockKind::kChorus,     BlockKind::kPhaser, BlockKind::kDelay,
                           BlockKind::kReverb,    BlockKind::kTremolo};
  Rig grid(BlockKind::kReverb);
  std::vector<BlockId> ids;
  for (int i = 1; i < 40; ++i) ids.push_back(grid.e.AddBlock(row[i % 10], i / 10, i % 10));
  for (int i = 0; i < 400; ++i) grid.Buffer();
  const double plain = grid.Load(100, 10);
  const long before = g_bytes;
  auto t0 = std::chrono::steady_clock::now();
  grid.e.EnableScenes();
  const auto ms = [&] { return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count(); };
  const double enable_ms = ms();
  const double mb = static_cast<double>(g_bytes - before) / 1048576.0;
  const double still = grid.Load(100, 10);
  for (int s = 0; s < 8; ++s) {
    grid.e.RecallScene(s);
    for (const BlockId id : ids) {
      for (int p = 3; p < grid.e.ParamCount(id); ++p) {
        const auto info = *grid.e.ParamInfo(id, p);
        grid.e.SetParam(id, p, info.min_value + (0.3f + 0.05f * static_cast<float>(s)) * (info.max_value - info.min_value));
      }
    }
  }
  // The same buffer after a change, best of many tries, for each of the first 20.
  std::vector<double> best(20, 1e9);
  for (int n = 0; n < 60; ++n) {
    grid.e.RecallScene(n % 8);
    for (int b = 0; b < 150; ++b) {
      t0 = std::chrono::steady_clock::now();
      grid.Buffer();
      if (b < 20) best[static_cast<size_t>(b)] = std::min(best[static_cast<size_t>(b)], ms());
    }
  }
  const double budget = 1000.0 * kFrames / kRate;
  std::printf("GRID of 40: no scenes %.1f%%, with scenes %.1f%%, +%.1f MB, set up in %.1f ms\n", plain, still, mb, enable_ms);
  std::printf("  buffers after a change:");
  for (const double b : best) std::printf(" %.0f%%", 100.0 * b / budget);
  std::printf("\n");
}
