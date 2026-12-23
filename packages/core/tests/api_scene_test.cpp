// Scenes through the C API and the rig state document (issue #711): eight scenes
// survive a save and load exactly, a rig opens on the scene it was saved on,
// documents from before scenes still load the same, and a host's automation
// neither leaks between knobs nor lands on the wrong one.
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <random>
#include <string>
#include <vector>

#include "openaxe/api.h"
#include "openaxe/generated/enabled_blocks.h"
#include "test_harness.h"

namespace {

constexpr int kFrames = 128;
constexpr double kRate = 48000.0;

struct Graph {
  OpenAxeGraph* g = openaxe_graph_create();
  Graph() { openaxe_reset(g, kRate, kFrames); }
  ~Graph() { openaxe_graph_destroy(g); }
  Graph(const Graph&) = delete;
  Graph& operator=(const Graph&) = delete;
  operator OpenAxeGraph*() const { return g; }
};

std::string Save(OpenAxeGraph* g) {
  std::string out(static_cast<size_t>(openaxe_serialize_state(g, nullptr, 0)), '\0');
  openaxe_serialize_state(g, out.data(), static_cast<int32_t>(out.size()));
  out.pop_back();
  return out;
}

bool Has(const std::string& text, const char* part) { return text.find(part) != std::string::npos; }

int Param(OpenAxeGraph* g, int32_t block, const char* wanted) {
  for (int i = 0; i < openaxe_block_param_count(g, block); ++i) {
    const char* symbol = nullptr;
    if (openaxe_block_param_info(g, block, i, nullptr, &symbol, nullptr, nullptr, nullptr) &&
        std::strcmp(symbol, wanted) == 0) {
      return i;
    }
  }
  return -1;
}

const OpenAxeBlockKind kChain[] = {
    OPENAXE_BLOCK_COMPRESSOR, OPENAXE_BLOCK_AMP,    OPENAXE_BLOCK_CAB,           OPENAXE_BLOCK_EQ,
    OPENAXE_BLOCK_CHORUS,     OPENAXE_BLOCK_FILTER, OPENAXE_BLOCK_PITCH_SHIFTER, OPENAXE_BLOCK_DELAY,
    OPENAXE_BLOCK_REVERB,     OPENAXE_BLOCK_MIXER,
};

std::vector<int32_t> Build(OpenAxeGraph* g) {
  std::vector<int32_t> ids;
  int32_t last = OPENAXE_IN_RAIL;
  for (size_t i = 0; i < std::size(kChain); ++i) {
    ids.push_back(openaxe_add_block(g, kChain[i], 0, static_cast<int32_t>(i)));
    OPENAXE_EXPECT(openaxe_connect(g, last, 0, ids.back(), 0) >= 0);
    last = ids.back();
  }
  OPENAXE_EXPECT(openaxe_connect(g, last, 0, OPENAXE_OUT_RAIL, 0) >= 0);
  return ids;
}

// Everything a scene owns, different for each seed. Leaves what scenes share. The amp and
// the cab get four different settings, always heard: loading makes them channels (#732,
// channel_convert_test).
void Randomize(OpenAxeGraph* g, const std::vector<int32_t>& ids, unsigned seed) {
  std::mt19937 rng;
  const auto unit = [&] { return static_cast<float>(rng() % 1001) / 1000.0f; };
  for (size_t b = 0; b < ids.size(); ++b) {
    const int32_t id = ids[b];
    const bool channels = kChain[b] == OPENAXE_BLOCK_AMP || kChain[b] == OPENAXE_BLOCK_CAB;
    rng.seed((channels ? seed % 4 : seed) * 100 + static_cast<unsigned>(b));
    if (kChain[b] == OPENAXE_BLOCK_REVERB) {
      openaxe_set_reverb_algorithm(g, id, static_cast<OpenAxeReverbAlgorithm>(seed % 5));
    }
    if (kChain[b] == OPENAXE_BLOCK_DELAY) {
      openaxe_set_delay_model(g, id, static_cast<OpenAxeDelayModel>(seed % 3));
    }
    for (int i = kChain[b] == OPENAXE_BLOCK_AMP ? 3 : 0; i < openaxe_block_param_count(g, id); ++i) {
      const char* symbol = nullptr;
      float lo = 0.0f, hi = 0.0f;
      openaxe_block_param_info(g, id, i, nullptr, &symbol, &lo, &hi, nullptr);
      if (kChain[b] == OPENAXE_BLOCK_DELAY && std::strcmp(symbol, "model") == 0) continue;
      if (kChain[b] == OPENAXE_BLOCK_MIXER && i > 0) continue;  // keep input 1 audible
      openaxe_set_param(g, id, i, lo + (0.25f + 0.5f * unit()) * (hi - lo));
    }
    openaxe_set_bypass(g, id, !channels && rng() % 4 == 0);
    openaxe_set_block_input_trim(g, id, 0.5f + 0.5f * unit());
    openaxe_set_block_output_trim(g, id, 1.0f + 0.5f * unit());
  }
}

std::vector<float> Render(OpenAxeGraph* g, int buffers, float level = 0.3f) {
  std::mt19937 rng(3);
  std::vector<float> in(kFrames), l(kFrames), r(kFrames), out;
  const float* inputs[] = {in.data()};
  float* outputs[] = {l.data(), r.data()};
  for (int b = 0; b < buffers; ++b) {
    for (float& v : in) v = level * (static_cast<float>(rng() % 2001) / 1000.0f - 1.0f);
    openaxe_process(g, inputs, 1, outputs, 2, kFrames);
    out.insert(out.end(), l.begin(), l.end());
    out.insert(out.end(), r.begin(), r.end());
  }
  return out;
}

// New settings ease in from the defaults when audio first runs.
// Get that over with in silence, then start again.
void Prime(OpenAxeGraph* g) {
  Render(g, 400, 0.0f);
  openaxe_reset(g, kRate, kFrames);
}

float Loudest(const std::vector<float>& v) {
  float peak = 0.0f;
  for (const float x : v) peak = std::max(peak, std::fabs(x));
  return peak;
}

float Difference(const std::vector<float>& a, const std::vector<float>& b) {
  float worst = a.size() == b.size() ? 0.0f : 1e9f;
  for (size_t i = 0; i < std::min(a.size(), b.size()); ++i) worst = std::max(worst, std::fabs(a[i] - b[i]));
  return worst;
}

void TestOffByDefault() {
  Graph g;
  Build(g);
  OPENAXE_EXPECT(openaxe_scenes_enabled(g) == 0);
  OPENAXE_EXPECT(openaxe_recall_scene(g, 1) == 0);
  OPENAXE_EXPECT(openaxe_current_scene(g) == 0);
  openaxe_set_scene_level(g, 0, 2.0f);
  OPENAXE_EXPECT(openaxe_get_scene_level(g, 0) == 1.0f);
  // Nothing about the file changes, so older builds still open it.
  const std::string saved = Save(g);
  OPENAXE_EXPECT(Has(saved, "\"schemaVersion\": 1"));
  OPENAXE_EXPECT(!Has(saved, "cene"));
}

void TestCalls() {
  Graph g;
  const auto ids = Build(g);
  openaxe_enable_scenes(g);
  OPENAXE_EXPECT(openaxe_scenes_enabled(g) == 1);
  OPENAXE_EXPECT(openaxe_recall_scene(g, -1) == 0 && openaxe_recall_scene(g, OPENAXE_SCENE_COUNT) == 0);
  OPENAXE_EXPECT(openaxe_recall_scene(g, 5) == 1 && openaxe_current_scene(g) == 5);
  openaxe_set_scene_level(g, 5, 100.0f);
  OPENAXE_EXPECT(openaxe_get_scene_level(g, 5) > 3.9f && openaxe_get_scene_level(g, 5) < 4.0f);

  const int32_t delay = ids[7], reverb = ids[8];
  OPENAXE_EXPECT(openaxe_select_reverb_algorithm(g, reverb, OPENAXE_REVERB_PLATE) == 1);
  OPENAXE_EXPECT(openaxe_get_reverb_algorithm(g, reverb) == OPENAXE_REVERB_PLATE);
  OPENAXE_EXPECT(openaxe_select_delay_model(g, delay, OPENAXE_DELAY_TAPE) == 1);
  OPENAXE_EXPECT(openaxe_select_reverb_algorithm(g, delay, OPENAXE_REVERB_ROOM) == 0);
  OPENAXE_EXPECT(openaxe_select_delay_model(g, reverb, OPENAXE_DELAY_TAPE) == 0);
  OPENAXE_EXPECT(openaxe_select_delay_model(g, 999, OPENAXE_DELAY_TAPE) == 0);
  openaxe_recall_scene(g, 0);
  OPENAXE_EXPECT(openaxe_get_reverb_algorithm(g, reverb) == OPENAXE_REVERB_HALL);
  openaxe_release_unused_types(g);
  openaxe_recall_scene(g, 5);
  OPENAXE_EXPECT(openaxe_get_reverb_algorithm(g, reverb) == OPENAXE_REVERB_PLATE);
}

// A new effect is on only where it was added; an amp, cab or router is on everywhere.
void TestAddingABlock() {
  Graph g;
  openaxe_enable_scenes(g);
  openaxe_recall_scene(g, 2);
  const struct {
    OpenAxeBlockKind kind;
    bool everywhere;
  } cases[] = {{OPENAXE_BLOCK_AMP, true},     {OPENAXE_BLOCK_AMP_CAB, true}, {OPENAXE_BLOCK_CAB, true},
               {OPENAXE_BLOCK_MIXER, true},   {OPENAXE_BLOCK_SEND, true},    {OPENAXE_BLOCK_RETURN, true},
               {OPENAXE_BLOCK_PEDAL, false},  {OPENAXE_BLOCK_OUTBOARD, false}, {OPENAXE_BLOCK_SPACE, false},
               {OPENAXE_BLOCK_REVERB, false}, {OPENAXE_BLOCK_EQ, false},     {OPENAXE_BLOCK_SYNTH, false}};
  int col = 0;
  for (const auto& c : cases) {
    openaxe_recall_scene(g, 2);
    const int32_t id = openaxe_add_block(g, c.kind, col / 10, col % 10);
    ++col;
    if (id < 0) continue;  // not in this build
    for (int s = 0; s < OPENAXE_SCENE_COUNT; ++s) {
      openaxe_recall_scene(g, s);
      OPENAXE_EXPECT((openaxe_is_bypassed(g, id) == 0) == (c.everywhere || s == 2));
    }
  }
}

void TestRoundTrip() {
  Graph original;
  const auto ids = Build(original);
  openaxe_enable_scenes(original);
  openaxe_set_param(original, ids[1], 0, 7.0f);  // calibration: shared by all scenes
  for (int s = 0; s < OPENAXE_SCENE_COUNT; ++s) {
    openaxe_recall_scene(original, s);
    Randomize(original, ids, 100u + static_cast<unsigned>(s));
    openaxe_set_scene_level(original, s, 0.5f + 0.1f * static_cast<float>(s));
  }
  openaxe_set_scene_label(original, 6, "Solo \"é\"", "blue");
  for (const int active : {0, 6}) {
    openaxe_recall_scene(original, active);
    const std::string saved = Save(original);
    OPENAXE_EXPECT(Has(saved, "\"schemaVersion\": 2"));
    OPENAXE_EXPECT(openaxe_current_scene(original) == active);  // saving does not move it

    Graph loaded;
    OPENAXE_EXPECT(openaxe_load_state(loaded, saved.c_str()) == OPENAXE_LOAD_STATE_OK);
    OPENAXE_EXPECT(openaxe_scenes_enabled(loaded) == 1);
    OPENAXE_EXPECT(openaxe_current_scene(loaded) == active);
    const std::string again = Save(loaded);
    OPENAXE_EXPECT(Has(again, "\"schemaVersion\": 3") && Has(again, "Solo \\\"é\\\""));
    Graph reopened;
    openaxe_load_state(reopened, again.c_str());
    OPENAXE_EXPECT(Save(reopened) == again);
    OPENAXE_EXPECT(Has(saved, "Solo \\\"é\\\"") && Has(saved, "\"blue\""));
    for (int s = 0; s < OPENAXE_SCENE_COUNT; ++s) {
      openaxe_recall_scene(original, s);
      openaxe_recall_scene(loaded, s);
      OPENAXE_EXPECT(openaxe_get_scene_level(loaded, s) == openaxe_get_scene_level(original, s));
      for (const int32_t id : ids) {
        OPENAXE_EXPECT(openaxe_block_param_count(loaded, id) == openaxe_block_param_count(original, id));
        for (int i = 0; i < openaxe_block_param_count(original, id); ++i) {
          OPENAXE_EXPECT(openaxe_get_param(loaded, id, i) == openaxe_get_param(original, id, i));
        }
        OPENAXE_EXPECT(openaxe_is_bypassed(loaded, id) == openaxe_is_bypassed(original, id));
        OPENAXE_EXPECT(openaxe_get_block_input_trim(loaded, id) == openaxe_get_block_input_trim(original, id));
        OPENAXE_EXPECT(openaxe_get_block_output_trim(loaded, id) == openaxe_get_block_output_trim(original, id));
      }
    }

    // It sounds like a rig without scenes that has only that scene's settings.
    Graph opened;
    openaxe_load_state(opened, saved.c_str());
    Prime(opened);
    Graph plain;
    const auto plain_ids = Build(plain);
    openaxe_set_param(plain, plain_ids[1], 0, 7.0f);
    Randomize(plain, plain_ids, 100u + static_cast<unsigned>(active));
    Prime(plain);
    auto want = Render(plain, 400);
    for (float& v : want) v *= 0.5f + 0.1f * static_cast<float>(active);
    const auto got = Render(opened, 400);
    std::printf("opened on scene %d: difference %g, peak %g\n", active + 1,
                static_cast<double>(Difference(got, want)), static_cast<double>(Loudest(want)));
    OPENAXE_EXPECT(Loudest(want) > 1e-3f);
    OPENAXE_EXPECT(Difference(got, want) < 1e-4f * Loudest(want));
  }
}

// The Synth's mode settings are a scene's own, and are saved with it.
void TestSynthModes() {
  Graph g;
  openaxe_enable_scenes(g);
  const int32_t synth = openaxe_add_block(g, OPENAXE_BLOCK_SYNTH, 0, 0);
  if (synth < 0) return;
  const auto octave = [](int s) { return s % 5 - 2; };
  for (int s = 0; s < OPENAXE_SCENE_COUNT; ++s) {
    openaxe_recall_scene(g, s);
    openaxe_set_synth_block_config(g, synth, OPENAXE_SYNTH_OCTAVE, octave(s));
    openaxe_set_synth_block_config(g, synth, OPENAXE_SYNTH_MIDI_CHANNEL, s + 1);
  }
  Graph loaded;
  const std::string saved = Save(g);
  OPENAXE_EXPECT(openaxe_load_state(loaded, saved.c_str()) == OPENAXE_LOAD_STATE_OK);
  for (OpenAxeGraph* rig : {g.g, loaded.g}) {
    for (int s = 0; s < OPENAXE_SCENE_COUNT; ++s) {
      openaxe_recall_scene(rig, s);
      OPENAXE_EXPECT(openaxe_get_synth_block_config(rig, synth, OPENAXE_SYNTH_OCTAVE) == octave(s));
      OPENAXE_EXPECT(openaxe_get_synth_block_config(rig, synth, OPENAXE_SYNTH_MIDI_CHANNEL) == s + 1);
    }
  }
  // Written on the block itself, they apply to every scene.
  Graph shared;
  openaxe_load_state(shared, R"({"schemaVersion": 2, "scenes": [], "edges": [], "blocks": [
    {"id": "0", "kind": "synth", "row": 0, "col": 0, "synthConfig": {"octave": 2}, "scenes": [{}]}]})");
  openaxe_recall_scene(shared, 4);
  OPENAXE_EXPECT(openaxe_get_synth_block_config(shared, 0, OPENAXE_SYNTH_OCTAVE) == 2);
}

