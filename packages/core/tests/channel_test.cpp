// Four channels in one amp or cab block (issues #727, #728): what belongs to a channel and what
// to a scene, and switching between them while audio plays. A switch is checked
// against rigs that sat on each channel all along.
#include "openaxe/engine.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <memory>
#include <new>
#include <random>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

#include "openaxe/api.h"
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
using openaxe::engine::kChannelCount;
using openaxe::engine::kInRailId;
using openaxe::engine::kOutRailId;
using openaxe::engine::kSceneCount;
using openaxe::graph::BlockKind;

constexpr int kFrames = 64;
constexpr double kRate = 48000.0;
constexpr int kBass = 3, kMid = 4, kTreble = 5, kSlim = 2;
constexpr int kSettle = static_cast<int>(0.050 * kRate) / kFrames + 1;  // buffers

std::string Json(const std::string& name) {
  std::ifstream file(std::string(NAM_CORE_EXAMPLE_MODELS_DIR) + "/" + name);
  std::stringstream text;
  text << file.rdbuf();
  return text.str();
}

struct Rig {
  AudioEngine engine;
  BlockId amp;
  openaxe::engine::EdgeId out_cable;
  size_t n = 0;
  std::vector<float> in, out;
  float level = 0.2f;

  explicit Rig(BlockKind kind = BlockKind::kAmp, double rate = kRate) {
    amp = engine.AddBlock(kind, 0, 0);
    OPENAXE_EXPECT(engine.Connect(kInRailId, 0, amp, 0).ok);
    const auto cable = engine.Connect(amp, 0, kOutRailId, 0);
    OPENAXE_EXPECT(cable.ok);
    out_cable = cable.id;
    engine.Reset(rate, kFrames);
  }
  void Load(int channel, const std::string& json) {
    OPENAXE_EXPECT(engine.BeginChannelEdit(amp, channel));
    OPENAXE_EXPECT(!engine.LoadNamModelJson(amp, json));
    engine.EndChannelEdit();
  }
  void Buffer(const float* input) {
    float o_buf[kFrames];
    const float* i[1] = {input};
    float* o[1] = {o_buf};
    t_count_allocs = true;
    engine.Process(i, 1, o, 1, kFrames);
    t_count_allocs = false;
    out.insert(out.end(), o_buf, o_buf + kFrames);
  }
  void Run(int buffers) {
    float buf[kFrames];
    for (int b = 0; b < buffers; ++b) {
      for (float& v : buf) {
        const double t = static_cast<double>(n++) / kRate;
        v = level * static_cast<float>(0.7 * std::sin(6.283185 * 196.0 * t) + 0.3 * std::sin(6.283185 * 659.0 * t));
      }
      in.insert(in.end(), buf, buf + kFrames);
      Buffer(buf);
    }
  }
  float Peak(size_t from, size_t to) const {
    float peak = 0.0f;
    for (size_t i = from; i < std::min(to, out.size()); ++i) peak = std::max(peak, std::fabs(out[i]));
    return peak;
  }
};

// ── What belongs to a channel ───────────────────────────────────────────

// A knob the host moves is the one of the channel that plays (issue #731).
void TestAutomationFollowsTheChannel() {
  Rig rig;
  OPENAXE_EXPECT(rig.engine.EnableChannels());
  rig.engine.EnableScenes();
  OPENAXE_EXPECT(rig.engine.BindAutomationSlot(1, rig.amp));
  const auto bass = [&](int channel) {
    rig.engine.BeginChannelEdit(rig.amp, channel);
    const float value = rig.engine.GetParam(rig.amp, kBass);
    rig.engine.EndChannelEdit();
    return value;
  };
  rig.engine.SetAutomationParamNormalized(1, kBass, 0.25f);
  const float a = bass(0);
  OPENAXE_EXPECT(rig.engine.SelectChannel(rig.amp, 2));
  rig.engine.SetAutomationParamNormalized(1, kBass, 0.75f);
  OPENAXE_EXPECT(bass(0) == a);
  OPENAXE_EXPECT(bass(2) > a);
  OPENAXE_EXPECT(std::fabs(rig.engine.GetAutomationParamNormalized(1, kBass) - 0.75f) < 1e-5f);
  rig.engine.RecallScene(1);  // still on A
  OPENAXE_EXPECT(std::fabs(rig.engine.GetAutomationParamNormalized(1, kBass) - 0.25f) < 1e-5f);
}

