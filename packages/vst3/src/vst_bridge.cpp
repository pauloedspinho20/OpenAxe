#include "vst_bridge.h"

#include "asset_loading.h"
#include "plugin_state.h"
#include "openaxe/secure_storage.h"
#include "plugin.h"

#include <nlohmann/json.hpp>

#include "openaxe/storage_bridge.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <cstring>
#include <filesystem>
#include <optional>
#include <string>
#include <vector>

#include "openaxe/api.h"

using nlohmann::json;

namespace openaxe_vst3 {

namespace {

json ParseArgs(const std::string& req) {
  json j = json::parse(req, nullptr, false);
  if (j.is_discarded()) return json::array();
  if (j.is_array()) return j;
  return json::array({j});
}

std::string JsonError(const std::string& msg) { return (json{{"ok", false}, {"error", msg}}).dump(); }

const char* CoreSymbolAliasFor(const std::string& key) {
  if (key == "slimSize") return "slim_size";
  if (key == "irMix") return "ir_mix";
  if (key == "lowCut") return "low_cut";
  if (key == "highCut") return "high_cut";
  return nullptr;
}

int32_t ResolveParamIndex(const std::string& symbol, int32_t core_id, OpenAxeGraph* graph) {
  if (symbol.empty() || core_id < 0 || !graph) return -1;
  std::string sym = symbol;
  if (const char* alias = CoreSymbolAliasFor(symbol)) sym = alias;
  const int32_t n = openaxe_block_param_count(graph, core_id);
  for (int32_t i = 0; i < n; ++i) {
    const char* s = nullptr;
    if (!openaxe_block_param_info(graph, core_id, i, nullptr, &s, nullptr, nullptr, nullptr)) continue;
    if (s && sym == s) return i;
  }
  return -1;
}

int32_t ResolveParamIndexJson(const json& key, int32_t core_id, OpenAxeGraph* graph) {
  if (key.is_number()) return key.get<int32_t>();
  if (!key.is_string()) return -1;
  return ResolveParamIndex(key.get<std::string>(), core_id, graph);
}

// Whether a resolved (block, index) is the Amp family's slim-size param. That
// one is Tier 2: openaxe_set_param forwards it synchronously into NAMCore,
// which may reallocate, so it must not run concurrently with ProcessBlock
// (issue #211). Same symbol-based detection the desktop bridge and the host
// automation path use, so all three agree on which param needs the handshake.
bool IsSlimSizeParam(OpenAxeGraph* graph, int32_t core_id, int32_t index) {
  if (!graph || core_id < 0 || index < 0) return false;
  const char* symbol = nullptr;
  if (openaxe_block_param_info(graph, core_id, index, nullptr, &symbol, nullptr, nullptr,
                               nullptr) == 0) {
    return false;
  }
  return symbol && std::strcmp(symbol, "slim_size") == 0;
}

bool IsValidSecretKey(const std::string& key) {
  if (key.empty()) return false;
  return std::all_of(key.begin(), key.end(), [](unsigned char c){ return std::isalnum(c) || c=='_' || c=='-'; });
}

}  // namespace

VstBridge::VstBridge(OpenAxePlugin* plugin, OpenAxeGraph* graph)
    : plugin_(plugin),
      graph_(graph),
      loop_files_({[graph] { return graph; },
                   [plugin] {
                     const double rate = plugin ? plugin->GetSampleRate() : 0.0;
                     return rate > 0.0 ? rate : 48000.0;
                   },
                   [plugin](const std::function<void()>& fn) {
                     if (plugin) {
                       plugin->WithSuspend(fn);
                     } else {
                       fn();
                     }
                   }}) {}

std::string VstBridge::HandleMessage(const std::string& jsonStr) {
  json j = json::parse(jsonStr, nullptr, false);
  if (j.is_discarded()) return JsonError("bad json");
  std::string method;
  json args = json::object();
  int id = -1;
  if (j.is_object() && j.contains("method")) {
    method = j.value("method", "");
    if (j.contains("args")) args = j["args"];
    if (j.contains("id")) id = j.value("id", -1);
  } else {
    return JsonError("missing method");
  }
  std::string result;
  if (method == "openAxe.version") result = HandleVersion(args.dump());
  else if (method == "openAxe.listDevices") result = HandleListDevices(args.dump());
  else if (method == "openAxe.getConfig") result = HandleGetConfig(args.dump());
  // The DAW owns the audio device, so these are no-ops — but they must answer
  // with the same shape the desktop shell does, because
  // useNativeAudioEngine reads `sampleRate` off open()'s result and silently
  // fell back to a hard-coded 48000 (issue #300 E3).
  else if (method == "openAxe.open") result = HandleGetConfig(args.dump());
  else if (method == "openAxe.close") result = (json{{"ok", true}}).dump();
  else if (method == "openAxe.start") result = HandleGetConfig(args.dump());
  else if (method == "openAxe.stop") result = (json{{"ok", true}}).dump();
  else if (method == "openAxe.addBlock") result = HandleAddBlock(args.dump());
  else if (method == "openAxe.removeBlock") result = HandleRemoveBlock(args.dump());
  else if (method == "openAxe.moveBlock") result = HandleMoveBlock(args.dump());
  else if (method == "openAxe.connect") result = HandleConnect(args.dump());
  else if (method == "openAxe.disconnect") result = HandleDisconnect(args.dump());
  else if (method == "openAxe.setParam") result = HandleSetParam(args.dump());
  else if (method == "openAxe.getParam") result = HandleGetParam(args.dump());
  else if (method == "openAxe.blockInfo") result = HandleBlockInfo(args.dump());
  else if (method == "openAxe.listBlocks") result = HandleListBlocks(args.dump());
  else if (method == "openAxe.listEdges") result = HandleListEdges(args.dump());
  else if (method == "openAxe.setMasterLevel") result = HandleSetMasterLevel(args.dump());
  else if (method == "openAxe.setMasterMuted") result = HandleSetMasterMuted(args.dump());
  else if (method == "openAxe.setBypass") result = HandleSetBypass(args.dump());
  else if (method == "openAxe.setBlockTrim") result = HandleSetBlockTrim(args.dump());
  else if (method == "openAxe.meters") result = HandleMeters(args.dump());
  else if (method == "openAxe.cpuLoad") result = HandleCpuLoad(args.dump());
  else if (method == "openAxe.loadModel") result = HandleLoadModel(args.dump());
  else if (method == "openAxe.loadModelJson") result = HandleLoadModelJson(args.dump());
  else if (method == "openAxe.unloadModel") result = HandleUnloadModel(args.dump());
  else if (method == "openAxe.setReverbAlgorithm") result = HandleSetReverbAlgorithm(args.dump());
  else if (method == "openAxe.setRelayLink") result = HandleSetRelayLink(args.dump());
  else if (method == "openAxe.setRelayHardware") result = HandleSetRelayHardware(args.dump());
  else if (method == "openAxe.setRelayMuted") result = HandleSetRelayMuted(args.dump());
  else if (method == "openAxe.setRelayCompensation")
    result = HandleSetRelayCompensation(args.dump());
  // No interface in a plugin, so nothing to ping (issue #566).
  else if (method == "openAxe.relayPingStart" || method == "openAxe.relayPingPoll")
    result = JsonError("relay latency ping is not available in the plugin");
  else if (method == "openAxe.setDelayModel") result = HandleSetDelayModel(args.dump());
  else if (method == "openAxe.setSynthConfig") result = HandleSetSynthConfig(args.dump());
  else if (method == "openAxe.setFmPatch") result = HandleSetFmPatch(args.dump());
  else if (method == "openAxe.setFmSolo") result = HandleSetFmSolo(args.dump());
  else if (method == "openAxe.fmOperatorLevels") result = HandleFmOperatorLevels(args.dump());
  else if (method == "openAxe.synthTracking") result = HandleSynthTracking(args.dump());
  else if (method == "openAxe.looperPedal") result = HandleLooperPedal(args.dump());
  else if (method == "openAxe.looperStatus") result = HandleLooperStatus();
  else if (method == "openAxe.looperFile") result = loop_files_.Handle(args.dump());
  else if (method == "openAxe.loadIrWav") result = HandleLoadIrWav(args.dump());
  else if (method == "openAxe.unloadIr") result = HandleUnloadIr(args.dump());
  else if (method == "openAxe.secureStore") result = HandleSecureStore(args.dump());
  else if (method == "openAxe.secureLoad") result = HandleSecureLoad(args.dump());
  else if (method == "openAxe.secureDelete") result = HandleSecureDelete(args.dump());
  // Shared on-disk library (issue #300 follow-up). These are the same
  // functions the desktop shell binds, so a preset saved in one shows up in
  // the other — the webview's own storage could never do that, being scoped
  // both to an origin that changes every launch and to the host application.
  else if (method == "openAxe.storageGet") result = openaxe::storage_bridge::HandleGet(args.dump());
  else if (method == "openAxe.storagePut") result = openaxe::storage_bridge::HandlePut(args.dump());
  else if (method == "openAxe.storageDelete") result = openaxe::storage_bridge::HandleDelete(args.dump());
  else if (method == "openAxe.storageKeys") result = openaxe::storage_bridge::HandleKeys(args.dump());
  else if (method == "openAxe.storageValues") result = openaxe::storage_bridge::HandleValues(args.dump());
  else if (method == "openAxe.storageClear") result = openaxe::storage_bridge::HandleClear(args.dump());
  else if (method == "openAxe.assetPut") result = openaxe::storage_bridge::HandleAssetPut(args.dump());
  else if (method == "openAxe.assetGet") result = openaxe::storage_bridge::HandleAssetGet(args.dump());
  else if (method == "openAxe.assetDelete") result = openaxe::storage_bridge::HandleAssetDelete(args.dump());
  else if (method == "openAxe.assetHas") result = openaxe::storage_bridge::HandleAssetHas(args.dump());
  else if (method == "openAxe.assetKeys") result = openaxe::storage_bridge::HandleAssetKeys(args.dump());
  else if (method == "openAxe.assetStats") result = openaxe::storage_bridge::HandleAssetStats(args.dump());
  else if (method == "openAxe.assetClear") result = openaxe::storage_bridge::HandleAssetClear(args.dump());
  else if (method == "openAxe.takeStreamError") result = HandleTakeStreamError(args.dump());
  else if (method == "openAxe.getState") result = HandleGetState(args.dump());
  else if (method == "openAxe.scenes") result = HandleScenes(args.dump());
  else if (method == "openAxe.hostMidi") result = HandleHostMidi(args.dump());
  else if (method == "openAxe.getTap") result = HandleGetTap(args.dump());
  else if (method == "openAxe.setInputGain") result = (json{{"ok", true}}).dump();
  else if (method == "openAxe.setModelOversampling") result = HandleSetModelOversampling(args.dump());
  else if (method == "openAxe.setInputChannel") result = HandleSetInputChannel(args.dump());
  else if (method == "openAxe.setTunerMuted") result = (json{{"ok", true}}).dump();
  else result = JsonError("unknown method: " + method);

  if (id >= 0) {
    // Wrap for polyfill resolver: caller will do EvaluateJavaScript("window.IPlugWebViewResolve(id, 'result')")
    // We return a small JSON envelope the plugin's OnMessage can use to call the resolver.
    // For simplicity, return result directly and let the C++ side handle wrapping.
    // Here we just return result; the plugin will wrap it.
    return result;
  }
  return result;
}



// The DAW's MIDI (issue #712). "poll" hands over what arrived since the last call and
// the last scene change the engine made from it; "map" replaces the pedals that change
// scene or work the Looper, which the engine does by itself.
std::string VstBridge::HandleHostMidi(const std::string& argsJson) {
  try {
    const json args = json::parse(argsJson);
    const std::string op = args.value("op", "");
    if (op == "poll") {
      json events = json::array();
      for (const auto& bytes : plugin_->DrainHostMidi()) events.push_back(bytes);
      const int32_t changes = openaxe_midi_scene_changes(graph_);
      return json{{"ok", true}, {"events", events}, {"sceneChanges", changes},
                  {"scene", openaxe_current_scene(graph_)}}.dump();
    }
    if (op == "map") {
      openaxe_midi_clear_mappings(graph_);
      for (const json& m : args.at("mappings")) {
        const std::string type = m.at("type");
        const std::string action = m.at("action");
        const OpenAxeMidiMessageType message = type == "noteon" ? OPENAXE_MIDI_NOTEON
                                               : type == "pc"   ? OPENAXE_MIDI_PC
                                                                : OPENAXE_MIDI_CC;
        if (action == "looper") {
          openaxe_midi_add_looper_mapping(graph_, message, m.at("channel"), m.at("number"), m.at("command"),
                                          m.value("hasRelease", false));
          continue;
        }
        openaxe_midi_add_mapping(
            graph_, message, m.at("channel"), m.at("number"),
            action == "nextSlot"   ? OPENAXE_MIDI_ACTION_NEXT_SLOT
            : action == "prevSlot" ? OPENAXE_MIDI_ACTION_PREV_SLOT
                                   : OPENAXE_MIDI_ACTION_SLOT,
            m.value("slot", 0), 0);
      }
      return R"({"ok":true})";
    }
    if (op == "hold") {
      const std::string what = args.value("what", "");
      plugin_->SetMidiHold(what == "all" ? MidiHold::kAll : what == "notes" ? MidiHold::kNotes : MidiHold::kNone);
      return R"({"ok":true})";
    }
    return R"({"ok":false,"error":"hostMidi: unknown op"})";
  } catch (const std::exception& e) {
    return json{{"ok", false}, {"error", e.what()}}.dump();
  }
}

void VstBridge::WindowClosed() {
  // A load is written piece by piece as the page asks for it. Left unfinished it would
  // keep the Looper waiting for the rest.
  loop_files_.Handle(R"({"op":"cancel"})");
  if (plugin_) plugin_->SetMidiHold(MidiHold::kNone);
}

std::unique_lock<std::recursive_mutex> VstBridge::LockGraph() const {
  return plugin_ ? plugin_->LockGraph() : std::unique_lock<std::recursive_mutex>();
}

std::string VstBridge::HandleGetTap(const std::string& req) {
  // Waveform window for the meters, scope and tuner (issue #300 E4c). This
  // returned empty arrays before, so everything driven by it read flat inside a
  // DAW. Reading is lock-free (seqlock in MonitorTap) — it never blocks the
  // audio thread, only retries its own copy if it caught a write in progress.
  try {
    json args = ParseArgs(req);
    json o = args.empty() ? json::object() : args[0];
    const std::string side = o.value("side", "out");
    const unsigned int frames = o.value("frames", 2048u);
    if (!plugin_) return (json{{"l", json::array()}, {"r", json::array()}, {"frames", 0}}).dump();
    const openaxe::TapFrame tap = plugin_->ReadTap(side == "in", frames);
    return (json{{"l", tap.l}, {"r", tap.r}, {"frames", tap.frames}}).dump();
  } catch (std::exception& e) {
    return JsonError(std::string("getTap: ") + e.what());
  }
}

std::string VstBridge::GetStateJson() const {
  if (!graph_) return {};
  // embed_assets=0: this is read on editor open to hydrate the UI, not a save,
  // and embedding NAM models would make it megabytes.
  return openaxe_vst3::state::Serialize(graph_, /*embed_assets=*/false);
}

void VstBridge::SyncFromCore() {
  const std::string doc = GetStateJson();
  json j = json::parse(doc, nullptr, false);
  std::lock_guard<std::mutex> lock(mutex_);
  blockIds_.clear();
  blockKinds_.clear();
  blockPos_.clear();
  edgeIds_.clear();
  edgeEndpoints_.clear();
  if (j.is_discarded() || !j.is_object()) return;

  // Ids are the core's own, as strings, so these maps are an identity mapping
  // from here on and cannot drift from the graph.
  if (j.contains("blocks") && j["blocks"].is_array()) {
    for (const auto& b : j["blocks"]) {
      const std::string id = b.value("id", "");
      if (id.empty()) continue;
      int32_t coreId = -1;
      try { coreId = static_cast<int32_t>(std::stol(id)); } catch (...) { continue; }
      blockIds_[id] = coreId;
      blockKinds_[coreId] = b.value("kind", "");
      blockPos_[id] = {b.value("row", 0), b.value("col", 0)};
    }
  }
  if (j.contains("edges") && j["edges"].is_array()) {
    for (const auto& e : j["edges"]) {
      const std::string id = e.value("id", "");
      if (id.empty()) continue;
      int32_t coreEdge = -1;
      try { coreEdge = static_cast<int32_t>(std::stol(id)); } catch (...) { continue; }
      edgeIds_[id] = coreEdge;
      // The core writes the rails as "-1"/"-2"; the UI speaks "IN"/"OUT".
      auto endpoint = [](const json& side) {
        const std::string b = side.value("blockId", "");
        if (b == "-1") return std::string("IN");
        if (b == "-2") return std::string("OUT");
        return b;
      };
      EdgeEndpoints ep;
      if (e.contains("from")) { ep.fromId = endpoint(e["from"]); ep.fromPort = e["from"].value("port", 0); }
      if (e.contains("to"))   { ep.toId   = endpoint(e["to"]);   ep.toPort   = e["to"].value("port", 0); }
      edgeEndpoints_[id] = ep;
    }
  }
  // Generated ids must not collide with the core's.
  nextBlockId_ = 0;
  nextEdgeId_ = 0;
}

std::string VstBridge::HandleGetState(const std::string&) {
  const std::string doc = GetStateJson();
  if (doc.empty()) return JsonError("no graph");
  json parsed = json::parse(doc, nullptr, false);
  if (parsed.is_discarded()) return JsonError("bad state document");
  // Scenes that lost a setting when a project from before channels was opened (#732).
  json changed = json::array();
  const int32_t mask = openaxe_state_changed_scenes(graph_);
  for (int s = 0; s < OPENAXE_SCENE_COUNT; ++s) {
    if (mask >> s & 1) changed.push_back(s);
  }
  return (json{{"ok", true}, {"state", parsed}, {"changedScenes", changed}}).dump();
}

std::string VstBridge::HandleScenes(const std::string& req) {
  using Handler = std::string (VstBridge::*)(const std::string&);
  static const std::map<std::string, Handler> kWrites = {
      {"setParam", &VstBridge::HandleSetParam},
      {"setBypass", &VstBridge::HandleSetBypass},
      {"setBlockTrim", &VstBridge::HandleSetBlockTrim},
      {"setReverbAlgorithm", &VstBridge::HandleSetReverbAlgorithm},
      {"setDelayModel", &VstBridge::HandleSetDelayModel},
      {"setSynthConfig", &VstBridge::HandleSetSynthConfig},
      {"setFmPatch", &VstBridge::HandleSetFmPatch},
      {"setRelayMuted", &VstBridge::HandleSetRelayMuted},
  };
  const auto runWrites = [this](const json& writes) {
    writingScene_ = true;
    // The handlers answer errors in JSON, so this always reaches the end.
    for (const json& write : writes) {
      if (!write.is_object()) continue;
      const auto handler = kWrites.find(write.value("method", ""));
      if (handler != kWrites.end()) (this->*handler->second)(write.dump());
    }
    writingScene_ = false;
  };
  const auto blockOf = [this](const json& o) -> int32_t {
    std::lock_guard<std::mutex> lock(mutex_);
    const auto it = blockIds_.find(o.value("blockId", ""));
    return it != blockIds_.end() ? it->second : -1;
  };
  try {
    if (!graph_) return JsonError("scenes: no graph");
    const json args = ParseArgs(req);
    const json o = args.empty() ? json::object() : args[0];
    const std::string op = o.value("op", "");
    const int32_t scene = o.value("scene", -1);
    if (op == "enable") {
      const bool channels = o.value("channels", false);
      if (!openaxe_scenes_enabled(graph_) || channels != (openaxe_channels_enabled(graph_) == 1)) {
        const auto enable = [&] {
          // A rig that is empty when the editor opens can change; one with blocks stays.
          if (channels) openaxe_enable_channels(graph_);
          else openaxe_disable_channels(graph_);
          openaxe_enable_scenes(graph_);
        };
        if (plugin_) plugin_->WithSuspend(enable);
        else enable();
      }
      json levels = json::array();
      for (int32_t s = 0; s < OPENAXE_SCENE_COUNT; ++s) levels.push_back(openaxe_get_scene_level(graph_, s));
      return (json{{"ok", true}, {"current", openaxe_current_scene(graph_)}, {"levels", levels},
                    {"channels", openaxe_channels_enabled(graph_) == 1}}).dump();
    }
    // From here on audio goes on. After "enable", which waits for it, so not before.
    const auto lock = LockGraph();
    // Channels (issue #730): which one the block is on, and the settings of one.
    if (op == "selectChannel" || op == "writeChannel" || op == "setChannelLoading" || op == "clearChannel") {
      const int32_t block = blockOf(o);
      const int32_t channel = o.value("channel", -1);
      int32_t ok = 0;
      if (block < 0) {
        ok = 0;
      } else if (op == "selectChannel") {
        ok = openaxe_select_channel(graph_, block, channel);
      } else if (op == "setChannelLoading") {
        ok = openaxe_set_channel_loading(graph_, block, channel, o.value("loading", false) ? 1 : 0);
      } else if (op == "clearChannel") {
        ok = openaxe_clear_channel(graph_, block, channel);
      } else if ((ok = openaxe_begin_channel_edit(graph_, block, channel)) == 1) {
        runWrites(o.value("writes", json::array()));
        openaxe_end_channel_edit(graph_);
      }
      return ok == 1 ? json{{"ok", true}}.dump() : JsonError("scenes: no such channel");
    }
    if (!openaxe_scenes_enabled(graph_) || scene < 0 || scene >= OPENAXE_SCENE_COUNT) {
      return JsonError("scenes: no such scene");
    }
    if (op == "recall") {
      openaxe_recall_scene(graph_, scene);
    } else if (op == "setLevel") {
      openaxe_set_scene_level(graph_, scene, o.value("level", 1.0f));
    } else if (op == "setLabel") {
      openaxe_set_scene_label(graph_, scene, o.value("name", "").c_str());
    } else if (op == "write") {
      if (!openaxe_begin_scene_edit(graph_, scene)) return JsonError("scenes: another scene is being written");
      runWrites(o.value("writes", json::array()));
      for (const json& choice : o.value("channels", json::array())) {
        openaxe_select_channel(graph_, blockOf(choice), choice.value("channel", -1));
      }
      openaxe_end_scene_edit(graph_);
    } else {
      return JsonError("scenes: unknown op: " + op);
    }
    return (json{{"ok", true}}).dump();
  } catch (const std::exception& e) {
    return JsonError(std::string("scenes: ") + e.what());
  }
}

std::string VstBridge::HandleVersion(const std::string&) {
  // Generated from the root VERSION file (issue #300 E6) — this used to be a
  // hard-coded "0.1.0" that disagreed with both VERSION and the update check.
  return json(OPENAXE_VERSION_STR).dump();
}
std::string VstBridge::HandleListDevices(const std::string&) { return json::array().dump(); }
std::string VstBridge::HandleSetModelOversampling(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json o = args.empty() ? json::object() : args[0];
    const int32_t on = o.value("on", false) ? 1 : 0;
    if (!plugin_ || !graph_) return JsonError("setModelOversampling: no plugin");
    if (openaxe_get_model_oversampling(graph_) != on) {
      plugin_->WithSuspend([&] { openaxe_set_model_oversampling(graph_, on); });
    }
    return (json{{"ok", true}}).dump();
  } catch (...) {
    return JsonError("setModelOversampling failed");
  }
}
std::string VstBridge::HandleSetInputChannel(const std::string& req) {
  try {
    json args = ParseArgs(req);
    json o = args.empty() ? json::object() : args[0];
    const std::string mode = o.value("mode", "");
    if (!plugin_) return JsonError("setInputChannel: no plugin");
    // An unknown name resolves to stereo rather than failing: the UI and the
    // plugin should never disagree about which modes exist, but if they ever
    // do, passthrough is the safe answer.
    plugin_->SetInputChannelModeName(mode);
    return (json{{"ok", true}, {"mode", plugin_->InputChannelModeNameValue()}}).dump();
  } catch (...) {
    return JsonError("setInputChannel failed");
  }
}

