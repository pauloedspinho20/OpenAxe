// The plugin bridge's preset scenes (issue #712): writing a scene that is not playing
// changes neither what plays nor the host's automation, and the host's document holds
// every scene with its name. No SDK: tests/stubs stands in for iPlug2.
#include <cstdio>
#include <fstream>
#include <iterator>
#include <string>

#include <nlohmann/json.hpp>

#include "openaxe/api.h"
#include "plugin.h"
#include "plugin_state.h"
#include "vst_bridge.h"

using nlohmann::json;

static int g_failures = 0;
#define CHECK(cond) do { if (!(cond)) { std::fprintf(stderr, "CHECK failed: %s (%s:%d)\n", #cond, __FILE__, __LINE__); ++g_failures; } } while (0)

static int g_host_notices = 0;
static int g_suspends = 0;
static OpenAxeGraph* g_graph = nullptr;  // the next plugin's

OpenAxePlugin::OpenAxePlugin(const iplug::InstanceInfo&) {
  graph_ = g_graph;
  max_block_size_ = 512;
}
OpenAxePlugin::~OpenAxePlugin() = default;
bool OpenAxePlugin::BeginSuspend() const { ++g_suspends; return true; }
void OpenAxePlugin::EndSuspend() const {}
#ifdef OPENAXE_HAS_WEBVIEW
void OpenAxePlugin::OnUIClose() {}
#endif
bool OpenAxePlugin::NotifyHostParamChangedFromUI(int32_t, int32_t, float) { ++g_host_notices; return true; }
void OpenAxePlugin::SetInputChannelModeName(const std::string&) {}
std::string OpenAxePlugin::InputChannelModeNameValue() const { return "stereo"; }
int OpenAxePlugin::LoadIrWavFromBytes(int32_t, const std::vector<uint8_t>&, std::string*, int32_t,
                                      const openaxe::AssetSource&) { return -1; }

// The Comp and Gate meters read what the blocks are doing to the sound.
static void TestDynamicsMeters() {
  OpenAxeGraph* graph = openaxe_graph_create();
  openaxe_reset(graph, 48000.0, 512);
  g_graph = graph;
  OpenAxePlugin plugin{iplug::InstanceInfo{}};
  openaxe_vst3::VstBridge bridge(&plugin, graph);
  const auto call = [&](const std::string& method, const json& args) {
    return json::parse(bridge.HandleMessage(json{{"method", "openAxe." + method}, {"args", args}, {"id", 1}}.dump()));
  };
  CHECK(call("addBlock", {{"kind", "noise-gate"}, {"row", 0}, {"col", 0}, {"id", "g"}})["ok"] == true);
  CHECK(call("addBlock", {{"kind", "compressor"}, {"row", 0}, {"col", 1}, {"id", "c"}})["ok"] == true);
  CHECK(call("connect", {{"fromId", "IN"}, {"toId", "g"}})["ok"] == true);
  CHECK(call("connect", {{"fromId", "g"}, {"toId", "c"}})["ok"] == true);
  CHECK(call("connect", {{"fromId", "c"}, {"toId", "OUT"}})["ok"] == true);

  // Two seconds of a square wave at `level`, then what one block's meter says.
  const auto after = [&](float level, const char* id) {
    float in[512], left[512], right[512];
    for (int i = 0; i < 512; ++i) in[i] = (i / 64) % 2 ? level : -level;
    const float* ins[2] = {in, in};
    float* outs[2] = {left, right};
    for (int i = 0; i < 190; ++i) openaxe_process(graph, ins, 2, outs, 2, 512);
    for (const json& meter : call("meters", json::array())) {
      if (meter["id"] == id) return meter;
    }
    return json::object();
  };
  CHECK(after(0.9f, "c").value("gainReduction", 0.0) < -3.0);
  CHECK(after(0.9f, "g").value("gateGain", 0.0) > 0.9);
  CHECK(after(0.0f, "c").value("gainReduction", -99.0) > -0.5);
  CHECK(after(0.0f, "g").value("gateGain", 1.0) < 0.1);
  openaxe_graph_destroy(graph);
}

