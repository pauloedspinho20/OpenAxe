// The amp's Match switch (issue #723): captures come out about equally loud, by how loud
// each played a short piece of guitar when it was loaded. Off, nothing changes.
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <memory>
#include <new>
#include <sstream>
#include <string>
#include <vector>

#include "openaxe/engine.h"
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
void operator delete(void* p) noexcept { std::free(p); }
void operator delete(void* p, std::size_t) noexcept { std::free(p); }

namespace {

using openaxe::engine::AudioEngine;
using openaxe::engine::BlockId;
using openaxe::engine::kInRailId;
using openaxe::engine::kOutRailId;
using openaxe::graph::BlockKind;

constexpr int kFrames = 64;
constexpr double kRate = 48000.0;

// A capture that only changes the volume.
std::string Volume(double gain) {
  std::ostringstream json;
  json << R"({"version": "0.5.4", "architecture": "Linear", "config": {"receptive_field": 1, "bias": false},)"
       << R"( "weights": [)" << gain << R"(], "sample_rate": 48000})";
  return json.str();
}

std::string Example(const std::string& name) {
  std::ifstream file(std::string(NAM_CORE_EXAMPLE_MODELS_DIR) + "/" + name);
  std::stringstream text;
  text << file.rdbuf();
  return text.str();
}

struct Rig {
  AudioEngine engine;
  BlockId amp;
  double rate;
  size_t n = 0;
  std::vector<float> in, out;

