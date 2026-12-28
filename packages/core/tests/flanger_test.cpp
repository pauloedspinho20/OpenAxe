// Flanger (kFlanger): the clamps that keep its feedback stable (#391), both
// feedback polarities, the exponential sweep, Mute(), and the param order hosts
// rely on (#624).
#include "openaxe/dsp/flanger.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <limits>
#include <random>
#include <string>
#include <utility>
#include <vector>

#include "openaxe/engine.h"
#include "test_harness.h"

using openaxe::dsp::Flanger;

namespace {

constexpr int kRate = 0, kDepth = 1, kFeedback = 2, kDelay = 3, kMix = 4, kPolarity = 5, kSpread = 6, kThroughZero = 7;
constexpr double kSr = 48000.0;
constexpr int kBlock = 64;

std::vector<float> Run(Flanger& f, const std::vector<float>& in) {
  std::vector<float> l(in.size()), r(in.size());
  for (size_t at = 0; at < in.size(); at += kBlock) {
    const int n = static_cast<int>(std::min<size_t>(kBlock, in.size() - at));
    const float* ip[2] = {in.data() + at, in.data() + at};
    float* op[2] = {l.data() + at, r.data() + at};
    f.Process(ip, op, n);
  }
  OPENAXE_EXPECT(l == r);  // one LFO for both channels
  return l;
}

std::vector<float> Noise(int frames, float amplitude) {
  std::mt19937 rng(7);
  std::vector<float> out(static_cast<size_t>(frames));
  for (float& v : out) v = amplitude * (static_cast<float>(rng() % 20001) / 10000.0f - 1.0f);
  return out;
}

float Peak(const std::vector<float>& x) {
  float peak = 0.0f;
  for (float v : x) peak = std::isfinite(v) ? std::max(peak, std::fabs(v)) : std::numeric_limits<float>::infinity();
  return peak;
}

// Hosts store automation by index: nothing here may ever move or change range.
void TestParamOrder() {
  const char* symbols[] = {"rate", "depth", "feedback", "delay", "mix", "polarity", "spread", "through_zero"};
  OPENAXE_EXPECT(Flanger::ParamCount() == 8);
  for (int i = 0; i < Flanger::ParamCount(); ++i) {
    OPENAXE_EXPECT(std::string(Flanger::GetParamInfo(i).symbol) == symbols[i]);
  }
  OPENAXE_EXPECT(Flanger::GetParamInfo(kFeedback).min_value == 0.0f);
  OPENAXE_EXPECT(Flanger::GetParamInfo(kFeedback).max_value == 0.9f);

  // The engine's own Mix is the one at that index, with its usual default.
  openaxe::engine::AudioEngine engine;
  const auto id = engine.AddBlock(openaxe::graph::BlockKind::kFlanger, 0, 0);
  OPENAXE_EXPECT(engine.ParamCount(id) == Flanger::ParamCount());
  OPENAXE_EXPECT(engine.GetParam(id, kMix) == 0.4f);
  OPENAXE_EXPECT(engine.GetParam(id, kPolarity) == 0.0f);
  OPENAXE_EXPECT(engine.GetParam(id, kSpread) == 0.0f);
  OPENAXE_EXPECT(engine.GetParam(id, kThroughZero) == 0.0f);
}

void TestClamps() {
  Flanger f;
  for (int i = 0; i < Flanger::ParamCount(); ++i) {
    const auto& info = Flanger::GetParamInfo(i);
    f.SetParam(i, info.max_value + 100.0f);
    OPENAXE_EXPECT(f.GetParam(i) == info.max_value);
    f.SetParam(i, info.min_value - 100.0f);
    OPENAXE_EXPECT(f.GetParam(i) == info.min_value);
  }
}

// Feedback asked for far past 1 must stay bounded, both ways round.
void TestHighFeedbackIsBounded() {
  for (float polarity : {0.0f, 1.0f}) {
    Flanger f;
    f.SetParam(kFeedback, 1.5f);
    f.SetParam(kPolarity, polarity);
    f.SetParam(kDepth, 5.0f);
    f.SetParam(kDelay, 3.0f);
    f.Reset(kSr);
    const float peak = Peak(Run(f, Noise(96000, 0.5f)));
    std::printf("peak at full feedback, polarity %g: %.2f\n", static_cast<double>(polarity), static_cast<double>(peak));
    OPENAXE_EXPECT(peak < 2.0f);
  }
}

// An impulse's first repeat keeps its sign with positive feedback, flips with
// negative, and is absent with none.
void TestPolarity() {
  const auto second_echo = [](float feedback, float polarity) {
    Flanger f;
    f.SetParam(kRate, 0.1f);
    f.SetParam(kDepth, 0.1f);
    f.SetParam(kDelay, 3.0f);
    f.SetParam(kFeedback, feedback);
    f.SetParam(kPolarity, polarity);
    f.Reset(kSr);
    std::vector<float> in(480, 0.0f);
    in[0] = 0.25f;
    const auto out = Run(f, in);
    // The delay starts at 3 ms (144 samples), so the repeat is near 288.
    float extreme = 0.0f;
    for (size_t i = 270; i < 310; ++i) {
      if (std::fabs(out[i]) > std::fabs(extreme)) extreme = out[i];
    }
    return extreme;
  };
  const float positive = second_echo(0.8f, 0.0f);
  const float negative = second_echo(0.8f, 1.0f);
  OPENAXE_EXPECT(positive > 0.05f);
  OPENAXE_EXPECT(std::fabs(positive + negative) < 1e-4f);
  OPENAXE_EXPECT(std::fabs(second_echo(0.0f, 1.0f)) < 1e-6f);
}

// Flipping the polarity on a held note must not click. The two polarities differ
// in level, so the largest second difference around the switch is compared with the
// larger of the two steady ones. The sweep lasts 10 s, so each run is the same
// stretch of it.
void TestPolaritySwitchIsSmooth() {
  std::vector<float> in(48000);
  for (size_t i = 0; i < in.size(); ++i) in[i] = 0.3f * std::sin(static_cast<float>(i) * 6.2831853f * 220.0f / 48000.0f);
  constexpr size_t kSwitch = 24000;
  const auto curvature = [&](float first, float second) {
    Flanger f;
    f.SetParam(kRate, 0.1f);
    f.SetParam(kFeedback, 0.9f);
    f.SetParam(kPolarity, first);
    f.Reset(kSr);
    auto out = Run(f, {in.begin(), in.begin() + kSwitch});
    f.SetParam(kPolarity, second);
    const auto rest = Run(f, {in.begin() + kSwitch, in.end()});
    out.insert(out.end(), rest.begin(), rest.end());
    float peak = 0.0f;
    for (size_t i = kSwitch - 480; i < kSwitch + 4800; ++i) {
      peak = std::max(peak, std::fabs(out[i] - 2.0f * out[i - 1] + out[i - 2]));
    }
    return peak;
  };
  const float steady = std::max(curvature(0.0f, 0.0f), curvature(1.0f, 1.0f));
  for (float to : {0.0f, 1.0f}) {
    const float ratio = curvature(1.0f - to, to) / steady;
    std::printf("polarity switch to %g: %.2fx the steady curvature\n", static_cast<double>(to), static_cast<double>(ratio));
    OPENAXE_EXPECT(ratio < 1.5f);
  }
}

// The delay should cover each octave in about the same time. Without feedback a
// ramp comes out late by exactly the delay, so the delay can be read off it.
void TestSweepIsEvenPerOctave() {
  Flanger f;
  f.SetParam(kRate, 1.0f);
  f.SetParam(kDelay, 0.5f);
  f.SetParam(kDepth, 3.5f);  // 0.5 to 4 ms: three octaves
  f.SetParam(kFeedback, 0.0f);
  f.Reset(kSr);
  std::vector<float> ramp(static_cast<size_t>(kSr));
  for (size_t i = 0; i < ramp.size(); ++i) ramp[i] = static_cast<float>(i) / 48000.0f;
  const auto out = Run(f, ramp);
  int in_octave[3] = {0, 0, 0};
  int counted = 0;
  for (size_t i = 480; i < out.size(); ++i) {
    const float ms = (ramp[i] - out[i]) * 1000.0f;
    const int octave = static_cast<int>(std::floor(std::log2(ms / 0.5f)));
    ++in_octave[std::clamp(octave, 0, 2)];
    ++counted;
  }
  for (int n : in_octave) {
    const float share = static_cast<float>(n) / static_cast<float>(counted);
    std::printf("time in octave: %.0f%%\n", static_cast<double>(share * 100.0f));
    OPENAXE_EXPECT(share > 0.25f && share < 0.42f);
  }
}

// Mute() leaves nothing behind: not the delay line, nor the feedback filters.
void TestMuteForgetsEverything() {
  Flanger used, fresh;
  for (Flanger* f : {&used, &fresh}) {
    f->SetParam(kFeedback, 0.9f);
    f->SetParam(kPolarity, 1.0f);
    f->Reset(kSr);
  }
  std::vector<float> loud = Noise(24000, 0.8f);
  for (float& v : loud) v += 0.2f;  // charge the DC blocker too
  Run(used, loud);
  used.Mute();
  const auto in = Noise(4800, 0.3f);
  OPENAXE_EXPECT(Run(used, in) == Run(fresh, in));

  Run(used, loud);
  used.Mute();
  OPENAXE_EXPECT(Peak(Run(used, std::vector<float>(4800, 0.0f))) == 0.0f);
}

// ── Spread and through-zero (#624) ───────────────────────────────────────

struct Stereo {
  std::vector<float> l, r;
};

// The whole block, dry and all, as the engine plays it.
Stereo RunBlock(const std::vector<float>& in, const std::vector<std::pair<int, float>>& params,
                int change_at = -1, std::pair<int, float> change = {}) {
  openaxe::engine::AudioEngine engine;
  const auto id = engine.AddBlock(openaxe::graph::BlockKind::kFlanger, 0, 0);
  engine.Connect(openaxe::engine::kInRailId, 0, id, 0);
  engine.Connect(id, 0, openaxe::engine::kOutRailId, 0);
  for (const auto& [index, value] : params) engine.SetParam(id, index, value);
  engine.Reset(kSr, kBlock);
  Stereo out{std::vector<float>(in.size()), std::vector<float>(in.size())};
  for (size_t at = 0; at + kBlock <= in.size(); at += kBlock) {
    if (change_at >= 0 && at == static_cast<size_t>(change_at)) engine.SetParam(id, change.first, change.second);
    const float* ip[2] = {in.data() + at, in.data() + at};
    float* op[2] = {out.l.data() + at, out.r.data() + at};
    engine.Process(ip, 2, op, 2, kBlock);
  }
  return out;
}

// RMS in dB, per 5 ms.
std::vector<double> Levels(const std::vector<float>& x) {
  std::vector<double> levels;
  for (size_t at = 0; at + 240 <= x.size(); at += 240) {
    double sum = 0.0;
    for (size_t i = at; i < at + 240; ++i) sum += static_cast<double>(x[i]) * static_cast<double>(x[i]);
    levels.push_back(10.0 * std::log10(sum / 240.0 + 1e-20));
  }
  return levels;
}

// With Cancel, the wet sound passes the dry one twice a sweep and the two cancel
// there, on both sides at once. Off never gets near it: the wet is always late.
void TestThroughZeroCancels() {
  const auto in = Noise(240000, 0.3f);  // one sweep
  const auto deepest = [&](float mode, float delay, float depth) {
    const auto out = RunBlock(in, {{kRate, 0.2f}, {kDelay, delay}, {kDepth, depth}, {kFeedback, 0.0f},
                                   {kMix, 0.99f}, {kThroughZero, mode}});
    auto levels = Levels(out.l);
    levels.erase(levels.begin(), levels.begin() + 40);
    std::vector<double> sorted = levels;
    std::sort(sorted.begin(), sorted.end());
    return sorted.front() - sorted[sorted.size() / 2];
  };
  for (const auto& [delay, depth] : {std::pair{0.3f, 0.4f}, std::pair{1.0f, 3.0f}}) {
    const double off = deepest(0.0f, delay, depth), add = deepest(1.0f, delay, depth);
    const double cancel = deepest(2.0f, delay, depth);
    std::printf("delay %.1f, depth %.1f: deepest dip %.1f dB off, %.1f dB add, %.1f dB cancel\n",
                static_cast<double>(delay), static_cast<double>(depth), off, add, cancel);
    OPENAXE_EXPECT(off > -3.0);
    OPENAXE_EXPECT(cancel < -15.0);
  }
}

// Turning it on or off under a held note must not click.
void TestThroughZeroSwitchIsSmooth() {
  std::vector<float> in(48000);
  for (size_t i = 0; i < in.size(); ++i) in[i] = 0.3f * std::sin(static_cast<float>(i) * 6.2831853f * 220.0f / 48000.0f);
  constexpr int kAt = 24000;
  const auto curvature = [&](float from, float to) {
    const auto out = RunBlock(in, {{kRate, 0.1f}, {kDelay, 1.0f}, {kDepth, 3.0f}, {kMix, 0.7f}, {kThroughZero, from}},
                              kAt, {kThroughZero, to}).l;
    float peak = 0.0f;
    for (size_t i = kAt - 480; i < kAt + 4800; ++i) {
      peak = std::max(peak, std::fabs(out[i] - 2.0f * out[i - 1] + out[i - 2]));
    }
    return peak;
  };
  const float steady = std::max({curvature(0.0f, 0.0f), curvature(1.0f, 1.0f), curvature(2.0f, 2.0f)});
  for (const auto& [from, to] : {std::pair{0.0f, 1.0f}, std::pair{1.0f, 2.0f}, std::pair{2.0f, 0.0f}}) {
    const float ratio = curvature(from, to) / steady;
    std::printf("through-zero %g to %g: %.2fx the steady curvature\n", static_cast<double>(from),
                static_cast<double>(to), static_cast<double>(ratio));
    OPENAXE_EXPECT(ratio < 1.5f);
  }
}

// Spread moves the right side's sweep ahead and leaves the left one alone. The
// ramp trick again: how late a ramp comes out is the delay.
void TestSpreadMovesTheRightSide() {
  std::vector<float> ramp(static_cast<size_t>(kSr));
  for (size_t i = 0; i < ramp.size(); ++i) ramp[i] = static_cast<float>(i) / 48000.0f;
  const auto lateness = [&](float spread) {
    Flanger f;
    f.SetParam(kRate, 1.0f);
    f.SetParam(kDelay, 0.5f);
    f.SetParam(kDepth, 3.5f);
    f.SetParam(kFeedback, 0.0f);
    f.SetParam(kSpread, spread);
    f.Reset(kSr);
    Stereo out{std::vector<float>(ramp.size()), std::vector<float>(ramp.size())};
    const float* ip[2] = {ramp.data(), ramp.data()};
    float* op[2] = {out.l.data(), out.r.data()};
    f.Process(ip, op, static_cast<int>(ramp.size()));
    for (size_t i = 0; i < ramp.size(); ++i) {
      out.l[i] = (ramp[i] - out.l[i]) * 1000.0f;
      out.r[i] = (ramp[i] - out.r[i]) * 1000.0f;
    }
    return out;
  };
  const auto none = lateness(0.0f);
  for (const float spread : {90.0f, 180.0f}) {
    const auto wide = lateness(spread);
    OPENAXE_EXPECT(wide.l == none.l);
    // At 1 Hz, a degree is 1/360 s.
    const size_t ahead = static_cast<size_t>(spread / 360.0f * 48000.0f);
    float worst = 0.0f;
    for (size_t i = 480; i + ahead < ramp.size(); ++i) {
      worst = std::max(worst, std::fabs(wide.r[i] - none.l[i + ahead]));
    }
    std::printf("spread %.0f: right side is %.0f degrees ahead within %.3f ms\n", static_cast<double>(spread),
                static_cast<double>(spread), static_cast<double>(worst));
    OPENAXE_EXPECT(worst < 0.02f);
  }
}

}  // namespace

int main() {
  TestThroughZeroCancels();
  TestThroughZeroSwitchIsSmooth();
  TestSpreadMovesTheRightSide();
  TestParamOrder();
  TestClamps();
  TestHighFeedbackIsBounded();
  TestPolarity();
  TestPolaritySwitchIsSmooth();
  TestSweepIsEvenPerOctave();
  TestMuteForgetsEverything();
  return openaxe::test::g_failures == 0 ? 0 : 1;
}