std::string VstBridge::HandleGetConfig(const std::string&) {
  // Report the HOST's real sample rate and block size (issue #300 E2). These
  // used to be hard-coded 48000/512 behind a comment claiming
  // Plugin::GetSampleRate wasn't public — it is, on IPlugProcessor. At 44.1 or
  // 96 kHz the UI showed the wrong rate and everything the app derives from it
  // (tempo-synced delay times, the tuner, latency readouts) was wrong by that
  // ratio.
  //
  // `shell` tells the React app which native shell it is talking to (issue
  // #300 E1). The app's own check is only "is there a bridge?", which in the
  // plugin resolved to "desktop" and put audio-device pickers, a power gate
  // and buffer-size controls in front of a user whose DAW owns all three.
  // ownsAudioDevice is the property the UI should actually branch on.
  const double sr = plugin_ ? plugin_->GetSampleRate() : 0.0;
  const int bs = plugin_ ? plugin_->GetBlockSize() : 0;
  return (json{{"ok", true},
               {"shell", "plugin"},
               {"ownsAudioDevice", false},
               {"open", true},
               {"running", true},
               {"sampleRate", sr},
               {"bufferFrames", bs},
               {"latencyFrames", 0},
               {"latencyMs", 0.0},
               {"lastError", ""},
               {"cpuLoad", graph_ ? openaxe_get_cpu_load(graph_) : 0.0},
               // Kept with this instance too, for the same reason as inputChannel.
               {"modelOversampling", graph_ && openaxe_get_model_oversampling(graph_) == 1},
               // Which input channels feed the rig. Reported here so the UI
               // adopts the plugin's own setting on open rather than pushing
               // whatever the shared store happened to hold — the choice
               // belongs to this instance's track, and two instances in one
               // project can legitimately differ.
               {"inputChannel", plugin_ ? plugin_->InputChannelModeNameValue() : "stereo"}})
      .dump();
}

