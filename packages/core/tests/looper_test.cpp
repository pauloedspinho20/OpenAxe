// The Looper block (issue #715): what every press does in every state, sample
// accuracy, seams, undo, half speed, reverse and once, real-time safety, and its
// place in the engine.

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <functional>
#include <memory>
#include <new>
#include <random>
#include <string>
#include <thread>
#include <tuple>
#include <vector>

#include "../src/serialization/rig_state.h"
#include "openaxe/api.h"
#include "openaxe/dsp/looper.h"
#include "openaxe/engine.h"
#include "openaxe/metronome.h"
#include "test_harness.h"

namespace {
std::atomic<bool> g_count_allocs{false};
std::atomic<int> g_allocs{0};
}  // namespace

void* operator new(std::size_t size) {
  if (g_count_allocs.load(std::memory_order_relaxed)) g_allocs.fetch_add(1, std::memory_order_relaxed);
  if (void* p = std::malloc(size == 0 ? 1 : size)) return p;
  throw std::bad_alloc();
}
void operator delete(void* p) noexcept { std::free(p); }
void operator delete(void* p, std::size_t) noexcept { std::free(p); }

namespace {

using openaxe::dsp::Looper;
using openaxe::dsp::LooperStatus;
using C = openaxe::dsp::LooperCommand;
using S = openaxe::dsp::LooperState;

constexpr double kFs = 48000.0;
constexpr int kBlock = 128;
constexpr int kFade = 480;

using Source = std::function<float(int64_t)>;
const Source kSilence = [](int64_t) { return 0.0f; };
float Sine(int64_t n) { return 0.5f * std::sin(2.0 * 3.14159265358979 * 196.0 * static_cast<double>(n) / kFs); }
float Noise(int64_t n) {
  uint64_t x = static_cast<uint64_t>(n) * 0x9E3779B97F4A7C15ull + 12345;
  x ^= x >> 31;
  x *= 0xBF58476D1CE4E5B9ull;
  x ^= x >> 29;
  return static_cast<float>(static_cast<double>(x >> 40) / (1 << 24) - 0.5);
}

// Drives a Looper, and hears its loop without the live signal.
struct Rig {
  Looper looper;
  int64_t now = 0;
  Source source = kSilence;
  int block = kBlock;

  explicit Rig(double fs = kFs) { looper.Reset(fs); }

  // Plays `frames`, returning what the loop adds to the live signal.
  std::vector<float> Run(int64_t frames) {
    std::vector<float> heard;
    heard.reserve(static_cast<size_t>(frames));
    std::vector<float> l(static_cast<size_t>(block)), r(l), ol(l), orr(l);
    while (frames > 0) {
      const int n = static_cast<int>(std::min<int64_t>(frames, block));
      for (int i = 0; i < n; ++i) {
        l[static_cast<size_t>(i)] = source(now + i);
        r[static_cast<size_t>(i)] = -l[static_cast<size_t>(i)];
      }
      const float* in[2] = {l.data(), r.data()};
      float* out[2] = {ol.data(), orr.data()};
      looper.Process(in, out, n);
      for (int i = 0; i < n; ++i) heard.push_back(ol[static_cast<size_t>(i)] - l[static_cast<size_t>(i)]);
      now += n;
      frames -= n;
    }
    return heard;
  }
  void Do(C command, int offset = 0) { looper.Command(offset, command); }
  // Send it and let its fades finish.
  void Press(C command) {
    Do(command);
    Run(4 * kFade);
  }
  S State() const { return looper.Status().state; }

