// Captures at twice their rate (issue #574): far less aliasing, and otherwise the same
// sound, a little later.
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

#include "openaxe/api.h"
#include "openaxe/dsp/nam_amp.h"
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

using openaxe::dsp::NamAmp;
using openaxe::engine::AudioEngine;
using openaxe::engine::BlockId;
using openaxe::engine::kInRailId;
using openaxe::engine::kOutRailId;
using openaxe::graph::BlockKind;
using Signal = std::vector<float>;

constexpr double kPi = 3.14159265358979323846;
constexpr int kFrames = 64;

std::string Example(const std::string& name) {
  std::ifstream file(std::string(NAM_CORE_EXAMPLE_MODELS_DIR) + "/" + name);
  std::stringstream text;
  text << file.rdbuf();
  return text.str();
}
const std::string kLinear =
    R"({"version": "0.5.4", "architecture": "Linear", "config": {"receptive_field": 1, "bias": false},)"
    R"( "weights": [0.5], "sample_rate": 48000})";

Signal Sine(double hz, double rate, int length, double level = 0.5) {
  Signal out(static_cast<size_t>(length));
  for (int i = 0; i < length; ++i) out[static_cast<size_t>(i)] = static_cast<float>(level * std::sin(2 * kPi * hz * i / rate));
  return out;
}

// A low note with a few overtones, whose harmonics all stay under 24 kHz.
Signal Note(double rate, int length) {
  Signal out = Sine(110.0, rate, length, 0.1);
  const Signal third = Sine(330.0, rate, length, 0.03);
  for (size_t i = 0; i < out.size(); ++i) out[i] += third[i];
  return out;
}

Signal Run(NamAmp& amp, const Signal& in, int block = kFrames) {
  Signal out(in.size());
  for (size_t at = 0; at < in.size(); at += static_cast<size_t>(block)) {
    amp.Process(&in[at], &out[at], static_cast<int>(std::min(in.size() - at, static_cast<size_t>(block))));
  }
  return out;
}

double Db(double power) { return 10.0 * std::log10(power + 1e-20); }

// What differs between `late`, `delay` samples later, and `x`, against `x`.
double DifferenceDb(const Signal& x, const Signal& late, int delay, size_t from) {
  double apart = 0.0, whole = 0.0;
  for (size_t i = from; i + static_cast<size_t>(delay) < x.size(); ++i) {
    const double d = late[i + static_cast<size_t>(delay)] - x[i];
    apart += d * d;
    whole += double{x[i]} * x[i];
  }
  return Db(apart / whole);
}

// Everything that is not a harmonic of a sine of `hz`, up to 20 kHz, against all of it.
// `hz` in whole numbers: over one second at 48 kHz each frequency then fits exactly.
double AliasDb(const Signal& out, int hz) {
  constexpr int kSecond = 48000;
  const float* const x = &out[out.size() - kSecond];
  double harmonics = 0.0, aliases = 0.0;
  const auto power_at = [&](int f) {
    const double turn = 2.0 * std::cos(2.0 * kPi * f / kSecond);
    double a = 0.0, b = 0.0;
    for (int i = 0; i < kSecond; ++i) {
      const double next = x[i] + turn * a - b;
      b = a;
      a = next;
    }
    return a * a + b * b - turn * a * b;
  };
  for (int k = 1; k * hz <= 20000; ++k) harmonics += power_at(k * hz);
  // Where the harmonics over 24 kHz fold to.
  for (int k = 24000 / hz + 1; k * hz < 5 * kSecond; ++k) {
    const int folded = std::abs((k * hz + 24000) % kSecond - 24000);
    if (folded >= 20 && folded <= 20000 && folded % hz != 0) aliases += power_at(folded);
  }
  return Db(aliases / (harmonics + aliases));
}

struct Prepared {
  NamAmp amp;
  Prepared(const std::string& json, bool oversampling, double rate = 48000.0, int block = kFrames) {
    amp.SetOversampling(oversampling);
    OPENAXE_EXPECT(!amp.LoadModelFromJson(json));
    amp.Reset(rate, block);
  }
};

