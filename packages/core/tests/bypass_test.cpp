// Switching a block's bypass while audio plays (issue #644): no click in either
// direction, no old audio replayed when it comes back, and a settled bypass is
// exactly the input. Runs over every block kind that stops its DSP on bypass;
// the reverb and delays ring out instead and are covered in engine_test.cpp.
#include "openaxe/engine.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <string>
#include <utility>
#include <vector>

#include "test_harness.h"

using openaxe::engine::AudioEngine;
using openaxe::engine::BlockId;
using openaxe::engine::kInRailId;
using openaxe::engine::kOutRailId;
using openaxe::graph::BlockKind;

namespace {

constexpr int kFrames = 128;
constexpr double kRate = 48000.0;
constexpr int kSecond = static_cast<int>(kRate) / kFrames;

struct Case {
  std::string name;
  BlockKind kind;
  std::vector<std::pair<const char*, float>> params;
  bool model = false;
  bool ir = false;
};

std::vector<Case> Cases() {
  std::vector<Case> cases = {
      {"gate", BlockKind::kNoiseGate, {{"mix", 1}}},
      {"compressor", BlockKind::kCompressor, {{"threshold", -30}, {"ratio", 4}}},
      {"multiband compressor", BlockKind::kMultibandCompressor, {{"low_threshold", -40}, {"mid_threshold", -40}}},
      {"eq", BlockKind::kEq, {{"mix", 1}, {"low_cut", 100}, {"band0_gain", 12}}},
      {"eq graphic", BlockKind::kEq, {{"mix", 1}, {"mode", 1}, {"graphic3_gain", 12}}},
      {"chorus", BlockKind::kChorus, {{"mix", 1}}},
      {"flanger", BlockKind::kFlanger, {{"mix", 1}, {"feedback", 0.8f}}},
      {"phaser", BlockKind::kPhaser, {{"mix", 1}}},
      {"tremolo", BlockKind::kTremolo, {{"mix", 1}}},
      {"tremolo harmonic", BlockKind::kTremolo, {{"mix", 1}, {"mode", 1}}},
      {"ring mod", BlockKind::kRingMod, {{"mix", 1}}},
      {"filter", BlockKind::kFilter, {{"mix", 1}, {"q", 8}}},
      {"ladder", BlockKind::kFilter, {{"mix", 1}, {"type", 2}, {"q", 8}}},
      {"pitch", BlockKind::kPitchShifter, {{"mix", 1}}},
      {"pitch half", BlockKind::kPitchShifter, {{"mix", 0.5f}}},
      {"rotary", BlockKind::kRotary, {{"mix", 1}}},
      {"cab", BlockKind::kCab, {{"low_cut", 100}}, false, true},
      {"amp", BlockKind::kAmp, {{"bass", 6}}, true},
  };
  // Kinds this build leaves out (effects.config.json) cannot be placed.
  AudioEngine probe;
  std::erase_if(cases, [&](const Case& c) {
    return !probe.ParamInfo(probe.AddBlock(c.kind, 0, 0), 0).has_value();
  });
  return cases;
}

struct Rig {
  AudioEngine engine;
  BlockId block;
  double phase = 0.0;
  float amp = 0.25f;
  std::vector<float> in;
  std::vector<float> out;

  explicit Rig(const Case& c) {
    block = engine.AddBlock(c.kind, 0, 0);
    // The checks compare against the input, so no level change.
    engine.SetOutputTrim(block, 1.0f);
    OPENAXE_EXPECT(engine.Connect(kInRailId, 0, block, 0).ok);
    OPENAXE_EXPECT(engine.Connect(block, 0, kOutRailId, 0).ok);
    engine.Reset(kRate, kFrames);
#ifdef NAM_CORE_EXAMPLE_MODELS_DIR
    if (c.model) {
      const std::string path = std::string(NAM_CORE_EXAMPLE_MODELS_DIR) + "/wavenet.nam";
      OPENAXE_EXPECT(!engine.LoadNamModel(block, path).has_value());
    }
#endif
    if (c.ir) {
      std::vector<float> ir(24000);  // 0.5 s, so the tail outlives a short drain
      for (size_t i = 0; i < ir.size(); ++i) {
        ir[i] = (i % 97 == 0 ? 1.0f : 0.0f) * std::exp(-static_cast<float>(i) / 12000.0f);
      }
      engine.LoadIr(block, ir.data(), static_cast<int>(ir.size()));
    }
    for (const auto& [symbol, value] : c.params) {
      bool found = false;
      for (int i = 0; i < engine.ParamCount(block); ++i) {
        if (std::strcmp(engine.ParamInfo(block, i)->symbol, symbol) == 0) {
          engine.SetParam(block, i, value);
          found = true;
        }
      }
      if (!found) std::printf("%s has no param %s\n", c.name.c_str(), symbol);
      OPENAXE_EXPECT(found);
    }
  }

  // Returns the index of the first sample it added.
  size_t Run(int blocks) {
    const size_t from = out.size();
    float i_buf[kFrames], o_buf[kFrames];
    const float* in_ptrs[1] = {i_buf};
    float* out_ptrs[1] = {o_buf};
    for (int b = 0; b < blocks; ++b) {
      for (float& v : i_buf) {
        v = amp * static_cast<float>(std::sin(phase));
        phase += 220.0 * 6.283185307179586 / kRate;
      }
      engine.Process(in_ptrs, 1, out_ptrs, 1, kFrames);
      in.insert(in.end(), i_buf, i_buf + kFrames);
      out.insert(out.end(), o_buf, o_buf + kFrames);
    }
    return from;
  }