  // Bring a new looper into a state, with silence in and a 1 s loop.
  void Enter(S state) {
    if (state == S::kEmpty) return;
    Do(C::kRecord);
    Run(48000);
    if (state == S::kRecording) return;
    Press(C::kRecord);
    if (state == S::kOverdubbing) Press(C::kOverdub);
    if (state == S::kStopped) Press(C::kStop);
  }
};

float MaxDiff(const std::vector<float>& a, const std::vector<float>& b, size_t from = 0) {
  float worst = a.size() == b.size() ? 0.0f : 1e9f;
  for (size_t i = from; i < std::min(a.size(), b.size()); ++i) worst = std::max(worst, std::fabs(a[i] - b[i]));
  return worst;
}
float Peak(const std::vector<float>& a, size_t from = 0) {
  float peak = 0.0f;
  for (size_t i = from; i < a.size(); ++i) peak = std::max(peak, std::fabs(a[i]));
  return peak;
}
float MaxJump(const std::vector<float>& a, float before = 0.0f) {
  float worst = 0.0f;
  for (const float v : a) {
    worst = std::max(worst, std::fabs(v - before));
    before = v;
  }
  return worst;
}

// docs/plans/looper-block.md, section 5.2.
void TestStateTable() {
  const S states[] = {S::kEmpty, S::kRecording, S::kPlaying, S::kOverdubbing, S::kStopped};
  struct Row {
    C command;
    S expected[5];
  };
  const Row rows[] = {
      {C::kRecord, {S::kRecording, S::kPlaying, S::kPlaying, S::kOverdubbing, S::kStopped}},
      {C::kPlay, {S::kEmpty, S::kPlaying, S::kPlaying, S::kPlaying, S::kPlaying}},
      {C::kOverdub, {S::kEmpty, S::kOverdubbing, S::kOverdubbing, S::kPlaying, S::kOverdubbing}},
      {C::kStop, {S::kEmpty, S::kStopped, S::kStopped, S::kStopped, S::kStopped}},
      {C::kUndo, {S::kEmpty, S::kEmpty, S::kPlaying, S::kPlaying, S::kStopped}},
      {C::kClear, {S::kEmpty, S::kEmpty, S::kEmpty, S::kEmpty, S::kEmpty}},
      {C::kCyclePress, {S::kRecording, S::kPlaying, S::kOverdubbing, S::kPlaying, S::kStopped}},
      {C::kHalfSpeed, {S::kEmpty, S::kRecording, S::kPlaying, S::kPlaying, S::kStopped}},
      {C::kReverse, {S::kEmpty, S::kRecording, S::kPlaying, S::kPlaying, S::kStopped}},
      {C::kOnce, {S::kEmpty, S::kRecording, S::kPlaying, S::kOverdubbing, S::kStopped}},
  };
  for (const Row& row : rows) {
    for (int i = 0; i < 5; ++i) {
      Rig rig;
      rig.Enter(states[i]);
      OPENAXE_EXPECT(rig.State() == states[i]);
      rig.Press(row.command);
      if (rig.State() != row.expected[i]) {
        std::fprintf(stderr, "command %d in state %d gave %d\n", static_cast<int>(row.command), i,
                     static_cast<int>(rig.State()));
      }
      OPENAXE_EXPECT(rig.State() == row.expected[i]);
    }
  }
  // Play restarts from the top; ending a layer does not.
  Rig rig;
  rig.Enter(S::kPlaying);
  rig.Do(C::kPlay);
  rig.Run(100);
  OPENAXE_EXPECT(rig.looper.Status().position == 100);
  rig.Press(C::kOverdub);
  rig.Do(C::kPlay);
  rig.Run(100);
  OPENAXE_EXPECT(rig.looper.Status().position == 100 + 4 * kFade + 100);
}

// The loop is exactly as long as the time between the presses, wherever they fall
// in a buffer, and repeats what was played.
void TestRecordTiming() {
  for (const int block : {128, 37, 512}) {
    Rig rig;
    rig.block = block;
    rig.source = Noise;
    rig.Do(C::kRecord, 13);
    rig.Do(C::kRecord, 13 + 30001);  // several buffers ahead
    rig.Run(13 + 30001);
    OPENAXE_EXPECT(rig.State() == S::kPlaying || rig.State() == S::kRecording);
    const std::vector<float> first = rig.Run(30001);
    OPENAXE_EXPECT(rig.looper.Status().length == 30001);
    const std::vector<float> second = rig.Run(30001);
    float worst = 0.0f;
    for (size_t i = kFade; i < first.size(); ++i) {
      worst = std::max(worst, std::fabs(first[i] - Noise(13 + static_cast<int64_t>(i))));
    }
    OPENAXE_EXPECT(worst < 1e-6f);
    OPENAXE_EXPECT(MaxDiff(first, second, kFade) < 1e-6f);
    // The right channel is recorded separately.
    float l[4] = {}, r[4] = {}, ol[4], orr[4];
    const float* in[2] = {l, r};
    float* out[2] = {ol, orr};
    rig.looper.Process(in, out, 4);
    OPENAXE_EXPECT(ol[2] != 0.0f && std::fabs(ol[2] + orr[2]) < 1e-6f);
  }
  // A press too soon after the first makes the shortest loop, not a broken one.
  Rig rig;
  rig.Do(C::kRecord, 0);
  rig.Do(C::kRecord, 10);
  rig.Run(9600);
  OPENAXE_EXPECT(rig.State() == S::kPlaying);
  OPENAXE_EXPECT(rig.looper.Status().length == std::llround(Looper::kMinSeconds * kFs));
}

void TestLongestLoop() {
  Rig rig;
  rig.block = 4096;
  rig.source = Sine;
  const int64_t longest = rig.looper.Status().max_length;
  OPENAXE_EXPECT(longest == 120 * 48000);
  rig.Do(C::kRecord);
  rig.Run(longest - 1);
  OPENAXE_EXPECT(rig.State() == S::kRecording);
  rig.Run(100);
  OPENAXE_EXPECT(rig.State() == S::kPlaying);
  OPENAXE_EXPECT(rig.looper.Status().length == longest);
  rig.Run(2 * kFade);  // past the seam, which is blended while it first plays
  // Undo reaches across every page of it.
  const std::vector<float> before = rig.Run(longest);
  rig.source = Noise;
  rig.Do(C::kOverdub);
  rig.Run(longest);
  rig.source = kSilence;
  rig.Press(C::kUndo);
  rig.Press(C::kOverdub);
  rig.Press(C::kOverdub);
  const int64_t at = rig.looper.Status().position;
  const std::vector<float> after = rig.Run(longest);
  // `before` began this far in; the first of the 100 frames closed the loop.
  const int64_t began = 99 + 2 * kFade;
  std::vector<float> aligned(before.size());
  for (int64_t p = 0; p < longest; ++p) aligned[static_cast<size_t>((began + p) % longest)] = before[static_cast<size_t>(p)];
  float worst = 0.0f;
  for (int64_t i = 0; i < longest; ++i) {
    worst = std::max(worst, std::fabs(after[static_cast<size_t>(i)] - aligned[static_cast<size_t>((at + i) % longest)]));
  }
  OPENAXE_EXPECT(worst < 1e-6f);
}

// What the whole loop holds, from its top.
std::vector<float> Contents(Rig& rig) {
  const int64_t length = rig.looper.Status().length;
  const Source source = rig.source;
  rig.source = kSilence;
  rig.Run(2 * kFade);
  rig.Run(length - rig.looper.Status().position);
  std::vector<float> loop = rig.Run(length);
  rig.source = source;
  return loop;
}

// A layer plays back on the very sample it was played on, over any number of
// passes, and undo and redo are exact, from any place in the loop.
void TestLayers() {
  std::mt19937 random(7);
  const auto pick = [&](int from, int to) { return from + static_cast<int>(random() % static_cast<unsigned>(to - from)); };
  for (int round = 0; round < 40; ++round) {
    Rig rig;
    rig.block = pick(1, 600);
    const int length = pick(2600, 9000);
    rig.source = Noise;
    rig.Do(C::kRecord);
    rig.Do(C::kRecord, length);
    rig.Run(length + 1);
    std::vector<float> expected = Contents(rig);  // without the last layer, then with it
    for (int layer = 0; layer < 4; ++layer) {
      rig.Run(pick(0, length));
      const int64_t from = rig.looper.Status().position;
      const int64_t played = pick(1000, 2 * length);
      const int64_t start = rig.now;
      rig.Do(C::kOverdub);
      rig.Do(C::kOverdub, static_cast<int>(played));
      rig.Run(played + kFade + 1);
      std::vector<float> with = expected;
      for (int64_t i = 0; i < played + kFade; ++i) {
        const auto smooth = [](double t) { return t >= 1.0 ? 1.0 : t <= 0.0 ? 0.0 : t * t * (3.0 - 2.0 * t); };
        const double gain = i < played ? smooth(static_cast<double>(i + 1) / kFade)
                                       : smooth(static_cast<double>(played + kFade - i - 1) / kFade);
        with[static_cast<size_t>((from + i) % length)] += static_cast<float>(gain * Noise(start + i));
      }
      const std::vector<float> heard = Contents(rig);
      OPENAXE_EXPECT(MaxDiff(heard, with) < 2e-6f);
      rig.Do(C::kUndo);
      OPENAXE_EXPECT(MaxDiff(Contents(rig), expected) < 1e-6f);
      OPENAXE_EXPECT(rig.looper.Status().can_redo && !rig.looper.Status().can_undo);
      if (pick(0, 2) == 0) continue;  // play the next layer over the undone one
      rig.Do(C::kUndo);
      OPENAXE_EXPECT(MaxDiff(Contents(rig), heard) == 0.0f);
      expected = heard;
    }
  }
}

void TestUndoClearAndDiscard() {
  Rig rig;
  rig.source = Noise;
  rig.Do(C::kRecord);
  rig.Do(C::kRecord, 9000);
  rig.Run(9001);
  const std::vector<float> loop = Contents(rig);
  rig.Press(C::kClear);
  OPENAXE_EXPECT(rig.looper.Status().length == 0 && rig.looper.Status().can_undo);
  OPENAXE_EXPECT(Peak(rig.Run(9000)) == 0.0f);
  rig.Press(C::kUndo);
  OPENAXE_EXPECT(rig.State() == S::kStopped);
  rig.Press(C::kPlay);
  OPENAXE_EXPECT(MaxDiff(Contents(rig), loop) < 1e-6f);
  // Undo while layering takes that layer away.
  rig.Press(C::kOverdub);
  rig.Press(C::kUndo);
  OPENAXE_EXPECT(rig.State() == S::kPlaying);
  OPENAXE_EXPECT(MaxDiff(Contents(rig), loop) < 1e-6f);
  // A new recording ends the chance to bring the old loop back.
  rig.Press(C::kClear);
  rig.Press(C::kRecord);
  rig.Press(C::kUndo);
  OPENAXE_EXPECT(rig.State() == S::kEmpty && !rig.looper.Status().can_undo);
}

void TestHalfSpeedAndReverse() {
  Rig rig;
  rig.source = [](int64_t n) { return 0.5f * std::sin(2.0 * 3.14159265358979 * 1000.0 * static_cast<double>(n) / kFs); };
  rig.Do(C::kRecord);
  rig.Do(C::kRecord, 48000);
  rig.Run(48001);
  const std::vector<float> loop = Contents(rig);
  rig.source = kSilence;

  rig.Press(C::kReverse);
  rig.Do(C::kPlay);  // from the top, which is the end when reversed
  const std::vector<float> back = rig.Run(48000);
  float worst = 0.0f;
  for (size_t i = kFade; i < back.size(); ++i) worst = std::max(worst, std::fabs(back[i] - loop[47999 - i]));
  OPENAXE_EXPECT(worst < 1e-6f);
  OPENAXE_EXPECT(rig.looper.Status().reverse);
  rig.Press(C::kOverdub);
  OPENAXE_EXPECT(rig.State() == S::kPlaying);  // no layers while reversed
  rig.Press(C::kReverse);

  rig.Press(C::kHalfSpeed);
  rig.Do(C::kPlay);
  const std::vector<float> slow = rig.Run(96000);
  worst = 0.0f;
  for (size_t i = 2 * kFade; i + 2 * kFade < slow.size(); ++i) {
    const double expected = 0.5 * std::sin(2.0 * 3.14159265358979 * 500.0 * static_cast<double>(i) / kFs);
    worst = std::max(worst, static_cast<float>(std::fabs(slow[i] - expected)));
  }
  OPENAXE_EXPECT(worst < 1e-3f);
  rig.Press(C::kOverdub);
  OPENAXE_EXPECT(rig.State() == S::kPlaying);

  // Back to normal, from an odd half frame too: the very same samples.
  rig.Run(33);
  rig.Press(C::kHalfSpeed);
  OPENAXE_EXPECT(MaxDiff(Contents(rig), loop) == 0.0f);
}

void TestOnce() {
  for (const bool reverse : {false, true}) {
    Rig rig;
    rig.source = Sine;
    rig.Do(C::kRecord);
    rig.Do(C::kStop, 20000);
    rig.Run(24000);
    rig.source = kSilence;
    if (reverse) rig.Press(C::kReverse);
    rig.Press(C::kOnce);
    rig.Do(C::kPlay);
    const std::vector<float> heard = rig.Run(20000);
    OPENAXE_EXPECT(Peak(heard, 19000) > 0.1f);
    OPENAXE_EXPECT(std::fabs(heard.back()) < 1e-3f);
    OPENAXE_EXPECT(rig.State() == S::kStopped);
    OPENAXE_EXPECT(Peak(rig.Run(40000)) == 0.0f);
  }
}

void TestCycle() {
  const auto tap = [](Rig& rig, int after) {
    rig.Do(C::kCyclePress);
    rig.Run(2400);
    rig.Do(C::kCycleRelease);
    rig.Run(after);
  };
  Rig rig;
  tap(rig, 48000);
  OPENAXE_EXPECT(rig.State() == S::kRecording);
  tap(rig, 48000);
  OPENAXE_EXPECT(rig.State() == S::kPlaying);
  tap(rig, 48000);
  OPENAXE_EXPECT(rig.State() == S::kOverdubbing);
  tap(rig, 48000);
  OPENAXE_EXPECT(rig.State() == S::kPlaying);
  // Twice quickly: stop, without the layer the first press began.
  tap(rig, 4800);
  OPENAXE_EXPECT(rig.State() == S::kOverdubbing);
  tap(rig, 48000);
  OPENAXE_EXPECT(rig.State() == S::kStopped && rig.looper.Status().can_redo);
  // From stopped it plays on release...
  rig.Do(C::kCyclePress);
  rig.Run(24000);
  OPENAXE_EXPECT(rig.State() == S::kStopped);
  rig.Do(C::kCycleRelease);
  rig.Run(48000);
  OPENAXE_EXPECT(rig.State() == S::kPlaying);
  // ...so that holding it to clear is silent.
  rig.Press(C::kStop);
  rig.source = kSilence;
  rig.Do(C::kCyclePress);
  OPENAXE_EXPECT(Peak(rig.Run(47999)) == 0.0f);
  OPENAXE_EXPECT(rig.State() == S::kStopped);
  rig.Run(2);
  OPENAXE_EXPECT(rig.State() == S::kEmpty);
  rig.Do(C::kCycleRelease);
  rig.Run(4800);
  OPENAXE_EXPECT(rig.State() == S::kEmpty);
  // Twice quickly from empty: nothing was meant to be recorded.
  tap(rig, 4800);
  tap(rig, 4800);
  OPENAXE_EXPECT(rig.State() == S::kEmpty);
}

// Any presses at any time: the loop never jumps by more than the source itself
// moves, plus what a 10 ms fade adds.
void TestNoClicks() {
  const Source chord = [](int64_t n) {
    double v = 0.0;
    for (const double hz : {110.0, 164.8, 220.0, 277.2, 329.6}) v += 0.15 * std::sin(2.0 * 3.14159265358979 * hz * static_cast<double>(n) / kFs + hz);
    return static_cast<float>(v);
  };
  const C commands[] = {C::kRecord,    C::kPlay,    C::kOverdub, C::kStop,       C::kUndo,        C::kClear,
                        C::kHalfSpeed, C::kReverse, C::kOnce,    C::kCyclePress, C::kCycleRelease};
  for (const Source& source : {Source(Sine), chord}) {
    std::vector<float> dry(48000);
    float loudest = 0.0f;
    for (size_t i = 0; i < dry.size(); ++i) {
      dry[i] = source(static_cast<int64_t>(i));
      loudest = std::max(loudest, std::fabs(dry[i]));
    }
    const float moves = MaxJump(dry, dry[0]);
    std::mt19937 random(11);
    float worst = 0.0f;
    for (int round = 0; round < 60; ++round) {
      Rig rig;
      rig.source = source;
      rig.Do(C::kRecord);
      rig.Do(C::kPlay, 6000 + static_cast<int>(random() % 9000));
      float last = 0.0f;
      const auto listen = [&](const std::vector<float>& heard, float scale) {
        worst = std::max(worst, MaxJump(heard, last) / scale);
        last = heard.empty() ? last : heard.back();
      };
      listen(rig.Run(16000), 1.0f);
      int layers = 1;
      for (int press = 0; press < 40; ++press) {
        const C command = commands[random() % 11];
        if (command == C::kOverdub || command == C::kCyclePress) ++layers;
        rig.Do(command, static_cast<int>(random() % 128));
        // Now and then two presses within one fade.
        listen(rig.Run(random() % 4 == 0 ? 60 : 200 + static_cast<int>(random() % 9000)), 1.0f + static_cast<float>(layers));
      }
    }
    const float fade_adds = 2.0f * loudest * 1.5f / kFade;
    OPENAXE_EXPECT(worst <= moves + fade_adds);
    std::printf("  largest jump %.5f, source moves %.5f\n", static_cast<double>(worst), static_cast<double>(moves));
  }
  // The seam of a loop with one layer is held to the source alone, plus the fade.
  Rig rig;
  rig.source = Sine;
  rig.Do(C::kRecord);
  rig.Do(C::kRecord, 30011);
  rig.Run(30012 + 4 * kFade);
  rig.source = kSilence;
  const std::vector<float> loop = rig.Run(90033);
  const float moves = 0.5f * 2.0f * 3.14159f * 196.0f / 48000.0f;
  OPENAXE_EXPECT(MaxJump(loop, loop[0]) <= moves + 1.0f * 1.5f / kFade);
}

// One hour of playback is still on the sample.
void TestDrift() {
  Rig rig;
  rig.block = 1024;
  rig.source = Noise;
  rig.Do(C::kRecord);
  rig.Do(C::kRecord, 352801);  // 7.35 s
  rig.Run(352801 + 352801);
  rig.source = kSilence;
  std::vector<float> first = rig.Run(352801);
  const int64_t hour = 3600ll * 48000;
  const int64_t passes = hour / 352801 + 1;
  std::vector<float> l(4096, 0.0f), ol(l), orr(l);
  const float* in[2] = {l.data(), l.data()};
  float* out[2] = {ol.data(), orr.data()};
  int64_t left = passes * 352801;
  while (left > 0) {
    const int n = static_cast<int>(std::min<int64_t>(left, 4096));
    rig.looper.Process(in, out, n);
    left -= n;
  }
  OPENAXE_EXPECT(MaxDiff(rig.Run(352801), first) == 0.0f);
}

void TestResetAndMemory() {
  Rig rig;
  rig.source = Noise;
  rig.Do(C::kRecord);
  rig.Do(C::kRecord, 9000);
  rig.Run(9001);
  const std::vector<float> loop = Contents(rig);
  rig.looper.Reset(kFs);
  OPENAXE_EXPECT(rig.State() == S::kStopped && rig.looper.Status().length == 9000);
  rig.Press(C::kPlay);
  OPENAXE_EXPECT(MaxDiff(Contents(rig), loop) < 1e-6f);
  // Cut off while recording or layering: what was played stays, without an edge.
  rig.source = Sine;
  for (const bool layer : {false, true}) {
    rig.Press(C::kClear);
    rig.Do(C::kRecord);
    rig.Run(20000);
    if (layer) {
      rig.Press(C::kOverdub);
      rig.Run(3000);
    }
    rig.looper.Reset(kFs);
    OPENAXE_EXPECT(rig.State() == S::kStopped);
    rig.Press(C::kPlay);
    const std::vector<float> kept = Contents(rig);
    OPENAXE_EXPECT(Peak(kept) > 0.4f);
    OPENAXE_EXPECT(MaxJump(kept, kept.back()) < 0.04f);
  }
  rig.looper.Reset(44100.0);
  OPENAXE_EXPECT(rig.State() == S::kStopped && rig.looper.Status().max_length == 120 * 44100);
  rig.Press(C::kClear);
  rig.looper.Reset(48000.0);
  OPENAXE_EXPECT(rig.State() == S::kEmpty && !rig.looper.Status().can_undo);

  // No memory for a loop: the live signal passes and every press is ignored.
  Rig broke(1e11);
  OPENAXE_EXPECT(broke.looper.Status().max_length == 0);
  broke.source = Noise;
  for (const C command : {C::kRecord, C::kCyclePress, C::kPlay, C::kUndo}) broke.Do(command);
  OPENAXE_EXPECT(Peak(broke.Run(4800)) == 0.0f);
  OPENAXE_EXPECT(broke.State() == S::kEmpty);
}

// Another audio device, at another sample rate: the same loop, stopped, at the same
// pitch and length, with no edge at its seam.
void TestResample() {
  for (const double to : {44100.0, 96000.0, 192000.0}) {
    constexpr int kCycles = 20;
    constexpr int kLength = 48000;
    const auto tone = [](int64_t n, double length) {
      return 0.4f * static_cast<float>(std::sin(2.0 * 3.14159265358979 * kCycles * static_cast<double>(n) / length));
    };
    Rig rig;
    rig.source = [&](int64_t n) { return tone(n, kLength); };
    rig.Do(C::kRecord);
    rig.Do(C::kRecord, kLength);
    rig.Run(kLength + 4 * kBlock);
    rig.source = kSilence;
    rig.Press(C::kOverdub);  // a silent layer, that is taken back
    rig.Press(C::kUndo);
    rig.Press(C::kReverse);
    rig.Press(C::kReverse);
    rig.looper.Reset(to);
    const LooperStatus status = rig.looper.Status();
    OPENAXE_EXPECT(status.state == S::kStopped && status.length == static_cast<int64_t>(to));
    OPENAXE_EXPECT(!status.can_undo && !status.can_redo);
    rig.Do(C::kPlay);
    const std::vector<float> twice = rig.Run(2 * static_cast<int64_t>(to));
    float worst = 0.0f;
    for (size_t i = static_cast<size_t>(to / 50.0); i < twice.size(); ++i) {
      worst = std::max(worst, std::fabs(twice[i] - tone(static_cast<int64_t>(i), to)));
    }
    OPENAXE_EXPECT(worst < 2e-4f);
  }
}

using T = openaxe::dsp::LoopTransfer;

// The loop as it would be saved, read in pieces with `between` called after each.
std::vector<float> ReadOut(Rig& rig, const std::function<void(int)>& between = [](int) {}) {
  const int length = rig.looper.Transfer(T::kReadBegin, 0, nullptr, 0);
  std::vector<float> audio(static_cast<size_t>(std::max(length, 0)) * 2);
  for (int at = 0, piece = 0; at < length; at += 1000, ++piece) {
    const int frames = std::min(1000, length - at);
    if (rig.looper.Transfer(T::kRead, at, &audio[2 * static_cast<size_t>(at)], frames) != frames) return {};
    between(piece);
  }
  return audio;
}

int LoadIn(Rig& rig, std::vector<float> audio) {
  const int length = static_cast<int>(audio.size() / 2);
  int begun = rig.looper.Transfer(T::kLoadBegin, 0, nullptr, length);
  for (int tries = 0; begun == openaxe::dsp::kLoopTransferBusy && tries < 10; ++tries) {
    rig.Run(kBlock);
    begun = rig.looper.Transfer(T::kLoadBegin, 0, nullptr, length);
  }
  if (begun != 1) return begun;
  for (int at = 0; at < length; at += 1000) {
    rig.looper.Transfer(T::kLoadWrite, at, &audio[2 * static_cast<size_t>(at)], std::min(1000, length - at));
    rig.Run(kBlock);
  }
  return rig.looper.Transfer(T::kLoadEnd, 0, nullptr, 0);
}

// Issue #717: what is saved is the loop as it was when Save was pressed.
void TestSave() {
  Rig rig;
  OPENAXE_EXPECT(ReadOut(rig).empty() && !rig.looper.Status().unsaved);
  rig.source = Noise;
  rig.Do(C::kRecord);
  rig.Run(5000);
  OPENAXE_EXPECT(ReadOut(rig).empty() && rig.looper.Status().unsaved);  // not closed yet
  rig.Do(C::kRecord);
  rig.Run(1);
  OPENAXE_EXPECT(rig.looper.Transfer(T::kReadBegin, 0, nullptr, 0) == openaxe::dsp::kLoopTransferBusy);
  rig.Run(9999);
  const std::vector<float> first = ReadOut(rig);
  OPENAXE_EXPECT(first.size() == 10000);
  OPENAXE_EXPECT(first[2 * 3000] == Noise(3000) && first[2 * 3000 + 1] == -Noise(3000));
  rig.looper.Transfer(T::kReadEnd, 0, nullptr, 0);  // an export
  OPENAXE_EXPECT(rig.looper.Status().unsaved);
  rig.looper.Transfer(T::kReadEnd, 1, nullptr, 0);
  OPENAXE_EXPECT(!rig.looper.Status().unsaved);

  // A layer that starts, ends, is undone and brought back meanwhile is not in it.
  const std::vector<float> during = ReadOut(rig, [&](int piece) {
    if (piece == 0) rig.Do(C::kOverdub);
    if (piece == 2) rig.Do(C::kPlay);
    if (piece == 3) rig.Do(C::kUndo);
    rig.Run(1500);
  });
  OPENAXE_EXPECT(during == first);
  OPENAXE_EXPECT(!rig.looper.Status().unsaved);  // undone: the saved loop again
  rig.Press(C::kUndo);
  OPENAXE_EXPECT(rig.looper.Status().unsaved);
  const std::vector<float> layered = ReadOut(rig);
  OPENAXE_EXPECT(layered.size() == first.size() && layered != first);
  // Started during a layer: without it.
  rig.Press(C::kOverdub);
  OPENAXE_EXPECT(ReadOut(rig, [&](int) { rig.Run(700); }) == layered);
  rig.looper.Transfer(T::kReadEnd, 1, nullptr, 0);
  OPENAXE_EXPECT(rig.looper.Status().unsaved);
  rig.Press(C::kUndo);
  OPENAXE_EXPECT(!rig.looper.Status().unsaved);
  // Over an undone layer, and with the read taken from either side of it.
  OPENAXE_EXPECT(ReadOut(rig, [&](int piece) {
                   if (piece == 0) rig.Do(C::kOverdub);
                   rig.Run(700);
                 }) == layered);
  // A second layer takes the memory the read depends on: it ends, never mixes.
  rig.Press(C::kPlay);
  OPENAXE_EXPECT(ReadOut(rig, [&](int piece) {
                   if (piece == 0 || piece == 2) rig.Do(C::kOverdub);
                   if (piece == 1) rig.Do(C::kPlay);
                   rig.Run(2000);
                 }).empty());
  rig.Press(C::kPlay);
  OPENAXE_EXPECT(ReadOut(rig, [&](int piece) {
                   if (piece == 0) rig.Do(C::kClear);
                   if (piece == 1) rig.Do(C::kRecord);
                   rig.Run(600);
                 }).empty());
}

void TestLoad() {
  Rig rig;
  rig.source = Noise;
  rig.Do(C::kRecord);
  rig.Do(C::kRecord, 30011);
  rig.Run(31000);
  const std::vector<float> saved = ReadOut(rig);
  rig.Press(C::kOverdub);
  rig.source = kSilence;
  rig.Press(C::kHalfSpeed);

  // Loading fades out what plays, and nothing but Clear does anything until it is there.
  const std::vector<float> before = rig.Run(1);
  std::vector<float> tail;
  OPENAXE_EXPECT(rig.looper.Transfer(T::kLoadBegin, 0, nullptr, 30011) == openaxe::dsp::kLoopTransferBusy);
  tail = rig.Run(2 * kFade);
  OPENAXE_EXPECT(Peak(std::vector<float>(tail.begin(), tail.begin() + 100)) > 0.05f && tail.back() == 0.0f);
  rig.Press(C::kRecord);
  OPENAXE_EXPECT(rig.State() == S::kEmpty);
  OPENAXE_EXPECT(LoadIn(rig, saved) == 1);
  LooperStatus status = rig.looper.Status();
  OPENAXE_EXPECT(status.state == S::kStopped && status.length == 30011 && status.position == 0);
  OPENAXE_EXPECT(!status.unsaved && !status.half_speed && !status.can_undo && !status.can_redo);
  OPENAXE_EXPECT(ReadOut(rig) == saved);  // to the last bit
  rig.Do(C::kPlay);
  const std::vector<float> heard = rig.Run(2 * 30011);
  float worst = 0.0f;
  for (size_t i = kFade; i < heard.size(); ++i) worst = std::max(worst, std::fabs(heard[i] - saved[2 * (i % 30011)]));
  OPENAXE_EXPECT(worst < 1e-6f);
  OPENAXE_EXPECT(rig.looper.PlaysStereo());

  // A mono loop stays mono; a layer on a loaded loop can be undone to exactly it.
  std::vector<float> mono(saved);
  for (size_t i = 0; i < mono.size(); i += 2) mono[i + 1] = mono[i];
  OPENAXE_EXPECT(LoadIn(rig, mono) == 1);
  rig.Press(C::kPlay);
  OPENAXE_EXPECT(!rig.looper.PlaysStereo());
  rig.source = Noise;
  rig.Press(C::kOverdub);
  OPENAXE_EXPECT(rig.looper.Status().unsaved);
  rig.Press(C::kUndo);
  OPENAXE_EXPECT(ReadOut(rig) == mono && !rig.looper.Status().unsaved);

  // Given up, by Clear or by the one who loads.
  for (const bool clear : {true, false}) {
    rig.looper.Transfer(T::kLoadBegin, 1, nullptr, 9000);
    if (clear) {
      rig.Press(C::kClear);
    } else {
      rig.looper.Transfer(T::kLoadCancel, 0, nullptr, 0);
    }
    OPENAXE_EXPECT(rig.looper.Transfer(T::kLoadWrite, 0, mono.data(), 100) == 0);
    OPENAXE_EXPECT(rig.looper.Transfer(T::kLoadEnd, 0, nullptr, 0) == 0);
    rig.Press(C::kRecord);
    OPENAXE_EXPECT(rig.State() == S::kRecording);
  }
  // Too short, too long and out of bounds.
  OPENAXE_EXPECT(rig.looper.Transfer(T::kLoadBegin, 1, nullptr, 100) == 0);
  OPENAXE_EXPECT(rig.looper.Transfer(T::kLoadBegin, 1, nullptr, 120 * 48000 + 1) == 0);
  OPENAXE_EXPECT(rig.State() == S::kRecording);
  OPENAXE_EXPECT(rig.looper.Transfer(T::kLoadBegin, 1, nullptr, 9000) == 1);
  OPENAXE_EXPECT(rig.looper.Transfer(T::kLoadWrite, 8950, mono.data(), 100) == 0);
  OPENAXE_EXPECT(rig.looper.Transfer(T::kLoadWrite, -1, mono.data(), 100) == 0);
}

// In pieces, the resampled loop is the same as in one go.
void TestResamplePieces() {
  std::vector<float> loop(2 * 9600);
  for (size_t i = 0; i < loop.size(); ++i) loop[i] = Noise(static_cast<int64_t>(i));
  std::vector<float> whole(2 * 8820), pieces(whole.size());
  openaxe_loop_resample(loop.data(), 9600, 8820, 0, whole.data(), 8820);
  for (int at = 0; at < 8820; at += 500) {
    openaxe_loop_resample(loop.data(), 9600, 8820, at, &pieces[2 * static_cast<size_t>(at)], std::min(500, 8820 - at));
  }
  OPENAXE_EXPECT(whole == pieces && Peak(whole) > 0.1f);
}

void TestRealtime() {
  Rig rig;
  float l[kBlock] = {}, r[kBlock] = {}, ol[kBlock], orr[kBlock];
  const float* in[2] = {l, r};
  float* out[2] = {ol, orr};
  std::mt19937 random(3);
  g_allocs = 0;
  g_count_allocs = true;
  for (int i = 0; i < 40000; ++i) {
    if (random() % 40 == 0) rig.looper.Command(static_cast<int>(random() % 128), static_cast<C>(random() % 11));
    rig.looper.Process(in, out, kBlock);
  }
  static float audio[2 * 4096];
  rig.looper.Transfer(T::kLoadBegin, 1, nullptr, 4096);
  rig.looper.Transfer(T::kLoadWrite, 0, audio, 4096);
  rig.looper.Transfer(T::kLoadEnd, 0, nullptr, 0);
  rig.looper.Transfer(T::kReadBegin, 0, nullptr, 0);
  OPENAXE_EXPECT(rig.looper.Transfer(T::kRead, 0, audio, 4096) == 4096);
  g_count_allocs = false;
  OPENAXE_EXPECT(g_allocs.load() == 0);
}

// ── Tempo sync (issue #718) ─────────────────────────────────────────────

constexpr int kSyncParam = 1;
constexpr int kCountInParam = 2;

// A Looper with Sync on and the metronome whose bar it follows.
struct SyncRig {
  openaxe::core::Metronome metronome;
  Looper looper;
  int64_t now = 0;
  int block = kBlock;
  Source source = Noise;
  double fs;
  std::vector<int64_t> beats, bars;  // where a click started; a bar's is higher
  std::vector<float> heard;          // the loop alone
  std::function<void()> before_block = [] {};