void TestWhichKindsHaveChannels() {
  for (const BlockKind kind :
       {BlockKind::kAmp, BlockKind::kAmpCab, BlockKind::kPedal, BlockKind::kOutboard, BlockKind::kSpace,
        BlockKind::kCab}) {
    Rig rig(kind);
    OPENAXE_EXPECT(rig.engine.GetChannel(rig.amp) == -1);
    OPENAXE_EXPECT(!rig.engine.SelectChannel(rig.amp, 1));
    OPENAXE_EXPECT(rig.engine.EnableChannels());
    OPENAXE_EXPECT(rig.engine.GetChannel(rig.amp) == 0);
    OPENAXE_EXPECT(rig.engine.SelectChannel(rig.amp, 3));
    OPENAXE_EXPECT(rig.engine.GetChannel(rig.amp) == 3);
    OPENAXE_EXPECT(!rig.engine.SelectChannel(rig.amp, 4));
    OPENAXE_EXPECT(!rig.engine.SelectChannel(rig.amp, -1));
    const BlockId added = rig.engine.AddBlock(kind, 0, 1);  // later blocks have them too
    OPENAXE_EXPECT(rig.engine.GetChannel(added) == 0);
  }
  Rig rig(BlockKind::kReverb);
  OPENAXE_EXPECT(rig.engine.EnableChannels());
  OPENAXE_EXPECT(rig.engine.GetChannel(rig.amp) == -1);
  OPENAXE_EXPECT(!rig.engine.SelectChannel(rig.amp, 1));
  OPENAXE_EXPECT(!rig.engine.BeginChannelEdit(rig.amp, 1));

  Rig scenes;
  scenes.engine.EnableScenes();
  OPENAXE_EXPECT(!scenes.engine.EnableChannels());

  // Without blocks a rig with scenes can become one with channels, and back.
  AudioEngine empty;
  empty.Reset(48000.0, 128);
  empty.EnableScenes();
  OPENAXE_EXPECT(empty.EnableChannels());
  empty.DisableChannels();
  OPENAXE_EXPECT(!empty.ChannelsEnabled() && empty.EnableChannels());
  const auto amp = empty.AddBlock(BlockKind::kAmp, 0, 0);
  empty.DisableChannels();
  OPENAXE_EXPECT(empty.ChannelsEnabled());
  empty.RecallScene(2);
  OPENAXE_EXPECT(empty.SelectChannel(amp, 3));
  OPENAXE_EXPECT(empty.GetChannel(amp) == 3);
  empty.RecallScene(0);
  OPENAXE_EXPECT(empty.GetChannel(amp) == 0);
}

void TestEditsBelongToTheChannel() {
  Rig rig;
  AudioEngine& e = rig.engine;
  e.SetParam(rig.amp, kBass, 4.0f);
  e.SetInputTrim(rig.amp, 0.5f);
  OPENAXE_EXPECT(!e.LoadNamModelJson(rig.amp, Json("lstm.nam")));
  e.SetModelSourceInfo(rig.amp, "Clean", "clean.nam");
  OPENAXE_EXPECT(e.EnableChannels());
  OPENAXE_EXPECT(e.GetParam(rig.amp, kBass) == 4.0f);
  OPENAXE_EXPECT(e.GetInputTrim(rig.amp) == 0.5f);
  OPENAXE_EXPECT(e.BlockModelAsset(rig.amp)->name == "Clean");
  e.EnableScenes();

  // A channel never used starts as a copy, model included.
  OPENAXE_EXPECT(!e.ChannelUsed(rig.amp, 1));
  e.RecallScene(2);
  OPENAXE_EXPECT(e.SelectChannel(rig.amp, 1));
  OPENAXE_EXPECT(e.ChannelUsed(rig.amp, 1));
  OPENAXE_EXPECT(e.GetParam(rig.amp, kBass) == 4.0f);
  OPENAXE_EXPECT(e.BlockHasModel(rig.amp));
  OPENAXE_EXPECT(e.BlockModelAsset(rig.amp)->name == "Clean");

  // The knobs, trims and model of one leave the other alone.
  e.SetParam(rig.amp, kBass, -3.0f);
  e.SetOutputTrim(rig.amp, 0.25f);
  OPENAXE_EXPECT(!e.LoadNamModelJson(rig.amp, Json("wavenet.nam")));
  e.SetModelSourceInfo(rig.amp, "Lead", "lead.nam");
  e.RecallScene(0);
  OPENAXE_EXPECT(e.GetChannel(rig.amp) == 0);
  OPENAXE_EXPECT(e.GetParam(rig.amp, kBass) == 4.0f);
  OPENAXE_EXPECT(e.GetOutputTrim(rig.amp) == 1.0f);
  OPENAXE_EXPECT(e.BlockModelAsset(rig.amp)->name == "Clean");
  OPENAXE_EXPECT(e.BlockModelAsset(rig.amp)->json == Json("lstm.nam"));

  // An edit is there in every scene on that channel; bypass is the scene's own.
  e.RecallScene(5);
  OPENAXE_EXPECT(e.SelectChannel(rig.amp, 1));
  e.SetParam(rig.amp, kMid, 7.0f);
  e.SetBypass(rig.amp, true);
  e.RecallScene(2);
  OPENAXE_EXPECT(e.GetParam(rig.amp, kMid) == 7.0f);
  OPENAXE_EXPECT(!e.IsBypassed(rig.amp));
  OPENAXE_EXPECT(e.ReadScene(rig.amp, 5)->type == 1);
  OPENAXE_EXPECT(e.ReadScene(rig.amp, 5)->output_trim == 0.25f);
  OPENAXE_EXPECT(e.ReadScene(rig.amp, 0)->type == 0);

  // Editing a channel no scene is on, from one thread only.
  OPENAXE_EXPECT(e.BeginChannelEdit(rig.amp, 3));
  OPENAXE_EXPECT(!e.BeginChannelEdit(rig.amp, 2));
  e.SetParam(rig.amp, kTreble, 9.0f);
  OPENAXE_EXPECT(e.GetChannel(rig.amp) == 1);  // the scene has not moved
  std::thread([&] { OPENAXE_EXPECT(e.GetParam(rig.amp, kTreble) == 0.0f); }).join();
  e.EndChannelEdit();
  OPENAXE_EXPECT(e.GetParam(rig.amp, kTreble) == 0.0f);
  OPENAXE_EXPECT(e.SelectChannel(rig.amp, 3));
  OPENAXE_EXPECT(e.GetParam(rig.amp, kTreble) == 9.0f);

  // A failed load changes nothing, also for a channel that shares its model.
  const std::string before = e.BlockModelAsset(rig.amp)->json;
  OPENAXE_EXPECT(e.LoadNamModelJson(rig.amp, "{}").has_value());
  OPENAXE_EXPECT(e.BlockModelAsset(rig.amp)->json == before);
  e.UnloadNamModel(rig.amp);
  OPENAXE_EXPECT(!e.BlockHasModel(rig.amp));
  e.RecallScene(2);
  e.SelectChannel(rig.amp, 1);
  OPENAXE_EXPECT(e.BlockHasModel(rig.amp));
}