// A preset from before scenes: the same sound, and eight copies when asked.
void TestOldDocuments() {
  Graph source;
  Randomize(source, Build(source), 41);
  const std::string saved = Save(source);

  Graph plain, scenes;
  openaxe_load_state(plain, saved.c_str());
  OPENAXE_EXPECT(openaxe_scenes_enabled(plain) == 0);
  openaxe_load_state(scenes, saved.c_str());
  openaxe_enable_scenes(scenes);
  Prime(plain);
  openaxe_recall_scene(scenes, 3);
  Prime(scenes);
  const float difference = Difference(Render(plain, 400), Render(scenes, 400));
  std::printf("old document, with and without scenes: difference %g\n", static_cast<double>(difference));
  OPENAXE_EXPECT(difference < 1e-5f);

  // Loading one into a rig that had scenes leaves nothing of them behind.
  openaxe_set_scene_level(scenes, 0, 0.1f);
  OPENAXE_EXPECT(openaxe_load_state(scenes, saved.c_str()) == OPENAXE_LOAD_STATE_OK);
  OPENAXE_EXPECT(openaxe_scenes_enabled(scenes) == 0 && openaxe_current_scene(scenes) == 0);
  OPENAXE_EXPECT(openaxe_get_scene_level(scenes, 0) == 1.0f);
}