  SyncRig(double rate, float bpm, int numerator = 4, int denominator = 4, float count_in = 1.0f) : fs(rate) {
    metronome.SetVolume(1.0f);
    Tempo(bpm, numerator, denominator);
    metronome.Reset(fs);
    looper.Reset(fs);
    looper.SetParam(kSyncParam, 1.0f);
    looper.SetParam(kCountInParam, count_in);
  }
  void Tempo(float bpm, int numerator = 4, int denominator = 4) {
    metronome.SetBpm(bpm);
    metronome.SetTimeSignature(numerator, denominator);
  }
  void Run(int64_t frames) {
    std::vector<float> l(static_cast<size_t>(block)), ol(l), orr(l), click(l);
    while (frames > 0) {
      const int n = static_cast<int>(std::min<int64_t>(frames, block));
      for (int i = 0; i < n; ++i) l[static_cast<size_t>(i)] = source(now + i);
      const float* in[2] = {l.data(), l.data()};
      float* out[2] = {ol.data(), orr.data()};
      before_block();
      looper.SetClock(&metronome.Clock());
      looper.Process(in, out, n);
      metronome.Render(click.data(), nullptr, n);
      for (int i = 0; i < n; ++i) {
        const auto k = static_cast<size_t>(i);
        heard.push_back(ol[k] - l[k]);
        Listen(now + i, click[k]);
      }
      now += n;
      frames -= n;
    }
  }
  void RunTo(int64_t frame) { Run(frame - now); }
  void Do(C command, int offset = 0) { looper.Command(offset, command); }
  LooperStatus Status() const { return looper.Status(); }