// Decaying noise, `length` samples long.
std::vector<float> Ir(unsigned seed, int length) {
  std::mt19937 rng(seed);
  std::vector<float> ir(static_cast<size_t>(length));
  for (size_t i = 0; i < ir.size(); ++i) {
    const float noise = static_cast<float>(rng() % 2001) / 1000.0f - 1.0f;
    ir[i] = noise * std::exp(-5.0f * static_cast<float>(i) / static_cast<float>(length));
  }
  return ir;
}

void TestCabEditsBelongToTheChannel() {
  Rig rig(BlockKind::kCab);
  AudioEngine& e = rig.engine;
  const auto load = [&](const std::vector<float>& ir) { e.LoadIr(rig.amp, ir.data(), static_cast<int>(ir.size())); };
  load(Ir(1, 500));
  e.SetIrSourceInfo(rig.amp, "Room", "room.wav");
  e.SetParam(rig.amp, 1, 90.0f);
  OPENAXE_EXPECT(e.EnableChannels());
  e.EnableScenes();
  OPENAXE_EXPECT(e.GetParam(rig.amp, 1) == 90.0f);
  OPENAXE_EXPECT(e.BlockIrAsset(rig.amp)->name == "Room");
  e.RecallScene(3);
  OPENAXE_EXPECT(e.SelectChannel(rig.amp, 2));
  OPENAXE_EXPECT(e.IrLength(rig.amp) == 500);
  OPENAXE_EXPECT(e.BlockIrAsset(rig.amp)->name == "Room");
  e.SetParam(rig.amp, 0, 0.5f);
  load(Ir(2, 700));
  e.SetIrSourceInfo(rig.amp, "Hall", "hall.wav");
  e.RecallScene(0);
  OPENAXE_EXPECT(e.IrLength(rig.amp) == 500);
  OPENAXE_EXPECT(e.GetParam(rig.amp, 0) == 1.0f);
  OPENAXE_EXPECT(e.BlockIrAsset(rig.amp)->name == "Room");
  e.RecallScene(5);
  e.SelectChannel(rig.amp, 2);
  OPENAXE_EXPECT(e.IrLength(rig.amp) == 700);
  OPENAXE_EXPECT(e.GetParam(rig.amp, 0) == 0.5f);
  OPENAXE_EXPECT(e.BlockIrAsset(rig.amp)->path == "hall.wav");
  e.UnloadIr(rig.amp);
  OPENAXE_EXPECT(e.IrLength(rig.amp) == 0);
  OPENAXE_EXPECT(!e.BlockIrAsset(rig.amp));
  e.RecallScene(0);
  OPENAXE_EXPECT(e.IrLength(rig.amp) == 500);
}

// Slim size changes the model itself, so a channel that shares one gets its own.
void TestSlimSizeStaysWithItsChannel() {
  Rig rig;
  AudioEngine& e = rig.engine;
  OPENAXE_EXPECT(!e.LoadNamModelJson(rig.amp, Json("slimmable_container.nam")));
  OPENAXE_EXPECT(e.BlockModelInfo(rig.amp)->is_slimmable);
  OPENAXE_EXPECT(e.EnableChannels());
  rig.Run(100);
  const float full = rig.Peak(50 * kFrames, 100 * kFrames);
  OPENAXE_EXPECT(e.SelectChannel(rig.amp, 1));
  e.SetParam(rig.amp, kSlim, 0.0f);
  OPENAXE_EXPECT(e.GetParam(rig.amp, kSlim) == 0.0f);
  rig.Run(100);
  const float slim = rig.Peak(150 * kFrames, 200 * kFrames);
  OPENAXE_EXPECT(std::fabs(slim - full) > 1e-4f);  // or this proves nothing
  e.SelectChannel(rig.amp, 0);
  OPENAXE_EXPECT(e.GetParam(rig.amp, kSlim) == 1.0f);
  rig.Run(100);
  OPENAXE_EXPECT(std::fabs(rig.Peak(250 * kFrames, 300 * kFrames) - full) < 0.05f * full);
}

void TestCApi() {
  OpenAxeGraph* graph = openaxe_graph_create();
  const int32_t amp = openaxe_add_block(graph, OPENAXE_BLOCK_AMP, 0, 0);
  openaxe_reset(graph, kRate, kFrames);
  OPENAXE_EXPECT(openaxe_channels_enabled(graph) == 0);
  OPENAXE_EXPECT(openaxe_enable_channels(graph) == 1);
  openaxe_enable_scenes(graph);
  OPENAXE_EXPECT(openaxe_channel_used(graph, amp, 2) == 0);
  OPENAXE_EXPECT(openaxe_begin_channel_edit(graph, amp, 2) == 1);
  openaxe_set_param(graph, amp, kBass, 5.0f);
  openaxe_end_channel_edit(graph);
  OPENAXE_EXPECT(openaxe_channel_used(graph, amp, 2) == 1);
  OPENAXE_EXPECT(openaxe_get_param(graph, amp, kBass) == 0.0f);
  OPENAXE_EXPECT(openaxe_select_channel(graph, amp, 2) == 1);
  OPENAXE_EXPECT(openaxe_get_channel(graph, amp) == 2);
  OPENAXE_EXPECT(openaxe_get_param(graph, amp, kBass) == 5.0f);
  openaxe_graph_destroy(graph);
}

