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
#include <vector>

#include "openaxe/engine.h"
#include "test_harness.h"

using openaxe::dsp::Flanger;

namespace {

constexpr int kRate = 0, kDepth = 1, kFeedback = 2, kDelay = 3, kMix = 4, kPolarity = 5;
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
  const char* symbols[] = {"rate", "depth", "feedback", "delay", "mix", "polarity"};
  OPENAXE_EXPECT(Flanger::ParamCount() == 6);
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

}  // namespace

int main() {
  TestParamOrder();
  TestClamps();
  TestHighFeedbackIsBounded();
  TestPolarity();
  TestPolaritySwitchIsSmooth();
  TestSweepIsEvenPerOctave();
  TestMuteForgetsEverything();
  return openaxe::test::g_failures == 0 ? 0 : 1;
}