// Loading a model (issue #730) pauses audio once, for a moment, and never on a rig
// with channels.
static void TestLoads() {
  std::ifstream file(std::string(NAM_CORE_EXAMPLE_MODELS_DIR) + "/wavenet.nam", std::ios::binary);
  const std::string model((std::istreambuf_iterator<char>(file)), std::istreambuf_iterator<char>());
  for (const bool channels : {false, true}) {
    OpenAxeGraph* graph = openaxe_graph_create();
    openaxe_reset(graph, 48000.0, 512);
    if (channels) CHECK(openaxe_enable_channels(graph) == 1);
    g_graph = graph;
    OpenAxePlugin plugin{iplug::InstanceInfo{}};
    openaxe_vst3::VstBridge bridge(&plugin, graph);
    const auto call = [&](const std::string& method, const json& args) {
      return json::parse(bridge.HandleMessage(json{{"method", "openAxe." + method}, {"args", args}, {"id", 1}}.dump()));
    };
    CHECK(call("addBlock", {{"kind", "amp"}, {"row", 0}, {"col", 0}, {"id", "a"}})["ok"] == true);
    g_suspends = 0;
    CHECK(call("loadModelJson", {{"blockId", "a"}, {"json", model}})["ok"] == true);
    CHECK(g_suspends == (channels ? 0 : 1));
    CHECK(call("loadModelJson", {{"blockId", "a"}, {"json", "{}"}})["result"] == 2);
    CHECK(call("unloadModel", {{"blockId", "a"}})["ok"] == true);
    CHECK(g_suspends == (channels ? 0 : 2));
    if (channels) {
      // Each channel has a model, knobs and a name to find the model again by.
      CHECK(call("scenes", {{"op", "enable"}})["channels"] == true);
      g_suspends = 0;
      g_host_notices = 0;
      CHECK(call("scenes", {{"op", "writeChannel"}, {"blockId", "a"}, {"channel", 1}, {"writes", json::array({
          {{"method", "setBlockTrim"}, {"blockId", "a"}, {"input", 0.5}}})}})["ok"] == true);
      CHECK(call("scenes", {{"op", "setChannelLoading"}, {"blockId", "a"}, {"channel", 1}, {"loading", true}})["ok"] == true);
      CHECK(call("loadModelJson", {{"blockId", "a"}, {"json", model}, {"channel", 1}, {"name", "Clean"}, {"path", "id-1"}})["ok"] == true);
      CHECK(call("scenes", {{"op", "write"}, {"scene", 3}, {"channels", json::array({
          {{"blockId", "a"}, {"channel", 1}}})}})["ok"] == true);
      CHECK(call("scenes", {{"op", "selectChannel"}, {"blockId", "a"}, {"channel", 4}})["ok"] == false);
      CHECK(call("scenes", {{"op", "selectChannel"}, {"blockId", "x"}, {"channel", 1}})["ok"] == false);
      CHECK(g_suspends == 0 && g_host_notices == 0);
      const json block = json::parse(bridge.GetStateJson())["blocks"][0];
      CHECK(!block["channels"][0].contains("model"));
      CHECK(block["channels"][1]["model"]["name"] == "Clean");
      CHECK(block["channels"][1]["model"]["path"] == "id-1");
      CHECK(block["channels"][1]["inputTrim"] == 0.5);
      CHECK(block["channels"][2].is_null());
      CHECK(block["scenes"][0]["channel"] == "A" && block["scenes"][3]["channel"] == "B");
      CHECK(call("scenes", {{"op", "clearChannel"}, {"blockId", "a"}, {"channel", 1}})["ok"] == false);
      CHECK(call("scenes", {{"op", "write"}, {"scene", 3}, {"channels", json::array({
          {{"blockId", "a"}, {"channel", 0}}})}})["ok"] == true);
      CHECK(call("scenes", {{"op", "clearChannel"}, {"blockId", "a"}, {"channel", 1}})["ok"] == true);
      CHECK(json::parse(bridge.GetStateJson())["blocks"][0]["channels"][1].is_null());
    }
    openaxe_graph_destroy(graph);
  }
}

