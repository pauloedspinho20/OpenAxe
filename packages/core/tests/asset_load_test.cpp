// Loading a model or IR while audio plays (issue #730): the parts add up to an
// ordinary load, the swap has no gap or click, a channel still on its way keeps the
// old sound, and all of it holds with a real audio thread beside it.
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <memory>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

#include "openaxe/engine.h"
#include "test_harness.h"

namespace {

using openaxe::engine::AudioEngine;
using openaxe::engine::BlockId;
using openaxe::engine::kInRailId;
using openaxe::engine::kOutRailId;
using openaxe::graph::BlockKind;
using Asset = AudioEngine::PreparedAsset;
using Commit = AudioEngine::CommitResult;

constexpr int kFrames = 128;
constexpr double kRate = 48000.0;
const char* const kModels[] = {"wavenet.nam",      "lstm.nam", "my_model.nam", "wavenet_a1_standard.nam", "A2.nam",
                               "slimmable_container.nam", "slimmable_wavenet.nam"};

std::string Json(const std::string& name) {
  std::ifstream file(std::string(NAM_CORE_EXAMPLE_MODELS_DIR) + "/" + name);
  std::stringstream text;
  text << file.rdbuf();
  return text.str();
}

std::vector<float> Ir(int seed, int length) {
  std::vector<float> ir(static_cast<size_t>(length));
  for (size_t i = 0; i < ir.size(); ++i) {
    ir[i] = std::exp(-5.0f * static_cast<float>(i) / static_cast<float>(length)) *
            std::sin(static_cast<float>(i) * (0.2f + 0.13f * static_cast<float>(seed)));
  }
  return ir;
}

struct Rig {
  AudioEngine e;
  BlockId block;
  double rate;
  size_t n = 0;
  std::vector<float> out;

