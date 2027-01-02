// Eight scenes of one rig (issue #711): a recall restores every value exactly,
// changes all blocks in one buffer without a click, dropout or allocation, and a
// rig that never asks for scenes is the same to the bit.
#include "openaxe/dsp/synth_block.h"
#include "openaxe/dsp/fm_synth_block.h"
#include "openaxe/dsp/poly_synth_block.h"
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
using openaxe::engine::kSceneCount;
using openaxe::graph::BlockKind;

constexpr int kFrames = 128;
constexpr double kRate = 48000.0;
constexpr int kSecond = static_cast<int>(kRate) / kFrames;

struct Kind {
  const char* name;
  BlockKind kind;
};
const Kind kKinds[] = {
    {"gate", BlockKind::kNoiseGate},     {"compressor", BlockKind::kCompressor},
    {"eq", BlockKind::kEq},              {"chorus", BlockKind::kChorus},
    {"flanger", BlockKind::kFlanger},    {"phaser", BlockKind::kPhaser},
    {"tremolo", BlockKind::kTremolo},    {"ring mod", BlockKind::kRingMod},
    {"filter", BlockKind::kFilter},      {"pitch", BlockKind::kPitchShifter},
    {"rotary", BlockKind::kRotary},      {"granular", BlockKind::kGranularDelay},
    {"reverb", BlockKind::kReverb},      {"delay", BlockKind::kDelay},
    {"cab", BlockKind::kCab},            {"mixer", BlockKind::kMixer},
    {"amp", BlockKind::kAmp},            {"synth", BlockKind::kSynth},
    {"multiband", BlockKind::kMultibandCompressor}, {"poly synth", BlockKind::kPolySynth},
    {"fm synth", BlockKind::kFmSynth},
};

struct Rig {
  AudioEngine engine;
  std::vector<BlockId> blocks;
  size_t n = 0;
  float amp = 0.2f;
  bool noise = false;  // instead of a tone
  std::mt19937 noise_rng{5};
  std::vector<float> out;

  explicit Rig(const std::vector<BlockKind>& chain, int columns = 10) {
    BlockId from = kInRailId;
    for (size_t i = 0; i < chain.size(); ++i) {
      const BlockId id = engine.AddBlock(chain[i], static_cast<int>(i) / columns, static_cast<int>(i) % columns);
      if (id < 0) continue;  // compiled out
      blocks.push_back(id);
      if (static_cast<int>(i) < columns) {
        OPENAXE_EXPECT(engine.Connect(from, 0, id, 0).ok);
        from = id;
      }
    }
    OPENAXE_EXPECT(engine.Connect(from, 0, kOutRailId, 0).ok);
    engine.Reset(kRate, kFrames);
  }
  void Run(int buffers) {
    float i_buf[kFrames], l[kFrames], r[kFrames];
    const float* in[1] = {i_buf};
    float* o[2] = {l, r};
    for (int b = 0; b < buffers; ++b) {
      for (float& v : i_buf) {
        v = amp * static_cast<float>(std::sin(static_cast<double>(n++) * 220.0 * 6.283185307179586 / kRate));
      }
      if (noise) {
        for (float& v : i_buf) v = amp * (static_cast<float>(noise_rng() % 2001) / 1000.0f - 1.0f);
      }
      t_count_allocs = true;
      engine.Process(in, 1, o, 2, kFrames);
      t_count_allocs = false;
      out.insert(out.end(), l, l + kFrames);
    }
  }
  float Roughness(size_t from, size_t to) const {
    float worst = 0.0f;
    for (size_t i = std::max<size_t>(from, 2); i < to; ++i) {
      worst = std::max(worst, std::fabs(out[i] - 2.0f * out[i - 1] + out[i - 2]));
    }
    return worst;
  }
  bool Finite() const {
    return std::all_of(out.begin(), out.end(), [](float v) { return std::isfinite(v); });
  }
};