void TestLessAliasing() {
  for (const char* name : {"wavenet_a1_standard.nam", "A2.nam"}) {
    const std::string json = Example(name);
    for (int hz : {1319, 4987}) {
      const Signal in = Sine(hz, 48000.0, 72000);
      Prepared off(json, false), on(json, true);
      const double before = AliasDb(Run(off.amp, in), hz), after = AliasDb(Run(on.amp, in), hz);
      std::printf("%s at %d Hz: aliases %.1f dB, oversampled %.1f dB\n", name, hz, before, after);
      OPENAXE_EXPECT(after < before - 6.0);
    }
  }
}

// Where nothing aliases there is nothing to remove, and the reported delay is right.
void TestSameSoundLater() {
  for (const char* name : {"wavenet_a1_standard.nam", "A2.nam", "lstm.nam"}) {
    const std::string json = Example(name);
    for (double rate : {48000.0, 44100.0, 96000.0}) {
      const Signal in = Note(rate, static_cast<int>(rate));
      Prepared off(json, false, rate), on(json, true, rate);
      const int delay = on.amp.ResamplingLatency() - off.amp.ResamplingLatency();
      OPENAXE_EXPECT(delay == (rate == 96000.0 ? 50 : rate == 48000.0 ? 25 : 23));
      const double apart = DifferenceDb(Run(off.amp, in), Run(on.amp, in), delay, in.size() / 2);
      std::printf("%s at %.0f: %d samples later, %.1f dB apart\n", name, rate, delay, apart);
      OPENAXE_EXPECT(apart < -45.0);
      OPENAXE_EXPECT(NamAmp::UsualLatency(rate, kFrames, true) == on.amp.ResamplingLatency());
    }
  }
}

void TestBlockSizesAgree() {
  const std::string json = Example("wavenet_a1_standard.nam");
  const Signal in = Note(48000.0, 9600);
  Prepared small(json, true), large(json, true, 48000.0, 512);
  const Signal a = Run(small.amp, in, 37), b = Run(large.amp, in, 512);
  for (size_t i = 0; i < a.size(); ++i) OPENAXE_EXPECT(std::abs(a[i] - b[i]) < 1e-5f);
}

// Off again is as if it had never been on.
void TestOffIsUntouched() {
  const std::string json = Example("wavenet_a1_standard.nam");
  const Signal in = Note(48000.0, 9600);
  Prepared never(json, false), was(json, true);
  (void)Run(was.amp, in);
  was.amp.SetOversampling(false);
  was.amp.Reset(48000.0, kFrames);
  OPENAXE_EXPECT(was.amp.ResamplingLatency() == 0);
  OPENAXE_EXPECT(Run(was.amp, in) == Run(never.amp, in));
}

// In steps, or turned on later: the same as loading with it on.
void TestEveryWayOfLoading() {
  for (const char* name : {"wavenet_a1_standard.nam", "A2.nam", "lstm.nam", "slimmable_wavenet.nam"}) {
    const std::string json = Example(name);
    for (double slim : {-1.0, 0.0}) {
      const Signal in = Note(48000.0, 9600);
      NamAmp direct;
      direct.SetOversampling(true);
      OPENAXE_EXPECT(!direct.LoadModelFromJson(json));
      if (slim >= 0.0) direct.SetSlimSize(slim);
      direct.Reset(48000.0, kFrames);
      const Signal expected = Run(direct, in);

      NamAmp stepped, plain;
      stepped.SetOversampling(true);
      for (NamAmp* amp : {&stepped, &plain}) {
        openaxe::dsp::NamModelLoader loader(*amp, json, 48000.0, kFrames, slim);
        auto status = openaxe::dsp::NamModelLoader::Status::kMore;
        while (status == openaxe::dsp::NamModelLoader::Status::kMore) status = loader.Step();
        OPENAXE_EXPECT(status == openaxe::dsp::NamModelLoader::Status::kReady);
      }
      OPENAXE_EXPECT(stepped.LevelDb() == plain.LevelDb());
      OPENAXE_EXPECT(Run(stepped, in) == expected);

      NamAmp later;
      OPENAXE_EXPECT(!later.LoadModelFromJson(json));
      if (slim >= 0.0) later.SetSlimSize(slim);
      later.SetOversampling(true);
      later.Reset(48000.0, kFrames);
      OPENAXE_EXPECT(Run(later, in) == expected);
    }
  }
}