// ── Switching ───────────────────────────────────────────────────────────

// Models, knobs and trims that all differ.
void Fill(Rig& rig) {
  AudioEngine& e = rig.engine;
  const bool cab = e.KindOf(rig.amp) == BlockKind::kCab;
  OPENAXE_EXPECT(e.EnableChannels());
  const std::array<const char*, kChannelCount> models{"wavenet.nam", "slimmable_container.nam",
                                                          "slimmable_wavenet.nam", "wavenet_condition_dsp.nam"};
  for (int c = 0; c < kChannelCount; ++c) {
    if (!cab) rig.Load(c, Json(models[static_cast<size_t>(c)]));
    OPENAXE_EXPECT(e.BeginChannelEdit(rig.amp, c));
    if (cab) {  // shorter than the warm-up, so that a switch can settle completely
      const auto ir = Ir(static_cast<unsigned>(c) + 1, 600 + 400 * c);
      e.LoadIr(rig.amp, ir.data(), static_cast<int>(ir.size()));
      e.SetParam(rig.amp, 0, 1.0f - 0.2f * static_cast<float>(c));
      e.SetParam(rig.amp, 1, 20.0f + 60.0f * static_cast<float>(c));
      e.SetParam(rig.amp, 2, 20000.0f - 4000.0f * static_cast<float>(c));
    } else {
      e.SetParam(rig.amp, kBass, 3.0f * static_cast<float>(c) - 4.0f);
    }
    e.SetInputTrim(rig.amp, 1.0f - 0.15f * static_cast<float>(c));
    e.EndChannelEdit();
  }
  e.EnableScenes();
  for (int s = 0; s < kSceneCount; ++s) {
    e.RecallScene(s);
    e.SelectChannel(rig.amp, s % kChannelCount);
    e.SetBypass(rig.amp, s >= kChannelCount);
  }
  e.RecallScene(0);
}

float SteadyPeak(const char* what, Rig& rig, int scene) {
  rig.engine.RecallScene(scene);
  rig.Run(200);
  const float peak = rig.Peak(rig.out.size() - 100 * kFrames, rig.out.size());
  if (!(peak > 1e-5f)) std::printf("%s: scene %d is silent\n", what, scene);
  OPENAXE_EXPECT(peak > 1e-5f);
  return peak;
}

// The control: how far one amp without channels strays as it goes in and out of bypass.
float PlainBypassOvershoot() {
  float worst = 0.0f;
  for (const char* const model : {"wavenet.nam", "slimmable_container.nam", "slimmable_wavenet.nam"}) {
    const auto make = [&](float trim) {
      auto rig = std::make_unique<Rig>();
      OPENAXE_EXPECT(!rig->engine.LoadNamModelJson(rig->amp, Json(model)));
      rig->engine.SetInputTrim(rig->amp, 0.85f);
      rig->engine.SetOutputTrim(rig->amp, trim);
      return rig;
    };
    auto probe = make(1.0f);
    probe->Run(200);
    const float trim = 0.1f / probe->Peak(100 * kFrames, 200 * kFrames);
    auto rig = make(trim), on = make(trim), off = make(trim);
    off->engine.SetBypass(off->amp, true);
    std::mt19937 rng(7);
    for (int k = 0; k < 500; ++k) {
      const int buffers = 5 + static_cast<int>(rng() % 80);
      rig->engine.SetBypass(rig->amp, k % 2 == 1);
      const size_t from = rig->out.size();
      for (Rig* r : {rig.get(), on.get(), off.get()}) r->Run(buffers);
      for (size_t i = k < 4 ? rig->out.size() : from; i < rig->out.size(); ++i) {
        worst = std::max({worst, std::min(on->out[i], off->out[i]) - rig->out[i],
                          rig->out[i] - std::max(on->out[i], off->out[i])});
      }
    }
  }
  std::printf("plain bypass, no channels: outside by %.5f\n", static_cast<double>(worst));
  return worst;
}