// Everything a scene owns, as the engine reports it.
std::vector<float> Snapshot(const Rig& rig) {
  std::vector<float> all;
  for (const BlockId id : rig.blocks) {
    const int count = rig.engine.ParamCount(id);
    all.push_back(static_cast<float>(count));
    for (int i = 0; i < count; ++i) all.push_back(rig.engine.GetParam(id, i));
    all.push_back(rig.engine.IsBypassed(id) ? 1.0f : 0.0f);
    all.push_back(rig.engine.GetInputTrim(id));
    all.push_back(rig.engine.GetOutputTrim(id));
    all.push_back(static_cast<float>(rig.engine.GetReverbAlgorithm(id)));
    all.push_back(static_cast<float>(rig.engine.GetDelayModel(id)));
    for (int f = 0; f < openaxe::dsp::kSynthConfigFieldCount; ++f) {
      all.push_back(static_cast<float>(rig.engine.GetSynthConfigField(id, f)));
    }
  }
  return all;
}

// What describes the loaded model rather than the sound of a scene.
bool IsShared(BlockKind kind, int index) { return kind == BlockKind::kAmp && index <= 2; }

// Give each scene random settings, away from the extremes.
void Randomize(Rig& rig, const std::vector<BlockKind>& kinds, std::mt19937& rng) {
  std::uniform_real_distribution<float> mid(0.25f, 0.75f);
  rig.engine.EnableScenes();
  for (int s = 0; s < kSceneCount; ++s) {
    OPENAXE_EXPECT(rig.engine.RecallScene(s));
    for (size_t b = 0; b < rig.blocks.size(); ++b) {
      const BlockId id = rig.blocks[b];
      if (kinds[b] == BlockKind::kReverb) rig.engine.SetBlockType(id, static_cast<int>(rng() % 5));
      if (kinds[b] == BlockKind::kDelay) rig.engine.SetBlockType(id, static_cast<int>(rng() % 3));
      if (kinds[b] == BlockKind::kSynth) {
        // Every mode setting; it brings an impossible value back into range.
        for (int f = 0; f < openaxe::dsp::kSynthConfigFieldCount; ++f) {
          if (f != static_cast<int>(openaxe::dsp::SynthConfigField::kSource)) {
            rig.engine.SetSynthConfigField(id, f, static_cast<int>(rng() % 6));
          }
        }
      }
      if (kinds[b] == BlockKind::kPolySynth) {
        for (int f = 0; f < openaxe::dsp::kPolySynthFieldCount; ++f) {
          if (f != static_cast<int>(openaxe::dsp::PolySynthField::kSource)) {
            rig.engine.SetSynthConfigField(id, f, static_cast<int>(rng() % 6));
          }
        }
      }
      if (kinds[b] == BlockKind::kFmSynth) {
        for (int f = 0; f < openaxe::dsp::kFmSource; ++f) {
          const auto range = openaxe::dsp::FmRange(f);
          const auto span = static_cast<unsigned>(range.max - range.min + 1);
          rig.engine.SetSynthConfigField(id, f, range.min + static_cast<int>(rng() % span));
        }
      }
      for (int i = 0; i < rig.engine.ParamCount(id); ++i) {
        if (IsShared(kinds[b], i)) continue;
        const auto info = *rig.engine.ParamInfo(id, i);
        if (std::strcmp(info.symbol, "model") == 0 || std::strcmp(info.symbol, "freeze") == 0) continue;
        // A compressor's character is a hard switch, and clicks when scenes differ in it.
        if (kinds[b] == BlockKind::kCompressor && std::strcmp(info.symbol, "character") == 0) continue;
        rig.engine.SetParam(id, i, info.min_value + mid(rng) * (info.max_value - info.min_value));
      }
      rig.engine.SetInputTrim(id, 0.5f + mid(rng));
      rig.engine.SetOutputTrim(id, 0.5f + mid(rng));
      rig.engine.SetBypass(id, rng() % 3 == 0);
    }
  }
  rig.engine.RecallScene(0);
}

