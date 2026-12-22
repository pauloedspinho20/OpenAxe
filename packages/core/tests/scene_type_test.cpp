// Changing a reverb's algorithm or a delay's model while audio plays (issue
// #711): the old type rings out exactly as if its input had simply stopped, the
// new one starts at once, nothing clicks and nothing allocates.
#include "openaxe/engine.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <new>
#include <random>
#include <string>
#include <thread>
#include <vector>

#include "test_harness.h"

namespace {
thread_local bool t_count_allocs = false;
int g_allocs = 0;
}  // namespace

void* operator new(std::size_t size) {
  if (t_count_allocs) ++g_allocs;
  if (void* p = std::malloc(size == 0 ? 1 : size)) return p;
  throw std::bad_alloc();
}
void operator delete(void* p) noexcept {
  if (t_count_allocs) ++g_allocs;
  std::free(p);
}
void operator delete(void* p, std::size_t) noexcept {
  if (t_count_allocs) ++g_allocs;
  std::free(p);
}

namespace {

using openaxe::engine::AudioEngine;
using openaxe::engine::BlockId;
using openaxe::engine::kInRailId;
using openaxe::engine::kOutRailId;
using openaxe::engine::ReverbAlgorithm;
using openaxe::graph::BlockKind;

constexpr int kFrames = 128;
constexpr double kRate = 48000.0;
constexpr int kSecond = static_cast<int>(kRate) / kFrames;
constexpr int kFade = 480;  // 10 ms

int Variants(BlockKind kind) { return kind == BlockKind::kReverb ? 5 : 3; }
const char* Name(BlockKind kind) { return kind == BlockKind::kReverb ? "reverb" : "delay"; }

struct Rig {
  AudioEngine engine;
  BlockId block;
  BlockKind kind;
  size_t n = 0;
  float amp = 0.25f;
  std::vector<float> out;