  explicit Rig(BlockKind kind = BlockKind::kAmp, double sample_rate = kRate, bool prepared = true) : rate(sample_rate) {
    amp = engine.AddBlock(kind, 0, 0);
    OPENAXE_EXPECT(engine.Connect(kInRailId, 0, amp, 0).ok);
    OPENAXE_EXPECT(engine.Connect(amp, 0, kOutRailId, 0).ok);
    if (prepared) engine.Reset(rate, kFrames);
  }
  void Load(const std::string& json) { OPENAXE_EXPECT(!engine.LoadNamModelJson(amp, json)); }
  // As the web app does while audio plays.
  void LoadInSteps(const std::string& json) {
    auto asset = AudioEngine::PreparedAsset::Model(json, rate, kFrames, -1.0);
    OPENAXE_EXPECT(asset && asset->Finish() == AudioEngine::PreparedAsset::Status::kReady);
    OPENAXE_EXPECT(engine.CommitAsset(amp, -1, asset, true) == AudioEngine::CommitResult::kDone);
  }
  int Param() const {
    for (int i = 0; i < engine.ParamCount(amp); ++i) {
      if (const auto info = engine.ParamInfo(amp, i); info && std::string(info->symbol) == "match_level") return i;
    }
    OPENAXE_EXPECT(!"the amp has a match_level");
    return -1;
  }
  void Match(bool on) { engine.SetParam(amp, Param(), on ? 1.0f : 0.0f); }
  void Run(double seconds) {
    for (int b = static_cast<int>(seconds * rate / kFrames); b > 0; --b) {
      float i_buf[kFrames], o_buf[kFrames];
      for (float& v : i_buf) v = 0.1f * static_cast<float>(std::sin(6.283185307 * 440.0 * static_cast<double>(n++) / rate));
      const float* i[1] = {i_buf};
      float* o[1] = {o_buf};
      t_count_allocs = true;
      engine.Process(i, 1, o, 1, kFrames);
      t_count_allocs = false;
      in.insert(in.end(), i_buf, i_buf + kFrames);
      out.insert(out.end(), o_buf, o_buf + kFrames);
    }
  }
  // dB from input to output over the last fifth of a second.
  double Gain() const {
    double x = 0.0, y = 0.0;
    for (size_t i = out.size() - static_cast<size_t>(rate / 5); i < out.size(); ++i) {
      x += static_cast<double>(in[i]) * in[i];
      y += static_cast<double>(out[i]) * out[i];
    }
    return 10.0 * std::log10(y / x + 1e-30);
  }
};

double MatchedGain(double volume, BlockKind kind = BlockKind::kAmp, double rate = kRate) {
  Rig rig(kind, rate);
  rig.Load(Volume(volume));
  rig.Match(true);
  rig.Run(0.6);
  return rig.Gain();
}

bool Near(double a, double b, double within) {
  if (std::fabs(a - b) <= within) return true;
  std::printf("  %.3f is not within %.3f of %.3f\n", a, within, b);
  return false;
}

void TestOffByDefault() {
  Rig rig;
  rig.Load(Volume(0.25));
  OPENAXE_EXPECT(rig.engine.GetParam(rig.amp, rig.Param()) == 0.0f);
  rig.Run(0.3);
  for (size_t i = 0; i < rig.out.size(); ++i) OPENAXE_EXPECT(rig.out[i] == rig.in[i] * 0.25f);
}

void TestCapturesComeOutAlike() {
  const double quiet = MatchedGain(0.2), loud = MatchedGain(3.0);  // 24 dB apart
  OPENAXE_EXPECT(Near(quiet, loud, 0.05));
  OPENAXE_EXPECT(Near(quiet, 8.0, 0.05));
}

void TestHowMuchItMayBoost() {
  // Too quiet to bring all the way up.
  OPENAXE_EXPECT(Near(MatchedGain(0.002), -53.98 + 24.0, 0.05));
  // Nothing to go by: left alone.
  OPENAXE_EXPECT(Near(MatchedGain(1e-6), -120.0, 0.05));
  Rig rig;
  rig.Load(Volume(0.0));
  rig.Match(true);
  rig.Run(0.3);
  for (const float v : rig.out) OPENAXE_EXPECT(v == 0.0f);
}

// What is not an amp comes out as loud as what goes in, or it would drive the amp
// after it at another level.
void TestPedalsKeepTheLevel() {
  for (const BlockKind kind : {BlockKind::kPedal, BlockKind::kOutboard, BlockKind::kSpace}) {
    OPENAXE_EXPECT(Near(MatchedGain(0.2, kind), 0.0, 0.05));
    OPENAXE_EXPECT(Near(MatchedGain(3.0, kind), 0.0, 0.05));
  }
  OPENAXE_EXPECT(Near(MatchedGain(0.2, BlockKind::kAmpCab), MatchedGain(0.2), 1e-6));
}

void TestSampleRateDoesNotMatter() {
  for (const char* name : {"lstm.nam", "wavenet_a1_standard.nam"}) {
    std::vector<double> boosts;
    for (const double rate : {44100.0, 48000.0, 96000.0}) {
      Rig off(BlockKind::kAmp, rate), on(BlockKind::kAmp, rate);
      off.Load(Example(name));
      on.Load(Example(name));
      on.Match(true);
      off.Run(0.6);
      on.Run(0.6);
      boosts.push_back(on.Gain() - off.Gain());
    }
    OPENAXE_EXPECT(std::fabs(boosts[1]) > 0.1);
    OPENAXE_EXPECT(Near(boosts[0], boosts[1], 0.01));
    OPENAXE_EXPECT(Near(boosts[2], boosts[1], 0.01));
  }
}

// However it was loaded: at once, in steps, or before the engine knew its rate.
void TestEveryWayOfLoading() {
  for (const char* name : {"lstm.nam", "wavenet.nam", "wavenet_a1_standard.nam", "slimmable_container.nam"}) {
    const std::string json = Example(name);
    Rig whole, steps, early(BlockKind::kAmp, kRate, false);
    whole.Load(json);
    steps.LoadInSteps(json);
    early.Load(json);
    early.engine.Reset(kRate, kFrames);
    for (Rig* rig : {&whole, &steps, &early}) {
      rig->Match(true);
      rig->Run(0.6);
    }
    Rig plain;
    plain.Load(json);
    plain.Run(0.6);
    OPENAXE_EXPECT(std::fabs(whole.Gain() - plain.Gain()) > 0.1);
    OPENAXE_EXPECT(Near(steps.Gain(), whole.Gain(), 0.01));
    OPENAXE_EXPECT(Near(early.Gain(), whole.Gain(), 0.01));
  }
}

// The next capture is judged by itself, not by the one before it.
void TestAnotherCaptureInTheSameBlock() {
  Rig rig;
  rig.Match(true);
  rig.Load(Volume(3.0));
  rig.Run(0.6);
  const double loud = rig.Gain();
  rig.Load(Volume(0.2));
  rig.Run(0.6);
  OPENAXE_EXPECT(Near(rig.Gain(), loud, 0.05));
  rig.engine.UnloadNamModel(rig.amp);
  rig.Run(0.6);
  OPENAXE_EXPECT(Near(rig.Gain(), 0.0, 1e-6));  // empty, it lets the signal through
}

void TestSwitchingItIsSmooth() {
  Rig rig;
  rig.Load(Volume(0.2));
  rig.Run(0.3);
  g_allocs = 0;
  rig.Match(true);
  rig.Run(0.5);
  const double on = rig.Gain();
  rig.Match(false);
  rig.Run(0.5);
  OPENAXE_EXPECT(g_allocs == 0);
  OPENAXE_EXPECT(Near(rig.Gain(), 20.0 * std::log10(0.2), 0.05));
  OPENAXE_EXPECT(on > rig.Gain() + 3.0);
  // The steepest a 440 Hz sine gets at its loudest, and a little for the change itself.
  const double steepest = 0.1 * 0.2 * std::pow(10.0, (on - rig.Gain()) / 20.0) * 6.283185 * 440.0 / kRate;
  for (size_t i = 1; i < rig.out.size(); ++i) {
    OPENAXE_EXPECT(std::fabs(rig.out[i] - rig.out[i - 1]) < 1.1 * steepest);
  }
}

void TestChannels() {
  Rig rig;
  OPENAXE_EXPECT(rig.engine.EnableChannels());
  rig.engine.EnableScenes();
  const double volumes[] = {0.2, 3.0};
  for (int c = 0; c < 2; ++c) {
    OPENAXE_EXPECT(rig.engine.BeginChannelEdit(rig.amp, c));
    rig.Load(Volume(volumes[c]));
    rig.Match(true);
    rig.engine.EndChannelEdit();
  }
  rig.Run(0.6);
  const double a = rig.Gain();
  OPENAXE_EXPECT(rig.engine.SelectChannel(rig.amp, 1));
  rig.Run(0.6);
  OPENAXE_EXPECT(Near(rig.Gain(), a, 0.05));
  // It belongs to the channel, like the tone controls.
  rig.Match(false);
  rig.Run(0.6);
  OPENAXE_EXPECT(Near(rig.Gain(), 20.0 * std::log10(3.0), 0.05));
  OPENAXE_EXPECT(rig.engine.SelectChannel(rig.amp, 0));
  rig.Run(0.6);
  OPENAXE_EXPECT(Near(rig.Gain(), a, 0.05));
}

}  // namespace

int main() {
  AudioEngine::blocks_dc = false;
  TestOffByDefault();
  TestCapturesComeOutAlike();
  TestHowMuchItMayBoost();
  TestPedalsKeepTheLevel();
  TestSampleRateDoesNotMatter();
  TestEveryWayOfLoading();
  TestAnotherCaptureInTheSameBlock();
  TestSwitchingItIsSmooth();
  TestChannels();
  return openaxe::test::g_failures == 0 ? 0 : 1;
}