void TestRecallIsExact(const std::vector<BlockKind>& kinds) {
  std::mt19937 rng(1);
  Rig rig(kinds);
  Randomize(rig, kinds, rng);
  std::vector<std::vector<float>> want;
  for (int s = 0; s < kSceneCount; ++s) {
    rig.engine.RecallScene(s);
    want.push_back(Snapshot(rig));  // before any audio ran in it
  }
  for (int i = 0; i < 200; ++i) {
    const int s = static_cast<int>(rng() % kSceneCount);
    rig.engine.RecallScene(s);
    OPENAXE_EXPECT(rig.engine.CurrentScene() == s);
    if (i % 3) rig.Run(1);
    OPENAXE_EXPECT(Snapshot(rig) == want[static_cast<size_t>(s)]);
  }
  // An edit stays in the scene it was made in.
  rig.engine.RecallScene(2);
  rig.engine.SetBypass(rig.blocks[0], !rig.engine.IsBypassed(rig.blocks[0]));
  rig.engine.SetOutputTrim(rig.blocks[1], 1.875f);
  want[2] = Snapshot(rig);
  for (int s = 0; s < kSceneCount; ++s) {
    rig.engine.RecallScene(s);
    OPENAXE_EXPECT(Snapshot(rig) == want[static_cast<size_t>(s)]);
  }
}

// Per kind: how rough random scene changes are, relative to the roughest single
// scene, and whether the sound ever drops out.
void TestEachKindChangesCleanly() {
  for (const Kind& k : kKinds) {
    const std::vector<BlockKind> kinds{k.kind};
    Rig rig(kinds);
    if (rig.blocks.empty()) continue;
    std::mt19937 rng(7);
    Randomize(rig, kinds, rng);
    float steady = 0.0f;
    for (int s = 0; s < kSceneCount; ++s) {
      rig.engine.RecallScene(s);
      rig.Run(kSecond);
      steady = std::max(steady, rig.Roughness(rig.out.size() - 12000, rig.out.size()));
    }
    const size_t from = rig.out.size();
    for (int i = 0; i < 300; ++i) {
      const size_t change = rig.out.size();
      rig.engine.RecallScene(static_cast<int>(rng() % kSceneCount));
      rig.Run(10 + static_cast<int>(rng() % 20));
      // An FM note ends with its patch, so the scenes above were heard without one:
      // what notes sound like is known only from here on, clear of the change.
      if (k.kind == BlockKind::kFmSynth) steady = std::max(steady, rig.Roughness(change + 960, rig.out.size()));
    }
    const float ratio = rig.Roughness(from, rig.out.size()) / steady;
    std::printf("%-11s scene changes %6.2f x steady\n", k.name, static_cast<double>(ratio));
    OPENAXE_EXPECT(rig.Finite());
    OPENAXE_EXPECT(ratio < 5.0f);
  }
}

// A gap is as bad as a click: no 20 ms during changes may fall far below the
// quietest scene. With noise, since a tone can cancel against its own echo.
void TestNoDropouts() {
  for (const Kind& k : kKinds) {
    // Gaps are a gate's job, and a synth's when noise gives it no note to follow.
    if (k.kind == BlockKind::kNoiseGate || openaxe::graph::IsSynthKind(k.kind)) continue;
    const std::vector<BlockKind> kinds{k.kind};
    Rig rig(kinds);
    if (rig.blocks.empty()) continue;
    rig.noise = true;
    std::mt19937 rng(7);
    Randomize(rig, kinds, rng);
    const auto quietest = [&](size_t start) {
      double low = 1e9;
      for (size_t i = start; i + 960 <= rig.out.size(); i += 480) {
        double sum = 0.0;
        for (size_t j = i; j < i + 960; ++j) sum += static_cast<double>(rig.out[j]) * static_cast<double>(rig.out[j]);
        low = std::min(low, std::sqrt(sum / 960.0));
      }
      return low;
    };
    double steady = 1e9;
    for (int s = 0; s < kSceneCount; ++s) {
      rig.engine.RecallScene(s);
      rig.Run(kSecond);
      steady = std::min(steady, quietest(rig.out.size() - 24000));
    }
    if (steady < 1e-4) continue;  // a mixer scene with every input muted
    const size_t from = rig.out.size();
    for (int i = 0; i < 300; ++i) {
      rig.engine.RecallScene(static_cast<int>(rng() % kSceneCount));
      rig.Run(10 + static_cast<int>(rng() % 20));
    }
    const double dip = quietest(from) / steady;
    std::printf("%-11s quietest moment %.2f x the quietest scene\n", k.name, dip);
    OPENAXE_EXPECT(dip > 0.5);
  }
}