std::string VstBridge::HandleAddBlock(const std::string& req) {
  try {
    json args = ParseArgs(req); json o = args.empty()? json::object(): args[0];
    std::string kind = o.value("kind", ""); int row = o.value("row", 0); int col = o.value("col", 0); std::string jsId = o.value("id", "");
    if (jsId.empty()) {
      std::lock_guard<std::mutex> lock(mutex_);
      jsId = "block-" + std::to_string(++nextBlockId_);
    }
    if (!graph_) return JsonError("no graph");
    // Map kind string to core
    // Single mapping in the core (issue #300 J3) — this was a 27-branch
    // if/else chain duplicating the desktop bridge's table.
    OpenAxeBlockKind k;
    if (openaxe_block_kind_from_name(kind.c_str(), &k) != 0) {
      return JsonError("unknown kind: " + kind);
    }
    int32_t coreId = -1;
    {
      std::lock_guard<std::mutex> lock(mutex_);
      if (blockIds_.count(jsId)) return JsonError("id exists");
    }
    if (plugin_) plugin_->WithSuspend([&]{ coreId = openaxe_add_block(graph_, k, row, col); });
    else coreId = openaxe_add_block(graph_, k, row, col);
    if (coreId < 0) return JsonError("add_block failed");
    {
      std::lock_guard<std::mutex> lock(mutex_);
      blockIds_[jsId]=coreId; blockKinds_[coreId]=kind; blockPos_[jsId]={row,col};
    }
    return (json{{"ok", true}, {"id", jsId}}).dump();
  } catch(std::exception& e){ return JsonError(e.what()); }
}
std::string VstBridge::HandleRemoveBlock(const std::string& req){
  try{ json args=ParseArgs(req); json o=args.empty()? json::object():args[0]; std::string jsId=o.value("blockId",""); int32_t coreId=-1; { std::lock_guard<std::mutex> lock(mutex_); auto it=blockIds_.find(jsId); if(it==blockIds_.end()) return (json{{"ok", true}}).dump(); coreId=it->second; } if(plugin_) plugin_->WithSuspend([&]{ openaxe_remove_block(graph_, coreId); }); else openaxe_remove_block(graph_, coreId); { std::lock_guard<std::mutex> lock(mutex_); blockIds_.erase(jsId); blockKinds_.erase(coreId); blockPos_.erase(jsId); } return (json{{"ok", true}}).dump(); }catch(...){ return JsonError("removeBlock failed"); }
}
std::string VstBridge::HandleMoveBlock(const std::string& req){
  try{ json args=ParseArgs(req); json o=args.empty()? json::object():args[0]; std::string jsId=o.value("blockId",""); int row=o.value("row",0); int col=o.value("col",0); int32_t coreId=-1; { std::lock_guard<std::mutex> lock(mutex_); auto it=blockIds_.find(jsId); if(it==blockIds_.end()) return JsonError("unknown block"); coreId=it->second; } if(plugin_) plugin_->WithSuspend([&]{ openaxe_move_block(graph_, coreId, row, col); }); else openaxe_move_block(graph_, coreId, row, col); { std::lock_guard<std::mutex> lock(mutex_); blockPos_[jsId]={row,col}; } return (json{{"ok", true}}).dump(); }catch(...){ return JsonError("moveBlock failed"); }
}
std::string VstBridge::HandleConnect(const std::string& req){
  try{ json args=ParseArgs(req); json o=args.empty()? json::object():args[0]; std::string jsEdge=o.value("id",""); int fromPort=o.value("fromPort",0); int toPort=o.value("toPort",0); auto resolve=[&](const json& j)->int32_t{ if(j.is_number()) return j.get<int32_t>(); if(j.is_string()){ std::string s=j.get<std::string>(); if(s=="IN"||s=="-1") return OPENAXE_IN_RAIL; if(s=="OUT"||s=="-2") return OPENAXE_OUT_RAIL; std::lock_guard<std::mutex> lock(mutex_); auto it=blockIds_.find(s); if(it!=blockIds_.end()) return it->second; } return -999; }; int32_t from=resolve(o.at("fromId")); int32_t to=resolve(o.at("toId")); if(from==-999||to==-999) return JsonError("unknown block in edge"); if(jsEdge.empty()){ std::lock_guard<std::mutex> lock(mutex_); jsEdge="edge-"+std::to_string(++nextEdgeId_); } int32_t coreEdge=-1; if(plugin_) plugin_->WithSuspend([&]{ coreEdge=openaxe_connect(graph_, from, fromPort, to, toPort); }); else coreEdge=openaxe_connect(graph_, from, fromPort, to, toPort); if(coreEdge<0) return JsonError("connection rejected"); { std::lock_guard<std::mutex> lock(mutex_); edgeIds_[jsEdge]=coreEdge;
      auto asId=[](const json& j){ return j.is_string()? j.get<std::string>() : j.dump(); };
      edgeEndpoints_[jsEdge]=EdgeEndpoints{asId(o.at("fromId")), asId(o.at("toId")), fromPort, toPort}; } return (json{{"ok", true}, {"id", jsEdge}}).dump(); }catch(std::exception& e){ return JsonError(e.what()); }
}
std::string VstBridge::HandleDisconnect(const std::string& req){
  try{ json args=ParseArgs(req); json o=args.empty()? json::object():args[0]; std::string jsEdge=o.value("edgeId",""); int32_t coreEdge=-1; { std::lock_guard<std::mutex> lock(mutex_); auto it=edgeIds_.find(jsEdge); if(it==edgeIds_.end()) return (json{{"ok", true}}).dump(); coreEdge=it->second; } if(plugin_) plugin_->WithSuspend([&]{ openaxe_disconnect(graph_, coreEdge); }); else openaxe_disconnect(graph_, coreEdge); { std::lock_guard<std::mutex> lock(mutex_); edgeIds_.erase(jsEdge); edgeEndpoints_.erase(jsEdge); } return (json{{"ok", true}}).dump(); }catch(...){ return JsonError("disconnect failed"); }
}
std::string VstBridge::HandleSetParam(const std::string& req){
  try{ json args=ParseArgs(req); json o=args.empty()? json::object():args[0]; std::string jsId=o.value("blockId",""); json key=o.at("key"); float value=o.value("value",0.0f); int32_t coreId=-1; { std::lock_guard<std::mutex> lock(mutex_); auto it=blockIds_.find(jsId); if(it==blockIds_.end()) return JsonError("unknown block"); coreId=it->second; } int32_t idx=ResolveParamIndexJson(key, coreId, graph_); if(idx<0) return JsonError("unknown param");
    // The amp family's slim size is Tier 2: openaxe_set_param forwards it
    // synchronously into NAMCore, which may reallocate, so it must not race an
    // in-flight ProcessBlock. The editor runs on the UI thread, where the
    // suspend handshake is safe; every other param stays on the lock-free path
    // (suspending on every knob move would stall audio needlessly). This
    // mirrors packages/shared/bridge/bridge.cpp's `slim_size` special case.
    if (IsSlimSizeParam(graph_, coreId, idx)) {
      if (plugin_) plugin_->WithSuspend([&]{ openaxe_set_param(graph_, coreId, idx, value); });
      else openaxe_set_param(graph_, coreId, idx, value);
    } else {
      openaxe_set_param(graph_, coreId, idx, value);
    }
    // Tell the host the editor moved this, so a DAW can record automation from
    // our own UI and its parameter list tracks the knob (issue #300 E5).
    // Returns false when the block is not bound to one of the 15 automation
    // slots, which is normal for a large rig and not an error.
    if (plugin_ && !writingScene_) plugin_->NotifyHostParamChangedFromUI(coreId, idx, value);
    return (json{{"ok", true}}).dump(); }catch(std::exception& e){ return JsonError(e.what()); }
}
std::string VstBridge::HandleGetParam(const std::string& req){
  try{ json args=ParseArgs(req); json o=args.empty()? json::object():args[0]; std::string jsId=o.value("blockId",""); json key=o.at("key"); int32_t coreId=-1; { std::lock_guard<std::mutex> lock(mutex_); auto it=blockIds_.find(jsId); if(it==blockIds_.end()) return JsonError("unknown block"); coreId=it->second; } int32_t idx=ResolveParamIndexJson(key, coreId, graph_); if(idx<0) return JsonError("unknown param"); float v=openaxe_get_param(graph_, coreId, idx); return (json{{"ok", true}, {"value", v}}).dump(); }catch(std::exception& e){ return JsonError(e.what()); }
}
std::string VstBridge::HandleBlockInfo(const std::string& req){
  try{ json args=ParseArgs(req); json o=args.empty()? json::object():args[0]; std::string jsId=o.value("blockId",""); int32_t coreId=-1; std::string kind; int row=0,col=0; { std::lock_guard<std::mutex> lock(mutex_); auto it=blockIds_.find(jsId); if(it==blockIds_.end()) return JsonError("unknown block"); coreId=it->second; auto kIt=blockKinds_.find(coreId); if(kIt!=blockKinds_.end()) kind=kIt->second; auto pIt=blockPos_.find(jsId); if(pIt!=blockPos_.end()){ row=pIt->second.first; col=pIt->second.second; } } int32_t n=openaxe_block_param_count(graph_, coreId); json params=json::array(); for(int32_t i=0;i<n;++i){ const char* name=nullptr; const char* sym=nullptr; const char* unit=nullptr; float mn=0,mx=0; if(!openaxe_block_param_info(graph_, coreId, i, &name, &sym, &mn, &mx, &unit)) continue; params.push_back({{"index", i}, {"name", name?name:""}, {"symbol", sym?sym:""}, {"min", mn}, {"max", mx}, {"unit", unit?unit:""}, {"value", openaxe_get_param(graph_, coreId, i)}}); } return (json{{"ok", true}, {"id", jsId}, {"kind", kind}, {"row", row}, {"col", col}, {"hasModel", openaxe_block_has_model(graph_, coreId)!=0}, {"paramCount", n}, {"params", params}, {"meter", openaxe_get_meter(graph_, coreId)}}).dump(); }catch(std::exception& e){ return JsonError(e.what()); }
}
std::string VstBridge::HandleListBlocks(const std::string&){
  std::lock_guard<std::mutex> lock(mutex_); json out=json::array(); for(auto& [jsId, coreId]: blockIds_){ auto kIt=blockKinds_.find(coreId); std::string kind=kIt!=blockKinds_.end()?kIt->second:"unknown"; auto pIt=blockPos_.find(jsId); int row=0,col=0; if(pIt!=blockPos_.end()){ row=pIt->second.first; col=pIt->second.second; } out.push_back({{"id", jsId}, {"kind", kind}, {"row", row}, {"col", col}}); } return out.dump();
}
std::string VstBridge::HandleListEdges(const std::string&) {
  std::lock_guard<std::mutex> lock(mutex_);
  json out = json::array();
  for (const auto& [jsEdge, coreEdge] : edgeIds_) {
    (void)coreEdge;
    const auto it = edgeEndpoints_.find(jsEdge);
    if (it == edgeEndpoints_.end()) continue;
    const EdgeEndpoints& ep = it->second;
    out.push_back({{"id", jsEdge},
                   {"from", {{"id", ep.fromId}, {"port", ep.fromPort}}},
                   {"to", {{"id", ep.toId}, {"port", ep.toPort}}}});
  }
  return out.dump();
}