// A project from before channels, with a full row and five settings for its amp: the
// editor is told which scenes lost theirs (issue #732).
static void TestChangedScenes() {
  json blocks = json::array(), edges = json::array();
  std::string last = "-1";
  const auto connect = [&](const std::string& to) {
    edges.push_back({{"from", {{"blockId", last}, {"port", 0}}}, {"to", {{"blockId", to}, {"port", 0}}}});
    last = to;
  };
  for (int c = 0; c < 10; ++c) {
    json block = {{"id", std::to_string(c)}, {"kind", c == 0 ? "amp" : "chorus"}, {"row", 0}, {"col", c}};
    block["scenes"] = json::array();
    for (int s = 0; s < 8; ++s) {
      block["scenes"].push_back(c == 0 ? json{{"params", {{"bass", s < 5 ? s : 0}}}} : json::object());
    }
    blocks.push_back(block);
    connect(block["id"]);
  }
  connect("-2");
  OpenAxeGraph* graph = openaxe_graph_create();
  openaxe_reset(graph, 48000.0, 512);
  const std::string project = json{{"schemaVersion", 2}, {"scenes", json::array()}, {"blocks", blocks}, {"edges", edges}}.dump();
  CHECK(openaxe_load_state(graph, project.c_str()) == OPENAXE_LOAD_STATE_OK);
  g_graph = graph;
  OpenAxePlugin plugin{iplug::InstanceInfo{}};
  openaxe_vst3::VstBridge bridge(&plugin, graph);
  const auto state = [&] {
    return json::parse(bridge.HandleMessage(R"({"method": "openAxe.getState", "args": {}, "id": 1})"));
  };
  CHECK(state()["changedScenes"] == json::array({4}));
  // Saved and opened again, there is nothing to tell.
  const std::string saved = bridge.GetStateJson();
  CHECK(openaxe_load_state(graph, saved.c_str()) == OPENAXE_LOAD_STATE_OK);
  CHECK(state()["changedScenes"].empty());
  openaxe_graph_destroy(graph);
}