 private:
  // A click starts on a zero, so its first frame that sounds is the one after.
  float last_ = 0.0f;
  int quiet_ = 1000;
  void Listen(int64_t at, float v) {
    if (v != 0.0f && quiet_ > 20) {
      beats.push_back(at - 1);
      // The first step of the sine says how high the click is.
      const double step = std::sin(2.0 * 3.14159265358979 * 1250.0 / fs) * 2.0 / std::max(1, static_cast<int>(0.002f * fs));
      if (v > step) bars.push_back(at - 1);
    }
    quiet_ = v == 0.0f ? quiet_ + 1 : 0;
    last_ = v;
  }
};

double BarFrames(double fs, double bpm, int numerator, int denominator) {
  return fs * 60.0 / bpm * 4.0 / denominator * numerator;
}

// The count-in, the start and the length, with nothing playing, at every rate.
void TestSyncRecord() {
  for (const double fs : {44100.0, 48000.0, 96000.0}) {
    for (const auto& [bpm, num, den] : {std::tuple{120.0f, 4, 4}, {97.0f, 4, 4}, {143.0f, 3, 4}, {88.0f, 7, 8}}) {
      for (const float count_in : {0.0f, 1.0f, 2.0f}) {
        SyncRig rig(fs, bpm, num, den, count_in);
        const double bar = BarFrames(fs, bpm, num, den);
        rig.Run(1000);
        const int64_t press = rig.now + 37;
        rig.Do(C::kRecord, 37);
        rig.Run(256);
        const int beats_in = static_cast<int>(count_in) * num;
        OPENAXE_EXPECT(rig.Status().state == (beats_in > 0 ? S::kArmed : S::kRecording));
        OPENAXE_EXPECT(rig.Status().beats_left == beats_in);
        // Two bars and a third: too late, so it is cut to two.
        const int64_t start = press + static_cast<int64_t>(std::ceil(count_in * bar - 0.01));
        const int64_t late = start + static_cast<int64_t>(2.3 * bar);
        rig.RunTo(late);
        OPENAXE_EXPECT(rig.Status().state == S::kRecording && rig.Status().beats_left == 0);
        OPENAXE_EXPECT(static_cast<int>(rig.beats.size()) == beats_in);
        for (size_t i = 0; i < rig.beats.size(); ++i) {
          OPENAXE_EXPECT(std::fabs(static_cast<double>(rig.beats[i] - press) - static_cast<double>(i) * bar / num) <= 1.0);
        }
        rig.Do(C::kRecord);
        rig.Run(4 * kFade);
        const LooperStatus s = rig.Status();
        OPENAXE_EXPECT(s.state == S::kPlaying && s.bars == 2 && s.beats == num && s.beat_unit == den && !s.off_grid);
        OPENAXE_EXPECT(std::fabs(static_cast<double>(s.length) - 2.0 * bar) <= 1.0);
        // It joins where it would be had it been cut in time, and plays what was recorded.
        rig.RunTo(late + s.length);
        float worst = 0.0f;
        const int fade = static_cast<int>(0.01 * fs) + 1;
        for (int64_t at = late + fade; at < rig.now; ++at) {
          const int64_t into = (at - start) % s.length;
          if (into < fade) continue;
          worst = std::max(worst, std::fabs(rig.heard[static_cast<size_t>(at)] - Noise(start + into)));
        }
        OPENAXE_EXPECT(worst < 1e-6f);
      }
    }
  }
}

// Closed before the bar line: it records on to it, and a second press changes what follows.
void TestSyncClose() {
  const int64_t bar = 96000;
  const auto recorded_for = [&](int64_t frames, std::vector<C> presses) {
    auto made = std::make_unique<SyncRig>(kFs, 120.0f, 4, 4, 0.0f);
    SyncRig& rig = *made;
    rig.Do(C::kRecord);
    rig.Run(frames);
    for (const C c : presses) {
      rig.Do(c);
      rig.Run(1);
    }
    return made;
  };
  {
    const auto made = recorded_for(bar + 60000, {C::kPlay});
    SyncRig& rig = *made;
    OPENAXE_EXPECT(rig.Status().state == S::kRecording && rig.Status().beats_left == 2);
    rig.RunTo(2 * bar);
    OPENAXE_EXPECT(rig.Status().state == S::kPlaying && rig.Status().length == 2 * bar);
    OPENAXE_EXPECT(rig.Status().position == 0);
  }
  {
    const auto made = recorded_for(bar + 60000, {C::kRecord, C::kStop});
    SyncRig& rig = *made;
    rig.RunTo(2 * bar + 1);
    OPENAXE_EXPECT(rig.Status().state == S::kStopped && rig.Status().length == 2 * bar);
  }
  {
    const auto made = recorded_for(bar + 60000, {C::kOverdub});
    SyncRig& rig = *made;
    rig.RunTo(2 * bar + 1);
    OPENAXE_EXPECT(rig.Status().state == S::kOverdubbing && rig.Status().length == 2 * bar);
  }
  {
    // At least a bar, however soon it is closed.
    const auto made = recorded_for(3000, {C::kRecord});
    SyncRig& rig = *made;
    rig.RunTo(bar);
    OPENAXE_EXPECT(rig.Status().state == S::kPlaying && rig.Status().length == bar);
  }
  {
    const auto made = recorded_for(bar + 60000, {C::kRecord, C::kUndo});
    SyncRig& rig = *made;
    OPENAXE_EXPECT(rig.Status().state == S::kEmpty && rig.Status().beats_left == 0);
  }
  {
    // The Cycle switch: a press closes, a second at once stops.
    const auto made = recorded_for(bar + 60000, {C::kCyclePress, C::kCycleRelease, C::kCyclePress});
    SyncRig& rig = *made;
    rig.RunTo(2 * bar + 1);
    OPENAXE_EXPECT(rig.Status().state == S::kStopped && rig.Status().bars == 2);
  }
  // Cut at every distance from the bar line without a jump.
  for (const int late : {0, 1, 100, 479, 480, 481, 5000, 40000}) {
    SyncRig rig(kFs, 120.0f, 4, 4, 0.0f);
    rig.source = Sine;
    rig.Do(C::kRecord);
    rig.Run(bar + late);
    rig.Do(C::kRecord);
    rig.Run(3 * bar);
    OPENAXE_EXPECT(rig.Status().length == bar);
    OPENAXE_EXPECT(MaxJump(rig.heard) < 0.03f);
  }
}

// Whatever cancels a start at the bar, and what it leaves.
void TestSyncCancel() {
  for (const C cancel : {C::kStop, C::kUndo, C::kClear}) {
    SyncRig rig(kFs, 120.0f);
    rig.Do(C::kRecord);
    rig.Run(30000);
    rig.Do(C::kRecord);  // pressed again: still waiting
    rig.Run(128);
    OPENAXE_EXPECT(rig.Status().state == S::kArmed && rig.Status().beats_left == 3);
    rig.Do(cancel);
    rig.Run(200000);
    OPENAXE_EXPECT(rig.Status().state == S::kEmpty && rig.Status().beats_left == 0);
    OPENAXE_EXPECT(rig.beats.size() == 2);
  }
  {
    // A cleared loop can still be brought back.
    SyncRig rig(kFs, 120.0f, 4, 4, 0.0f);
    rig.Do(C::kRecord);
    rig.Run(96000);
    for (const C c : {C::kStop, C::kClear}) {
      rig.Do(c);
      rig.Run(2000);
    }
    rig.looper.SetParam(kCountInParam, 1.0f);
    for (const C c : {C::kRecord, C::kUndo, C::kUndo}) {
      rig.Do(c);
      rig.Run(2000);
    }
    OPENAXE_EXPECT(rig.Status().state == S::kStopped && rig.Status().length == 96000 && rig.Status().bars == 1);
  }
  {
    SyncRig rig(kFs, 120.0f);  // Cycle twice: never mind
    for (int i = 0; i < 2; ++i) {
      rig.Do(C::kCyclePress);
      rig.Do(C::kCycleRelease, 64);
      rig.Run(6000);
    }
    OPENAXE_EXPECT(rig.Status().state == S::kEmpty);
    rig.Run(24000);
    rig.Do(C::kCyclePress);  // held
    rig.Run(60000);
    OPENAXE_EXPECT(rig.Status().state == S::kEmpty);
  }
}

// With the metronome on, everything starts on its bar and stays there.
void TestSyncMetronome() {
  for (const float bpm : {120.0f, 97.0f, 131.0f}) {
    const double bar = BarFrames(kFs, bpm, 4, 4);
    SyncRig rig(kFs, bpm);
    rig.metronome.SetEnabled(true);
    rig.Run(static_cast<int64_t>(0.6 * bar));
    rig.Do(C::kRecord);
    // The rest of this bar, a whole one, then the recording.
    rig.RunTo(static_cast<int64_t>(1.9 * bar));
    OPENAXE_EXPECT(rig.Status().state == S::kArmed && rig.Status().beats_left == 1);
    rig.RunTo(static_cast<int64_t>(2.9 * bar));
    OPENAXE_EXPECT(rig.Status().state == S::kRecording);
    rig.Do(C::kRecord);
    rig.RunTo(static_cast<int64_t>(3.5 * bar));
    OPENAXE_EXPECT(rig.Status().state == S::kPlaying && rig.Status().bars == 1);
    // An hour on, the clicks are still where the loop starts.
    rig.source = kSilence;
    rig.block = 4096;
    rig.Run(static_cast<int64_t>(400 * bar));
    const LooperStatus s = rig.Status();
    int64_t off = (rig.now - s.position - rig.bars.back()) % s.length;
    off = std::min(std::llabs(off), s.length - std::llabs(off));
    OPENAXE_EXPECT(off <= 1);
    OPENAXE_EXPECT(!s.off_grid);
  }
}

// Play waits for the bar line, unless it was only just missed.
void TestSyncPlay() {
  const int64_t bar = 96000;
  SyncRig rig(kFs, 120.0f, 4, 4, 0.0f);
  rig.metronome.SetEnabled(true);
  rig.Run(128);
  rig.Do(C::kRecord);
  rig.RunTo(2 * bar);
  rig.Do(C::kStop);
  rig.Run(5000);
  OPENAXE_EXPECT(rig.Status().state == S::kStopped && rig.Status().length == bar);
  rig.RunTo(2 * bar + 20000);
  rig.Do(C::kPlay);
  rig.RunTo(3 * bar - 128);
  OPENAXE_EXPECT(rig.Status().state == S::kArmed && rig.Status().beats_left == 1);
  rig.RunTo(3 * bar + 1);
  OPENAXE_EXPECT(rig.Status().state == S::kPlaying && rig.Status().position == 1);
  // A restart in the middle keeps playing until then.
  rig.RunTo(3 * bar + 30000);
  rig.Do(C::kPlay);
  rig.Run(256);
  OPENAXE_EXPECT(rig.Status().state == S::kPlaying && rig.Status().beats_left == 3);
  rig.Do(C::kStop);
  rig.Run(2 * bar);
  OPENAXE_EXPECT(rig.Status().state == S::kStopped);
  // 50 ms late: it joins as if it had been in time, in reverse and at half speed too.
  const int64_t line = (rig.now / bar + 1) * bar;
  rig.RunTo(line + 2400);
  rig.Do(C::kPlay);
  rig.Run(600);
  OPENAXE_EXPECT(rig.Status().state == S::kPlaying && rig.Status().position == 3000);
  rig.Do(C::kHalfSpeed);
  rig.Do(C::kStop);
  rig.RunTo(line + bar + 2400);
  rig.Do(C::kPlay);
  rig.Run(600);
  OPENAXE_EXPECT(rig.Status().position == 1500);
  rig.Do(C::kHalfSpeed);
  rig.Do(C::kReverse);
  rig.Do(C::kStop);
  rig.RunTo(line + 2 * bar + 2400);
  rig.Do(C::kPlay);
  rig.Run(600);
  OPENAXE_EXPECT(rig.Status().position == bar - 1 - 3000);
  rig.Do(C::kReverse);
  rig.Do(C::kStop);
  rig.Run(20000);
  rig.Do(C::kOverdub);
  rig.RunTo(line + 3 * bar + 128);
  OPENAXE_EXPECT(rig.Status().state == S::kOverdubbing);
}

// A metronome turned on while a loop plays joins it; without one Play does not wait.
void TestSyncMetronomeJoins() {
  SyncRig rig(kFs, 120.0f, 4, 4, 0.0f);
  rig.Do(C::kRecord);
  rig.RunTo(96000);
  rig.Do(C::kStop);
  rig.Run(33333);
  rig.Do(C::kPlay);
  const int64_t top = rig.now;
  rig.Run(50000);
  OPENAXE_EXPECT(rig.beats.empty());
  rig.metronome.SetEnabled(true);
  rig.Run(200000);
  OPENAXE_EXPECT(!rig.beats.empty() && (rig.beats[0] - top) % 24000 == 0);
  OPENAXE_EXPECT(!rig.bars.empty() && (rig.bars[0] - top) % 96000 == 0);
  // On its own it starts at once, as ever.
  SyncRig alone(kFs, 120.0f);
  alone.Run(777);
  alone.metronome.SetEnabled(true);
  alone.Run(1000);
  OPENAXE_EXPECT(alone.beats.size() == 1 && alone.beats[0] == 777);
}

void TestSyncTempoChange() {
  SyncRig rig(kFs, 120.0f, 4, 4, 0.0f);
  rig.Do(C::kRecord);
  rig.RunTo(192000);
  rig.Do(C::kPlay);
  rig.Run(5000);
  for (const auto& [bpm, num, off] : {std::tuple{121.0f, 4, true}, {120.0f, 3, true}, {240.0f, 4, true}, {120.0f, 4, false}}) {
    rig.Tempo(bpm, num);
    rig.Run(5000);
    const LooperStatus s = rig.Status();
    OPENAXE_EXPECT(s.length == 192000 && s.bars == 2 && s.beats == 4 && s.off_grid == off && s.state == S::kPlaying);
  }
  // Without Sync there is no grid to be off.
  rig.Tempo(90.0f);
  rig.looper.SetParam(kSyncParam, 0.0f);
  rig.Run(5000);
  OPENAXE_EXPECT(!rig.Status().off_grid);
  // Changed while recording: the length is that of the tempo it began at.
  SyncRig during(kFs, 120.0f, 4, 4, 0.0f);
  during.Do(C::kRecord);
  during.Run(50000);
  during.Tempo(100.0f);
  during.RunTo(200000);
  during.Do(C::kRecord);
  during.Run(1000);
  OPENAXE_EXPECT(during.Status().length == 192000 && during.Status().off_grid);
}

void TestSyncOff() {
  SyncRig rig(kFs, 120.0f);
  rig.metronome.SetEnabled(true);
  rig.looper.SetParam(kSyncParam, 0.0f);
  rig.Run(1000);
  rig.Do(C::kRecord, 7);
  rig.Run(50000);
  rig.Do(C::kRecord, 9);
  rig.Run(1000);
  const LooperStatus s = rig.Status();
  OPENAXE_EXPECT(s.state == S::kPlaying && s.length == 50002 && s.bars == 0 && !s.off_grid);
}

// The longest loop is a whole number of bars; a bar longer than that is not one.
void TestSyncLongest() {
  SyncRig rig(kFs, 97.0f, 4, 4, 0.0f);
  rig.block = 1024;
  rig.source = kSilence;
  rig.Do(C::kRecord);
  rig.Run(static_cast<int64_t>(121 * kFs));
  const double bar = BarFrames(kFs, 97.0, 4, 4);
  const LooperStatus s = rig.Status();
  OPENAXE_EXPECT(s.state == S::kPlaying && s.bars == 48);
  OPENAXE_EXPECT(std::fabs(static_cast<double>(s.length) - 48 * bar) <= 1.0);
  SyncRig free(kFs, 30.0f, 64, 1);
  free.Do(C::kRecord);
  free.Run(20000);
  OPENAXE_EXPECT(free.Status().state == S::kRecording);
  free.Do(C::kRecord);
  free.Run(1000);
  OPENAXE_EXPECT(free.Status().length == 20000 && free.Status().bars == 0);
}

// A loop from the library knows its bars; one whose rate changes keeps them.
void TestSyncLoaded() {
  SyncRig rig(kFs, 120.0f);
  std::vector<float> audio(2 * 96000, 0.1f);
  rig.looper.Transfer(T::kLoadBegin, 1, nullptr, 96000);
  rig.looper.Transfer(T::kLoadWrite, 0, audio.data(), 96000);
  rig.looper.Transfer(T::kLoadEnd, 1, nullptr, 4 * 256 + 4);
  rig.Run(1000);
  LooperStatus s = rig.Status();
  OPENAXE_EXPECT(s.bars == 1 && s.beats == 4 && s.beat_unit == 4 && !s.off_grid);
  rig.Tempo(110.0f);
  rig.Run(1000);
  OPENAXE_EXPECT(rig.Status().off_grid);
  rig.Tempo(120.0f);
  rig.looper.Reset(44100.0);
  rig.metronome.Reset(44100.0);
  rig.Run(1000);
  s = rig.Status();
  OPENAXE_EXPECT(s.length == 88200 && s.bars == 1 && !s.off_grid);
}

// A plugin's host: its bar while it plays, its tempo and a count-in while it does not.
void TestSyncHost() {
  constexpr double kBpm = 97.0;
  const double quarter = kFs * 60.0 / kBpm;
  const auto host = [&](SyncRig& rig, bool& playing, int64_t& song) {
    rig.before_block = [&] {
      // A song that started with two bars of 3/4, then 4/4 from quarter 6; as a host
      // tells it, in single precision and with its own rounding.
      const double q = static_cast<double>(song) / quarter;
      const double bar = q < 6.0 ? std::floor(q / 3.0) * 3.0 : 6.0 + std::floor((q - 6.0) / 4.0) * 4.0;
      rig.metronome.SetHost(playing, kBpm, q < 6.0 ? 3 : 4, 4, static_cast<float>(q), bar);
      if (playing) song += rig.block;
    };
  };
  {
    SyncRig rig(kFs, 200.0f);  // the app's own tempo is not used
    bool playing = true;
    int64_t song = 0;
    host(rig, playing, song);
    rig.RunTo(static_cast<int64_t>(7 * quarter) / kBlock * kBlock);
    rig.Do(C::kRecord);
    rig.Run(kBlock);
    // No count-in on top of the song: the next bar line, at quarter 10.
    OPENAXE_EXPECT(rig.Status().state == S::kArmed && rig.Status().beats_left == 3);
    rig.RunTo(static_cast<int64_t>(17.5 * quarter) / kBlock * kBlock);
    rig.Do(C::kRecord);
    rig.RunTo(static_cast<int64_t>(20 * quarter) / kBlock * kBlock);
    const LooperStatus s = rig.Status();
    OPENAXE_EXPECT(s.state == S::kPlaying && s.bars == 2 && s.beats == 4 && !s.off_grid);
    OPENAXE_EXPECT(std::fabs(static_cast<double>(s.length) - 8 * quarter) <= 1.0);
    OPENAXE_EXPECT(std::fabs(static_cast<double>(rig.now - s.position) - 18 * quarter) <= 2.0);
    OPENAXE_EXPECT(rig.beats.empty());
    // The host stops, and the loop plays on. Then Play need not wait for a bar.
    playing = false;
    rig.Run(50 * kBlock);
    OPENAXE_EXPECT(rig.Status().state == S::kPlaying);
    rig.Do(C::kPlay);
    rig.Run(kBlock);
    OPENAXE_EXPECT(rig.Status().position == kBlock);
  }
  {
    SyncRig rig(kFs, 200.0f);
    bool playing = false;
    int64_t song = static_cast<int64_t>(8 * quarter);
    host(rig, playing, song);
    rig.Run(1024);
    rig.Do(C::kRecord);
    rig.RunTo(1024 + static_cast<int64_t>(4.5 * quarter));
    OPENAXE_EXPECT(rig.Status().state == S::kRecording && rig.beats.size() == 4);
    OPENAXE_EXPECT(std::fabs(static_cast<double>(rig.beats.back()) - 1024 - 3 * quarter) <= 1.0);
    OPENAXE_EXPECT(std::fabs(static_cast<double>(rig.now - rig.Status().length) - 1024 - 4 * quarter) <= 1.0);
  }
  {
    // Stopped while waiting: it still starts where the bar would have been.
    SyncRig rig(kFs, 200.0f);
    bool playing = true;
    int64_t song = static_cast<int64_t>(6 * quarter);
    host(rig, playing, song);
    rig.Run(kBlock);
    rig.Run(100 * kBlock);
    rig.Do(C::kRecord);
    rig.Run(kBlock);
    playing = false;
    rig.Run(static_cast<int64_t>(4.2 * quarter));
    OPENAXE_EXPECT(rig.Status().state == S::kRecording);
  }
  {
    // Every bar line is passed once, wherever it falls in a buffer.
    openaxe::core::Metronome metronome;
    metronome.Reset(kFs);
    int lines = 0;
    for (int64_t at = 0; at < static_cast<int64_t>(400.5 * quarter); at += 64) {
      const double q = static_cast<double>(at) / quarter;
      metronome.SetHost(true, kBpm, 4, 4, static_cast<float>(q), 4.0 * std::floor(q / 4.0));
      if (metronome.Clock().BarLine(0) < 64) ++lines;
      metronome.Render(nullptr, nullptr, 64);
    }
    OPENAXE_EXPECT(lines == 101);
  }
}

void TestSyncRealtime() {
  SyncRig rig(kFs, 250.0f, 1, 8);
  float l[kBlock] = {}, ol[kBlock], orr[kBlock];
  const float* in[2] = {l, l};
  float* out[2] = {ol, orr};
  std::mt19937 random(5);
  g_allocs = 0;
  g_count_allocs = true;
  for (int i = 0; i < 60000; ++i) {
    if (random() % 40 == 0) rig.Do(static_cast<C>(random() % 11), static_cast<int>(random() % 128));
    if (random() % 300 == 0) rig.metronome.SetEnabled(random() % 2 == 0);
    if (random() % 500 == 0) rig.looper.SetParam(kSyncParam, static_cast<float>(random() % 2));
    if (random() % 500 == 0) rig.Tempo(static_cast<float>(30 + random() % 270), 1 + static_cast<int>(random() % 7), 8);
    rig.looper.SetClock(random() % 1000 == 0 ? nullptr : &rig.metronome.Clock());
    rig.looper.Process(in, out, kBlock);
    rig.metronome.Render(nullptr, nullptr, kBlock);
    const LooperStatus s = rig.Status();
    if (s.length > s.max_length || s.position > s.length || s.beats_left < 0) {
      OPENAXE_EXPECT(false);
      break;
    }
  }
  g_count_allocs = false;
  OPENAXE_EXPECT(g_allocs.load() == 0);
}

// ── In the engine ───────────────────────────────────────────────────────

using openaxe::engine::AudioEngine;
using openaxe::engine::BlockId;
using openaxe::engine::kInRailId;
using openaxe::engine::kInvalidBlockId;
using openaxe::engine::kOutRailId;
using openaxe::graph::BlockKind;

struct EngineRig {
  AudioEngine engine;
  BlockId looper;
  int64_t now = 0;
  Source source = Noise;
  EngineRig() {
    engine.Reset(kFs, kBlock);
    looper = engine.AddBlock(BlockKind::kLooper, 0, 0);
    engine.Connect(kInRailId, 0, looper, 0);
    engine.Connect(looper, 0, kOutRailId, 0);
  }
  std::vector<float> Run(int buffers) {
    std::vector<float> heard;
    for (int b = 0; b < buffers; ++b) {
      float in[kBlock], l[kBlock], r[kBlock];
      for (int i = 0; i < kBlock; ++i) in[i] = source(now + i);
      const float* ins[1] = {in};
      float* outs[2] = {l, r};
      engine.Process(ins, 1, outs, 2, kBlock);
      heard.insert(heard.end(), l, l + kBlock);
      now += kBlock;
    }
    return heard;
  }
  int32_t Field(int index) {
    int32_t fields[openaxe::engine::kLooperStatusFieldCount] = {};
    OPENAXE_EXPECT(engine.GetLooperStatus(fields, openaxe::engine::kLooperStatusFieldCount));
    return fields[index];
  }
};

void TestEngineOnePerRig() {
  AudioEngine engine;
  engine.Reset(kFs, kBlock);
  int32_t field = 7;
  engine.PushLooperCommand(C::kRecord, 0);  // nobody there: nothing happens
  OPENAXE_EXPECT(!engine.GetLooperStatus(&field, 1) && field == 7);
  const BlockId first = engine.AddBlock(BlockKind::kLooper, 0, 0);
  OPENAXE_EXPECT(first >= 0);
  OPENAXE_EXPECT(engine.AddBlock(BlockKind::kLooper, 0, 1) == kInvalidBlockId);
  engine.RemoveBlock(first);
  OPENAXE_EXPECT(!engine.GetLooperStatus(&field, 1));
  OPENAXE_EXPECT(engine.AddBlock(BlockKind::kLooper, 0, 1) >= 0);

  // A saved rig keeps the settings, not the loop, and only the first Looper.
  for (int i = 0; i < engine.ParamCount(engine.ListBlocks()[0].id); ++i) {
    engine.SetParam(engine.ListBlocks()[0].id, i, i == 0 ? 0.5f : 1.0f);
  }
  std::string document = openaxe::state::SerializeState(engine, false);
  const size_t block = document.find("{", document.find("\"blocks\""));
  size_t end = block;
  for (int depth = 0; end < document.size(); ++end) {
    if (document[end] == '{') ++depth;
    if (document[end] == '}' && --depth == 0) break;
  }
  std::string second = document.substr(block, end + 1 - block);
  const size_t id = second.find("\"id\"");
  second.replace(id, second.find(',', id) - id, "\"id\":\"copy\"");
  document.insert(end + 1, "," + second);
  AudioEngine loaded;
  loaded.Reset(kFs, kBlock);
  const auto outcome = openaxe::state::LoadState(loaded, document.c_str());
  OPENAXE_EXPECT(outcome.stats.blocks_restored == 1 && outcome.stats.blocks_skipped == 1);
  OPENAXE_EXPECT(loaded.ListBlocks().size() == 1);
  OPENAXE_EXPECT(loaded.GetParam(loaded.ListBlocks()[0].id, 0) == 0.5f);
  OPENAXE_EXPECT(loaded.GetParam(loaded.ListBlocks()[0].id, 1) == 1.0f);
}

void TestEngineTransport() {
  EngineRig rig;
  // Unity, in every state.
  std::vector<float> dry(static_cast<size_t>(4 * kBlock));
  for (size_t i = 0; i < dry.size(); ++i) dry[i] = Noise(static_cast<int64_t>(i));
  OPENAXE_EXPECT(MaxDiff(rig.Run(4), dry) == 0.0f);
  OPENAXE_EXPECT(rig.engine.BlockLatencySamples(rig.looper) == 0);

  rig.engine.PushLooperCommand(C::kRecord, 5);
  rig.engine.PushLooperCommand(C::kRecord, 5 + 12345);
  rig.Run(200);
  OPENAXE_EXPECT(rig.Field(0) == static_cast<int32_t>(S::kPlaying));
  OPENAXE_EXPECT(rig.Field(2) == 12345);
  rig.source = kSilence;
  rig.Run(20);

  // Bypassed it is silent, and comes back as if nothing had happened.
  const int32_t before = rig.Field(1);
  rig.engine.SetBypass(rig.looper, true);
  rig.Run(10);
  OPENAXE_EXPECT(Peak(rig.Run(190)) == 0.0f);
  OPENAXE_EXPECT(rig.Field(1) == (before + 200 * kBlock) % 12345);
  rig.engine.SetBypass(rig.looper, false);
  rig.Run(10);
  OPENAXE_EXPECT(Peak(rig.Run(100)) > 0.1f);

  // The loop goes through whatever comes after it, and Loop Level turns only it down.
  rig.engine.SetParam(rig.looper, 0, 0.0f);
  rig.Run(300);
  OPENAXE_EXPECT(Peak(rig.Run(100)) < 1e-6f);
  rig.source = [](int64_t) { return 0.25f; };
  OPENAXE_EXPECT(std::fabs(rig.Run(1).back() - 0.25f) < 1e-6f);
}

// The same through the C interface, which is what the front ends call.
void TestApi() {
  OpenAxeBlockKind kind = OPENAXE_BLOCK_AMP;
  OPENAXE_EXPECT(openaxe_block_kind_from_name("looper", &kind) == 0 && kind == OPENAXE_BLOCK_LOOPER);
  OPENAXE_EXPECT(openaxe_block_kind_compiled(kind) == 1);
  OpenAxeGraph* graph = openaxe_graph_create();
  openaxe_reset(graph, kFs, kBlock);
  int32_t status[OPENAXE_LOOPER_STATUS_FIELD_COUNT] = {};
  OPENAXE_EXPECT(openaxe_looper_status(graph, status, OPENAXE_LOOPER_STATUS_FIELD_COUNT) == 0);
  OPENAXE_EXPECT(openaxe_add_block(graph, kind, 0, 0) >= 0);
  OPENAXE_EXPECT(openaxe_add_block(graph, kind, 0, 1) == -1);
  openaxe_looper_command(graph, OPENAXE_LOOPER_RECORD, 28);
  openaxe_looper_command(graph, OPENAXE_LOOPER_COMMAND_COUNT, 0);  // unknown: ignored
  float l[kBlock] = {}, r[kBlock] = {};
  const float* in[2] = {l, r};
  float* out[2] = {l, r};
  openaxe_process(graph, in, 2, out, 2, kBlock);
  OPENAXE_EXPECT(openaxe_looper_status(graph, status, OPENAXE_LOOPER_STATUS_FIELD_COUNT) == 1);
  OPENAXE_EXPECT(status[OPENAXE_LOOPER_STATUS_STATE] == OPENAXE_LOOPER_RECORDING);
  OPENAXE_EXPECT(status[OPENAXE_LOOPER_STATUS_LENGTH] == kBlock - 28);
  OPENAXE_EXPECT(status[OPENAXE_LOOPER_STATUS_MAX_LENGTH] == 120 * 48000);
  openaxe_graph_destroy(graph);
}

// Through the ABI: the count-in clicks, a new preset ends it, and its Looper syncs too.
void TestSyncApi() {
  OpenAxeGraph* graph = openaxe_graph_create();
  OpenAxeMetronome* metronome = openaxe_metronome_create();
  openaxe_reset(graph, kFs, kBlock);
  openaxe_metronome_reset(metronome, kFs);
  openaxe_set_bar_clock(graph, metronome);
  const auto wire = [](OpenAxeGraph* g) {
    const int32_t block = openaxe_add_block(g, OPENAXE_BLOCK_LOOPER, 0, 0);
    openaxe_connect(g, -1, 0, block, 0);
    openaxe_connect(g, block, 0, -2, 0);
    openaxe_set_param(g, block, kSyncParam, 1.0f);
  };
  wire(graph);
  const auto run = [&](int buffers) {
    float click = 0.0f;
    for (int b = 0; b < buffers; ++b) {
      float l[kBlock] = {}, r[kBlock] = {}, m[kBlock];
      const float* in[2] = {l, r};
      float* out[2] = {l, r};
      openaxe_process(graph, in, 2, out, 2, kBlock);
      openaxe_metronome_render(metronome, m, nullptr, kBlock);
      for (const float v : m) click = std::max(click, std::fabs(v));
    }
    return click;
  };
  const auto field = [&](OpenAxeLooperStatusField f) {
    int32_t status[OPENAXE_LOOPER_STATUS_FIELD_COUNT] = {};
    openaxe_looper_status(graph, status, OPENAXE_LOOPER_STATUS_FIELD_COUNT);
    return status[f];
  };
  OPENAXE_EXPECT(run(4) == 0.0f);
  openaxe_looper_command(graph, OPENAXE_LOOPER_RECORD, 0);
  OPENAXE_EXPECT(run(4) > 0.1f);
  OPENAXE_EXPECT(field(OPENAXE_LOOPER_STATUS_STATE) == OPENAXE_LOOPER_ARMED);
  OPENAXE_EXPECT(field(OPENAXE_LOOPER_STATUS_BEATS_LEFT) == 4);
  OpenAxeGraph* staged = openaxe_staged_graph_create(graph);
  wire(staged);
  openaxe_reset(staged, kFs, kBlock);
  OPENAXE_EXPECT(openaxe_staged_graph_commit(graph, staged, 25, 400) == 1);
  run(20);
  OPENAXE_EXPECT(run(1000) == 0.0f);
  openaxe_looper_command(graph, OPENAXE_LOOPER_RECORD, 0);
  OPENAXE_EXPECT(run(4) > 0.1f);
  run(static_cast<int>(3 * 96000 / kBlock));
  openaxe_looper_command(graph, OPENAXE_LOOPER_PLAY, 0);
  run(4);
  OPENAXE_EXPECT(field(OPENAXE_LOOPER_STATUS_BARS) == 2 && field(OPENAXE_LOOPER_STATUS_LENGTH) == 192000);
  OPENAXE_EXPECT(field(OPENAXE_LOOPER_STATUS_NUMERATOR) == 4 && field(OPENAXE_LOOPER_STATUS_OFF_GRID) == 0);
  openaxe_graph_destroy(graph);
  openaxe_metronome_destroy(metronome);
}

// A footswitch, as the host hands it over: raw bytes at their place in the buffer.
void TestPedal() {
  OpenAxeGraph* graph = openaxe_graph_create();
  openaxe_reset(graph, kFs, kBlock);
  float l[kBlock] = {}, r[kBlock] = {};
  const float* in[2] = {l, r};
  float* out[2] = {l, r};
  const auto run = [&](int64_t frames) {
    for (; frames > 0; frames -= kBlock) openaxe_process(graph, in, 2, out, 2, kBlock);
  };
  const auto send = [&](uint8_t status, uint8_t number, uint8_t value, int offset) {
    const uint8_t bytes[3] = {status, number, value};
    return openaxe_midi_handle_message(graph, bytes, (status & 0xF0) == 0xC0 ? 2 : 3, offset, nullptr, nullptr,
                                       nullptr, nullptr, nullptr, nullptr);
  };
  int32_t status[OPENAXE_LOOPER_STATUS_FIELD_COUNT] = {};
  const auto state = [&] {
    openaxe_looper_status(graph, status, OPENAXE_LOOPER_STATUS_FIELD_COUNT);
    return status[OPENAXE_LOOPER_STATUS_STATE];
  };
  OPENAXE_EXPECT(openaxe_midi_add_looper_mapping(graph, OPENAXE_MIDI_CC, 0, 20, OPENAXE_LOOPER_RECORD, 1) == 1);
  OPENAXE_EXPECT(openaxe_midi_add_looper_mapping(graph, OPENAXE_MIDI_NOTEON, 0, 21, OPENAXE_LOOPER_CYCLE_PRESS, 1) == 1);
  OPENAXE_EXPECT(openaxe_midi_add_looper_mapping(graph, OPENAXE_MIDI_PC, 0, 22, OPENAXE_LOOPER_CLEAR, 0) == 1);
  OPENAXE_EXPECT(openaxe_midi_add_looper_mapping(graph, OPENAXE_MIDI_CC, 0, 23, OPENAXE_LOOPER_CYCLE_RELEASE, 0) == 0);
  OpenAxeMidiActionKind kind = OPENAXE_MIDI_ACTION_SLOT;
  int32_t command = -1;
  OPENAXE_EXPECT(openaxe_midi_get_mapping(graph, 1, nullptr, nullptr, nullptr, &kind, &command, nullptr) == 1);
  OPENAXE_EXPECT(kind == OPENAXE_MIDI_ACTION_LOOPER && command == OPENAXE_LOOPER_CYCLE_PRESS);

  // No Looper in the rig: nothing happens, now or when one is added.
  OPENAXE_EXPECT(send(0xB0, 20, 127, 0) == 1);
  run(kBlock);
  const int32_t block = openaxe_add_block(graph, OPENAXE_BLOCK_LOOPER, 0, 0);
  openaxe_connect(graph, -1, 0, block, 0);
  openaxe_connect(graph, block, 0, -2, 0);
  run(kBlock);
  OPENAXE_EXPECT(state() == OPENAXE_LOOPER_EMPTY);

  // The loop is as long as the time between the presses, wherever they fall.
  std::mt19937 random(7);
  for (int i = 0; i < 200; ++i) {
    const int first = static_cast<int>(random() % kBlock), second = static_cast<int>(random() % kBlock);
    const int buffers = 30 + static_cast<int>(random() % 40);
    send(0xB0, 20, 127, first);
    send(0xB0, 20, 0, std::min(first + 40, kBlock - 1));  // the release is not a second press
    run(int64_t{buffers} * kBlock);
    send(0xB0, 20, 127, second);
    run(kBlock);
    OPENAXE_EXPECT(state() == OPENAXE_LOOPER_PLAYING);
    OPENAXE_EXPECT(status[OPENAXE_LOOPER_STATUS_LENGTH] == buffers * kBlock + second - first);
    send(0xC0, 22, 0, 0);
    run(8 * kBlock);
    OPENAXE_EXPECT(state() == OPENAXE_LOOPER_EMPTY);
  }

  // Cycle: held for a second it clears, let go in time it does not.
  const auto cycle = [&](int64_t held, bool velocity_zero) {
    send(0x90, 21, 100, 0);
    run(held);
    send(velocity_zero ? 0x90 : 0x80, 21, 0, 0);
    run(48000);
  };
  cycle(9600, false);
  OPENAXE_EXPECT(state() == OPENAXE_LOOPER_RECORDING);
  cycle(9600, true);
  OPENAXE_EXPECT(state() == OPENAXE_LOOPER_PLAYING);
  cycle(72000, false);
  OPENAXE_EXPECT(state() == OPENAXE_LOOPER_EMPTY);

  // A project keeps the switches, and how they behave.
  std::vector<char> doc(static_cast<size_t>(openaxe_serialize_state(graph, nullptr, 0)) + 1);
  openaxe_serialize_state(graph, doc.data(), static_cast<int32_t>(doc.size()));
  openaxe_load_state(graph, doc.data());
  openaxe_reset(graph, kFs, kBlock);
  OPENAXE_EXPECT(openaxe_midi_mapping_count(graph) == 3);
  cycle(9600, false);
  cycle(9600, false);
  cycle(72000, false);
  OPENAXE_EXPECT(state() == OPENAXE_LOOPER_EMPTY);

  // A switch not known to send a release is not taken for a held one.
  openaxe_midi_add_looper_mapping(graph, OPENAXE_MIDI_CC, 0, 30, OPENAXE_LOOPER_CYCLE_PRESS, 0);
  send(0xB0, 30, 127, 0);
  run(96000);
  OPENAXE_EXPECT(state() == OPENAXE_LOOPER_RECORDING);
  openaxe_looper_pedal(graph, OPENAXE_LOOPER_STOP, 1, 1, 0);
  openaxe_looper_pedal(graph, OPENAXE_LOOPER_CYCLE_RELEASE, 1, 1, 0);  // not an action: ignored
  run(kBlock);
  OPENAXE_EXPECT(state() == OPENAXE_LOOPER_STOPPED);
  openaxe_graph_destroy(graph);
}

// Another preset: the loop goes with the old one, inside the crossfade, and does not
// play on while the old rig's tails ring out.
void TestPresetChange() {
  OpenAxeGraph* graph = openaxe_graph_create();
  openaxe_reset(graph, kFs, kBlock);
  const auto wire = [](OpenAxeGraph* g) {
    const int32_t block = openaxe_add_block(g, OPENAXE_BLOCK_LOOPER, 0, 0);
    openaxe_connect(g, -1, 0, block, 0);
    openaxe_connect(g, block, 0, -2, 0);
  };
  wire(graph);
  int64_t now = 0;
  Source source = Sine;
  const auto run = [&](int buffers) {
    std::vector<float> heard;
    for (int b = 0; b < buffers; ++b, now += kBlock) {
      float l[kBlock], r[kBlock];
      for (int i = 0; i < kBlock; ++i) l[i] = r[i] = source(now + i);
      const float* in[2] = {l, r};
      float* out[2] = {l, r};
      openaxe_process(graph, in, 2, out, 2, kBlock);
      heard.insert(heard.end(), l, l + kBlock);
    }
    return heard;
  };
  openaxe_looper_command(graph, OPENAXE_LOOPER_RECORD, 0);
  run(100);
  openaxe_looper_command(graph, OPENAXE_LOOPER_RECORD, 0);
  source = kSilence;
  std::vector<float> heard = run(20);
  OPENAXE_EXPECT(Peak(heard) > 0.4f);
  OpenAxeGraph* staged = openaxe_staged_graph_create(graph);
  wire(staged);
  openaxe_reset(staged, kFs, kBlock);
  OPENAXE_EXPECT(openaxe_staged_graph_commit(graph, staged, 25, 400) == 1);
  const std::vector<float> after = run(200);
  OPENAXE_EXPECT(MaxJump(after, heard.back()) < 0.04f);
  OPENAXE_EXPECT(Peak(after) > 0.1f);
  OPENAXE_EXPECT(Peak({after.begin() + 1200, after.end()}) == 0.0f);
  int32_t state = -1;
  openaxe_looper_status(graph, &state, 1);
  OPENAXE_EXPECT(state == OPENAXE_LOOPER_EMPTY);
  openaxe_graph_destroy(graph);
}

// Commands from several threads at once, and more than fit while no audio runs:
// some are dropped, but none get stuck.
void TestEngineCommandQueue() {
  EngineRig rig;
  for (int i = 0; i < 100; ++i) rig.engine.PushLooperCommand(C::kOnce, 0);
  rig.Run(4);
  const int32_t once = rig.Field(6);
  rig.engine.PushLooperCommand(C::kOnce, 0);
  rig.Run(1);
  OPENAXE_EXPECT(rig.Field(6) != once);

  std::atomic<bool> stop{false};
  std::vector<std::thread> senders;
  for (int t = 0; t < 3; ++t) {
    senders.emplace_back([&] {
      while (!stop.load()) {
        rig.engine.PushLooperCommand(C::kOnce, 0);
        int32_t state = 0;
        rig.engine.GetLooperStatus(&state, 1);
      }
    });
  }
  rig.Run(2000);
  stop = true;
  for (std::thread& sender : senders) sender.join();
  rig.Run(4);
  rig.engine.PushLooperCommand(C::kRecord, 0);
  rig.Run(1);
  OPENAXE_EXPECT(rig.Field(0) == static_cast<int32_t>(S::kRecording));
}

// Saved and loaded from another thread while audio runs, and with none running.
void TestEngineTransfer() {
  EngineRig rig;
  int result = 7;
  OPENAXE_EXPECT(!rig.engine.TransferLoopWhileProcessing(T::kReadBegin, 0, nullptr, 0, 5, &result));
  OPENAXE_EXPECT(rig.engine.TransferLoop(T::kReadBegin, 0, nullptr, 0) == 0);
  rig.engine.PushLooperCommand(C::kRecord, 0);
  rig.engine.PushLooperCommand(C::kPlay, 90000);
  rig.Run(900);
  std::vector<float> quiet(2 * 90000), busy(quiet.size());
  OPENAXE_EXPECT(rig.engine.TransferLoop(T::kReadBegin, 0, nullptr, 0) == 90000);
  OPENAXE_EXPECT(rig.engine.TransferLoop(T::kRead, 0, quiet.data(), 90000) == 90000);

  std::atomic<bool> stop{false};
  std::thread audio([&] {
    while (!stop.load()) rig.Run(1);
  });
  const auto move = [&](T op, int offset, float* data, int frames) {
    int out = -9;
    OPENAXE_EXPECT(rig.engine.TransferLoopWhileProcessing(op, offset, data, frames, 20000, &out));
    return out;
  };
  OPENAXE_EXPECT(move(T::kReadBegin, 0, nullptr, 0) == 90000);
  rig.engine.PushLooperCommand(C::kOverdub, 0);
  OPENAXE_EXPECT(move(T::kRead, 0, busy.data(), 60000) == 60000);
  OPENAXE_EXPECT(move(T::kRead, 60000, &busy[2 * 60000], 30000) == 30000);
  OPENAXE_EXPECT(move(T::kRead, 60000, &busy[2 * 60000], 30001) == 0);
  OPENAXE_EXPECT(move(T::kReadEnd, 1, nullptr, 0) == 1);
  OPENAXE_EXPECT(busy == quiet);
  int begun = openaxe::dsp::kLoopTransferBusy;
  while (begun == openaxe::dsp::kLoopTransferBusy) begun = move(T::kLoadBegin, 0, nullptr, 50000);
  OPENAXE_EXPECT(begun == 1);
  OPENAXE_EXPECT(move(T::kLoadWrite, 0, quiet.data(), 50000) == 50000);
  OPENAXE_EXPECT(move(T::kLoadEnd, 0, nullptr, 0) == 1);
  stop = true;
  audio.join();
  OPENAXE_EXPECT(rig.Field(0) == static_cast<int32_t>(S::kStopped) && rig.Field(2) == 50000 && rig.Field(9) == 0);

  AudioEngine none;
  none.Reset(kFs, kBlock);
  OPENAXE_EXPECT(none.TransferLoop(T::kReadBegin, 0, nullptr, 0) == 0);
  OPENAXE_EXPECT(none.TransferLoopWhileProcessing(T::kReadBegin, 0, nullptr, 0, 0, &result) && result == 0);
}

// The loop itself does not notice a scene change.
void TestEngineScenes() {
  EngineRig rig;
  rig.engine.EnableScenes();
  rig.engine.PushLooperCommand(C::kRecord, 0);
  rig.Run(50);
  OPENAXE_EXPECT(rig.engine.RecallScene(3));  // while recording
  rig.engine.PushLooperCommand(C::kPlay, 0);
  rig.Run(20);
  OPENAXE_EXPECT(rig.Field(2) == 50 * kBlock);
  rig.source = kSilence;
  rig.Run(50);
  const std::vector<float> loop = rig.Run(50);
  std::vector<float> heard;
  for (int i = 0; i < 1000; ++i) {
    rig.engine.RecallScene(i % 8);
    const std::vector<float> now = rig.Run(1);
    heard.insert(heard.end(), now.begin(), now.end());
  }
  // Not one sample dropped or repeated.
  float worst = 0.0f;
  for (size_t i = 0; i < heard.size(); ++i) worst = std::max(worst, std::fabs(heard[i] - loop[i % loop.size()]));
  OPENAXE_EXPECT(worst < 1e-6f);
  OPENAXE_EXPECT(MaxDiff(rig.Run(50), loop) < 1e-6f);
  // Loop Level goes to the scene's own value; a scene that bypasses it is silent,
  // and the loop is back in time after it.
  rig.engine.RecallScene(1);
  rig.engine.SetParam(rig.looper, 0, 0.5f);
  rig.Run(300);
  std::vector<float> half = rig.Run(50);
  for (float& v : half) v *= 2.0f;
  OPENAXE_EXPECT(MaxDiff(half, loop) < 1e-3f);
  rig.engine.RecallScene(2);
  rig.engine.SetBypass(rig.looper, true);
  rig.Run(50);
  OPENAXE_EXPECT(Peak(rig.Run(50)) == 0.0f);
  rig.engine.RecallScene(4);
  rig.Run(350);
  OPENAXE_EXPECT(MaxDiff(rig.Run(50), loop) < 1e-6f);
  // A Looper added to a rig with scenes is on in all of them.
  AudioEngine engine;
  engine.Reset(kFs, kBlock);
  engine.EnableScenes();
  const BlockId id = engine.AddBlock(BlockKind::kLooper, 0, 0);
  engine.RecallScene(5);
  OPENAXE_EXPECT(!engine.IsBypassed(id));
}

}  // namespace