// Random scene changes over every channel, or over bypassed scenes too. At every sample
// the output lies between what the rigs that never switched put out, which leaves
// no room for a gap or a click, and 50 ms after the last change it is that rig's.
// A model coming out of bypass overshoots that a little, with or without channels
// (see PlainBypassOvershoot), so runs with bypassed scenes are allowed as much.
void TestRandomSwitching(float load_limit, int switches, bool bypasses, BlockKind kind = BlockKind::kAmp) {
  const bool dip = load_limit <= 0.0f;
  std::array<float, kChannelCount> trim{};
  {
    Rig probe(kind);
    Fill(probe);
    for (int c = 0; c < kChannelCount; ++c) trim[static_cast<size_t>(c)] = 0.1f / SteadyPeak("probe", probe, c);
  }
  // Every channel as loud as the others, so that none hides a fault in another.
  const auto make = [&](int scene) {
    auto rig = std::make_unique<Rig>(kind);
    Fill(*rig);
    for (int c = 0; c < kChannelCount; ++c) {
      rig->engine.BeginChannelEdit(rig->amp, c);
      rig->engine.SetOutputTrim(rig->amp, trim[static_cast<size_t>(c)]);
      rig->engine.EndChannelEdit();
    }
    rig->engine.SetChannelLoadLimit(load_limit);
    rig->engine.RecallScene(scene);
    return rig;
  };
  auto rig = make(0);
  std::vector<std::unique_ptr<Rig>> still;
  for (int s = 0; s < (bypasses ? kSceneCount : kChannelCount); ++s) still.push_back(make(s));
  const auto run = [&](int buffers) {
    rig->in.clear();
    rig->out.clear();
    rig->Run(buffers);
    for (auto& r : still) {
      r->in.clear();
      r->out.clear();
      r->Run(buffers);
    }
  };
  run(100);

  std::mt19937 rng(727);
  std::uniform_int_distribution<int> any_scene(0, (bypasses ? kSceneCount : kChannelCount) - 1);
  std::uniform_int_distribution<int> any_gap(0, 2 * kSettle);
  int scene = 0, most_running = 0, settled_checks = 0;
  float outside = 0.0f, settled = 0.0f;
  g_allocs = 0;
  int since = 1000;
  for (int k = 0; k < switches; ++k) {
    const int next = any_scene(rng);
    if (next != scene) since = 0;
    scene = next;
    rig->engine.RecallScene(scene);
    const int gap = any_gap(rng) / (k % 3 == 0 ? 8 : 1);  // some much quicker than a fade
    for (int b = 0; b <= gap; ++b) {
      run(1);
      most_running = std::max(most_running, rig->engine.RunningLanes(rig->amp));
      ++since;
      for (int i = 0; i < kFrames; ++i) {
        const size_t n = static_cast<size_t>(i);
        float lo = dip ? 0.0f : 1e9f, hi = dip ? 0.0f : -1e9f;
        for (const auto& r : still) {
          lo = std::min(lo, r->out[n]);
          hi = std::max(hi, r->out[n]);
        }
        outside = std::max({outside, lo - rig->out[n], rig->out[n] - hi});
        if (since > kSettle) {
          const float off = std::fabs(rig->out[n] - still[static_cast<size_t>(scene)]->out[n]);
          settled = std::max(settled, off);
          ++settled_checks;
        }
      }
      if (since > kSettle) OPENAXE_EXPECT(rig->engine.RunningLanes(rig->amp) <= 1);
    }
  }
  std::printf("%s %s%s: %d switches, outside by %.5f, off by %.5f once settled, %d running at most, %d allocations\n",
              kind == BlockKind::kCab ? "cab" : "amp", dip ? "dip" : "crossfade", bypasses ? " and bypass" : "", switches, static_cast<double>(outside), static_cast<double>(settled),
              most_running, g_allocs);
  OPENAXE_EXPECT(settled_checks > 1000);
  OPENAXE_EXPECT(outside < std::max(0.005f, bypasses ? PlainBypassOvershoot() : 0.0f));
  OPENAXE_EXPECT(settled < 0.005f);
  OPENAXE_EXPECT(most_running == (dip ? 1 : 2));
  OPENAXE_EXPECT(g_allocs == 0);
}

// Two channels with one model only move its knobs and trims: one model runs, nothing
// clicks, and it is over in time.
void TestSharedModelGlides() {
  const auto set_up = [](Rig& rig) {
    AudioEngine& e = rig.engine;
    OPENAXE_EXPECT(e.EnableChannels());
    for (int c = 0; c < 2; ++c) {
      rig.Load(c, Json("wavenet.nam"));
      OPENAXE_EXPECT(e.BeginChannelEdit(rig.amp, c));
      e.SetParam(rig.amp, kBass, c == 0 ? -4.0f : 5.0f);
      e.SetInputTrim(rig.amp, c == 0 ? 1.0f : 0.5f);
      e.SetOutputTrim(rig.amp, c == 0 ? 0.5f : 1.0f);
      e.EndChannelEdit();
    }
  };
  const auto roughness = [](const Rig& rig, size_t from, size_t to) {
    float worst = 0.0f;
    for (size_t i = from + 2; i < to; ++i) {
      worst = std::max(worst, std::fabs(rig.out[i] - 2.0f * rig.out[i - 1] + rig.out[i - 2]));
    }
    return worst;
  };
  Rig rig, still;
  set_up(rig);
  set_up(still);
  still.engine.SelectChannel(still.amp, 1);
  float worst = 0.0f, off = 0.0f, steady = 0.0f;
  rig.Run(200);
  still.Run(200);
  for (int k = 0; k < 40; ++k) {
    const size_t at = rig.out.size();
    rig.engine.SelectChannel(rig.amp, k % 2 == 0 ? 1 : 0);
    rig.Run(100);
    still.Run(100);
    OPENAXE_EXPECT(rig.engine.RunningLanes(rig.amp) == 1);
    const size_t done = at + static_cast<size_t>(kSettle * kFrames);
    worst = std::max(worst, roughness(rig, at - 2, done));
    steady = std::max(steady, roughness(rig, done, rig.out.size()));
    for (size_t i = done; k % 2 == 0 && i < rig.out.size(); ++i) off = std::max(off, std::fabs(rig.out[i] - still.out[i]));
  }
  const float peak = still.Peak(still.out.size() - 1000, still.out.size());
  std::printf("shared model: roughness %.3f of steady, off by %.5f of %.3f once settled\n",
              static_cast<double>(worst / steady), static_cast<double>(off), static_cast<double>(peak));
  OPENAXE_EXPECT(worst < 1.2f * steady);
  OPENAXE_EXPECT(off < 0.01f * peak);
}

