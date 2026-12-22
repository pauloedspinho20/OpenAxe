// Rig documents from before channels (issue #732): the settings of each scene become
// channels, by the rules in data/channel_conversion.json that the web app has too, and
// every scene sounds as it did.
#include "channel_convert.h"

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <random>
#include <set>
#include <sstream>
#include <string>
#include <vector>

#include "openaxe/api.h"
#include "test_harness.h"

namespace {

using openaxe::json::Value;

constexpr int kFrames = 128;
constexpr double kRate = 48000.0;
constexpr int kBass = 3;

std::string ReadFile(const std::string& path) {
  std::ifstream file(path);
  std::stringstream text;
  text << file.rdbuf();
  return text.str();
}

std::string Str(const Value& v) { return v.AsString() != nullptr ? *v.AsString() : std::string(); }
int Num(const Value& v) { return static_cast<int>(v.AsNumber(-1.0)); }

Value Object(std::vector<std::pair<std::string, Value>> members) {
  Value out = Value::Object();
  for (auto& [key, value] : members) out.Set(key, std::move(value));
  return out;
}

// ── The shared examples ──────────────────────────────────────────────────

// 3 is bass 3, "3@0.5" has that output level too, and a minus is bypassed.
Value Setting(const Value& value) {
  const std::string text = value.IsString() ? Str(value) : std::to_string(Num(value));
  const size_t at = text.find('@');
  const int bass = std::atoi(text.c_str());
  return Object({{"inputTrim", Value::Number(1)},
                 {"outputTrim", Value::Number(at == std::string::npos ? 1.0 : std::atof(text.c_str() + at + 1))},
                 {"params", Object({{"bass", Value::Number(std::abs(bass))}})},
                 {"bypass", Value::Bool(bass < 0)}});
}

Value Notation(const Value& channel) {
  if (channel.IsNull()) return Value();
  const Value bass = *channel.Find("params")->Find("bass");
  const Value trim = *channel.Find("outputTrim");
  if (trim.AsNumber() == 1.0) return bass;
  std::ostringstream text;
  text << bass.AsNumber() << "@" << trim.AsNumber();
  return Value::String(text.str());
}

Value DocumentOf(const Value& example) {
  Value blocks = Value::Array();
  for (const Value& b : example.Find("blocks")->items()) {
    const auto& f = b.items();
    Value block = Object({{"id", f[0]}, {"kind", f[1]}, {"row", f[2]}, {"col", f[3]}});
    if (f.size() > 4) {
      Value scenes = Value::Array();
      for (const Value& n : f[4].items()) scenes.items().push_back(Setting(n));
      block.Set("scenes", std::move(scenes));
    }
    blocks.items().push_back(std::move(block));
  }
  Value edges = Value::Array();
  for (const Value& e : example.Find("edges")->items()) {
    const std::string text = Str(e);
    const size_t at = text.find('>');
    const auto jack = [](const std::string& id) {
      return Object({{"blockId", Value::String(id)}, {"port", Value::Number(0)}});
    };
    edges.items().push_back(Object({{"from", jack(text.substr(0, at))}, {"to", jack(text.substr(at + 1))}}));
  }
  return Object({{"schemaVersion", Value::Number(2)},
                 {"scenes", Value::Array()},
                 {"blocks", std::move(blocks)},
                 {"edges", std::move(edges)}});
}

// The converted document in the notation of the examples.
Value Describe(const Value& document) {
  Value blocks = Value::Array();
  for (const Value& b : document.Find("blocks")->items()) {
    Value row = Value::Array();
    for (const char* key : {"id", "row", "col"}) row.items().push_back(*b.Find(key));
    if (const Value* channels = b.Find("channels")) {
      Value settings = Value::Array();
      for (const Value& c : channels->items()) {
        settings.items().push_back(Notation(c));
      }
      Value letters = Value::Array();
      for (const Value& s : b.Find("scenes")->items()) {
        const bool off = s.Find("bypass")->AsBool(false);
        letters.items().push_back(Value::String((off ? "-" : "") + Str(*s.Find("channel"))));
      }
      row.items().push_back(std::move(settings));
      row.items().push_back(std::move(letters));
    }
    blocks.items().push_back(std::move(row));
  }
  return blocks;
}

std::set<std::string> Edges(const Value& document) {
  std::set<std::string> out;
  for (const Value& e : document.Find("edges")->items()) {
    out.insert(e.IsString() ? Str(e) : Str(*e.Find("from")->Find("blockId")) + ">" + Str(*e.Find("to")->Find("blockId")));
  }
  return out;
}

void TestExamples() {
  Value file;
  std::string error;
  OPENAXE_EXPECT(openaxe::json::Parse(ReadFile(std::string(CORE_TEST_DATA_DIR) + "/channel_conversion.json"), file,
                                      &error));
  const auto& cases = file.Find("cases")->items();
  OPENAXE_EXPECT(cases.size() >= 18);
  for (const Value& example : cases) {
    const Value* own = example.Find("document");
    const Value& wanted = own != nullptr ? *own : example.Find("presets")->items()[0];
    uint32_t changed = 0;
    if (const Value* scenes = wanted.Find("changed")) {
      for (const Value& s : scenes->items()) changed |= 1u << Num(s);
    }
    Value document = DocumentOf(example);
    const uint32_t result = openaxe::state::ConvertToChannels(document);
    const std::string got = openaxe::json::Write(Describe(document));
    const bool same = result == changed && got == openaxe::json::Write(*wanted.Find("blocks")) &&
                      Edges(document) == Edges(wanted);
    if (!same) std::cerr << Str(*example.Find("name")) << "\n" << got << "\n";
    OPENAXE_EXPECT(same);
  }
}

// ── Sound ────────────────────────────────────────────────────────────────

struct Graph {
  OpenAxeGraph* g = openaxe_graph_create();
  Graph() { openaxe_reset(g, kRate, kFrames); }
  ~Graph() { openaxe_graph_destroy(g); }
  Graph(const Graph&) = delete;
  Graph& operator=(const Graph&) = delete;
  operator OpenAxeGraph*() const { return g; }
};

std::vector<float> Render(OpenAxeGraph* g, int scene) {
  std::mt19937 rng(3);
  std::vector<float> in(kFrames), l(kFrames), r(kFrames), out;
  const float* inputs[] = {in.data()};
  float* outputs[] = {l.data(), r.data()};
  openaxe_recall_scene(g, scene);
  for (int b = 0; b < 60; ++b) openaxe_process(g, inputs, 1, outputs, 2, kFrames);
  openaxe_reset(g, kRate, kFrames);
  for (int b = 0; b < 60; ++b) {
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

float Difference(const std::vector<float>& a, const std::vector<float>& b) {
  float worst = 0.0f;
  for (size_t i = 0; i < a.size(); ++i) worst = std::max(worst, std::fabs(a[i] - b[i]));
  return worst;
}
constexpr float kInaudible = 3.2e-5f;  // -90 dBFS

std::string Save(OpenAxeGraph* g) {
  std::string out(static_cast<size_t>(openaxe_serialize_state_ex(g, 1, nullptr, 0)), '\0');
  openaxe_serialize_state_ex(g, 1, out.data(), static_cast<int32_t>(out.size()));
  out.pop_back();
  return out;
}

// IN -> pedal -> amp -> cab -> OUT with an EQ beside the amp and cab, as a build before
// channels has it. A full grid has a block in every column instead. The knobs have up to
// `settings` different positions, and bypass is random.
void Fill(OpenAxeGraph* g, unsigned seed, int settings, bool full_grid) {
  std::mt19937 rng(seed);
  const int first = full_grid ? 3 : 1;
  const int32_t pedal = openaxe_add_block(g, OPENAXE_BLOCK_PEDAL, 0, first);
  const int32_t amp = openaxe_add_block(g, OPENAXE_BLOCK_AMP, 0, first + 1);
  const int32_t cab = openaxe_add_block(g, OPENAXE_BLOCK_CAB, 0, first + 2);
  const auto connect = [&](int32_t from, int32_t to) { OPENAXE_EXPECT(openaxe_connect(g, from, 0, to, 0) >= 0); };
  int32_t start = OPENAXE_IN_RAIL;
  int32_t end = cab;
  if (full_grid) {
    for (int col = 0; col < 10; ++col) {
      if (col >= first && col <= first + 2) continue;
      const int32_t eq = openaxe_add_block(g, OPENAXE_BLOCK_EQ, 0, col);
      connect(col < first ? start : end, eq);
      (col < first ? start : end) = eq;
    }
  }
  connect(start, pedal);
  connect(pedal, amp);
  connect(amp, cab);
  if (full_grid) {
    connect(end, OPENAXE_OUT_RAIL);
  } else {
    const int32_t beside = openaxe_add_block(g, OPENAXE_BLOCK_EQ, 1, first + 1);
    const int32_t mixer = openaxe_add_block(g, OPENAXE_BLOCK_MIXER, 0, first + 3);
    connect(pedal, beside);
    connect(cab, mixer);
    OPENAXE_EXPECT(openaxe_connect(g, beside, 0, mixer, 1) >= 0);
    connect(mixer, OPENAXE_OUT_RAIL);
  }
  const std::string models = std::string(NAM_CORE_EXAMPLE_MODELS_DIR) + "/";
  OPENAXE_EXPECT(openaxe_load_nam_model_json(g, pedal, ReadFile(models + "lstm.nam").c_str()) == OPENAXE_LOAD_OK);
  OPENAXE_EXPECT(openaxe_load_nam_model_json(g, amp, ReadFile(models + "wavenet.nam").c_str()) == OPENAXE_LOAD_OK);
  std::vector<float> ir(400);
  for (size_t i = 0; i < ir.size(); ++i) {
    ir[i] = std::exp(-0.02f * static_cast<float>(i)) * std::sin(static_cast<float>(i) * 0.5f);
  }
  openaxe_load_ir(g, cab, ir.data(), static_cast<int32_t>(ir.size()));
  openaxe_enable_scenes(g);
  for (int s = 0; s < 8; ++s) {
    openaxe_recall_scene(g, s);
    openaxe_set_scene_level(g, s, 0.5f + 0.1f * static_cast<float>(s));
    for (const int32_t block : {pedal, amp, cab}) {
      const float n = static_cast<float>(settings >= 8 ? s : static_cast<int>(rng() % static_cast<unsigned>(settings)));
      // A cab's second param is its mix.
      openaxe_set_param(g, block, block == cab ? 1 : kBass, block == cab ? 30.0f + 8.0f * n : n - 4.0f);
      openaxe_set_block_output_trim(g, block, 1.0f - 0.05f * n);
      if (rng() % 5 == 0) openaxe_set_bypass(g, block, 1);
    }
  }
  openaxe_recall_scene(g, static_cast<int>(rng() % 8));
}

void TestSound() {
  bool doubled = false;
  for (unsigned seed = 1; seed <= 6; ++seed) {
    Graph before;
    Fill(before, seed, seed % 2 == 0 ? 8 : 4, false);
    const std::string saved = Save(before);
    OPENAXE_EXPECT(saved.find("\"schemaVersion\": 2") != std::string::npos);
    Graph after;
    OPENAXE_EXPECT(openaxe_load_state(after, saved.c_str()) == OPENAXE_LOAD_STATE_OK);
    OPENAXE_EXPECT(openaxe_channels_enabled(after) == 1 && openaxe_state_changed_scenes(after) == 0);
    OPENAXE_EXPECT(openaxe_current_scene(after) == openaxe_current_scene(before));
    OPENAXE_EXPECT(openaxe_state_missing_asset_count(after) == 0);
    const std::string again = Save(after);
    OPENAXE_EXPECT(again.find("\"schemaVersion\": 3") != std::string::npos);
    doubled |= seed % 2 == 0 && openaxe_get_channel(after, 5) >= 0;
    for (int s = 0; s < 8; ++s) {
      const auto was = Render(before, s);
      const float difference = Difference(was, Render(after, s));
      if (!(difference < kInaudible)) std::cerr << "seed " << seed << " scene " << s << ": " << difference << "\n";
      OPENAXE_EXPECT(Peak(was) > 1e-3f && difference < kInaudible);
    }
    // What it was saved as opens the same.
    Graph reopened;
    OPENAXE_EXPECT(openaxe_load_state(reopened, again.c_str()) == OPENAXE_LOAD_STATE_OK);
    OPENAXE_EXPECT(Difference(Render(after, 5), Render(reopened, 5)) < kInaudible);
  }
  OPENAXE_EXPECT(doubled);
}

// No room: the first four settings stay, and the scenes that change are named.
void TestFullGrid() {
  Graph before;
  Fill(before, 3, 8, true);
  Graph after;
  OPENAXE_EXPECT(openaxe_load_state(after, Save(before).c_str()) == OPENAXE_LOAD_STATE_OK);
  const int32_t changed = openaxe_state_changed_scenes(after);
  OPENAXE_EXPECT(changed != 0 && changed != 255);
  // Those that are not named sound as they did.
  for (int s = 0; s < 8; ++s) {
    const float difference = Difference(Render(before, s), Render(after, s));
    OPENAXE_EXPECT((changed >> s & 1) != 0 ? difference > 1e-4f : difference < kInaudible);
  }
  // The next document starts afresh.
  OPENAXE_EXPECT(openaxe_load_state(after, R"({"blocks": [], "edges": []})") == OPENAXE_LOAD_STATE_OK);
  OPENAXE_EXPECT(openaxe_state_changed_scenes(after) == 0);
}

void TestDamaged() {
  const char* const documents[] = {
      R"({"schemaVersion": 2, "scenes": [], "edges": [3, {"from": 1}, {"from": {"blockId": 2}, "to": null}], "blocks": [
          5, {"id": "a", "kind": "amp"}, {"id": 1, "kind": "amp", "row": 0, "col": 0},
          {"id": "b", "kind": "amp", "row": 0, "col": 0, "params": 3, "model": 7, "scenes": 4},
          {"id": "b", "kind": "cab", "row": 0, "col": 1, "ir": {"payload": "!!"}, "scenes": [1, {}, null, {"params": {"mix": "x"}}]}]})",
      R"({"schemaVersion": 2, "scenes": [], "blocks": [], "edges": []})",
      R"({"schemaVersion": 2, "scenes": 3, "blocks": [{"id": "a", "kind": "amp", "row": 0, "col": 0}], "edges": []})",
  };
  for (const char* document : documents) {
    Graph g;
    OPENAXE_EXPECT(openaxe_load_state(g, document) == OPENAXE_LOAD_STATE_OK);
    OPENAXE_EXPECT(openaxe_state_changed_scenes(g) == 0);
    for (const float v : Render(g, 0)) OPENAXE_EXPECT(std::isfinite(v));
  }
}

}  // namespace

int main() {
  TestExamples();
  TestSound();
  TestFullGrid();
  TestDamaged();
  return openaxe::test::g_failures == 0 ? 0 : 1;
}