  Rig(BlockKind k, int variant) : kind(k) {
    block = engine.AddBlock(k, 0, 0);
    OPENAXE_EXPECT(engine.Connect(kInRailId, 0, block, 0).ok);
    OPENAXE_EXPECT(engine.Connect(block, 0, kOutRailId, 0).ok);
    engine.Reset(kRate, kFrames);
    if (k == BlockKind::kReverb) {
      engine.SetReverbAlgorithm(block, static_cast<ReverbAlgorithm>(variant));
    } else {
      engine.SetDelayModel(block, static_cast<openaxe::dsp::Delay::Model>(variant));
    }
  }
  int Param(const char* symbol) const {
    for (int i = 0; i < engine.ParamCount(block); ++i) {
      if (std::strcmp(engine.ParamInfo(block, i)->symbol, symbol) == 0) return i;
    }
    return -1;
  }
  // Scene v plays type v from here on; ends on scene `current`.
  void PrepareAll(int current = 0) {
    engine.EnableScenes();
    for (int v = 0; v < Variants(kind); ++v) {
      OPENAXE_EXPECT(engine.RecallScene(v));
      OPENAXE_EXPECT(engine.SetBlockType(block, v));
    }
    engine.RecallScene(current);
  }
  // `gain(n)` scales the test tone, sample by sample.
  template <typename Gain>
  void Run(int blocks, Gain gain) {
    float i_buf[kFrames], o_buf[kFrames];
    const float* in[1] = {i_buf};
    float* o[1] = {o_buf};
    for (int b = 0; b < blocks; ++b) {
      for (float& v : i_buf) {
        v = gain(n) * amp * static_cast<float>(std::sin(static_cast<double>(n) * 220.0 * 6.283185307179586 / kRate));
        ++n;
      }
      t_count_allocs = true;
      engine.Process(in, 1, o, 1, kFrames);
      t_count_allocs = false;
      out.insert(out.end(), o_buf, o_buf + kFrames);
    }
  }
  void Run(int blocks) {
    Run(blocks, [](size_t) { return 1.0f; });
  }
  float Roughness(size_t from, size_t to) const {
    float worst = 0.0f;
    for (size_t i = std::max<size_t>(from, 2); i < to; ++i) {
      worst = std::max(worst, std::fabs(out[i] - 2.0f * out[i - 1] + out[i - 2]));
    }
    return worst;
  }
};

// The strongest form of "the tail rings out untouched": a switch must equal two
// separate rigs summed, the old type hearing the input fade out over 10 ms and
// the new one hearing the rest.
void TestSwitchEqualsTwoSeparateRigs(BlockKind kind) {
  float worst = 0.0f;
  for (int a = 0; a < Variants(kind); ++a) {
    for (int b = 0; b < Variants(kind); ++b) {
      if (a == b) continue;
      Rig both(kind, a), old_type(kind, a), new_type(kind, b);
      if (kind == BlockKind::kDelay) {  // wet only: the dry path is not a lane's
        const int models[] = {a, a, b};
        Rig* rigs[] = {&both, &old_type, &new_type};
        for (int i = 0; i < 3; ++i) {
          rigs[i]->engine.SetParam(rigs[i]->block, rigs[i]->Param("mix"), 1.0f);
          // Setting the model again starts Mix at its value instead of easing there.
          rigs[i]->engine.SetDelayModel(rigs[i]->block, static_cast<openaxe::dsp::Delay::Model>(models[i]));
        }
      }
      both.engine.EnableScenes();
      both.engine.RecallScene(1);
      OPENAXE_EXPECT(both.engine.SetBlockType(both.block, b));
      both.engine.RecallScene(0);
      const int warm = kSecond;
      both.Run(warm);
      old_type.Run(warm);
      new_type.n = both.n;
      const size_t at = both.n;
      const auto send = [at](size_t n) {
        return n < at ? 1.0f : std::max(0.0f, 1.0f - static_cast<float>(n - at + 1) / kFade);
      };
      OPENAXE_EXPECT(both.engine.RecallScene(1));
      // Still playing for a second, then silence: both tails are in the sum.
      const auto playing = [at](size_t n) { return n < at + static_cast<size_t>(kRate) ? 1.0f : 0.0f; };
      both.Run(3 * kSecond, playing);
      old_type.Run(3 * kSecond, send);
      new_type.Run(3 * kSecond, [&](size_t n) { return playing(n) * (1.0f - send(n)); });
      float error = 0.0f, tail = 0.0f;
      for (size_t i = at; i < both.out.size(); ++i) {
        error = std::max(error, std::fabs(both.out[i] - old_type.out[i] - new_type.out[i - at]));
        if (i > at + kFade) tail = std::max(tail, std::fabs(old_type.out[i]));
      }
      if (error > 1e-4f) std::printf("%s %d->%d error %g\n", Name(kind), a, b, static_cast<double>(error));
      OPENAXE_EXPECT(tail > 1e-3f);  // there was a tail to lose
      OPENAXE_EXPECT(error < 1e-4f);
      worst = std::max(worst, error);
    }
  }
  std::printf("%-6s largest difference from two separate rigs %g\n", Name(kind), static_cast<double>(worst));
}

// 10,000 random scene changes, 3-19 ms apart, between types with different
// settings. A hard swap is measured the same way, to show the number can fail.
void TestRandomSwitchingDoesNotClick(BlockKind kind, bool same_levels) {
  std::mt19937 rng(711);
  float steady = 0.0f;
  for (int v = 0; v < Variants(kind); ++v) {
    Rig rig(kind, v);
    rig.Run(2 * kSecond);
    steady = std::max(steady, rig.Roughness(rig.out.size() / 2, rig.out.size()));
  }
  Rig rig(kind, 0);
  rig.PrepareAll();
  for (int v = 0; v < Variants(kind) && !same_levels; ++v) {
    // A different Mix (and the delay's Level) per type, so a switch moves them too.
    rig.engine.RecallScene(v);
    const int mix = rig.Param("mix");
    if (mix >= 0) rig.engine.SetParam(rig.block, mix, 0.2f + 0.15f * static_cast<float>(v));
    if (kind == BlockKind::kDelay) {
      rig.engine.SetParam(rig.block, mix + 1, 1.2f - 0.3f * static_cast<float>(v));
    }
  }
  rig.Run(2 * kSecond);
  rig.out.reserve(10000 * 7 * kFrames + rig.out.size());
  const size_t from = rig.out.size();
  int most = 0;
  g_allocs = 0;
  for (int i = 0; i < 10000; ++i) {
    t_count_allocs = true;
    rig.engine.RecallScene(static_cast<int>(rng() % static_cast<unsigned>(Variants(kind))));
    t_count_allocs = false;
    rig.Run(1 + static_cast<int>(rng() % 7));
    most = std::max(most, rig.engine.RunningLanes(rig.block));
  }
  bool finite = true;
  for (float v : rig.out) finite = finite && std::isfinite(v);
  const float ratio = rig.Roughness(from, rig.out.size()) / steady;

  Rig hard(kind, 0);
  hard.Run(2 * kSecond);
  const size_t hard_from = hard.out.size();
  for (int i = 1; i <= 20; ++i) {
    if (kind == BlockKind::kReverb) {
      hard.engine.SetReverbAlgorithm(hard.block, static_cast<ReverbAlgorithm>(i % 5));
    } else {
      hard.engine.SetParam(hard.block, hard.Param("model"), static_cast<float>(i % 3));
    }
    hard.Run(20);
  }
  std::printf("%-6s 10000 switches, %s levels: roughness %.2f x steady (today's switch %.2f), %d at once, %d allocations\n",
              Name(kind), same_levels ? "same" : "different", static_cast<double>(ratio),
              static_cast<double>(hard.Roughness(hard_from, hard.out.size()) / steady), most, g_allocs);
  OPENAXE_EXPECT(finite);
  // Turning a level round half-way through its fade bends the waveform but never
  // steps it - the same limits as bypass_test.cpp's slow and rapid toggles.
  OPENAXE_EXPECT(ratio < (same_levels ? 2.0f : 10.0f));
  OPENAXE_EXPECT(g_allocs == 0);
  OPENAXE_EXPECT(most == Variants(kind));
}

void TestEachVariantKeepsItsOwnSettings(BlockKind kind) {
  Rig rig(kind, 0);
  rig.PrepareAll();
  std::vector<std::vector<float>> want(static_cast<size_t>(Variants(kind)));
  for (int v = 0; v < Variants(kind); ++v) {
    rig.engine.RecallScene(v);
    rig.Run(1);
    if (kind == BlockKind::kReverb) {
      OPENAXE_EXPECT(static_cast<int>(rig.engine.GetReverbAlgorithm(rig.block)) == v);
    } else {
      OPENAXE_EXPECT(static_cast<int>(rig.engine.GetDelayModel(rig.block)) == v);
    }
    // Edits made while a type plays, as a knob would make them.
    for (int i = 0; i < rig.engine.ParamCount(rig.block); ++i) {
      const auto info = *rig.engine.ParamInfo(rig.block, i);
      if (std::strcmp(info.symbol, "model") != 0) {
        const float t = 0.13f + 0.11f * static_cast<float>((v + i) % 7);
        rig.engine.SetParam(rig.block, i, info.min_value + t * (info.max_value - info.min_value));
      }
      want[static_cast<size_t>(v)].push_back(rig.engine.GetParam(rig.block, i));
    }
    rig.Run(3);
  }
  for (int round = 0; round < 20; ++round) {
    const int v = (round * 7) % Variants(kind);
    rig.engine.RecallScene(v);
    rig.Run(2);
    const auto& w = want[static_cast<size_t>(v)];
    OPENAXE_EXPECT(rig.engine.ParamCount(rig.block) == static_cast<int>(w.size()));
    for (size_t i = 0; i < w.size(); ++i) {
      OPENAXE_EXPECT(rig.engine.GetParam(rig.block, static_cast<int>(i)) == w[i]);
    }
  }
}

void TestSilentVariantsStop(BlockKind kind) {
  Rig rig(kind, 0);
  OPENAXE_EXPECT(rig.engine.RunningLanes(rig.block) == 0);
  rig.PrepareAll();
  rig.Run(kSecond);
  OPENAXE_EXPECT(rig.engine.RunningLanes(rig.block) == 1);
  rig.engine.RecallScene(1);
  rig.Run(4);
  OPENAXE_EXPECT(rig.engine.RunningLanes(rig.block) == 2);
  int blocks = 0;
  while (rig.engine.RunningLanes(rig.block) > 1 && blocks < 60 * kSecond) {
    rig.Run(1);  // still playing through the new type
    ++blocks;
  }
  std::printf("%-6s old type stops %.1f s after the switch\n", Name(kind),
              static_cast<double>(blocks) / kSecond);
  OPENAXE_EXPECT(rig.engine.RunningLanes(rig.block) == 1);
}

// A scene can change type and bypass together.
void TestSwitchWithBypass(BlockKind kind) {
  Rig steady(kind, 1);
  steady.Run(2 * kSecond);
  Rig rig(kind, 0);
  rig.PrepareAll();
  rig.Run(2 * kSecond);
  const float bound = 3.0f * std::max(rig.Roughness(rig.out.size() / 2, rig.out.size()),
                                      steady.Roughness(steady.out.size() / 2, steady.out.size()));
  const size_t from = rig.out.size();
  rig.engine.RecallScene(1);
  rig.engine.SetBypass(rig.block, true);
  rig.Run(30 * kSecond);
  OPENAXE_EXPECT(rig.engine.RunningLanes(rig.block) == 0);  // all of it stopped
  rig.engine.RecallScene(2);  // on, unlike scene 1: starts clean, nothing left to ring
  rig.Run(kSecond);
  OPENAXE_EXPECT(rig.engine.RunningLanes(rig.block) == 1);
  OPENAXE_EXPECT(rig.Roughness(from, rig.out.size()) < bound);
}

// Preparing and choosing types on one thread while another processes. Its real
// assertion is ThreadSanitizer's.
void TestPrepareWhilePlaying(BlockKind kind) {
  Rig rig(kind, 0);
  rig.engine.EnableScenes();  // before audio starts; only the types come later
  std::atomic<bool> stop{false};
  std::thread audio([&] {
    while (!stop.load()) {
      rig.out.clear();
      rig.Run(1);
    }
  });
  rig.PrepareAll();
  for (int i = 0; i < 400; ++i) {
    rig.engine.RecallScene(i % Variants(kind));
    rig.engine.SetParam(rig.block, 0, 0.5f);
    if (i % 50 == 0) rig.engine.SetBlockType(rig.block, (i / 50) % Variants(kind));
    std::this_thread::sleep_for(std::chrono::microseconds(200));
  }
  stop.store(true);
  audio.join();
}

void TestRefusals() {
  Rig rig(BlockKind::kReverb, 0);
  OPENAXE_EXPECT(!rig.engine.RecallScene(1));  // no scenes yet
  OPENAXE_EXPECT(!rig.engine.SetBlockType(rig.block, 1));
  rig.engine.EnableScenes();
  OPENAXE_EXPECT(!rig.engine.RecallScene(8));
  OPENAXE_EXPECT(!rig.engine.RecallScene(-1));
  OPENAXE_EXPECT(!rig.engine.SetBlockType(rig.block, 5));
  OPENAXE_EXPECT(!rig.engine.SetBlockType(rig.block, -1));
  OPENAXE_EXPECT(!rig.engine.SetBlockType(12345, 1));
  const BlockId chorus = rig.engine.AddBlock(BlockKind::kChorus, 0, 2);
  OPENAXE_EXPECT(!rig.engine.SetBlockType(chorus, 1));
  // The ordinary, audio-suspended switch still works, on the current scene only,
  // and frees what no scene plays any more.
  rig.PrepareAll();
  rig.engine.RecallScene(3);
  rig.Run(4);
  rig.engine.SetReverbAlgorithm(rig.block, ReverbAlgorithm::kPlate);
  OPENAXE_EXPECT(rig.engine.GetReverbAlgorithm(rig.block) == ReverbAlgorithm::kPlate);
  rig.engine.RecallScene(1);
  OPENAXE_EXPECT(rig.engine.GetReverbAlgorithm(rig.block) == ReverbAlgorithm::kRoom);
  rig.Run(4);
  rig.engine.ReleaseUnusedTypes();
  rig.Run(4);
}

// Turning a delay's model knob before and after the rig gets scenes.
void TestDelayModelParam() {
  Rig rig(BlockKind::kDelay, 0);
  const int model = rig.Param("model");
  rig.engine.SetParam(rig.block, model, 2.0f);
  rig.engine.SetParam(rig.block, 0, 333.0f);
  rig.Run(10);
  rig.engine.EnableScenes();
  OPENAXE_EXPECT(rig.engine.GetDelayModel(rig.block) == openaxe::dsp::Delay::Model::kTape);
  OPENAXE_EXPECT(rig.engine.GetParam(rig.block, 0) == 333.0f);
  rig.Run(10);
  rig.engine.SetParam(rig.block, model, 1.0f);  // no scene has it: nothing happens
  OPENAXE_EXPECT(rig.engine.GetDelayModel(rig.block) == openaxe::dsp::Delay::Model::kTape);
  rig.engine.RecallScene(1);
  OPENAXE_EXPECT(rig.engine.SetBlockType(rig.block, 1));
  rig.engine.RecallScene(0);
  rig.engine.SetParam(rig.block, model, 1.0f);
  OPENAXE_EXPECT(rig.engine.GetDelayModel(rig.block) == openaxe::dsp::Delay::Model::kAnalog);
  OPENAXE_EXPECT(rig.engine.GetParam(rig.block, model) == 1.0f);
  rig.Run(10);
}

}  // namespace

// One kind per run ("reverb" or "delay"), so CTest can run the two side by side.
// A second argument "threads" runs only the concurrent case, for ThreadSanitizer.
int main(int argc, char** argv) {
  for (const BlockKind kind : {BlockKind::kReverb, BlockKind::kDelay}) {
    if (argc > 1 && std::strcmp(argv[1], Name(kind)) != 0) continue;
    if (argc > 2 && std::strcmp(argv[2], "threads") == 0) {
      TestPrepareWhilePlaying(kind);
      continue;
    }
    TestSwitchEqualsTwoSeparateRigs(kind);
    TestRandomSwitchingDoesNotClick(kind, true);
    TestRandomSwitchingDoesNotClick(kind, false);
    TestEachVariantKeepsItsOwnSettings(kind);
    TestSilentVariantsStop(kind);
    TestSwitchWithBypass(kind);
    TestPrepareWhilePlaying(kind);
  }
  TestRefusals();
  TestDelayModelParam();
  return openaxe::test::g_failures == 0 ? 0 : 1;
}