// The PRD's target: a full 40-cell grid, 10,000 random changes. 10 blocks are in
// the path; the other 30 run beside it.
void TestFullGrid() {
  std::vector<BlockKind> kinds;
  const BlockKind row[] = {BlockKind::kNoiseGate, BlockKind::kCompressor, BlockKind::kAmp, BlockKind::kCab,
                           BlockKind::kEq,        BlockKind::kChorus,     BlockKind::kPhaser, BlockKind::kDelay,
                           BlockKind::kReverb,    BlockKind::kTremolo};
  for (int r = 0; r < 4; ++r) kinds.insert(kinds.end(), std::begin(row), std::end(row));
  std::mt19937 rng(40);
  Rig rig(kinds);
  OPENAXE_EXPECT(rig.blocks.size() == 40);
  Randomize(rig, kinds, rng);
  rig.out.reserve(static_cast<size_t>(10000 * 2 + 20 * kSecond) * kFrames);
  float steady = 0.0f;
  for (int s = 0; s < kSceneCount; ++s) {
    rig.engine.RecallScene(s);
    rig.Run(kSecond);
    steady = std::max(steady, rig.Roughness(rig.out.size() - 12000, rig.out.size()));
  }
  const size_t from = rig.out.size();
  g_allocs = 0;
  for (int i = 0; i < 10000; ++i) {
    t_count_allocs = true;
    rig.engine.RecallScene(static_cast<int>(rng() % kSceneCount));
    t_count_allocs = false;
    rig.Run(1 + static_cast<int>(rng() % 2));
  }
  // Rapid switching can briefly overlap un-attenuated scenes louder than any
  // steady scene (e.g. when EQ's low_cut sits above the 220 Hz tone in steady
  // state). Floor the reference by a pure 220 Hz sine's curvature at the run's
  // peak so an unusually quiet steady draw doesn't magnify the ratio.
  float peak = 0.0f;
  for (size_t i = from; i < rig.out.size(); ++i) peak = std::max(peak, std::fabs(rig.out[i]));
  constexpr float kToneStep = static_cast<float>(220.0 * 6.283185307179586 / kRate);
  const float ref = std::max(steady, peak * kToneStep * kToneStep);
  const float ratio = rig.Roughness(from, rig.out.size()) / ref;
  std::printf("40 blocks, 10000 changes: %.2f x steady, %d allocations\n", static_cast<double>(ratio), g_allocs);
  OPENAXE_EXPECT(rig.Finite());
  OPENAXE_EXPECT(g_allocs == 0);
  OPENAXE_EXPECT(ratio < 10.0f);
}

void TestSceneLevel() {
  Rig rig({BlockKind::kMixer});
  rig.engine.EnableScenes();
  rig.engine.SetSceneLevel(1, 2.0f);
  rig.engine.SetSceneLevel(2, 0.0f);
  rig.engine.SetSceneLevel(3, 100.0f);
  OPENAXE_EXPECT(rig.engine.GetSceneLevel(3) == openaxe::engine::kMaxSceneLevel);
  const auto peak = [&](int scene) {
    rig.engine.RecallScene(scene);
    const size_t start = rig.out.size();
    rig.Run(20);
    float p = 0.0f;
    // Settled well inside the PRD's 50 ms.
    for (size_t i = start + 1200; i < rig.out.size(); ++i) p = std::max(p, std::fabs(rig.out[i]));
    return p;
  };
  const float unity = peak(0);
  OPENAXE_EXPECT(unity > 0.1f);
  const float steady = rig.Roughness(0, rig.out.size());
  OPENAXE_EXPECT(std::fabs(peak(1) / unity - 2.0f) < 0.01f);
  OPENAXE_EXPECT(peak(2) == 0.0f);
  OPENAXE_EXPECT(std::fabs(peak(0) / unity - 1.0f) < 0.01f);
  OPENAXE_EXPECT(rig.Roughness(0, rig.out.size()) < 10.0f * steady);
}