std::string VstBridge::HandleSetMasterLevel(const std::string& req){ try{ json args=ParseArgs(req); json o=args.empty()?json::object():args[0]; float v=o.value("level",1.0f); openaxe_set_master_level(graph_, v); return (json{{"ok", true}}).dump(); }catch(...){ return JsonError("setMasterLevel failed"); } }
std::string VstBridge::HandleSetMasterMuted(const std::string& req){ try{ json args=ParseArgs(req); json o=args.empty()?json::object():args[0]; bool m=o.value("muted",false); openaxe_set_master_muted(graph_, m?1:0); return (json{{"ok", true}}).dump(); }catch(...){ return JsonError("setMasterMuted failed"); } }
std::string VstBridge::HandleSetBypass(const std::string& req){ try{ json args=ParseArgs(req); json o=args.empty()?json::object():args[0]; std::string jsId=o.value("blockId",""); bool b=o.value("bypassed",false); int32_t coreId=-1; { std::lock_guard<std::mutex> lock(mutex_); auto it=blockIds_.find(jsId); if(it==blockIds_.end()) return JsonError("unknown block"); coreId=it->second; } openaxe_set_bypass(graph_, coreId, b?1:0); return (json{{"ok", true}}).dump(); }catch(...){ return JsonError("setBypass failed"); } }
std::string VstBridge::HandleSetBlockTrim(const std::string& req){ try{ json args=ParseArgs(req); json o=args.empty()?json::object():args[0]; std::string jsId=o.value("blockId",""); bool hasIn=o.contains("input"); bool hasOut=o.contains("output"); float inVal=hasIn?o["input"].get<float>():1.0f; float outVal=hasOut?o["output"].get<float>():1.0f; int32_t coreId=-1; { std::lock_guard<std::mutex> lock(mutex_); auto it=blockIds_.find(jsId); if(it==blockIds_.end()) return JsonError("unknown block"); coreId=it->second; } if(hasIn) openaxe_set_block_input_trim(graph_, coreId, inVal); if(hasOut) openaxe_set_block_output_trim(graph_, coreId, outVal); return (json{{"ok", true}}).dump(); }catch(...){ return JsonError("setBlockTrim failed"); } }
std::string VstBridge::HandleMeters(const std::string&){ std::lock_guard<std::mutex> lock(mutex_); json out=json::array(); for(auto& [jsId, coreId]: blockIds_){ json meter={{"id", jsId}, {"value", openaxe_get_meter(graph_, coreId)}, {"input", openaxe_get_input_meter(graph_, coreId)}, {"gainReduction", openaxe_get_gain_reduction(graph_, coreId)}, {"gateGain", openaxe_get_gate_gain(graph_, coreId)}}; for(int32_t i=0;;++i){ const float peak=openaxe_get_mixer_input_meter(graph_, coreId, i); if(peak<0.0f) break; meter["inputs"].push_back(peak); } for(int32_t band=0;;++band){ const float db=openaxe_get_band_gain_reduction(graph_, coreId, band); if(db>0.0f) break; meter["bands"].push_back(db); } out.push_back(std::move(meter)); } return out.dump(); }
std::string VstBridge::HandleCpuLoad(const std::string&){ float v=graph_? openaxe_get_cpu_load(graph_):0.0f; return json(v).dump(); }
std::string VstBridge::HandleLoadModel(const std::string&){ return (json{{"ok", false}, {"canceled", true}}).dump(); }
std::string VstBridge::HandleLoadModelJson(const std::string& req){ try{ constexpr size_t kMaxNamModelBytes = 32u * 1024u * 1024u; json args=ParseArgs(req); json o=args.empty()?json::object():args[0]; std::string jsId=o.value("blockId",""); std::string content=o.value("json",""); if (content.size() > kMaxNamModelBytes) return JsonError("model JSON exceeds 32 MB limit"); int32_t coreId=-1; { std::lock_guard<std::mutex> lock(mutex_); auto it=blockIds_.find(jsId); if(it==blockIds_.end()) return JsonError("unknown block"); coreId=it->second; } int r=-1; if(plugin_) r=openaxe::LoadModelLive(plugin_->Live(), coreId, o.value("channel",-1), content, {o.value("name",""), o.value("path","")}); else r=openaxe_load_nam_model_json(graph_, coreId, content.c_str()); return (json{{"ok", r==0}, {"result", r}}).dump(); }catch(std::exception& e){ return JsonError(e.what()); } }
std::string VstBridge::HandleUnloadModel(const std::string& req){ try{ json args=ParseArgs(req); json o=args.empty()?json::object():args[0]; std::string jsId=o.value("blockId",""); int32_t coreId=-1; { std::lock_guard<std::mutex> lock(mutex_); auto it=blockIds_.find(jsId); if(it==blockIds_.end()) return JsonError("unknown block"); coreId=it->second; } if(plugin_) openaxe::UnloadModelLive(plugin_->Live(), coreId, o.value("channel",-1)); else openaxe_unload_nam_model(graph_, coreId); return (json{{"ok", true}}).dump(); }catch(...){ return JsonError("unloadModel failed"); } }
// Hardware Send/Return I/O (issue #566) is a standalone-app feature: in a
// plugin the host owns the audio interface, and the plugin's process call
// carries no device channels. The UI hides the hardware entries here; this
// refuses any that arrive anyway.
std::string VstBridge::HandleSetRelayHardware(const std::string&) {
  return JsonError("setRelayHardware: hardware I/O is not available in the plugin");
}