  explicit Rig(BlockKind kind = BlockKind::kAmp, double sample_rate = kRate, bool channels = true) : rate(sample_rate) {
    block = e.AddBlock(kind, 0, 0);
    e.Connect(kInRailId, 0, block, 0);
    e.Connect(block, 0, kOutRailId, 0);
    e.Reset(rate, kFrames);
    if (channels) OPENAXE_EXPECT(e.EnableChannels());
  }
  void Run(int buffers) {
    float in[kFrames], o_buf[kFrames];
    const float* i[1] = {in};
    float* o[1] = {o_buf};
    for (int b = 0; b < buffers; ++b) {
      for (float& v : in) {
        const double t = static_cast<double>(n++) / rate;
        v = 0.15f * static_cast<float>(0.7 * std::sin(6.283185 * 196.0 * t) + 0.3 * std::sin(6.283185 * 659.0 * t));
      }
      e.Process(i, 1, o, 1, kFrames);
      out.insert(out.end(), o_buf, o_buf + kFrames);
    }
  }
  std::unique_ptr<Asset> Model(const std::string& name) { return Asset::Model(Json(name), rate, kFrames); }
};

// Largest step between two samples, a click's mark, over [from, end).
float Step(const std::vector<float>& v, size_t from) {
  float worst = 0.0f;
  for (size_t i = std::max<size_t>(from, 1); i < v.size(); ++i) worst = std::max(worst, std::fabs(v[i] - v[i - 1]));
  return worst;
}

float Tail(const Rig& a, const Rig& b, int buffers) {
  float worst = 0.0f;
  for (size_t i = 1; i <= static_cast<size_t>(buffers * kFrames); ++i) {
    worst = std::max(worst, std::fabs(a.out[a.out.size() - i] - b.out[b.out.size() - i]));
  }
  return worst;
}

// ── The same as an ordinary load ────────────────────────────────────────

void TestSameAsALoad() {
  // Above 48 kHz a model gets shorter blocks than the engine's.
  for (const double rate : {48000.0, 44100.0, 88200.0, 96000.0, 192000.0}) {
    for (const char* name : kModels) {
      Rig whole(BlockKind::kAmp, rate, false), parts(BlockKind::kAmp, rate, false);
      OPENAXE_EXPECT(!whole.e.LoadNamModelJson(whole.block, Json(name)));
      auto asset = parts.Model(name);
      int steps = 1;
      double longest = 0.0;
      while (true) {
        const auto start = std::chrono::steady_clock::now();
        const auto status = asset->Step();
        longest = std::max(longest, std::chrono::duration<double>(std::chrono::steady_clock::now() - start).count());
        if (status != Asset::Status::kMore) break;
        ++steps;
      }
      OPENAXE_EXPECT(parts.e.CommitAsset(parts.block, -1, asset, false) == Commit::kNeedsSuspend);
      OPENAXE_EXPECT(parts.e.CommitAsset(parts.block, -1, asset, true) == Commit::kDone && !asset);
      for (int i = 0; i < whole.e.ParamCount(whole.block); ++i) {
        OPENAXE_EXPECT(whole.e.GetParam(whole.block, i) == parts.e.GetParam(parts.block, i));
      }
      OPENAXE_EXPECT(whole.e.BlockModelAsset(whole.block)->json == parts.e.BlockModelAsset(parts.block)->json);
      whole.Run(60);
      parts.Run(60);
      const float off = Tail(whole, parts, 60);
      std::printf("%-24s %.0f Hz: %3d steps, longest %.2f ms, off by %g\n", name, rate, steps, longest * 1000.0,
                  static_cast<double>(off));
      OPENAXE_EXPECT(off < 1e-5f);
    }
  }
  for (const int length : {400, 24000}) {
    Rig whole(BlockKind::kCab, kRate, false), parts(BlockKind::kCab, kRate, false);
    const auto ir = Ir(1, length);
    whole.e.LoadIr(whole.block, ir.data(), length);
    auto asset = Asset::Ir(ir, kRate, kFrames);
    OPENAXE_EXPECT(asset->Finish() == Asset::Status::kReady);
    OPENAXE_EXPECT(parts.e.CommitAsset(parts.block, -1, asset, true) == Commit::kDone);
    OPENAXE_EXPECT(whole.e.BlockIrAsset(whole.block)->wav_bytes == parts.e.BlockIrAsset(parts.block)->wav_bytes);
    whole.Run(200);
    parts.Run(200);
    OPENAXE_EXPECT(Tail(whole, parts, 200) == 0.0f);
  }
}

void TestBadFiles() {
  const std::string good = Json("wavenet.nam");
  const size_t list = good.find("\"weights\"");
  const size_t open = good.find('[', list);
  const std::string bad[] = {"{", "[]", "null", "{\"weights\": [1, 2", "{\"weights\": [1, 2,]}", "{\"weights\": [,]}",
                             "{\"weights\": []}", "\"weights\": [1]", good.substr(0, open + 500),
                             good.substr(0, open + 1) + "\"x\"," + good.substr(open + 1),
                             good.substr(0, open + 1) + "1..2," + good.substr(open + 1), std::string(1000, '[')};
  for (const std::string& json : bad) {
    auto asset = Asset::Model(json, kRate, kFrames);
    OPENAXE_EXPECT(asset->Finish() == Asset::Status::kFailed);
    Rig rig;
    OPENAXE_EXPECT(rig.e.CommitAsset(rig.block, 0, asset, true) == Commit::kRejected);
  }
  // Unless it is in the notes: those may say anything.
  std::string noted = good;
  noted.insert(noted.find('{') + 1, "\"notes\": {\"weights\": [\"kg\", [1]], \"a\\\"b\": \"weights\"}, ");
  auto fine = Asset::Model(noted, kRate, kFrames);
  OPENAXE_EXPECT(fine->Finish() == Asset::Status::kReady);
  auto wav = Asset::IrWav({1, 2, 3}, kRate, kFrames);
  OPENAXE_EXPECT(wav->Finish() == Asset::Status::kFailed);

  Rig rig;
  auto early = rig.Model("wavenet.nam");
  OPENAXE_EXPECT(rig.e.CommitAsset(rig.block, 0, early, true) == Commit::kRejected);  // not ready
  auto other_rate = Asset::Model(good, 44100.0, kFrames);
  other_rate->Finish();
  OPENAXE_EXPECT(rig.e.CommitAsset(rig.block, 0, other_rate, true) == Commit::kRejected);
  auto ir = Asset::Ir(Ir(1, 100), kRate, kFrames);
  ir->Finish();
  OPENAXE_EXPECT(rig.e.CommitAsset(rig.block, 0, ir, true) == Commit::kRejected);  // an amp
}

// ── While it plays ──────────────────────────────────────────────────────

void TestSwap(BlockKind kind, double rate) {
  Rig rig(kind, rate), to(kind, rate);
  const bool cab = kind == BlockKind::kCab;
  const auto asset_of = [&](int i) {
    auto asset = cab ? Asset::Ir(Ir(i, 300), rate, kFrames) : rig.Model(i % 2 ? "lstm.nam" : "wavenet.nam");
    OPENAXE_EXPECT(asset->Finish() == Asset::Status::kReady);
    return asset;
  };
  // Its first model too: the block was a plain wire until now.
  rig.Run(50);
  float steady = 0.0f;
  size_t from = rig.out.size();
  for (int i = 0; i < 9; ++i) {
    auto asset = asset_of(i);
    Commit result = rig.e.CommitAsset(rig.block, 0, asset, false);
    OPENAXE_EXPECT(result == Commit::kDone);
    rig.Run(1);
    rig.Run(60);
  }
  auto last = asset_of(8);
  OPENAXE_EXPECT(to.e.CommitAsset(to.block, 0, last, true) == Commit::kDone);
  to.Run(50 + 9 * 61);
  // The loudest either of the two moves on its own.
  for (int i = 0; i < 2; ++i) {
    Rig alone(kind, rate);
    auto asset = asset_of(i);
    alone.e.CommitAsset(alone.block, 0, asset, true);
    alone.Run(100);
    steady = std::max(steady, Step(alone.out, 50 * kFrames));
  }
  Rig wire(kind, rate);
  wire.Run(50);
  steady = std::max(steady, Step(wire.out, 10 * kFrames));
  const float off = Tail(rig, to, 5);
  std::printf("swap in %s at %.0f Hz: largest step %.4f, steady %.4f, off by %g once settled\n", cab ? "cab" : "amp",
              rate, static_cast<double>(Step(rig.out, from)), static_cast<double>(steady), static_cast<double>(off));
  OPENAXE_EXPECT(Step(rig.out, from) < 1.15f * steady);
  OPENAXE_EXPECT(off < 1e-3f);
}

void TestStillLoading() {
  Rig rig, still;
  for (Rig* r : {&rig, &still}) OPENAXE_EXPECT(!r->e.LoadNamModelJson(r->block, Json("wavenet.nam")));
  rig.Run(50);
  still.Run(50);
  OPENAXE_EXPECT(rig.e.SetChannelLoading(rig.block, 2, true));
  OPENAXE_EXPECT(rig.e.SelectChannel(rig.block, 2));
  OPENAXE_EXPECT(rig.e.BeginChannelEdit(rig.block, 2));
  rig.e.SetParam(rig.block, 3, 6.0f);  // its knobs can be set meanwhile
  rig.e.SetOutputTrim(rig.block, 0.5f);
  rig.e.EndChannelEdit();
  OPENAXE_EXPECT(rig.e.GetChannel(rig.block) == 2);
  rig.Run(100);
  still.Run(100);
  OPENAXE_EXPECT(Tail(rig, still, 100) == 0.0f);
  auto asset = rig.Model("lstm.nam");
  asset->Finish();
  OPENAXE_EXPECT(rig.e.CommitAsset(rig.block, 2, asset, false) == Commit::kDone);
  rig.Run(100);
  still.Run(100);
  OPENAXE_EXPECT(Tail(rig, still, 5) > 1e-3f);
  Rig want;
  OPENAXE_EXPECT(!want.e.LoadNamModelJson(want.block, Json("lstm.nam")));
  want.e.SetParam(want.block, 3, 6.0f);
  want.e.SetOutputTrim(want.block, 0.5f);
  want.Run(250);
  OPENAXE_EXPECT(Tail(rig, want, 5) < 1e-3f);

  // Given up: the channel plays what it had.
  rig.e.SetChannelLoading(rig.block, 1, true);
  rig.e.SelectChannel(rig.block, 1);
  rig.Run(10);
  rig.e.SetChannelLoading(rig.block, 1, false);
  rig.Run(60);
  OPENAXE_EXPECT(!rig.e.SetChannelLoading(rig.block, 4, true));
}

// Into a channel that nobody hears, and an unload: the one that plays goes on untouched.
void TestOtherChannelAndUnload() {
  Rig rig, still;
  for (Rig* r : {&rig, &still}) OPENAXE_EXPECT(!r->e.LoadNamModelJson(r->block, Json("wavenet.nam")));
  rig.Run(50);
  still.Run(50);
  for (int i = 0; i < 12; ++i) {
    auto asset = rig.Model(kModels[1 + i % 3]);
    asset->Finish();
    OPENAXE_EXPECT(rig.e.CommitAsset(rig.block, 1 + i % 3, asset, false) == Commit::kDone);
    rig.Run(3);
    still.Run(3);
  }
  OPENAXE_EXPECT(Tail(rig, still, 36) == 0.0f);
  auto none = Asset::Model("", kRate, kFrames);
  OPENAXE_EXPECT(rig.e.CommitAsset(rig.block, 0, none, false) == Commit::kDone);
  OPENAXE_EXPECT(!rig.e.BlockHasModel(rig.block));
  rig.Run(60);
  // No audio running: nothing can be let go of, so it says so instead of growing.
  Commit result = Commit::kDone;
  for (int i = 0; i < 6 && result == Commit::kDone; ++i) {
    auto asset = rig.Model(kModels[i]);
    asset->Finish();
    result = rig.e.CommitAsset(rig.block, 0, asset, false);
    if (result == Commit::kBusy) OPENAXE_EXPECT(rig.e.CommitAsset(rig.block, 0, asset, true) == Commit::kDone);
  }
  OPENAXE_EXPECT(result == Commit::kBusy);
  rig.Run(5);
}

// Emptied while nobody hears it, a channel is unused again and its model is let go.
void TestClear() {
  Rig rig, still;
  for (Rig* r : {&rig, &still}) {
    r->e.EnableScenes();
    OPENAXE_EXPECT(!r->e.LoadNamModelJson(r->block, Json("wavenet.nam")));
    r->Run(50);
  }
  OPENAXE_EXPECT(!rig.e.ClearChannel(rig.block, 0));  // a scene is on it
  OPENAXE_EXPECT(!rig.e.ClearChannel(rig.block, 1));  // never used
  OPENAXE_EXPECT(!rig.e.ClearChannel(rig.block, 4));
  for (int i = 0; i < 12; ++i) {  // more often than there is room for models
    auto asset = rig.Model("lstm.nam");
    asset->Finish();
    OPENAXE_EXPECT(rig.e.CommitAsset(rig.block, 2, asset, false) == Commit::kDone);
    OPENAXE_EXPECT(rig.e.ClearChannel(rig.block, 2));
    OPENAXE_EXPECT(!rig.e.ChannelUsed(rig.block, 2));
    rig.Run(3);
    still.Run(3);
  }
  OPENAXE_EXPECT(Tail(rig, still, 36) == 0.0f);
  // Chosen again, it is a copy of the one that plays.
  OPENAXE_EXPECT(rig.e.SelectChannel(rig.block, 2));
  rig.Run(60);
  still.Run(60);
  OPENAXE_EXPECT(Tail(rig, still, 5) < 1e-3f);

  // The one that plays on because the next is still loading can go too.
  rig.e.SetChannelLoading(rig.block, 1, true);
  rig.e.SelectChannel(rig.block, 1);
  rig.Run(5);
  OPENAXE_EXPECT(rig.e.ClearChannel(rig.block, 2));
  rig.Run(60);
  still.Run(65);
  OPENAXE_EXPECT(Tail(rig, still, 20) < 1e-3f);
  auto asset = rig.Model("lstm.nam");
  asset->Finish();
  OPENAXE_EXPECT(rig.e.CommitAsset(rig.block, 1, asset, false) == Commit::kDone);
  rig.Run(60);
  Rig want;
  OPENAXE_EXPECT(!want.e.LoadNamModelJson(want.block, Json("lstm.nam")));
  want.Run(static_cast<int>(rig.out.size()) / kFrames);
  OPENAXE_EXPECT(Tail(rig, want, 5) < 1e-3f);
}

// A control thread that loads, switches and turns knobs beside a running audio thread.
void TestThreads(BlockKind kind, double seconds) {
  Rig rig(kind);
  rig.e.EnableScenes();
  const bool cab = kind == BlockKind::kCab;
  std::atomic<bool> stop{false}, finite{true};
  std::thread audio([&] {
    float in[kFrames], o_buf[kFrames];
    std::fill_n(in, kFrames, 0.1f);
    const float* i[1] = {in};
    float* o[1] = {o_buf};
    while (!stop.load()) {
      rig.e.Process(i, 1, o, 1, kFrames);
      for (const float v : o_buf) {
        if (!std::isfinite(v) || std::fabs(v) > 20.0f) finite.store(false);
      }
    }
  });
  std::thread host([&] {
    while (!stop.load()) {
      rig.e.SetParam(rig.block, 1, 100.0f);
      (void)rig.e.GetParam(rig.block, 1);
      (void)rig.e.ParamInfo(rig.block, 1);
    }
  });
  int commits = 0, busy = 0;
  const auto end = std::chrono::steady_clock::now() + std::chrono::duration<double>(seconds);
  for (int i = 0; std::chrono::steady_clock::now() < end; ++i) {
    auto asset = cab ? Asset::Ir(Ir(i % 7, 200 + 100 * (i % 5)), kRate, kFrames) : rig.Model(kModels[i % 3]);
    asset->Finish();
    const int channel = i * 7 % 4;
    rig.e.SetChannelLoading(rig.block, channel, true);
    rig.e.SelectChannel(rig.block, i % 4);
    rig.e.RecallScene(i % 3);
    Commit result;
    while ((result = rig.e.CommitAsset(rig.block, channel, asset, false)) == Commit::kBusy) {
      ++busy;
      std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
    OPENAXE_EXPECT(result == Commit::kDone);
    if (i % 3 == 0) {
      // Move every scene off one channel, and empty it. The next round uses it again.
      for (int s = 0; s < 8; ++s) {
        OPENAXE_EXPECT(rig.e.BeginSceneEdit(s));
        rig.e.SelectChannel(rig.block, channel);
        rig.e.EndSceneEdit();
      }
      const int gone = (channel + 1) % 4;
      const bool used = rig.e.ChannelUsed(rig.block, gone);
      OPENAXE_EXPECT(rig.e.ClearChannel(rig.block, gone) == used);
    }
    ++commits;
  }
  stop.store(true);
  audio.join();
  host.join();
  std::printf("%s beside a running audio thread: %d loads, waited %d times\n", cab ? "cab" : "amp", commits, busy);
  OPENAXE_EXPECT(commits > 10 && finite.load());
}

}  // namespace

int main(int argc, char** argv) {
  const std::string what = argc > 1 ? argv[1] : "";
  if (what == "same") {
    TestSameAsALoad();
    TestBadFiles();
  } else if (what == "swap") {
    for (const double rate : {48000.0, 44100.0}) {
      TestSwap(BlockKind::kAmp, rate);
      TestSwap(BlockKind::kCab, rate);
    }
    TestStillLoading();
    TestOtherChannelAndUnload();
    TestClear();
  } else if (what == "threads") {
    TestThreads(BlockKind::kAmp, 2.0);
    TestThreads(BlockKind::kCab, 2.0);
  } else {
    OPENAXE_EXPECT(!"usage: asset_load_test same|swap|threads");
  }
  return openaxe::test::g_failures == 0 ? 0 : 1;
}