// A cab left alone still holds what it last heard. Coming back to it, even much later
// and in silence, must not play that.
void TestNoTailFromLastTime() {
  Rig rig(BlockKind::kCab);
  AudioEngine& e = rig.engine;
  OPENAXE_EXPECT(e.EnableChannels());
  for (int c = 0; c < 2; ++c) {
    e.BeginChannelEdit(rig.amp, c);
    const auto ir = Ir(static_cast<unsigned>(c) + 1, c == 0 ? 500 : 96000);  // 2 s, for all partition sizes
    e.LoadIr(rig.amp, ir.data(), static_cast<int>(ir.size()));
    e.EndChannelEdit();
  }
  e.SelectChannel(rig.amp, 1);
  rig.Run(1500);
  OPENAXE_EXPECT(rig.Peak(0, rig.out.size()) > 0.01f);
  e.SelectChannel(rig.amp, 0);
  rig.Run(100);
  rig.level = 0.0f;
  rig.Run(100);
  const size_t from = rig.out.size();
  e.SelectChannel(rig.amp, 1);
  rig.Run(1600);
  std::printf("long IR, back in silence: %g\n", static_cast<double>(rig.Peak(from, rig.out.size())));
  OPENAXE_EXPECT(rig.Peak(from, rig.out.size()) < 1e-6f);

  // Loading into another channel leaves the one that plays alone.
  rig.level = 0.2f;
  Rig still(BlockKind::kCab);
  const auto room = Ir(2, 96000);
  still.engine.LoadIr(still.amp, room.data(), static_cast<int>(room.size()));
  still.level = rig.level;
  still.n = rig.n;
  rig.Run(800);
  still.Run(800);
  e.BeginChannelEdit(rig.amp, 3);
  const auto other = Ir(3, 900), another = Ir(4, 900);
  e.LoadIr(rig.amp, other.data(), static_cast<int>(other.size()));
  e.LoadIr(rig.amp, another.data(), static_cast<int>(another.size()));
  e.EndChannelEdit();
  rig.Run(400);
  still.Run(400);
  float off = 0.0f;
  for (size_t i = 1; i <= static_cast<size_t>(400 * kFrames); ++i) {
    off = std::max(off, std::fabs(rig.out[rig.out.size() - i] - still.out[still.out.size() - i]));
  }
  OPENAXE_EXPECT(off < 1e-5f);
}

// An amp and a cab after it that both change in one scene change fade over the very
// same samples: from the first that moves to the last.
void TestAmpAndCabFadeTogether() {
  const auto spans = [](bool amp_moves, bool cab_moves) {
    AudioEngine e;
    const BlockId amp = e.AddBlock(BlockKind::kAmp, 0, 0), cab = e.AddBlock(BlockKind::kCab, 0, 1);
    e.SetOutputTrim(cab, 1.0f);
    OPENAXE_EXPECT(e.Connect(kInRailId, 0, amp, 0).ok);
    OPENAXE_EXPECT(e.Connect(amp, 0, cab, 0).ok);
    OPENAXE_EXPECT(e.Connect(cab, 0, kOutRailId, 0).ok);
    e.Reset(kRate, kFrames);
    OPENAXE_EXPECT(e.EnableChannels());
    e.EnableScenes();
    // Gains only, so that the output shows nothing but the fade: channel 1 has a
    // model-less amp voice of its own, and a one-sample IR.
    const float one = 1.0f, half = 0.5f;
    e.LoadIr(cab, &one, 1);
    OPENAXE_EXPECT(!e.LoadNamModelJson(amp, Json("wavenet.nam")));
    e.UnloadNamModel(amp);
    e.RecallScene(1);
    if (amp_moves) {
      e.SelectChannel(amp, 1);
      OPENAXE_EXPECT(!e.LoadNamModelJson(amp, Json("wavenet.nam")));
      e.UnloadNamModel(amp);
      e.SetOutputTrim(amp, 0.5f);
    }
    if (cab_moves) {
      e.SelectChannel(cab, 1);
      e.LoadIr(cab, &half, 1);
    }
    e.RecallScene(0);
    std::vector<float> out;
    const auto run = [&](int buffers) {
      float dc[kFrames], o_buf[kFrames];
      std::fill_n(dc, kFrames, 0.2f);
      const float* i[1] = {dc};
      float* o[1] = {o_buf};
      for (int b = 0; b < buffers; ++b) {
        e.Process(i, 1, o, 1, kFrames);
        out.insert(out.end(), o_buf, o_buf + kFrames);
      }
    };
    run(100);
    const size_t at = out.size();
    e.RecallScene(1);
    run(100);
    const float before = out[at - 1], after = out.back();
    std::pair<int, int> span{0, 0};
    for (size_t i = at; i < out.size(); ++i) {
      if (span.first == 0 && std::fabs(out[i] - before) > 1e-6f) span.first = static_cast<int>(i - at);
      if (std::fabs(out[i] - after) > 1e-6f) span.second = static_cast<int>(i - at);
    }
    std::printf("fade of%s%s: samples %d to %d, %.3f to %.3f\n", amp_moves ? " amp" : "", cab_moves ? " cab" : "",
                span.first, span.second, static_cast<double>(before), static_cast<double>(after));
    return span;
  };
  const auto amp = spans(true, false), cab = spans(false, true), both = spans(true, true);
  OPENAXE_EXPECT(cab.second - cab.first > 300);
  OPENAXE_EXPECT(both.first == cab.first && std::abs(both.second - cab.second) <= 3);
  OPENAXE_EXPECT(amp.first == cab.first && std::abs(amp.second - cab.second) <= 3);
}