// Send/Return relay link (issue #566). See StudioBridge::HandleSetRelayLink.
std::string VstBridge::HandleSetRelayLink(const std::string& req) {
  try {
    json args = ParseArgs(req);
    json o = args.empty() ? json::object() : args[0];
    const std::string jsId = o.value("blockId", "");
    const int32_t link = o.value("link", 0);
    int32_t coreId = -1;
    {
      std::lock_guard<std::mutex> lock(mutex_);
      auto it = blockIds_.find(jsId);
      if (it == blockIds_.end()) return JsonError("unknown block");
      coreId = it->second;
    }
    int32_t ok = 0;
    if (plugin_) plugin_->WithSuspend([&] { ok = openaxe_set_relay_link(graph_, coreId, link); });
    else ok = openaxe_set_relay_link(graph_, coreId, link);
    if (ok != 1) return JsonError("setRelayLink: refused");
    return (json{{"ok", true}}).dump();
  } catch (...) {
    return JsonError("setRelayLink failed");
  }
}

// Delay compensation (issue #566). Harmless in the plugin - no Return can
// read an interface there, so it adds no latency - but accepted so a rig
// saved on desktop loads cleanly. Rebuilds delay lines: suspend around it.
std::string VstBridge::HandleSetRelayCompensation(const std::string& req) {
  try {
    json args = ParseArgs(req);
    json o = args.empty() ? json::object() : args[0];
    const std::string jsId = o.value("blockId", "");
    const float ms = o.value("ms", 0.0f);
    int32_t coreId = -1;
    {
      std::lock_guard<std::mutex> lock(mutex_);
      auto it = blockIds_.find(jsId);
      if (it == blockIds_.end()) return JsonError("unknown block");
      coreId = it->second;
    }
    int32_t ok = 0;
    if (plugin_) {
      plugin_->WithSuspend([&] { ok = openaxe_set_relay_compensation(graph_, coreId, ms); });
    } else {
      ok = openaxe_set_relay_compensation(graph_, coreId, ms);
    }
    if (ok != 1) return JsonError("setRelayCompensation: refused");
    return (json{{"ok", true}}).dump();
  } catch (...) {
    return JsonError("setRelayCompensation failed");
  }
}

