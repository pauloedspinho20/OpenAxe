// Channels in the rig document (issue #729): version 3 brings back all four of a
// block and the letter each scene uses, holds a model once however many use it, and
// older documents still open as before.
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <fstream>
#include <random>
#include <sstream>
#include <string>
#include <vector>

#include "openaxe/api.h"
#include "test_harness.h"

namespace {

constexpr int kFrames = 128;
constexpr double kRate = 48000.0;
constexpr int kBass = 3, kSlim = 2, kInputLevel = 0;

struct Graph {
  OpenAxeGraph* g = openaxe_graph_create();
  Graph() { openaxe_reset(g, kRate, kFrames); }
  ~Graph() { openaxe_graph_destroy(g); }
  Graph(const Graph&) = delete;
  Graph& operator=(const Graph&) = delete;
  operator OpenAxeGraph*() const { return g; }
};

std::string Model(const char* name) {
  std::ifstream file(std::string(NAM_CORE_EXAMPLE_MODELS_DIR) + "/" + name);
  std::stringstream text;
  text << file.rdbuf();
  return text.str();
}

std::string Save(OpenAxeGraph* g, int embed = 1) {
  std::string out(static_cast<size_t>(openaxe_serialize_state_ex(g, embed, nullptr, 0)), '\0');
  openaxe_serialize_state_ex(g, embed, out.data(), static_cast<int32_t>(out.size()));
  out.pop_back();
  return out;
}

bool Load(OpenAxeGraph* g, const std::string& document) {
  return openaxe_load_state(g, document.c_str()) == OPENAXE_LOAD_STATE_OK;
}

int Count(const std::string& text, const std::string& part) {
  int n = 0;
  for (size_t at = text.find(part); at != std::string::npos; at = text.find(part, at + 1)) ++n;
  return n;
}

template <typename Fn>
void Edit(OpenAxeGraph* g, int32_t block, int channel, Fn&& fn) {
  OPENAXE_EXPECT(openaxe_begin_channel_edit(g, block, channel) == 1);
  fn();
  openaxe_end_channel_edit(g);
}

std::vector<float> Render(OpenAxeGraph* g, int buffers = 150) {
  std::mt19937 rng(3);
  std::vector<float> in(kFrames), l(kFrames), r(kFrames), out;
  const float* inputs[] = {in.data()};
  float* outputs[] = {l.data(), r.data()};
  // From rest, with the knobs already where they belong.
  for (int b = 0; b < 250; ++b) openaxe_process(g, inputs, 1, outputs, 2, kFrames);
  openaxe_reset(g, kRate, kFrames);
  for (int b = 0; b < buffers; ++b) {
    for (float& v : in) v = 0.2f * (static_cast<float>(rng() % 2001) / 1000.0f - 1.0f);
    openaxe_process(g, inputs, 1, outputs, 2, kFrames);
    out.insert(out.end(), l.begin(), l.end());
    out.insert(out.end(), r.begin(), r.end());
  }
  return out;
}

float Peak(const std::vector<float>& v) {
  float peak = 0.0f;
  for (const float x : v) peak = std::max(peak, std::fabs(x));
  return peak;
}

// Largest difference as a share of the peak; -90 dB is 3.2e-5.
float Difference(const std::vector<float>& a, const std::vector<float>& b) {
  float worst = 0.0f;
  OPENAXE_EXPECT(a.size() == b.size());
  for (size_t i = 0; i < std::min(a.size(), b.size()); ++i) worst = std::max(worst, std::fabs(a[i] - b[i]));
  return worst / std::max(Peak(a), 1e-9f);
}

constexpr int32_t kAmp = 0, kPedal = 1, kCab = 2;

void Build(OpenAxeGraph* g) {
  OPENAXE_EXPECT(openaxe_add_block(g, OPENAXE_BLOCK_AMP, 0, 0) == kAmp);
  OPENAXE_EXPECT(openaxe_add_block(g, OPENAXE_BLOCK_PEDAL, 0, 1) == kPedal);
  OPENAXE_EXPECT(openaxe_add_block(g, OPENAXE_BLOCK_CAB, 0, 2) == kCab);
  openaxe_set_block_output_trim(g, kCab, 1.0f);
  OPENAXE_EXPECT(openaxe_connect(g, OPENAXE_IN_RAIL, 0, kAmp, 0) >= 0);
  OPENAXE_EXPECT(openaxe_connect(g, kAmp, 0, kPedal, 0) >= 0);
  OPENAXE_EXPECT(openaxe_connect(g, kPedal, 0, kCab, 0) >= 0);
  OPENAXE_EXPECT(openaxe_connect(g, kCab, 0, OPENAXE_OUT_RAIL, 0) >= 0);
}

// IN -> amp -> pedal -> cab -> OUT. The amp has three models in four channels, the
// pedal one of those same models in two, the cab two IRs in three.
void Fill(OpenAxeGraph* g, bool scenes) {
  Build(g);
  OPENAXE_EXPECT(openaxe_enable_channels(g) == 1);
  if (scenes) openaxe_enable_scenes(g);
  const char* const models[] = {"wavenet.nam", "lstm.nam", "wavenet.nam", "slimmable_container.nam"};
  for (int c = 0; c < 4; ++c) {
    Edit(g, kAmp, c, [&] {
      OPENAXE_EXPECT(openaxe_load_nam_model_json(g, kAmp, Model(models[c]).c_str()) == OPENAXE_LOAD_OK);
      openaxe_set_param(g, kAmp, kBass, 2.0f * static_cast<float>(c) - 3.0f);
      openaxe_set_block_input_trim(g, kAmp, 0.6f + 0.1f * static_cast<float>(c));
      openaxe_set_block_output_trim(g, kAmp, 1.0f - 0.1f * static_cast<float>(c));
    });
  }
  Edit(g, kAmp, 2, [&] { openaxe_set_param(g, kAmp, kInputLevel, 9.0f); });
  Edit(g, kAmp, 3, [&] { openaxe_set_param(g, kAmp, kSlim, 0.25f); });
  OPENAXE_EXPECT(openaxe_load_nam_model_json(g, kPedal, Model("lstm.nam").c_str()) == OPENAXE_LOAD_OK);
  Edit(g, kPedal, 3, [&] { openaxe_set_param(g, kPedal, kBass, 5.0f); });
  for (const int c : {0, 1, 3}) {
    Edit(g, kCab, c, [&] {
      std::vector<float> ir(400);
      for (size_t i = 0; i < ir.size(); ++i) {
        ir[i] = std::exp(-0.02f * static_cast<float>(i)) * std::sin(static_cast<float>(i) * (c == 1 ? 0.2f : 0.5f));
      }
      openaxe_load_ir(g, kCab, ir.data(), static_cast<int32_t>(ir.size()));
      openaxe_set_param(g, kCab, 1, 40.0f + 30.0f * static_cast<float>(c));
    });
  }
}

constexpr int kAmpLetters[] = {0, 1, 2, 3, 3, 2, 1, 0};
constexpr int kPedalLetters[] = {0, 3, 0, 3, 0, 0, 3, 3};
constexpr int kCabLetters[] = {3, 1, 0, 0, 1, 3, 0, 1};

void ExpectSameChannels(OpenAxeGraph* a, OpenAxeGraph* b) {
  for (const int32_t id : {kAmp, kPedal, kCab}) {
    for (int c = 0; c < OPENAXE_CHANNEL_COUNT; ++c) {
      OPENAXE_EXPECT(openaxe_channel_used(a, id, c) == openaxe_channel_used(b, id, c));
      if (!openaxe_channel_used(a, id, c)) continue;
      openaxe_begin_channel_edit(a, id, c);
      openaxe_begin_channel_edit(b, id, c);
      for (int i = 0; i < openaxe_block_param_count(a, id); ++i) {
        OPENAXE_EXPECT(openaxe_get_param(a, id, i) == openaxe_get_param(b, id, i));
      }
      OPENAXE_EXPECT(openaxe_get_block_input_trim(a, id) == openaxe_get_block_input_trim(b, id));
      OPENAXE_EXPECT(openaxe_get_block_output_trim(a, id) == openaxe_get_block_output_trim(b, id));
      openaxe_end_channel_edit(a);
      openaxe_end_channel_edit(b);
    }
  }
}

void TestRoundTripWithScenes() {
  Graph original;
  Fill(original, true);
  for (int s = 0; s < OPENAXE_SCENE_COUNT; ++s) {
    openaxe_recall_scene(original, s);
    openaxe_select_channel(original, kAmp, kAmpLetters[s]);
    openaxe_select_channel(original, kPedal, kPedalLetters[s]);
    openaxe_select_channel(original, kCab, kCabLetters[s]);
    openaxe_set_bypass(original, kPedal, s % 3 == 0);
  }
  openaxe_recall_scene(original, 5);
  const std::string saved = Save(original);
  OPENAXE_EXPECT(Count(saved, "\"schemaVersion\": 3") == 1);
  // Three models and two IRs in the table, and nothing embedded anywhere else.
  OPENAXE_EXPECT(Count(saved, "\"payload\"") == 0);
  OPENAXE_EXPECT(Count(saved, "\"hash\"") == 4 + 2 + 3);
  const size_t table = saved.find("\"assets\"");
  OPENAXE_EXPECT(table != std::string::npos);
  std::vector<std::string> hashes;
  for (size_t at = saved.find("\"hash\": \""); at != std::string::npos; at = saved.find("\"hash\": \"", at + 1)) {
    hashes.push_back(saved.substr(at + 9, 64));
  }
  std::sort(hashes.begin(), hashes.end());
  hashes.erase(std::unique(hashes.begin(), hashes.end()), hashes.end());
  OPENAXE_EXPECT(hashes.size() == 5);
  for (const std::string& hash : hashes) OPENAXE_EXPECT(Count(saved, "\"" + hash + "\": \"") == 1);

  Graph loaded;
  OPENAXE_EXPECT(Load(loaded, saved));
  OPENAXE_EXPECT(openaxe_state_missing_asset_count(loaded) == 0);
  OPENAXE_EXPECT(openaxe_channels_enabled(loaded) == 1 && openaxe_scenes_enabled(loaded) == 1);
  OPENAXE_EXPECT(openaxe_current_scene(loaded) == 5);
  OPENAXE_EXPECT(Save(loaded) == saved);
  ExpectSameChannels(original, loaded);
  float worst = 0.0f;
  for (int s = 0; s < OPENAXE_SCENE_COUNT; ++s) {
    openaxe_recall_scene(original, s);
    openaxe_recall_scene(loaded, s);
    OPENAXE_EXPECT(openaxe_get_channel(loaded, kAmp) == kAmpLetters[s]);
    OPENAXE_EXPECT(openaxe_get_channel(loaded, kPedal) == kPedalLetters[s]);
    OPENAXE_EXPECT(openaxe_get_channel(loaded, kCab) == kCabLetters[s]);
    OPENAXE_EXPECT(openaxe_is_bypassed(loaded, kPedal) == (s % 3 == 0));
    const auto want = Render(original);
    OPENAXE_EXPECT(Peak(want) > 1e-3f);
    worst = std::max(worst, Difference(want, Render(loaded)));
  }
  std::printf("all scenes after a save and load: difference %g of peak\n", static_cast<double>(worst));
  OPENAXE_EXPECT(worst < 3.2e-5f);

  // An edit after loading still reaches one channel only.
  openaxe_recall_scene(loaded, 0);
  openaxe_set_param(loaded, kAmp, kBass, 7.0f);
  openaxe_recall_scene(loaded, 2);
  OPENAXE_EXPECT(openaxe_get_param(loaded, kAmp, kBass) == 1.0f);
}

void TestRoundTripWithoutScenes() {
  Graph original;
  Fill(original, false);
  openaxe_select_channel(original, kAmp, 1);
  openaxe_select_channel(original, kCab, 3);
  openaxe_set_bypass(original, kPedal, 1);
  const std::string saved = Save(original);
  OPENAXE_EXPECT(Count(saved, "\"scenes\"") == 0);
  Graph loaded;
  OPENAXE_EXPECT(Load(loaded, saved));
  OPENAXE_EXPECT(Save(loaded) == saved);
  OPENAXE_EXPECT(openaxe_scenes_enabled(loaded) == 0);
  OPENAXE_EXPECT(openaxe_get_channel(loaded, kAmp) == 1 && openaxe_get_channel(loaded, kCab) == 3);
  OPENAXE_EXPECT(openaxe_is_bypassed(loaded, kPedal) == 1);
  OPENAXE_EXPECT(openaxe_channel_used(loaded, kPedal, 1) == 0 && openaxe_channel_used(loaded, kCab, 2) == 0);
  ExpectSameChannels(original, loaded);
  OPENAXE_EXPECT(Difference(Render(original), Render(loaded)) < 3.2e-5f);
}

// Saved without the assets, and one of the files is gone.
void TestMissingModel() {
  const std::string here = std::string(NAM_CORE_EXAMPLE_MODELS_DIR) + "/lstm.nam";
  Graph g;
  Build(g);
  openaxe_enable_channels(g);
  for (int c = 0; c < 4; ++c) {
    Edit(g, kAmp, c, [&] {
      OPENAXE_EXPECT(openaxe_load_nam_model_json(g, kAmp, Model(c % 2 ? "wavenet.nam" : "lstm.nam").c_str()) ==
                     OPENAXE_LOAD_OK);
      openaxe_set_param(g, kAmp, kBass, static_cast<float>(c));
    });
  }
  std::string saved = Save(g, 0);
  OPENAXE_EXPECT(Count(saved, "\"assets\"") == 0);
  // Entries alternate: A and C point at a file that exists, B and D at none.
  for (size_t at = saved.find("\"path\": \"\""), n = 0; at != std::string::npos; at = saved.find("\"path\": \"\"", at + 1)) {
    saved.replace(at, 10, "\"path\": \"" + (n++ % 2 ? std::string("/nowhere/Gone.nam") : here) + "\"");
  }
  for (size_t at = saved.find("\"name\": \"\""), n = 0; at != std::string::npos; at = saved.find("\"name\": \"\"", at + 1)) {
    saved.replace(at, 10, n++ % 2 ? "\"name\": \"Gone\"" : "\"name\": \"Here\"");
  }
  Graph loaded;
  OPENAXE_EXPECT(Load(loaded, saved));
  OPENAXE_EXPECT(openaxe_state_missing_asset_count(loaded) == 1);
  OPENAXE_EXPECT(std::string(openaxe_state_missing_asset(loaded, 0)) == "Gone");
  for (int c = 0; c < 4; ++c) {
    Edit(loaded, kAmp, c, [&] {
      OPENAXE_EXPECT(openaxe_block_has_model(loaded, kAmp) == (c % 2 == 0));
      OPENAXE_EXPECT(openaxe_get_param(loaded, kAmp, kBass) == static_cast<float>(c));
    });
  }
}

void TestOlderVersions() {
  for (const bool scenes : {false, true}) {
    Graph source;
    Build(source);
    OPENAXE_EXPECT(openaxe_load_nam_model_json(source, kAmp, Model("wavenet.nam").c_str()) == OPENAXE_LOAD_OK);
    openaxe_set_param(source, kAmp, kBass, 4.0f);
    if (scenes) openaxe_enable_scenes(source);
    const std::string saved = Save(source);
    OPENAXE_EXPECT(Count(saved, scenes ? "\"schemaVersion\": 2" : "\"schemaVersion\": 1") == 1);
    OPENAXE_EXPECT(Count(saved, "\"assets\"") == 0 && Count(saved, "\"payload\"") == 1);
    Graph used;  // loading into a rig with channels leaves nothing of them behind
    Fill(used, true);
    OPENAXE_EXPECT(Load(used, saved));
    OPENAXE_EXPECT(openaxe_channels_enabled(used) == 1 && openaxe_scenes_enabled(used) == (scenes ? 1 : 0));
    OPENAXE_EXPECT(Difference(Render(source), Render(used)) < 3.2e-5f);
    // One setting: channel A in every scene, and no other in use (issue #732).
    Graph fresh;  // ids start at 0 again, as in the document
    OPENAXE_EXPECT(Load(fresh, saved));
    for (const int32_t block : {kAmp, kPedal, kCab}) {
      for (int s = 0; s < (scenes ? 8 : 1); ++s) {
        if (scenes) openaxe_recall_scene(fresh, s);
        OPENAXE_EXPECT(openaxe_get_channel(fresh, block) == 0);
      }
      for (int c = 1; c < 4; ++c) OPENAXE_EXPECT(openaxe_channel_used(fresh, block, c) == 0);
    }
    if (scenes) openaxe_recall_scene(fresh, 0);
    const std::string again = Save(fresh);
    OPENAXE_EXPECT(Count(again, "\"schemaVersion\": 3") == 1);
    Graph reopened;
    OPENAXE_EXPECT(Load(reopened, again) && Save(reopened) == again);
  }
}

// Every knob of a cab, with another channel on the same IR.
void TestCabKnobs() {
  Graph g;
  Build(g);
  OPENAXE_EXPECT(openaxe_enable_channels(g) == 1);
  std::vector<float> ir(400, 0.0f);
  ir[0] = 1.0f;
  openaxe_load_ir(g, kCab, ir.data(), static_cast<int32_t>(ir.size()));
  Edit(g, kCab, 1, [] {});
  for (int i = 0; i < openaxe_block_param_count(g, kCab); ++i) {
    float low = 0.0f, high = 0.0f;
    openaxe_block_param_info(g, kCab, i, nullptr, nullptr, &low, &high, nullptr);
    const float before = openaxe_get_param(g, kCab, i);
    const float middle = low + 0.4f * (high - low);
    openaxe_set_param(g, kCab, i, middle);
    OPENAXE_EXPECT(openaxe_get_param(g, kCab, i) == middle);
    Edit(g, kCab, 1, [&] { OPENAXE_EXPECT(openaxe_get_param(g, kCab, i) == before); });
  }
}

void TestDamagedDocuments() {
  // Wrong types, too few or too many entries, letters that do not exist.
  const char* const documents[] = {
      R"({"schemaVersion": 3, "assets": 5, "scenes": [], "edges": [], "blocks": [
          {"id": "0", "kind": "amp", "row": 0, "col": 0, "channel": "Z", "channels": [
            null, {"model": {"hash": "abc", "name": "X"}, "params": {"bass": 3, "nope": 1}}, 7, {}, {}, {}],
            "scenes": [{"channel": "C"}, {"channel": "B", "params": {"bass": 9}}, {"channel": 1}, {"channel": ""}, null]}]})",
      R"({"schemaVersion": 3, "assets": {"abc": 1, "": "AAAA"}, "edges": [], "blocks": [
          {"id": "0", "kind": "cab", "row": 0, "col": 0, "channel": "b", "channels": [
            {"ir": {"hash": "abc"}}, {"ir": {"hash": ""}}, {"ir": 3}, {"ir": {"hash": "none", "payload": "!!"}}]},
          {"id": "1", "kind": "amp", "row": 0, "col": 1, "channels": {}, "params": {"bass": 2}},
          {"id": "2", "kind": "delay", "row": 0, "col": 2, "channels": [{}], "channel": "B"}]})",
      R"({"schemaVersion": 3, "edges": [], "blocks": []})",
  };
  for (const char* document : documents) {
    Graph g;
    OPENAXE_EXPECT(Load(g, document));
    OPENAXE_EXPECT(openaxe_channels_enabled(g) == 1);
    for (const float v : Render(g, 10)) OPENAXE_EXPECT(std::isfinite(v));
    Graph again;
    OPENAXE_EXPECT(Load(again, Save(g)));
  }
  Graph g;
  Load(g, documents[0]);
  OPENAXE_EXPECT(openaxe_state_missing_asset_count(g) == 1);
  OPENAXE_EXPECT(openaxe_get_channel(g, 0) == 0);
  openaxe_recall_scene(g, 1);
  OPENAXE_EXPECT(openaxe_get_channel(g, 0) == 1 && openaxe_get_param(g, 0, kBass) == 3.0f);
  Edit(g, 0, 3, [&] { OPENAXE_EXPECT(openaxe_get_param(g, 0, kBass) == 0.0f); });  // the default
  Graph h;
  Load(h, documents[1]);
  OPENAXE_EXPECT(openaxe_get_param(h, 1, kBass) == 2.0f);  // without "channels": the first
  // Beyond what this build knows: refused, with the rig left alone.
  OPENAXE_EXPECT(openaxe_load_state(h, R"({"schemaVersion": 4, "edges": [], "blocks": []})") ==
                 OPENAXE_LOAD_STATE_UNSUPPORTED_VERSION);
  OPENAXE_EXPECT(openaxe_get_param(h, 1, kBass) == 2.0f);
}

}  // namespace

int main() {
  TestRoundTripWithScenes();
  TestRoundTripWithoutScenes();
  TestMissingModel();
  TestOlderVersions();
  TestCabKnobs();
  TestDamagedDocuments();
  return openaxe::test::g_failures == 0 ? 0 : 1;
}