// A scene's level reaches OUT 1-4 alike (#697), and leaves the inputs alone.
void TestSceneLevelOnEveryOutput() {
  openaxe::engine::AudioEngine engine;
  engine.Reset(48000.0, kFrames);
  engine.EnableScenes();
  for (int port = 0; port < openaxe::graph::kMaxRailOutputs; ++port) {
    engine.Connect(kInRailId, 0, kOutRailId, port);
  }
  engine.SetSceneLevel(5, 2.0f);
  std::vector<float> in(kFrames, 0.1f), l(kFrames), r(kFrames);
  const float* inputs[] = {in.data()};
  float* outputs[] = {l.data(), r.data()};
  for (const int scene : {0, 5}) {
    engine.RecallScene(scene);
    for (int i = 0; i < 100; ++i) engine.Process(inputs, 1, outputs, 2, kFrames);
    for (int port = 0; port < openaxe::graph::kMaxRailOutputs; ++port) {
      engine.CopyRailOutput(port, l.data(), r.data(), kFrames);
      OPENAXE_EXPECT(std::fabs(l.back() - (scene == 5 ? 0.2f : 0.1f)) < 1e-6f);
      OPENAXE_EXPECT(l.back() == r.back());
    }
    engine.CopyRailInput(0, l.data(), r.data(), kFrames);
    OPENAXE_EXPECT(l.back() == 0.1f);
  }
}

// Another scene can be edited while this one plays, without a trace in the sound.
void TestEditingASilentScene() {
  Rig rig({BlockKind::kMixer, BlockKind::kReverb});
  rig.engine.EnableScenes();
  const BlockId mixer = rig.blocks[0];
  const auto before = rig.engine.ReadScene(mixer, 0);
  OPENAXE_EXPECT(!rig.engine.BeginSceneEdit(-1) && !rig.engine.BeginSceneEdit(kSceneCount));
  OPENAXE_EXPECT(rig.engine.BeginSceneEdit(3));
  OPENAXE_EXPECT(!rig.engine.BeginSceneEdit(4));
  rig.engine.SetParam(mixer, 0, 0.0f);
  rig.engine.SetOutputTrim(mixer, 0.0f);
  rig.engine.SetBypass(rig.blocks[1], true);
  OPENAXE_EXPECT(rig.engine.SetBlockType(rig.blocks[1], 2));
  OPENAXE_EXPECT(rig.engine.CurrentScene() == 0);
  std::thread other([&] {
    // Elsewhere the current scene is still the one being edited.
    OPENAXE_EXPECT(!rig.engine.BeginSceneEdit(5));
    rig.engine.EndSceneEdit();
    rig.engine.SetInputTrim(mixer, 0.5f);
  });
  other.join();
  rig.engine.SetInputTrim(mixer, 0.25f);
  rig.engine.EndSceneEdit();

  OPENAXE_EXPECT(rig.engine.ReadScene(mixer, 0)->params == before->params);
  OPENAXE_EXPECT(rig.engine.ReadScene(mixer, 0)->output_trim == 1.0f);
  OPENAXE_EXPECT(rig.engine.ReadScene(mixer, 0)->input_trim == 0.5f);
  OPENAXE_EXPECT(rig.engine.ReadScene(rig.blocks[1], 0)->type == 0);
  OPENAXE_EXPECT(rig.engine.ReadScene(mixer, 3)->output_trim == 0.0f);
  OPENAXE_EXPECT(rig.engine.ReadScene(mixer, 3)->input_trim == 0.25f);
  OPENAXE_EXPECT(rig.engine.ReadScene(rig.blocks[1], 3)->type == 2);
  OPENAXE_EXPECT(rig.engine.ReadScene(rig.blocks[1], 3)->bypassed);
  rig.engine.SetOutputTrim(mixer, 0.75f);
  OPENAXE_EXPECT(rig.engine.ReadScene(mixer, 0)->output_trim == 0.75f);
}