void TestDamagedDocuments() {
  const char* const documents[] = {
      // Too few scenes, a wrong type, an unknown name and an impossible active scene.
      R"({"schemaVersion": 2, "activeScene": 99, "scenes": [{"level": 0.5}, 3, {"level": "loud"}],
          "edges": [], "blocks": [
           {"id": "0", "kind": "reverb", "row": 0, "col": 0, "scenes": [
             {"reverbAlgorithm": "plate", "params": {"decay": 3, "nope": 1, "damping": "x"}}, null, 7,
             {"reverbAlgorithm": "cave", "bypass": "yes", "params": []}]},
           {"id": "1", "kind": "delay", "row": 0, "col": 1, "scenes": {"0": {}}},
           {"id": "2", "kind": "eq", "row": 0, "col": 2}]})",
      R"({"schemaVersion": 2, "activeScene": -1, "scenes": [], "edges": [], "blocks": []})",
      R"({"schemaVersion": 2, "activeScene": "2", "scenes": [1,2,3,4,5,6,7,8,9,10], "edges": [], "blocks": []})",
  };
  for (const char* document : documents) {
    Graph g;
    OPENAXE_EXPECT(openaxe_load_state(g, document) == OPENAXE_LOAD_STATE_OK);
    OPENAXE_EXPECT(openaxe_scenes_enabled(g) == 1 && openaxe_current_scene(g) == 0);
    for (int s = 0; s < OPENAXE_SCENE_COUNT; ++s) {
      openaxe_recall_scene(g, s);
      for (const float v : Render(g, 20)) OPENAXE_EXPECT(std::isfinite(v));
    }
  }
  Graph g;
  openaxe_load_state(g, documents[0]);
  OPENAXE_EXPECT(openaxe_get_scene_level(g, 0) == 0.5f && openaxe_get_scene_level(g, 2) == 1.0f);
  OPENAXE_EXPECT(openaxe_get_reverb_algorithm(g, 0) == OPENAXE_REVERB_PLATE);
  openaxe_recall_scene(g, 1);
  OPENAXE_EXPECT(openaxe_get_reverb_algorithm(g, 0) == OPENAXE_REVERB_HALL);

  // Version 1 has no scenes, whatever else is in it. Version 2 may have none.
  openaxe_load_state(g, R"({"schemaVersion": 1, "scenes": [{}], "blocks": [], "edges": []})");
  OPENAXE_EXPECT(openaxe_scenes_enabled(g) == 0);
  OPENAXE_EXPECT(openaxe_load_state(g, R"({"schemaVersion": 2, "blocks": [], "edges": []})") ==
                 OPENAXE_LOAD_STATE_OK);
  OPENAXE_EXPECT(openaxe_scenes_enabled(g) == 0);
}