// Mute a relay's output (issue #566). Lock-free in the core; no suspend needed.
std::string VstBridge::HandleSetRelayMuted(const std::string& req) {
  try {
    json args = ParseArgs(req);
    json o = args.empty() ? json::object() : args[0];
    const std::string jsId = o.value("blockId", "");
    const bool muted = o.value("muted", false);
    int32_t coreId = -1;
    {
      std::lock_guard<std::mutex> lock(mutex_);
      auto it = blockIds_.find(jsId);
      if (it == blockIds_.end()) return JsonError("unknown block");
      coreId = it->second;
    }
    if (openaxe_set_relay_muted(graph_, coreId, muted ? 1 : 0) != 1) {
      return JsonError("setRelayMuted: refused");
    }
    return (json{{"ok", true}}).dump();
  } catch (...) {
    return JsonError("setRelayMuted failed");
  }
}

std::string VstBridge::HandleSetReverbAlgorithm(const std::string& req){ try{ json args=ParseArgs(req); json o=args.empty()?json::object():args[0]; std::string jsId=o.value("blockId",""); std::string alg=o.value("algorithm",""); OpenAxeReverbAlgorithm a=OPENAXE_REVERB_HALL; if(alg=="hall") a=OPENAXE_REVERB_HALL; else if(alg=="room") a=OPENAXE_REVERB_ROOM; else if(alg=="plate") a=OPENAXE_REVERB_PLATE; else if(alg=="earlyReflections"||alg=="early-reflections") a=OPENAXE_REVERB_EARLY_REFLECTIONS; else if(alg=="spring") a=OPENAXE_REVERB_SPRING; else return JsonError("unknown alg"); int32_t coreId=-1; { std::lock_guard<std::mutex> lock(mutex_); auto it=blockIds_.find(jsId); if(it==blockIds_.end()) return JsonError("unknown block"); coreId=it->second; } { const auto lock = LockGraph(); if(openaxe_scenes_enabled(graph_) && openaxe_select_reverb_algorithm(graph_, coreId, a)) return (json{{"ok", true}}).dump(); } if(plugin_) plugin_->WithSuspend([&]{ openaxe_set_reverb_algorithm(graph_, coreId, a); }); else openaxe_set_reverb_algorithm(graph_, coreId, a); return (json{{"ok", true}}).dump(); }catch(...){ return JsonError("setReverbAlgorithm failed"); } }
// Mono Synth (#595). The core applies a config field at its next buffer, so
// unlike the reverb/delay swaps above no suspend is needed.
std::string VstBridge::HandleSetSynthConfig(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json o = args.empty() ? json::object() : args[0];
    const std::string jsId = o.value("blockId", "");
    const int32_t field = o.value("field", -1);
    const int32_t value = o.value("value", 0);
    int32_t coreId = -1;
    {
      std::lock_guard<std::mutex> lock(mutex_);
      const auto it = blockIds_.find(jsId);
      if (it == blockIds_.end()) return JsonError("unknown block");
      coreId = it->second;
    }
    openaxe_set_synth_block_config(graph_, coreId, field, value);
    return (json{{"ok", true}}).dump();
  } catch (...) {
    return JsonError("setSynthConfig failed");
  }
}