void TestLinearModelsAreLeftAlone() {
  Prepared linear(kLinear, true);
  OPENAXE_EXPECT(linear.amp.ResamplingLatency() == 0);
  const Signal in = Note(48000.0, 960), out = Run(linear.amp, in);
  for (size_t i = 0; i < in.size(); ++i) OPENAXE_EXPECT(std::abs(out[i] - 0.5f * in[i]) < 1e-7f);
}

struct Rig {
  AudioEngine engine;
  BlockId amp;

  explicit Rig(bool channels = false) {
    if (channels) {
      OPENAXE_EXPECT(engine.EnableChannels());
      engine.EnableScenes();
    }
    amp = engine.AddBlock(BlockKind::kAmp, 0, 0);
    OPENAXE_EXPECT(engine.Connect(kInRailId, 0, amp, 0).ok);
    OPENAXE_EXPECT(engine.Connect(amp, 0, kOutRailId, 0).ok);
    engine.Reset(48000.0, kFrames);
  }
  Signal Play(const Signal& in) {
    Signal l(in.size()), r(in.size());
    t_count_allocs = true;
    for (size_t at = 0; at + kFrames <= in.size(); at += kFrames) {
      const float* const ins[2] = {&in[at], &in[at]};
      float* const outs[2] = {&l[at], &r[at]};
      engine.Process(ins, 2, outs, 2, kFrames);
    }
    t_count_allocs = false;
    return l;
  }
};

void TestRig() {
  const std::string json = Example("wavenet_a1_standard.nam");
  const Signal in = Note(48000.0, 48000);
  for (bool channels : {false, true}) {
    Rig off(channels), on(channels), later(channels);
    on.engine.SetModelOversampling(true);
    for (Rig* rig : {&off, &on, &later}) OPENAXE_EXPECT(!rig->engine.LoadNamModelJson(rig->amp, json));
    const Signal plain = off.Play(in);
    (void)later.Play(in);
    later.engine.SetModelOversampling(true);
    OPENAXE_EXPECT(off.engine.LatencySamples() == 0);
    for (Rig* rig : {&on, &later}) {
      OPENAXE_EXPECT(rig->engine.LatencySamples() == 25);
      OPENAXE_EXPECT(DifferenceDb(plain, rig->Play(in), 25, 24000) < -45.0);
    }
    later.engine.SetModelOversampling(false);
    OPENAXE_EXPECT(later.engine.LatencySamples() == 0);
    OPENAXE_EXPECT(DifferenceDb(plain, later.Play(in), 0, 24000) < -90.0);
  }
  OPENAXE_EXPECT(g_allocs == 0);
}

// An oversampled amp beside a plain one, which waits for it: they add up as before.
void TestParallelAmpsStayInStep() {
  const Signal in = Note(48000.0, 48000);
  const auto play = [&](bool oversampling) {
    AudioEngine engine;
    engine.SetModelOversampling(oversampling);
    const BlockId a = engine.AddBlock(BlockKind::kAmp, 0, 0), b = engine.AddBlock(BlockKind::kAmp, 1, 0);
    const BlockId mixer = engine.AddBlock(BlockKind::kMixer, 0, 1);
    for (BlockId id : {a, b}) {
      OPENAXE_EXPECT(engine.Connect(kInRailId, 0, id, 0).ok);
      OPENAXE_EXPECT(engine.Connect(id, 0, mixer, id == a ? 0 : 1).ok);
    }
    OPENAXE_EXPECT(engine.Connect(mixer, 0, kOutRailId, 0).ok);
    engine.Reset(48000.0, kFrames);
    OPENAXE_EXPECT(!engine.LoadNamModelJson(a, Example("wavenet_a1_standard.nam")));
    OPENAXE_EXPECT(!engine.LoadNamModelJson(b, kLinear));
    Signal l(in.size()), r(in.size());
    for (size_t at = 0; at + kFrames <= in.size(); at += kFrames) {
      const float* const ins[2] = {&in[at], &in[at]};
      float* const outs[2] = {&l[at], &r[at]};
      engine.Process(ins, 2, outs, 2, kFrames);
    }
    return l;
  };
  OPENAXE_EXPECT(DifferenceDb(play(false), play(true), 25, 24000) < -45.0);
}