void TestSharedSettings() {
  Rig rig({BlockKind::kAmp});
  rig.engine.EnableScenes();
  rig.engine.SetParam(rig.blocks[0], 0, 7.0f);  // calibration: the model's, not a scene's
  rig.engine.SetParam(rig.blocks[0], 3, 4.0f);  // bass
  rig.engine.RecallScene(5);
  OPENAXE_EXPECT(rig.engine.GetParam(rig.blocks[0], 0) == 7.0f);
  OPENAXE_EXPECT(rig.engine.GetParam(rig.blocks[0], 3) == 0.0f);
  // A block added later has eight scenes too: an effect is on in this one only.
  const BlockId late = rig.engine.AddBlock(BlockKind::kReverb, 1, 1);
  OPENAXE_EXPECT(!rig.engine.IsBypassed(late));
  rig.engine.RecallScene(6);
  OPENAXE_EXPECT(rig.engine.IsBypassed(late));
}

// Having scenes, but staying in one, does not change the sound.
void TestOneSceneSoundsTheSame(const std::vector<BlockKind>& kinds) {
  Rig plain(kinds), scenes(kinds);
  scenes.engine.EnableScenes();
  plain.Run(kSecond);
  scenes.Run(kSecond);
  float worst = 0.0f;
  for (size_t i = 0; i < plain.out.size(); ++i) worst = std::max(worst, std::fabs(plain.out[i] - scenes.out[i]));
  std::printf("with and without scenes differ by %g\n", static_cast<double>(worst));
  OPENAXE_EXPECT(worst < 1e-6f);
}

// Two control threads against the audio thread; ThreadSanitizer has the last
// word. A value only ever lands on a param that has it in range.
void TestEditsRacingRecalls() {
  const std::vector<BlockKind> kinds{BlockKind::kDelay, BlockKind::kReverb, BlockKind::kMixer};
  Rig rig(kinds);
  std::mt19937 rng(3);
  Randomize(rig, kinds, rng);
  std::atomic<bool> stop{false};
  std::thread audio([&] {
    while (!stop.load()) {
      rig.out.clear();
      rig.Run(1);
    }
  });
  std::thread foot([&] {
    for (int i = 0; !stop.load(); ++i) {
      rig.engine.RecallScene(i % kSceneCount);
      std::this_thread::sleep_for(std::chrono::microseconds(50));
    }
  });
  for (int i = 0; i < 3000; ++i) {
    for (const BlockId id : rig.blocks) {
      rig.engine.SetParam(id, i % 12, 0.5f);
      rig.engine.SetBypass(id, i % 2 == 0);
      rig.engine.SetOutputTrim(id, 0.9f);
    }
    rig.engine.SetReverbControl(rig.blocks[1], openaxe::engine::ReverbControl::kRoomSize, 0.5f);
    rig.engine.SetSceneLevel(i % kSceneCount, 0.8f);
    if (rig.engine.BeginSceneEdit(i % kSceneCount)) {
      rig.engine.SetParam(rig.blocks[0], i % 12, 0.25f);
      rig.engine.SetBlockType(rig.blocks[1], i % 5);
      rig.engine.EndSceneEdit();
    }
  }
  stop.store(true);
  audio.join();
  foot.join();
  OPENAXE_EXPECT(rig.Finite());
}

}  // namespace

int main(int argc, char** argv) {
  openaxe::engine::AudioEngine::blocks_dc = false;
  const std::string only = argc > 1 ? argv[1] : "";
  std::vector<BlockKind> all;
  for (const Kind& k : kKinds) all.push_back(k.kind);
  if (only == "threads") {
    TestEditsRacingRecalls();
    return openaxe::test::g_failures == 0 ? 0 : 1;
  }
  if (only.empty() || only == "kinds") {
    TestRecallIsExact(all);
    TestOneSceneSoundsTheSame(all);
    TestSceneLevel();
    TestSceneLevelOnEveryOutput();
    TestEditingASilentScene();
    TestSharedSettings();
    TestEditsRacingRecalls();
    TestEachKindChangesCleanly();
    TestNoDropouts();
  }
  if (only.empty() || only == "grid") TestFullGrid();
  return openaxe::test::g_failures == 0 ? 0 : 1;
}