// An FM Synth's whole patch at once: a note must not start on half of it.
std::string VstBridge::HandleSetFmPatch(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json o = args.empty() ? json::object() : args[0];
    const auto fields = o.value("fields", std::vector<int32_t>{});
    const auto params = o.value("params", std::vector<float>{});
    int32_t coreId = -1;
    {
      std::lock_guard<std::mutex> lock(mutex_);
      const auto it = blockIds_.find(o.value("blockId", ""));
      if (it == blockIds_.end()) return JsonError("unknown block");
      coreId = it->second;
    }
    if (!openaxe_set_fm_synth_patch(graph_, coreId, fields.data(), static_cast<int32_t>(fields.size()), params.data(),
                                    static_cast<int32_t>(params.size())))
      return JsonError("setFmPatch: refused");
    return (json{{"ok", true}}).dump();
  } catch (...) {
    return JsonError("setFmPatch failed");
  }
}

std::string VstBridge::HandleSetFmSolo(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json o = args.empty() ? json::object() : args[0];
    int32_t coreId = -1;
    {
      std::lock_guard<std::mutex> lock(mutex_);
      const auto it = blockIds_.find(o.value("blockId", ""));
      if (it == blockIds_.end()) return JsonError("unknown block");
      coreId = it->second;
    }
    if (!openaxe_set_fm_solo(graph_, coreId, o.value("op", -1))) return JsonError("not an FM Synth");
    return (json{{"ok", true}}).dump();
  } catch (...) {
    return JsonError("setFmSolo failed");
  }
}

std::string VstBridge::HandleFmOperatorLevels(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json o = args.empty() ? json::object() : args[0];
    int32_t coreId = -1;
    {
      std::lock_guard<std::mutex> lock(mutex_);
      const auto it = blockIds_.find(o.value("blockId", ""));
      if (it == blockIds_.end()) return JsonError("unknown block");
      coreId = it->second;
    }
    std::array<float, 6> levels{};
    if (!openaxe_get_fm_operator_levels(graph_, coreId, levels.data())) return JsonError("not an FM Synth");
    return (json{{"ok", true}, {"levels", levels}}).dump();
  } catch (...) {
    return JsonError("fmOperatorLevels failed");
  }
}

// The Looper's buttons on screen (issue #716).
std::string VstBridge::HandleLooperPedal(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json o = args.empty() ? json::object() : args[0];
    openaxe_looper_pedal(graph_, o.value("command", -1), o.value("pressed", true), o.value("hasRelease", false), 0);
    return (json{{"ok", true}}).dump();
  } catch (...) {
    return JsonError("looperPedal failed");
  }
}