int main() {
  TestLoads();
  TestDynamicsMeters();
  TestChangedScenes();
  OpenAxeGraph* graph = openaxe_graph_create();
  openaxe_reset(graph, 48000.0, 128);
  OpenAxePlugin plugin{iplug::InstanceInfo{}};
  openaxe_vst3::VstBridge bridge(&plugin, graph);
  const auto call = [&](const std::string& method, const json& args) {
    return json::parse(bridge.HandleMessage(json{{"method", "openAxe." + method}, {"args", args}, {"id", 1}}.dump()));
  };
  const auto feedback = [&] {
    return call("getParam", {{"blockId", "d"}, {"key", "feedback"}})["value"].get<float>();
  };

  CHECK(call("scenes", {{"op", "recall"}, {"scene", 1}})["ok"] == false);
  const json on = call("scenes", {{"op", "enable"}});
  CHECK(on["ok"] == true && on["current"] == 0 && on["levels"].size() == 8);
  CHECK(call("addBlock", {{"kind", "delay"}, {"row", 0}, {"col", 0}, {"id", "d"}})["ok"] == true);
  CHECK(call("addBlock", {{"kind", "reverb"}, {"row", 0}, {"col", 1}, {"id", "r"}})["ok"] == true);
  openaxe_reset(graph, 48000.0, 128);

  const float before = feedback();
  g_suspends = 0;
  CHECK(call("scenes", {{"op", "write"}, {"scene", 4}, {"writes", json::array({
      {{"method", "setDelayModel"}, {"blockId", "d"}, {"model", "tape"}},
      {{"method", "setParam"}, {"blockId", "d"}, {"key", "feedback"}, {"value", 0.125}},
      {{"method", "setReverbAlgorithm"}, {"blockId", "r"}, {"algorithm", "plate"}},
      {{"method", "setBypass"}, {"blockId", "d"}, {"bypassed", false}},
      {{"method", "removeBlock"}, {"blockId", "d"}},
  })}})["ok"] == true);
  CHECK(g_host_notices == 0);
  CHECK(g_suspends == 0);  // audio never pauses for it
  CHECK(feedback() == before);
  CHECK(call("setParam", {{"blockId", "d"}, {"key", "feedback"}, {"value", 0.5}})["ok"] == true);
  CHECK(g_host_notices == 1);

  CHECK(call("scenes", {{"op", "setLevel"}, {"scene", 4}, {"level", 0.5}})["ok"] == true);
  CHECK(call("scenes", {{"op", "setLabel"}, {"scene", 4}, {"name", "Solo"}})["ok"] == true);
  CHECK(call("scenes", {{"op", "recall"}, {"scene", 4}})["ok"] == true);
  CHECK(feedback() == 0.125f);
  CHECK(call("scenes", {{"op", "recall"}, {"scene", 8}})["ok"] == false);

  // The DAW's MIDI: a mapped pedal changes scene, and the window hears about it.
  CHECK(call("hostMidi", {{"op", "map"}, {"mappings", json::array({
      {{"type", "cc"}, {"channel", 0}, {"number", 20}, {"action", "slot"}, {"slot", 6}},
      {{"type", "pc"}, {"channel", 1}, {"number", 3}, {"action", "prevSlot"}},
  })}})["ok"] == true);
  const json quiet = call("hostMidi", {{"op", "poll"}});
  CHECK(quiet["events"].empty());
  const auto press = [&](std::initializer_list<uint8_t> bytes) {
    openaxe_midi_handle_message(graph, bytes.begin(), static_cast<int32_t>(bytes.size()), 0, nullptr, nullptr, nullptr,
                                nullptr, nullptr, nullptr);
  };
  press({0xB0, 20, 127});
  json heard = call("hostMidi", {{"op", "poll"}});
  CHECK(heard["scene"] == 6 && heard["sceneChanges"] == quiet["sceneChanges"].get<int>() + 1);
  press({0xC1, 3});
  press({0xC1, 3});
  heard = call("hostMidi", {{"op", "poll"}});
  CHECK(heard["scene"] == 4 && heard["sceneChanges"] == quiet["sceneChanges"].get<int>() + 3);

  // The Looper: its pedals work in the engine, its buttons and readout over the bridge.
  CHECK(call("looperStatus", json::object())["status"].is_null());
  CHECK(call("addBlock", {{"kind", "looper"}, {"row", 1}, {"col", 0}, {"id", "l"}})["ok"] == true);
  CHECK(call("hostMidi", {{"op", "map"}, {"mappings", json::array({
      {{"type", "cc"}, {"channel", 0}, {"number", 20}, {"action", "slot"}, {"slot", 6}},
      {{"type", "cc"}, {"channel", 0}, {"number", 30}, {"action", "looper"}, {"command", 0}, {"hasRelease", true}},
  })}})["ok"] == true);
  float silence[2][128] = {};
  const float* ins[2] = {silence[0], silence[1]};
  float* outs[2] = {silence[0], silence[1]};
  const auto looper = [&] {
    openaxe_process(graph, ins, 2, outs, 2, 128);
    return call("looperStatus", json::object())["status"];
  };
  press({0xB0, 30, 127});
  CHECK(looper()[0] == OPENAXE_LOOPER_RECORDING);
  CHECK(call("looperFile", {{"op", "start"}, {"task", "export"}, {"name", "x"}})["ok"] == true);
  CHECK(call("looperFile", {{"op", "poll"}})["reason"] == "empty");  // still being recorded
  CHECK(call("looperPedal", {{"command", OPENAXE_LOOPER_CLEAR}, {"pressed", true}, {"hasRelease", false}})["ok"] == true);
  CHECK(looper()[0] == OPENAXE_LOOPER_EMPTY);
  CHECK(call("removeBlock", {{"blockId", "l"}})["ok"] == true);

  openaxe_vst3::HostMidiQueue queue;
  for (int i = 0; i < 300; ++i) queue.Push(0xB0, static_cast<uint8_t>(i % 128), 1);
  const auto kept = queue.Drain();
  CHECK(kept.size() == 256 && kept[0][1] == 0 && kept[255][1] == 127);
  CHECK(queue.Drain().empty());
  queue.Push(0x90, 60, 100);
  CHECK(queue.Drain().size() == 1);

  // Learning a pedal or playing notes into the editor leaves the rig alone (#712), but a
  // switch let go always counts. Closing the window ends it.
  using openaxe_vst3::IsHeldBack;
  using openaxe_vst3::MidiHold;
  CHECK(!IsHeldBack(MidiHold::kNone, 0xB0, 127) && !IsHeldBack(MidiHold::kNone, 0x90, 100));
  CHECK(IsHeldBack(MidiHold::kNotes, 0x93, 100) && !IsHeldBack(MidiHold::kNotes, 0xB0, 127));
  CHECK(IsHeldBack(MidiHold::kAll, 0xB2, 127) && IsHeldBack(MidiHold::kAll, 0xC0, 0));
  CHECK(!IsHeldBack(MidiHold::kAll, 0xB2, 0) && !IsHeldBack(MidiHold::kAll, 0x90, 0) &&
        !IsHeldBack(MidiHold::kAll, 0x80, 64));
  CHECK(call("hostMidi", {{"op", "hold"}, {"what", "all"}})["ok"] == true);
  CHECK(plugin.HeldMidi() == MidiHold::kAll);
  bridge.WindowClosed();
  CHECK(plugin.HeldMidi() == MidiHold::kNone);

  // Oversampling (issue #574): the instance's own, so the window asks for it.
  const auto oversampling = [&] { return call("getConfig", json::object())["modelOversampling"]; };
  CHECK(oversampling() == false);
  g_suspends = 0;
  for (int twice = 0; twice < 2; ++twice) CHECK(call("setModelOversampling", {{"on", true}})["ok"] == true);
  CHECK(g_suspends == 1);
  CHECK(oversampling() == true);
  CHECK(call("setModelOversampling", {{"on", false}})["ok"] == true);

  // What the DAW saves, opened in another instance.
  OpenAxeGraph* opened = openaxe_graph_create();
  CHECK(openaxe_vst3::state::Restore(opened, openaxe_vst3::state::SerializeForHost(graph), 48000.0, 128) ==
        OPENAXE_LOAD_STATE_OK);
  openaxe_vst3::VstBridge second(&plugin, opened);
  const json state = json::parse(second.HandleMessage(R"({"method":"openAxe.getState","args":{},"id":1})"))["state"];
  CHECK(state["activeScene"] == 4);
  CHECK(state["scenes"][4]["name"] == "Solo");
  CHECK(state["scenes"][4]["level"] == 0.5);
  for (const json& block : state["blocks"]) {
    if (block["kind"] != "delay") continue;
    CHECK(block["scenes"][0]["params"]["feedback"] == 0.5);
    CHECK(block["scenes"][4]["params"]["feedback"] == 0.125);
    CHECK(block["scenes"][4]["delayModel"] == "tape");
  }

  openaxe_graph_destroy(opened);
  openaxe_graph_destroy(graph);
  if (g_failures) { std::fprintf(stderr, "%d failure(s)\n", g_failures); return 1; }
  std::printf("scene_bridge_test: all checks passed\n");
  return 0;
}