void TestApi() {
  const std::string json = Example("wavenet_a1_standard.nam");
  OpenAxeGraph* const graph = openaxe_graph_create();
  openaxe_reset(graph, 48000.0, kFrames);
  const int32_t amp = openaxe_add_block(graph, OPENAXE_BLOCK_AMP, 0, 0);
  OPENAXE_EXPECT(openaxe_connect(graph, OPENAXE_IN_RAIL, 0, amp, 0) >= 0);
  OPENAXE_EXPECT(openaxe_connect(graph, amp, 0, OPENAXE_OUT_RAIL, 0) >= 0);
  OPENAXE_EXPECT(openaxe_get_model_oversampling(graph) == 0);
  openaxe_set_model_oversampling(graph, 1);
  OPENAXE_EXPECT(openaxe_get_model_oversampling(graph) == 1);

  for (int told : {1, 0}) {
    OpenAxeAsset* const asset =
        openaxe_asset_begin_model(json.data(), static_cast<int32_t>(json.size()), 48000.0, kFrames, -1.0);
    openaxe_asset_set_oversampling(asset, told);
    OPENAXE_EXPECT(openaxe_asset_finish(asset) == 1);
    OPENAXE_EXPECT(openaxe_asset_commit(graph, amp, -1, asset, 1) == OPENAXE_COMMIT_DONE);
    openaxe_asset_destroy(asset);
    OPENAXE_EXPECT(openaxe_get_rig_latency(graph) == 25);
  }

  // A preset switch keeps the setting, even one changed while the new rig was built.
  OpenAxeGraph* staged = openaxe_staged_graph_create(graph);
  OPENAXE_EXPECT(openaxe_get_model_oversampling(staged) == 1);
  openaxe_reset(staged, 48000.0, kFrames);
  openaxe_set_model_oversampling(graph, 0);
  OPENAXE_EXPECT(openaxe_staged_graph_commit(graph, staged, 1, 0) == 1);
  Signal silence(kFrames), l(kFrames), r(kFrames);
  const float* const ins[2] = {silence.data(), silence.data()};
  float* const outs[2] = {l.data(), r.data()};
  for (int i = 0; i < 20; ++i) openaxe_process(graph, ins, 2, outs, 2, kFrames);
  OPENAXE_EXPECT(openaxe_get_model_oversampling(graph) == 0);
  openaxe_graph_destroy(graph);
}

// A channel that loads while audio plays need not stop it, if told of the setting.
void TestLiveLoad() {
  const std::string json = Example("wavenet_a1_standard.nam");
  for (bool told : {true, false}) {
    Rig rig(true);
    rig.engine.SetModelOversampling(true);
    (void)rig.Play(Note(48000.0, 4800));
    auto asset = AudioEngine::PreparedAsset::Model(json, 48000.0, kFrames);
    asset->SetModelOversampling(told);
    OPENAXE_EXPECT(asset->Finish() == AudioEngine::PreparedAsset::Status::kReady);
    OPENAXE_EXPECT(rig.engine.CommitAsset(rig.amp, -1, asset, false) ==
                   (told ? AudioEngine::CommitResult::kDone : AudioEngine::CommitResult::kNeedsSuspend));
  }
}

}  // namespace

int main() {
  TestLessAliasing();
  TestSameSoundLater();
  TestBlockSizesAgree();
  TestOffIsUntouched();
  TestEveryWayOfLoading();
  TestLinearModelsAreLeftAlone();
  TestRig();
  TestParallelAmpsStayInStep();
  TestApi();
  TestLiveLoad();
  return openaxe::test::g_failures == 0 ? 0 : 1;
}