  float Roughness(size_t from, size_t to) const {
    float worst = 0.0f;
    for (size_t i = from; i < to; ++i) {
      worst = std::max(worst, std::fabs(out[i] - 2.0f * out[i - 1] + out[i - 2]));
    }
    return worst;
  }
};

void TestToggleDoesNotClick() {
  for (const Case& c : Cases()) {
    Rig rig(c);
    rig.Run(2 * kSecond);
    const size_t off = rig.out.size();
    float steady = rig.Roughness(off / 2, off);
    rig.engine.SetBypass(rig.block, true);
    rig.Run(kSecond * 3);
    const size_t on = rig.out.size();
    steady = std::max(steady, rig.Roughness(on - 4096, on));
    rig.engine.SetBypass(rig.block, false);
    rig.Run(kSecond);
    const float off_ratio = rig.Roughness(off, on) / steady;
    const float on_ratio = rig.Roughness(on, rig.out.size()) / steady;

    // A dropout is as bad as a click: no 20 ms window around the return may
    // fall far below both the dry and the wet level.
    const auto level = [&](size_t from, size_t n) {
      float peak = 0.0f;
      for (size_t i = from; i < from + n; ++i) peak = std::max(peak, std::fabs(rig.out[i]));
      return peak;
    };
    float lowest_wet = 1e9f;
    for (size_t i = off / 2; i + 960 <= off; i += 480) lowest_wet = std::min(lowest_wet, level(i, 960));
    const float floor = std::min(lowest_wet, rig.amp);
    float lowest = 1e9f;
    for (size_t i = on; i < on + 24000; i += 480) lowest = std::min(lowest, level(i, 960));

    std::printf("%-17s click off %6.2f on %6.2f  dip %.2f\n", c.name.c_str(),
                static_cast<double>(off_ratio), static_cast<double>(on_ratio),
                static_cast<double>(lowest / floor));
    OPENAXE_EXPECT(off_ratio < 2.0f);
    OPENAXE_EXPECT(on_ratio < 2.0f);
    OPENAXE_EXPECT(lowest / floor > 0.3f);
  }
}

void TestNoOldAudioComesBack() {
  for (const Case& c : Cases()) {
    Rig played(c);
    Rig idle(c);  // what the block puts out when it never heard anything
    idle.amp = 0.0f;
    played.Run(kSecond);
    idle.Run(kSecond);
    played.engine.SetBypass(played.block, true);
    idle.engine.SetBypass(idle.block, true);
    played.Run(kSecond / 2);
    idle.Run(kSecond / 2);
    played.amp = 0.0f;
    played.Run(5 * kSecond);
    idle.Run(5 * kSecond);
    played.engine.SetBypass(played.block, false);
    idle.engine.SetBypass(idle.block, false);
    const size_t from = played.Run(kSecond);
    idle.Run(kSecond);
    float peak = 0.0f;
    for (size_t i = from; i < played.out.size(); ++i) {
      peak = std::max(peak, std::fabs(played.out[i] - idle.out[i]));
    }
    std::printf("%-17s old audio %g\n", c.name.c_str(), static_cast<double>(peak));
    OPENAXE_EXPECT(peak < 1e-4f);
  }
}

// Past the fade the output is the input to the bit, both while the DSP is still
// running down out of earshot and after it has stopped.
void TestSettledBypassIsExact() {
  for (const Case& c : Cases()) {
    Rig rig(c);
    rig.Run(kSecond / 2);
    rig.engine.SetBypass(rig.block, true);
    rig.Run(6);  // 16 ms
    const size_t from = rig.Run(3 * kSecond);
    OPENAXE_EXPECT(std::equal(rig.out.begin() + static_cast<long>(from), rig.out.end(),
                              rig.in.begin() + static_cast<long>(from)));
  }
}

// Hammering the switch every 3-19 ms turns fades around half-way. That bends the
// waveform (a change of slope) but must never step it: a hard switch measures
// hundreds to thousands here.
void TestRapidTogglingDoesNotClick() {
  for (const Case& c : Cases()) {
    Rig rig(c);
    rig.Run(2 * kSecond);
    const size_t from = rig.out.size();
    float steady = rig.Roughness(from / 2, from);
    bool bypassed = false;
    for (int i = 0; i < 60; ++i) {
      bypassed = !bypassed;
      rig.engine.SetBypass(rig.block, bypassed);
      rig.Run(1 + i % 7);
    }
    const size_t to = rig.out.size();
    rig.engine.SetBypass(rig.block, true);
    rig.Run(kSecond);
    steady = std::max(steady, rig.Roughness(rig.out.size() - 4096, rig.out.size()));
    const float ratio = rig.Roughness(from, to) / steady;
    std::printf("%-17s rapid %.2f\n", c.name.c_str(), static_cast<double>(ratio));
    OPENAXE_EXPECT(ratio < 10.0f);
  }
}

}  // namespace

int main() {
  openaxe::engine::AudioEngine::blocks_dc = false;
  TestToggleDoesNotClick();
  TestNoOldAudioComesBack();
  TestSettledBypassIsExact();
  TestRapidTogglingDoesNotClick();
  return openaxe::test::g_failures == 0 ? 0 : 1;
}