// A stopped transport is told to the clock before every buffer, also while the metronome
// drives it: it must not stop it.
static void TestStoppedHostLeavesTheMetronome() {
  openaxe::core::BarClock clock;
  clock.Reset(48000.0);
  clock.EndBuffer(true);
  clock.SetHost(false, 0.0);
  OPENAXE_EXPECT(clock.Running());
  clock.EndBuffer(false);
  clock.SetHost(false, 0.0);
  OPENAXE_EXPECT(!clock.Running());
}

int main() {
  openaxe::engine::AudioEngine::blocks_dc = false;
  TestStoppedHostLeavesTheMetronome();
  TestStateTable();
  TestRecordTiming();
  TestLongestLoop();
  TestLayers();
  TestUndoClearAndDiscard();
  TestHalfSpeedAndReverse();
  TestOnce();
  TestCycle();
  TestNoClicks();
  TestDrift();
  TestResetAndMemory();
  TestResample();
  TestSave();
  TestLoad();
  TestResamplePieces();
  TestRealtime();
  TestSyncRecord();
  TestSyncClose();
  TestSyncCancel();
  TestSyncMetronome();
  TestSyncPlay();
  TestSyncMetronomeJoins();
  TestSyncTempoChange();
  TestSyncOff();
  TestSyncLongest();
  TestSyncLoaded();
  TestSyncHost();
  TestSyncRealtime();
  TestEngineOnePerRig();
  TestEngineTransport();
  TestEngineCommandQueue();
  TestEngineTransfer();
  TestEngineScenes();
  TestApi();
  TestSyncApi();
  TestPedal();
  TestPresetChange();
  if (openaxe::test::g_failures > 0) {
    std::fprintf(stderr, "%d check(s) failed\n", openaxe::test::g_failures);
    return 1;
  }
  std::printf("looper_test: all checks passed\n");
  return 0;
}