std::string VstBridge::HandleLooperStatus() {
  std::vector<int32_t> fields(OPENAXE_LOOPER_STATUS_FIELD_COUNT);
  if (!openaxe_looper_status(graph_, fields.data(), OPENAXE_LOOPER_STATUS_FIELD_COUNT)) {
    return (json{{"ok", true}, {"status", nullptr}}).dump();
  }
  return (json{{"ok", true}, {"status", fields}}).dump();
}

std::string VstBridge::HandleSynthTracking(const std::string& req) {
  try {
    const json args = ParseArgs(req);
    const json o = args.empty() ? json::object() : args[0];
    const std::string jsId = o.value("blockId", "");
    int32_t coreId = -1;
    {
      std::lock_guard<std::mutex> lock(mutex_);
      const auto it = blockIds_.find(jsId);
      if (it == blockIds_.end()) return JsonError("unknown block");
      coreId = it->second;
    }
    float hz = 0.0f;
    float confidence = 0.0f;
    int32_t gate = 0;
    if (!openaxe_get_synth_block_tracking(graph_, coreId, &hz, &confidence, &gate))
      return JsonError("not a synth block");
    return (json{{"ok", true}, {"hz", hz}, {"confidence", confidence}, {"gate", gate != 0}}).dump();
  } catch (...) {
    return JsonError("synthTracking failed");
  }
}
std::string VstBridge::HandleSetDelayModel(const std::string& req){ try{ json args=ParseArgs(req); json o=args.empty()?json::object():args[0]; std::string jsId=o.value("blockId",""); std::string m=o.value("model",""); OpenAxeDelayModel dm=OPENAXE_DELAY_DIGITAL; if(m=="digital") dm=OPENAXE_DELAY_DIGITAL; else if(m=="analog") dm=OPENAXE_DELAY_ANALOG; else if(m=="tape") dm=OPENAXE_DELAY_TAPE; else return JsonError("unknown model"); int32_t coreId=-1; { std::lock_guard<std::mutex> lock(mutex_); auto it=blockIds_.find(jsId); if(it==blockIds_.end()) return JsonError("unknown block"); coreId=it->second; } { const auto lock = LockGraph(); if(openaxe_scenes_enabled(graph_) && openaxe_select_delay_model(graph_, coreId, dm)) return (json{{"ok", true}}).dump(); } if(plugin_) plugin_->WithSuspend([&]{ openaxe_set_delay_model(graph_, coreId, dm); }); else openaxe_set_delay_model(graph_, coreId, dm); return (json{{"ok", true}}).dump(); }catch(...){ return JsonError("setDelayModel failed"); } }
std::string VstBridge::HandleLoadIrWav(const std::string& req) {
  // Was a hard error string, so cab IRs could not be loaded from the plugin UI
  // at all (issue #300 E4). Mirrors the desktop bridge: decode, sanity-check the
  // container, then hand the bytes to the plugin's loader, which applies
  // the size guard and suspends around the core call.
  try {
    json args = ParseArgs(req);
    json o = args.empty() ? json::object() : args[0];
    const std::string jsId = o.value("blockId", "");
    const std::string encoded = o.value("wavBase64", "");
    if (encoded.empty()) return JsonError("loadIrWav: no wav data");

    const std::vector<uint8_t> bytes = assets::DecodeBase64(encoded);
    if (bytes.empty()) return JsonError("loadIrWav: could not decode the base64 payload");
    // Reject anything that isn't a RIFF/WAVE container before the core tries to
    // decode it (issue #69).
    if (bytes.size() < 12 || std::memcmp(bytes.data(), "RIFF", 4) != 0 ||
        std::memcmp(bytes.data() + 8, "WAVE", 4) != 0) {
      return JsonError("loadIrWav: not a WAV file");
    }

    int32_t coreId = -1;
    {
      std::lock_guard<std::mutex> lock(mutex_);
      auto it = blockIds_.find(jsId);
      if (it == blockIds_.end()) return JsonError("unknown block: " + jsId);
      coreId = it->second;
    }
    if (!plugin_) return JsonError("loadIrWav: no plugin");
    std::string error;
    // LoadIrWavFromBytes pauses audio itself, if it must.
    const int result = plugin_->LoadIrWavFromBytes(
        coreId, bytes, &error, o.value("channel", -1), {o.value("name", ""), o.value("path", "")});
    if (result != 0) {
      const char* why = assets::ToString(static_cast<assets::LoadResult>(result));
      return JsonError(error.empty() ? std::string("loadIrWav: ") + (why ? why : "failed") : error);
    }
    return (json{{"ok", true}}).dump();
  } catch (std::exception& e) {
    return JsonError(std::string("loadIrWav: ") + e.what());
  }
}
std::string VstBridge::HandleUnloadIr(const std::string& req){ try{ json args=ParseArgs(req); json o=args.empty()?json::object():args[0]; std::string jsId=o.value("blockId",""); int32_t coreId=-1; { std::lock_guard<std::mutex> lock(mutex_); auto it=blockIds_.find(jsId); if(it==blockIds_.end()) return JsonError("unknown block"); coreId=it->second; } if(plugin_) openaxe::UnloadIrLive(plugin_->Live(), coreId, o.value("channel",-1)); else openaxe_unload_ir(graph_, coreId); return (json{{"ok", true}}).dump(); }catch(...){ return JsonError("unloadIr failed"); } }
// The Tone3000 refresh token goes to the platform keychain, the same module and
// service name the desktop shell uses — so signing in once covers both, and the
// token survives closing the plugin. It used to live in a std::map that died
// with the instance, so every project reload meant signing in again, and two
// instances each had their own copy (issue #300 D4).
std::string VstBridge::HandleSecureStore(const std::string& req) {
  try {
    json args = ParseArgs(req);
    json o = args.empty() ? json::object() : args[0];
    const std::string k = o.value("key", ""), v = o.value("value", "");
    if (!IsValidSecretKey(k)) return JsonError("invalid key");
    std::string error;
    if (!openaxe::secure_storage::Store(k, v, &error)) return JsonError("secureStore: " + error);
    return (json{{"ok", true}}).dump();
  } catch (...) { return JsonError("secureStore failed"); }
}
std::string VstBridge::HandleSecureLoad(const std::string& req) {
  try {
    json args = ParseArgs(req);
    json o = args.empty() ? json::object() : args[0];
    const std::string k = o.value("key", "");
    if (!IsValidSecretKey(k)) return JsonError("invalid key");
    std::string error;
    const auto value = openaxe::secure_storage::Load(k, &error);
    if (!value) {
      // Absent is not an error — the UI treats a null value as "not signed in".
      return (json{{"ok", true}, {"value", nullptr}}).dump();
    }
    return (json{{"ok", true}, {"value", *value}}).dump();
  } catch (...) { return JsonError("secureLoad failed"); }
}
std::string VstBridge::HandleSecureDelete(const std::string& req) {
  try {
    json args = ParseArgs(req);
    json o = args.empty() ? json::object() : args[0];
    const std::string k = o.value("key", "");
    if (!IsValidSecretKey(k)) return JsonError("invalid key");
    std::string error;
    if (!openaxe::secure_storage::Delete(k, &error)) return JsonError("secureDelete: " + error);
    return (json{{"ok", true}}).dump();
  } catch (...) { return JsonError("secureDelete failed"); }
}
std::string VstBridge::HandleTakeStreamError(const std::string&){ return (json{{"error", nullptr}}).dump(); }

}  // namespace openaxe_vst3