void TestAutomation() {
  Graph g;
  const int32_t reverb = openaxe_add_block(g, OPENAXE_BLOCK_REVERB, 0, 0);
  openaxe_enable_scenes(g);
  OPENAXE_EXPECT(openaxe_bind_automation_slot(g, 1, reverb) == 1);
  std::vector<std::string> hall;
  for (int i = 0; i < openaxe_block_param_count(g, reverb); ++i) {
    const char* symbol = nullptr;
    openaxe_block_param_info(g, reverb, i, nullptr, &symbol, nullptr, nullptr, nullptr);
    hall.emplace_back(symbol);
  }

  // One moved knob changes that knob only, though the slot moved another before.
  openaxe_set_automation_param_normalized(g, 1, 0, 0.9f);
  openaxe_recall_scene(g, 1);
  const float before = openaxe_get_param(g, reverb, 0);
  openaxe_set_param(g, reverb, 0, before * 0.5f);
  openaxe_set_automation_param_normalized(g, 1, 1, 0.4f);
  OPENAXE_EXPECT(openaxe_get_param(g, reverb, 0) == before * 0.5f);

  const auto check = [&](OpenAxeGraph* rig) {
    int reached = 0, ignored = 0;
    for (int type = 0; type < 5; ++type) {
      openaxe_recall_scene(rig, 2);
      openaxe_select_reverb_algorithm(rig, reverb, static_cast<OpenAxeReverbAlgorithm>(type));
      for (int e = 0; e < static_cast<int>(hall.size()); ++e) {
        const size_t entry = static_cast<size_t>(e);
        const char* symbol = nullptr;
        float lo = 0.0f, hi = 0.0f;
        OPENAXE_EXPECT(openaxe_automation_slot_param_info(rig, 1, e, nullptr, &symbol, &lo, &hi, nullptr) == 1);
        OPENAXE_EXPECT(hall[entry] == symbol);  // the name a host shows never changes
        const int count = openaxe_block_param_count(rig, reverb);
        std::vector<float> was;
        for (int i = 0; i < count; ++i) was.push_back(openaxe_get_param(rig, reverb, i));
        const int target = Param(rig, reverb, symbol);
        openaxe_set_automation_param_normalized(rig, 1, e, 0.37f);
        OPENAXE_EXPECT(std::fabs(openaxe_get_automation_param_normalized(rig, 1, e) - 0.37f) < 0.35f);
        for (int i = 0; i < count; ++i) {
          if (i != target) OPENAXE_EXPECT(openaxe_get_param(rig, reverb, i) == was[static_cast<size_t>(i)]);
        }
        if (target < 0) {
          ++ignored;
          continue;
        }
        ++reached;
        float own_lo = 0.0f, own_hi = 0.0f;
        openaxe_block_param_info(rig, reverb, target, nullptr, nullptr, &own_lo, &own_hi, nullptr);
        const float want = std::clamp(lo + 0.37f * (hi - lo), own_lo, own_hi);
        OPENAXE_EXPECT(std::fabs(openaxe_get_param(rig, reverb, target) - want) <= 1e-3f * (hi - lo));
      }
    }
    std::printf("automation: %d knobs reached, %d ignored\n", reached, ignored);
    OPENAXE_EXPECT(reached > static_cast<int>(hall.size()) && ignored > 0);
  };
  check(g);

  // Saved on a scene with another algorithm, the slot still means Hall's knobs.
  openaxe_recall_scene(g, 2);
  openaxe_select_reverb_algorithm(g, reverb, OPENAXE_REVERB_SPRING);
  Graph loaded;
  OPENAXE_EXPECT(openaxe_load_state(loaded, Save(g).c_str()) == OPENAXE_LOAD_STATE_OK);
  check(loaded);
}

}  // namespace

int main() {
#if OPENAXE_BLOCK_REVERB_COMPILED && OPENAXE_BLOCK_DELAY_COMPILED && OPENAXE_BLOCK_EQ_COMPILED && \
    OPENAXE_BLOCK_CHORUS_COMPILED && OPENAXE_BLOCK_COMPRESSOR_COMPILED
  TestOffByDefault();
  TestCalls();
  TestAddingABlock();
  TestRoundTrip();
  TestSynthModes();
  TestOldDocuments();
  TestDamagedDocuments();
  TestAutomation();
#endif
  return openaxe::test::g_failures == 0 ? 0 : 1;
}