// Channels may be edited and copied from another thread while audio switches.
void TestEditsWhileSwitching() {
  Rig rig;
  OPENAXE_EXPECT(rig.engine.EnableChannels());
  rig.Load(0, Json("wavenet.nam"));
  rig.engine.EnableScenes();
  std::atomic<bool> stop{false};
  std::thread ui([&] {
    for (int i = 0; !stop.load(); ++i) {
      rig.engine.RecallScene(i % kSceneCount);
      rig.engine.SelectChannel(rig.amp, (i / 3) % kChannelCount);
      rig.engine.SetParam(rig.amp, kBass, static_cast<float>(i % 12));
      if (rig.engine.BeginChannelEdit(rig.amp, i % kChannelCount)) {
        rig.engine.SetOutputTrim(rig.amp, 0.5f + 0.1f * static_cast<float>(i % 5));
        rig.engine.EndChannelEdit();
      }
      std::this_thread::sleep_for(std::chrono::microseconds(200));
    }
  });
  rig.Run(3000);
  stop.store(true);
  ui.join();
  OPENAXE_EXPECT(std::all_of(rig.out.begin(), rig.out.end(), [](float v) { return std::isfinite(v); }));
}

// ── Timing ──────────────────────────────────────────────────────────────

// Where a model puts the peak of an impulse by itself, for one that needs no resampler.
int OwnDelay(const std::string& json) {
  Rig rig(BlockKind::kAmp, 44100.0);
  OPENAXE_EXPECT(!rig.engine.LoadNamModelJson(rig.amp, json));
  float buf[kFrames] = {};
  for (int b = 0; b < 200; ++b) rig.Buffer(buf);
  const float rest = rig.out.back();
  const size_t from = rig.out.size();
  buf[0] = 0.05f;
  rig.Buffer(buf);
  buf[0] = 0.0f;
  for (int b = 0; b < 6; ++b) rig.Buffer(buf);
  const auto louder = [&](float a, float b) { return std::fabs(a - rest) < std::fabs(b - rest); };
  const auto first = rig.out.begin() + static_cast<std::ptrdiff_t>(from);
  return static_cast<int>(std::max_element(first, rig.out.end(), louder) - first) - rig.engine.LatencySamples();
}

// The same model, said to be captured at 44.1 kHz.
std::string At44(std::string json) {
  const size_t key = json.find("\"sample_rate\"");
  OPENAXE_EXPECT(key != std::string::npos);
  const size_t digits = json.find("48000", key);
  OPENAXE_EXPECT(digits != std::string::npos && digits < key + 20);
  return json.replace(digits, 5, "44100");
}

// In a 44.1 kHz session a 48 kHz model runs behind a resampler and a 44.1 kHz one
// does not. An impulse must come out at the same time on either, and bypassed.
void TestResampledChannelsAreInTime() {
  const std::string at_48 = Json("wavenet.nam");
  const std::string at_44 = At44(at_48);

  Rig rig(BlockKind::kAmp, 44100.0);
  AudioEngine& e = rig.engine;
  OPENAXE_EXPECT(e.EnableChannels());
  rig.Load(0, at_44);
  rig.Load(1, at_48);
  e.EnableScenes();
  e.RecallScene(1);
  e.SelectChannel(rig.amp, 1);
  e.RecallScene(2);
  e.SetBypass(rig.amp, true);
  std::array<int, 3> at{};
  for (int s = 0; s < 3; ++s) {
    e.RecallScene(s);
    float quiet[kFrames] = {};
    for (int b = 0; b < 200; ++b) rig.Buffer(quiet);
    std::vector<float> rest(rig.out.end() - kFrames, rig.out.end());
    const size_t from = rig.out.size();
    float click[kFrames] = {};
    click[0] = 0.05f;
    rig.Buffer(click);
    for (int b = 0; b < 6; ++b) rig.Buffer(quiet);
    float best = 0.0f;
    for (size_t i = from; i < rig.out.size(); ++i) {
      if (const float v = std::fabs(rig.out[i] - rest.back()); v > best) {
        best = v;
        at[static_cast<size_t>(s)] = static_cast<int>(i - from);
      }
    }
  }
  std::printf("impulse out after %d samples at 44.1 kHz, %d resampled, %d bypassed\n", at[0], at[1], at[2]);
  OPENAXE_EXPECT(at[1] > 5);  // there was a delay to make up for
  OPENAXE_EXPECT(std::abs(at[0] - at[1]) <= 1);
  // Bypassed, it is late by the resampler alone: the rest is the model's own.
  OPENAXE_EXPECT(std::abs(at[2] + OwnDelay(at_44) - at[0]) <= 1);
}

// Mix the input into what the amp plays.
void AddDryPath(Rig& rig) {
  AudioEngine& e = rig.engine;
  const BlockId mixer = e.AddBlock(BlockKind::kMixer, 0, 1);
  e.Disconnect(rig.out_cable);
  OPENAXE_EXPECT(e.Connect(rig.amp, 0, mixer, 0).ok);
  OPENAXE_EXPECT(e.Connect(kInRailId, 0, mixer, 1).ok);
  OPENAXE_EXPECT(e.Connect(mixer, 0, kOutRailId, 0).ok);
}

// With and without channels, a rig tells the same latency and plays the same (#723).
void TestLatencyIsTheSameWithoutChannels() {
  enum class How { kNoModel, kJson, kLoadedFirst, kAsset, kUnloaded };
  const std::string at_48 = Json("wavenet.nam");
  const std::string at_44 = At44(at_48);
  for (const double rate : {44100.0, 48000.0, 96000.0}) {
    for (const std::string& json : {at_48, at_44}) {
      for (const How how : {How::kNoModel, How::kJson, How::kLoadedFirst, How::kAsset, How::kUnloaded}) {
        for (const bool dry : {false, true}) {
          std::array<std::vector<float>, 2> out;
          std::array<int, 2> latency{};
          for (const bool channels : {false, true}) {
            Rig rig(BlockKind::kAmp, rate);
            AudioEngine& e = rig.engine;
            if (channels) OPENAXE_EXPECT(e.EnableChannels());
            if (dry) AddDryPath(rig);
            if (how == How::kAsset) {
              auto asset = AudioEngine::PreparedAsset::Model(json, rate, kFrames);
              OPENAXE_EXPECT(asset->Finish() == AudioEngine::PreparedAsset::Status::kReady);
              OPENAXE_EXPECT(e.CommitAsset(rig.amp, -1, asset, true) == AudioEngine::CommitResult::kDone);
            } else if (how != How::kNoModel) {
              OPENAXE_EXPECT(!e.LoadNamModelJson(rig.amp, json));
            }
            if (how == How::kUnloaded) e.UnloadNamModel(rig.amp);
            if (how == How::kLoadedFirst) e.Reset(rate, kFrames);
            rig.Run(40);
            // Bypass, and back.
            e.SetBypass(rig.amp, true);
            rig.Run(40);
            e.SetBypass(rig.amp, false);
            rig.Run(40);
            latency[channels] = e.LatencySamples();
            out[channels] = rig.out;
          }
          OPENAXE_EXPECT(latency[0] == latency[1]);
          // Where a 48 kHz model plays as it is, only another one makes the amp late.
          const bool late = rate != 48000.0 || (json == at_44 && how != How::kNoModel && how != How::kUnloaded);
          OPENAXE_EXPECT((latency[0] > 0) == late);
          float off = 0.0f;
          for (size_t i = 0; i < out[0].size(); ++i) off = std::max(off, std::fabs(out[0][i] - out[1][i]));
          if (off > 0.0f || latency[0] != latency[1]) {
            std::printf("  %.0f Hz, %s model, how %d, dry %d: latency %d, with channels %d; audio differs by %g\n", rate,
                        json == at_48 ? "48 kHz" : "44.1 kHz", static_cast<int>(how), dry, latency[0], latency[1], off);
          }
          OPENAXE_EXPECT(off == 0.0f);
        }
      }
    }
  }
}

// In a 44.1 kHz session, dry in parallel with the amp waits for its resampler. That the
// amp is late by just this much is what TestResampledChannelsAreInTime measures.
void TestAmpIsInTimeWithDry() {
  const std::string json = Json("wavenet.nam");
  for (const bool channels : {false, true}) {
    std::array<std::vector<float>, 3> out;  // the amp, dry, both
    int latency = 0;
    std::vector<float> in;
    for (int path = 0; path < 3; ++path) {
      Rig rig(BlockKind::kAmp, 44100.0);
      AudioEngine& e = rig.engine;
      if (channels) OPENAXE_EXPECT(e.EnableChannels());
      OPENAXE_EXPECT(!e.LoadNamModelJson(rig.amp, json));
      if (path > 0) AddDryPath(rig);
      if (path == 1) e.SetOutputTrim(rig.amp, 0.0f);
      rig.Run(100);
      out[static_cast<size_t>(path)] = rig.out;
      latency = e.LatencySamples();
      in = rig.in;
    }
    OPENAXE_EXPECT(latency > 5);
    float dry_off = 0.0f;
    float sum_off = 0.0f;
    for (size_t i = 3200; i < in.size(); ++i) {
      dry_off = std::max(dry_off, std::fabs(out[1][i] - in[i - static_cast<size_t>(latency)]));
      sum_off = std::max(sum_off, std::fabs(out[2][i] - out[0][i] - out[1][i]));
    }
    if (dry_off > 1e-5f || sum_off > 1e-5f) {
      std::printf("  channels %d, latency %d: dry off by %g, sum by %g\n", channels, latency, dry_off, sum_off);
    }
    OPENAXE_EXPECT(dry_off < 1e-5f);
    OPENAXE_EXPECT(sum_off < 1e-5f);
  }
}

}  // namespace

int main(int argc, char** argv) {
  openaxe::engine::AudioEngine::blocks_dc = false;
  const std::string what = argc > 1 ? argv[1] : "";
  // `channel_test switch 10000` is the full run of #727; it takes a minute.
  const int switches = argc > 2 ? std::atoi(argv[2]) : 1000;
  if (what == "rules") {
    TestWhichKindsHaveChannels();
    TestAutomationFollowsTheChannel();
    TestEditsBelongToTheChannel();
    TestCabEditsBelongToTheChannel();
    TestSlimSizeStaysWithItsChannel();
    TestCApi();
  } else if (what == "switch") {
    TestRandomSwitching(1e9f, switches, false);
    TestRandomSwitching(1e9f, switches, true);
    TestSharedModelGlides();
    TestEditsWhileSwitching();
  } else if (what == "cab") {
    TestRandomSwitching(1e9f, switches, false, BlockKind::kCab);
    TestRandomSwitching(1e9f, switches, true, BlockKind::kCab);
    TestRandomSwitching(-1.0f, switches, false, BlockKind::kCab);
    TestNoTailFromLastTime();
    TestAmpAndCabFadeTogether();
  } else if (what == "dip") {
    TestRandomSwitching(-1.0f, switches, false);
    TestRandomSwitching(-1.0f, switches, true);
  } else if (what == "timing") {
    TestResampledChannelsAreInTime();
    TestLatencyIsTheSameWithoutChannels();
    TestAmpIsInTimeWithDry();
  } else {
    OPENAXE_EXPECT(!"usage: channel_test rules|switch|cab|dip|timing [switches]");
  }
  return openaxe::test::g_failures == 0 ? 0 : 1;
}
