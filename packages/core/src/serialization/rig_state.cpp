#include "rig_state.h"

#include "openaxe/dsp/fm_synth_block.h"
#include "openaxe/dsp/poly_synth_block.h"
#include "openaxe/dsp/synth_block.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <optional>
#include <string>
#include <system_error>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include "base64.h"
#include "channel_convert.h"
#include "json.h"
#include "openaxe/block.h"
#include "openaxe/generated/enabled_blocks.h"
#include "openaxe/dsp/delay.h"
#include "openaxe/midi.h"
#include "sha256.h"

namespace openaxe::state {
namespace {

using engine::AudioEngine;
using engine::BlockId;
using json::Value;

// ── Wire-format string maps ──────────────────────────────────────────────
// block.h documents the hyphenated wire strings as the TS union's literals;
// this is that mapping (the "documented non-goal" of the PR that added
// BlockKind itself). The reverb algorithm and delay model strings match the
// web UI's select values (paramSchema.ts), which is what existing preset
// files already contain.

const char* BlockKindToString(graph::BlockKind kind) {
  switch (kind) {
    case graph::BlockKind::kNoiseGate: return "noise-gate";
    case graph::BlockKind::kCompressor: return "compressor";
    case graph::BlockKind::kEq: return "eq";
    case graph::BlockKind::kChorus: return "chorus";
    case graph::BlockKind::kFlanger: return "flanger";
    case graph::BlockKind::kPhaser: return "phaser";
    case graph::BlockKind::kTremolo: return "tremolo";
    case graph::BlockKind::kDelay: return "delay";
    case graph::BlockKind::kReverb: return "reverb";
    case graph::BlockKind::kAmp: return "amp";
    case graph::BlockKind::kAmpCab: return "amp-cab";
    case graph::BlockKind::kPedal: return "pedal";
    case graph::BlockKind::kOutboard: return "outboard";
    case graph::BlockKind::kSpace: return "space";
    case graph::BlockKind::kCab: return "cab";
    case graph::BlockKind::kMixer: return "mixer";
    case graph::BlockKind::kRingMod: return "ring-mod";
    case graph::BlockKind::kFilter: return "filter";
    case graph::BlockKind::kPitchShifter: return "pitch-shifter";
    case graph::BlockKind::kGranularDelay: return "granular-delay";
    case graph::BlockKind::kRotary: return "rotary";
    case graph::BlockKind::kSend: return "send";
    case graph::BlockKind::kReturn: return "return";
    case graph::BlockKind::kSynth: return "synth";
    case graph::BlockKind::kLooper: return "looper";
    case graph::BlockKind::kMultibandCompressor: return "multiband-compressor";
    case graph::BlockKind::kPolySynth: return "poly-synth";
    case graph::BlockKind::kFmSynth: return "fm-synth";
  }
  return nullptr;  // unreachable for a valid enum value
}

bool StringToBlockKind(const std::string& text, graph::BlockKind& out) {
  static const std::unordered_map<std::string, graph::BlockKind> kMap = {
      {"noise-gate", graph::BlockKind::kNoiseGate},
      {"compressor", graph::BlockKind::kCompressor},
      {"eq", graph::BlockKind::kEq},
      {"chorus", graph::BlockKind::kChorus},
      {"flanger", graph::BlockKind::kFlanger},
      {"phaser", graph::BlockKind::kPhaser},
      {"tremolo", graph::BlockKind::kTremolo},
      {"delay", graph::BlockKind::kDelay},
      {"reverb", graph::BlockKind::kReverb},
      {"amp", graph::BlockKind::kAmp},
      {"amp-cab", graph::BlockKind::kAmpCab},
      {"pedal", graph::BlockKind::kPedal},
      {"outboard", graph::BlockKind::kOutboard},
      {"space", graph::BlockKind::kSpace},
      {"cab", graph::BlockKind::kCab},
      {"mixer", graph::BlockKind::kMixer},
      {"ring-mod", graph::BlockKind::kRingMod},
      {"filter", graph::BlockKind::kFilter},
      {"pitch-shifter", graph::BlockKind::kPitchShifter},
      {"granular-delay", graph::BlockKind::kGranularDelay},
      {"rotary", graph::BlockKind::kRotary},
      {"send", graph::BlockKind::kSend},
      {"return", graph::BlockKind::kReturn},
      {"synth", graph::BlockKind::kSynth},
      {"looper", graph::BlockKind::kLooper},
      {"multiband-compressor", graph::BlockKind::kMultibandCompressor},
      {"poly-synth", graph::BlockKind::kPolySynth},
      {"fm-synth", graph::BlockKind::kFmSynth},
  };
  const auto it = kMap.find(text);
  if (it == kMap.end()) return false;
  out = it->second;
  return true;
}

// The fixed-pair relay kinds before issue #566 ("send-1".."return-2"). The
// pair number becomes the relay link, so an old rig keeps its routing.
bool LegacyRelayKind(const std::string& text, graph::BlockKind& out, int& link) {
  struct Legacy {
    const char* name;
    graph::BlockKind kind;
    int link;
  };
  static constexpr Legacy kLegacy[] = {
      {"send-1", graph::BlockKind::kSend, 1},
      {"return-1", graph::BlockKind::kReturn, 1},
      {"send-2", graph::BlockKind::kSend, 2},
      {"return-2", graph::BlockKind::kReturn, 2},
  };
  for (const Legacy& entry : kLegacy) {
    if (text == entry.name) {
      out = entry.kind;
      link = entry.link;
      return true;
    }
  }
  return false;
}

// Record a kind the document wanted and this build cannot place, de-duped:
// a rig with four ring-mods should read as one missing pedal type, not four.
void NoteUnsupportedBlock(LoadOutcome& outcome, const std::string& kind_text) {
  for (const std::string& seen : outcome.unsupported_blocks) {
    if (seen == kind_text) return;
  }
  outcome.unsupported_blocks.push_back(kind_text.empty() ? "(unnamed kind)" : kind_text);
}

const char* ReverbAlgorithmToString(engine::ReverbAlgorithm algorithm) {
  switch (algorithm) {
    case engine::ReverbAlgorithm::kHall: return "hall";
    case engine::ReverbAlgorithm::kRoom: return "room";
    case engine::ReverbAlgorithm::kPlate: return "plate";
    case engine::ReverbAlgorithm::kEarlyReflections: return "early-reflections";
    case engine::ReverbAlgorithm::kSpring: return "spring";
  }
  return "hall";  // unreachable for a valid enum value
}

bool StringToReverbAlgorithm(const std::string& text, engine::ReverbAlgorithm& out) {
  if (text == "hall") {
    out = engine::ReverbAlgorithm::kHall;
  } else if (text == "room") {
    out = engine::ReverbAlgorithm::kRoom;
  } else if (text == "plate") {
    out = engine::ReverbAlgorithm::kPlate;
  } else if (text == "early-reflections") {
    out = engine::ReverbAlgorithm::kEarlyReflections;
  } else if (text == "spring") {
    out = engine::ReverbAlgorithm::kSpring;
  } else {
    return false;
  }
  return true;
}

const char* DelayModelToString(dsp::Delay::Model model) {
  switch (model) {
    case dsp::Delay::Model::kDigital: return "digital";
    case dsp::Delay::Model::kAnalog: return "analog";
    case dsp::Delay::Model::kTape: return "tape";
  }
  return "digital";  // unreachable for a valid enum value
}

bool StringToDelayModel(const std::string& text, dsp::Delay::Model& out) {
  if (text == "digital") {
    out = dsp::Delay::Model::kDigital;
  } else if (text == "analog") {
    out = dsp::Delay::Model::kAnalog;
  } else if (text == "tape") {
    out = dsp::Delay::Model::kTape;
  } else {
    return false;
  }
  return true;
}

// Bypass is a concept for the effect kinds + the NAM gear kinds - cab/mixer/
// splitter and the Send/Return routing kinds have none (types.ts's
// PresetBlockData doc comment). Mirroring that, those serialize without a
// bypass field.
bool KindHasBypass(graph::BlockKind kind) {
  return kind != graph::BlockKind::kCab && kind != graph::BlockKind::kMixer &&
         !graph::IsRelayKind(kind);
}

// Filename without directory or extension - the display name a path-loaded
// asset reports when nothing more explicit was recorded.
std::string StemOfPath(const std::string& path) {
  const auto slash = path.find_last_of("/\\");
  std::string file = slash == std::string::npos ? path : path.substr(slash + 1);
  const auto dot = file.find_last_of('.');
  if (dot != std::string::npos && dot > 0) file.resize(dot);
  return file;
}

// The "model"/"ir" object a block carries (#120): display name and content
// hash always (hash lets a UI verify a relinked file is the same capture),
// source path best-effort for relinking, and the asset itself as base64 only
// when the caller asked for embedding. With `assets`, the document's table by
// hash (#729), the asset goes there, once for all who use it.
json::Value BuildAssetObject(const std::string& name, const std::string& path,
                             const uint8_t* bytes, size_t size, bool embed, Value* assets) {
  json::Value asset = json::Value::Object();
  asset.Set("name", json::Value::String(name));
  const std::string hash = Sha256Hex(bytes, size);
  asset.Set("hash", json::Value::String(hash));
  asset.Set("path", json::Value::String(path));
  if (!embed) return asset;
  if (assets == nullptr) {
    asset.Set("payload", json::Value::String(Base64Encode(bytes, size)));
  } else if (assets->Find(hash) == nullptr) {
    assets->Set(hash, json::Value::String(Base64Encode(bytes, size)));
  }
  return asset;
}

// The "model" or "ir" of a block or channel, whichever it has.
void SetAsset(json::Value& entry, const std::optional<engine::ModelAssetSource>& model,
              const std::optional<engine::IrAssetSource>& ir, bool embed, Value* assets) {
  if (model) {
    entry.Set("model", BuildAssetObject(model->name.empty() ? StemOfPath(model->path) : model->name, model->path,
                                        reinterpret_cast<const uint8_t*>(model->json.data()), model->json.size(),
                                        embed, assets));
  }
  if (ir) {
    entry.Set("ir", BuildAssetObject(ir->name.empty() ? StemOfPath(ir->path) : ir->name, ir->path,
                                     ir->wav_bytes.data(), ir->wav_bytes.size(), embed, assets));
  }
}

bool IsAmpFamilyKind(graph::BlockKind kind) {
  switch (kind) {
    case graph::BlockKind::kAmp:
    case graph::BlockKind::kAmpCab:
    case graph::BlockKind::kPedal:
    case graph::BlockKind::kOutboard:
    case graph::BlockKind::kSpace:
      return true;
    default:
      return false;
  }
}

// Block ids in the document are strings - GraphRig's own form, and what web
// presets already carry. Rails serialize as "-1"/"-2" (the engine's decimal
// GraphIdOf form); their grid names load too.
std::string BlockIdToString(int64_t id) { return std::to_string(id); }

bool IsSharedAmpParam(const char* symbol) {
  return std::strcmp(symbol, "input_level") == 0 || std::strcmp(symbol, "output_level") == 0 ||
         std::strcmp(symbol, "slim_size") == 0;
}

// Every param by SYMBOL, never by index - index order is a core
// implementation detail (GetParamInfo tables) and a reorder must not silently
// remap a user's saved rig (the issue's headline requirement).
//
// `shared_only` leaves out what each scene has for itself (#711): only an amp's
// calibration and slim size remain.
Value SerializeParams(const AudioEngine& engine, BlockId id, bool amp_family, bool shared_only) {
  Value params = Value::Object();
  const int count = engine.ParamCount(id);
  for (int i = 0; i < count; ++i) {
    const auto info = engine.ParamInfo(id, i);
    if (!info || info->symbol == nullptr) continue;
    // The amp family's input_level/output_level slots hold the loaded model's
    // dBu calibration. While the corresponding active flag is down there is no
    // meaningful value to save - writing one on restore would flip the flag
    // and fabricate an override over whatever model gets loaded later.
    if (amp_family && std::strcmp(info->symbol, "input_level") == 0 &&
        !engine.IsAmpInputLevelActive(id)) {
      continue;
    }
    if (amp_family && std::strcmp(info->symbol, "output_level") == 0 &&
        !engine.IsAmpOutputLevelActive(id)) {
      continue;
    }
    if (shared_only && !(amp_family && IsSharedAmpParam(info->symbol))) continue;
    params.Set(info->symbol, Value::Number(engine.GetParam(id, i)));
  }
  return params;
}

// Mono Synth config (#592); defined with the loader helpers below.
Value SerializeSynthConfig(graph::BlockKind kind, const std::vector<int32_t>& fields);

// One of a block's eight scenes (#711): the fields a rig without scenes keeps on
// the block itself.
Value SerializeScene(const AudioEngine::SceneSnapshot& scene, graph::BlockKind kind) {
  Value out = Value::Object();
  if (KindHasBypass(kind) || scene.bypassed) out.Set("bypass", Value::Bool(scene.bypassed));
  out.Set("inputTrim", Value::Number(scene.input_trim));
  out.Set("outputTrim", Value::Number(scene.output_trim));
  if (kind == graph::BlockKind::kReverb) {
    out.Set("reverbAlgorithm", Value::String(ReverbAlgorithmToString(
                                   static_cast<engine::ReverbAlgorithm>(scene.type))));
  }
  if (kind == graph::BlockKind::kDelay) {
    out.Set("delayModel",
            Value::String(DelayModelToString(static_cast<dsp::Delay::Model>(scene.type))));
  }
  if (graph::IsSynthKind(kind)) out.Set("synthConfig", SerializeSynthConfig(kind, scene.synth_config));
  if (scene.relay_muted) out.Set("relayMuted", Value::Bool(true));
  Value params = Value::Object();
  for (const auto& [symbol, value] : scene.params) params.Set(symbol, Value::Number(value));
  out.Set("params", std::move(params));
  return out;
}

// A block with channels (#729): "channels" holds what belongs to each, null for
// one never used. The scenes, or the block itself in a rig without any, keep only
// the letter of the channel they use and the bypass.
void SerializeChannels(const AudioEngine& engine, const engine::BlockSnapshot& snap, bool embed_assets,
                       Value* assets, Value& block) {
  const auto use = [&](Value& entry, int channel, bool bypassed) {
    entry.Set("channel", Value::String(std::string(1, static_cast<char>('A' + channel))));
    if (KindHasBypass(snap.kind) || bypassed) entry.Set("bypass", Value::Bool(bypassed));
  };
  if (engine.ScenesEnabled()) {
    Value list = Value::Array();
    for (int s = 0; s < engine::kSceneCount; ++s) {
      const auto scene = engine.ReadScene(snap.id, s);
      Value entry = Value::Object();
      use(entry, scene->type, scene->bypassed);
      list.items().push_back(std::move(entry));
    }
    block.Set("scenes", std::move(list));
  } else {
    use(block, engine.GetChannel(snap.id), engine.IsBypassed(snap.id));
  }
  Value list = Value::Array();
  for (int c = 0; c < engine::kChannelCount; ++c) {
    const auto channel = engine.ReadChannel(snap.id, c);
    if (!channel) {
      list.items().push_back(Value());
      continue;
    }
    Value entry = Value::Object();
    entry.Set("inputTrim", Value::Number(channel->input_trim));
    entry.Set("outputTrim", Value::Number(channel->output_trim));
    SetAsset(entry, channel->model, channel->ir, embed_assets, assets);
    Value params = Value::Object();
    for (const auto& [symbol, value] : channel->params) params.Set(symbol, Value::Number(value));
    entry.Set("params", std::move(params));
    list.items().push_back(std::move(entry));
  }
  block.Set("channels", std::move(list));
}

}  // namespace

std::string SerializeState(const AudioEngine& engine, bool embed_assets) {
  Value root = Value::Object();
  const bool scenes = engine.ScenesEnabled();
  const bool channels = engine.ChannelsEnabled();
  root.Set("schemaVersion", Value::Number(channels ? kCurrentSchemaVersion : scenes ? 2 : 1));
  if (scenes) {
    root.Set("activeScene", Value::Number(engine.CurrentScene()));
    Value list = Value::Array();
    for (int s = 0; s < engine::kSceneCount; ++s) {
      Value scene = Value::Object();
      scene.Set("level", Value::Number(engine.GetSceneLevel(s)));
      const std::string name = engine.GetSceneLabel(s);
      if (!name.empty()) scene.Set("name", Value::String(name));
      list.items().push_back(std::move(scene));
    }
    root.Set("scenes", std::move(list));
  }

  Value assets = Value::Object();
  Value* const table = channels ? &assets : nullptr;
  Value blocks = Value::Array();
  for (const engine::BlockSnapshot& snap : engine.ListBlocks()) {
    Value block = Value::Object();
    block.Set("id", Value::String(BlockIdToString(snap.id)));
    block.Set("kind", Value::String(BlockKindToString(snap.kind)));
    block.Set("row", Value::Number(snap.row));
    block.Set("col", Value::Number(snap.col));
    if (engine.GetChannel(snap.id) >= 0) {
      SerializeChannels(engine, snap, embed_assets, table, block);
      blocks.items().push_back(std::move(block));
      continue;
    }
    if (scenes) {
      Value list = Value::Array();
      for (int s = 0; s < engine::kSceneCount; ++s) {
        list.items().push_back(SerializeScene(*engine.ReadScene(snap.id, s), snap.kind));
      }
      block.Set("scenes", std::move(list));
    } else {
      if (KindHasBypass(snap.kind)) {
        block.Set("bypass", Value::Bool(engine.IsBypassed(snap.id)));
      }
      block.Set("inputTrim", Value::Number(engine.GetInputTrim(snap.id)));
      block.Set("outputTrim", Value::Number(engine.GetOutputTrim(snap.id)));
    }

    // Core extensions beyond the TS Preset shape: which algorithm/model backs
    // reverb/delay blocks. These aren't params - they choose the DSP object -
    // so they ride as block fields (the loader also accepts the legacy homes).
    if (!scenes && snap.kind == graph::BlockKind::kReverb) {
      block.Set("reverbAlgorithm",
                Value::String(ReverbAlgorithmToString(engine.GetReverbAlgorithm(snap.id))));
    }
    if (!scenes && snap.kind == graph::BlockKind::kDelay) {
      block.Set("delayModel", Value::String(DelayModelToString(engine.GetDelayModel(snap.id))));
    }
    if (!scenes && graph::IsSynthKind(snap.kind)) {
      block.Set("synthConfig", SerializeSynthConfig(snap.kind, engine.ReadScene(snap.id, 0)->synth_config));
    }
    // Send/Return relay link (#566): a Send's bus, the bus a Return reads.
    if (graph::IsRelayKind(snap.kind)) {
      block.Set("relayLink", Value::Number(engine.GetRelayLink(snap.id)));
      if (const int hw = engine.GetRelayHardware(snap.id); hw != 0) {
        block.Set("relayHardware", Value::Number(hw));
      }
      if (!scenes && engine.GetRelayMuted(snap.id)) block.Set("relayMuted", Value::Bool(true));
      if (const float comp = engine.GetRelayCompensation(snap.id); comp > 0.0f) {
        block.Set("relayCompensationMs", Value::Number(comp));
      }
    }

    // The Send the gate or compressor listens to, when not its own input (#723).
    if (graph::HasKeyInput(snap.kind)) {
      if (const int key = engine.GetRelayLink(snap.id); key != 0) block.Set("relayLink", Value::Number(key));
    }

    // Asset references / payloads (#120). Amp-family blocks carry their loaded
    // capture's .nam JSON; cab blocks their IR's WAV bytes. Written whenever
    // an asset is loaded: name/hash/path as relinkable references always,
    // the payload itself only under embed_assets.
    SetAsset(block, engine.BlockModelAsset(snap.id), engine.BlockIrAsset(snap.id), embed_assets, table);

    block.Set("params", SerializeParams(engine, snap.id, IsAmpFamilyKind(snap.kind), scenes));
    blocks.items().push_back(std::move(block));
  }
  root.Set("blocks", std::move(blocks));
  if (!assets.members().empty()) root.Set("assets", std::move(assets));

  Value edges = Value::Array();
  for (const engine::EdgeSnapshot& edge : engine.ListEdges()) {
    Value entry = Value::Object();
    entry.Set("id", Value::String(BlockIdToString(edge.id)));
    Value from = Value::Object();
    from.Set("blockId", Value::String(BlockIdToString(edge.from_block)));
    from.Set("port", Value::Number(edge.from_port));
    entry.Set("from", std::move(from));
    Value to = Value::Object();
    to.Set("blockId", Value::String(BlockIdToString(edge.to_block)));
    to.Set("port", Value::Number(edge.to_port));
    entry.Set("to", std::move(to));
    edges.items().push_back(std::move(entry));
  }
  root.Set("edges", std::move(edges));

  root.Set("masterLevel", Value::Number(engine.GetMasterLevel()));
  root.Set("masterMuted", Value::Bool(engine.IsMasterMuted()));

  // Automation slot bindings (#121): which slot points at which block, keyed
  // by slot number. Slot 0 is the master bus - implicit, never serialized.
  // Values don't ride here; they live in the blocks' own params (restored by
  // symbol above) and re-derive from them once bindings are re-applied.
  {
    const auto bound = engine.ListBoundAutomationSlots();
    if (!bound.empty()) {
      Value slots = Value::Object();
      for (const auto& entry : bound) {
        Value binding = Value::Object();
        binding.Set("blockId", Value::String(BlockIdToString(entry.block)));
        // Which algorithm's knobs the slot moves, as scenes may differ (#711).
        if (scenes && engine.KindOf(entry.block) == graph::BlockKind::kReverb) {
          binding.Set("reverbAlgorithm", Value::String(ReverbAlgorithmToString(
                                             static_cast<engine::ReverbAlgorithm>(entry.type))));
        }
        slots.Set(BlockIdToString(entry.slot), std::move(binding));
      }
      root.Set("automationSlots", std::move(slots));
    }
  }

  // MIDI mappings (#124): array of {match:{type,channel,number}, action:{kind,...}}
  {
    const auto mappings = engine.ListMidiMappings();
    if (!mappings.empty()) {
      Value midi = Value::Array();
      for (const auto& m : mappings) {
        Value entry = Value::Object();
        Value match = Value::Object();
        const char* type_str = nullptr;
        switch (m.match.type) {
          case midi::MessageType::kNoteOn: type_str = "noteon"; break;
          case midi::MessageType::kCc: type_str = "cc"; break;
          case midi::MessageType::kPc: type_str = "pc"; break;
        }
        match.Set("type", Value::String(type_str));
        match.Set("channel", Value::Number(m.match.channel));
        match.Set("number", Value::Number(m.match.number));
        entry.Set("match", std::move(match));
        Value action = Value::Object();
        switch (m.action.kind) {
          case midi::ActionKind::kSlot:
            action.Set("kind", Value::String("slot"));
            action.Set("slot", Value::Number(m.action.slot));
            break;
          case midi::ActionKind::kScene:
            action.Set("kind", Value::String("scene"));
            action.Set("scene", Value::Number(m.action.scene));
            break;
          case midi::ActionKind::kNextScene:
            action.Set("kind", Value::String("nextScene"));
            break;
          case midi::ActionKind::kPrevScene:
            action.Set("kind", Value::String("prevScene"));
            break;
          case midi::ActionKind::kNextSlot:
            action.Set("kind", Value::String("nextSlot"));
            break;
          case midi::ActionKind::kPrevSlot:
            action.Set("kind", Value::String("prevSlot"));
            break;
          case midi::ActionKind::kLooper:
            action.Set("kind", Value::String("looper"));
            action.Set("command", Value::String(midi::kLooperActionNames[m.action.looper]));
            break;
        }
        entry.Set("action", std::move(action));
        if (m.has_release) entry.Set("hasRelease", Value::Bool(true));
        midi.items().push_back(std::move(entry));
      }
      root.Set("midiMappings", std::move(midi));
    }
  }

  return json::Write(root);
}

// ── Loading ──────────────────────────────────────────────────────────────

namespace {

// The legacy param keys existing web presets use that are NOT core symbols -
// resolved exactly as RigBlock.ts + openAxeRigWorklet.js resolve them today:
// input_level/output_level mean the per-block I/O trims everywhere, and a
// reverb block's roomSize/damping/... route through ReverbControl.
struct ReverbControlKey {
  const char* key;
  engine::ReverbControl control;
};
constexpr ReverbControlKey kReverbControlKeys[] = {
    {"roomSize", engine::ReverbControl::kRoomSize},
    {"damping", engine::ReverbControl::kDamping},
    {"width", engine::ReverbControl::kWidth},
    {"predelay", engine::ReverbControl::kPredelay},
    {"spin", engine::ReverbControl::kSpin},
    {"wander", engine::ReverbControl::kWander},
    {"earlySend", engine::ReverbControl::kEarlySend},
    {"dryLevel", engine::ReverbControl::kDryLevel},
    {"wetLevel", engine::ReverbControl::kWetLevel},
    {"duck", engine::ReverbControl::kDuck},
};

const ReverbControlKey* FindReverbControlKey(const std::string& key) {
  for (const ReverbControlKey& entry : kReverbControlKeys) {
    if (key == entry.key) return &entry;
  }
  return nullptr;
}

// The EQ's select params, by the names the web app stores (stringParamMaps.ts).
std::optional<float> EqChoice(const std::string& key, const std::string& name) {
  static const struct {
    const char* key;
    const char* name;
    float value;
  } kChoices[] = {
      {"mode", "parametric", 0.0f},     {"mode", "graphic", 1.0f},
      {"low_slope", "12", 0.0f},        {"low_slope", "24", 1.0f},
      {"high_slope", "12", 0.0f},       {"high_slope", "24", 1.0f},
      {"band1_type", "bell", 0.0f},     {"band1_type", "low-shelf", 1.0f},
      {"band1_type", "high-shelf", 2.0f}, {"band1_type", "notch", 3.0f},
      {"band2_type", "bell", 0.0f},     {"band2_type", "low-shelf", 1.0f},
      {"band2_type", "high-shelf", 2.0f}, {"band2_type", "notch", 3.0f},
  };
  for (const auto& choice : kChoices) {
    if (key == choice.key && name == choice.name) return choice.value;
  }
  return std::nullopt;
}

// Sets one param by symbol - the document never carries index order. Returns
// false when the block's current param table has no such symbol (skipped with
// a warning, per the issue: unknown symbols are not a hard failure).
bool SetParamBySymbol(AudioEngine& engine, BlockId id, const std::string& symbol, float value) {
  const int count = engine.ParamCount(id);
  for (int i = 0; i < count; ++i) {
    const auto info = engine.ParamInfo(id, i);
    if (info && info->symbol != nullptr && symbol == info->symbol) {
      engine.SetParam(id, i, value);
      return true;
    }
  }
  return false;
}

// Resolves a delay block's model choice from whatever shape the document used:
// canonical "delayModel" string, legacy params.model string ('analog'), or
// legacy numeric params.model (the `model` symbol's own 0..2 range).
// Mono Synth config (#592) as a `synthConfig` block field: enumerated fields
// by name ("osc1Wave": "saw"), osc3KeyTrack as a bool, midiChannel/octave as
// numbers and the hex-pickup channel map as a 6-number `hexChannels` array.
constexpr int kSynthHexFirst = static_cast<int>(dsp::SynthConfigField::kHexChannel1);

// The Poly and FM Synths' fields by key and value name; null for the Mono Synth's own.
struct SynthFieldNames {
  int count;
  const char* (*key)(int);
  const char* (*value)(int, int32_t);
  bool (*parse)(int, const char*, int32_t*);
};
const SynthFieldNames* FieldNamesOf(graph::BlockKind kind) {
  static constexpr SynthFieldNames kPoly{dsp::kPolySynthFieldCount, dsp::PolySynthFieldKey, dsp::PolySynthValueName,
                                         dsp::PolySynthValueFromName};
  static constexpr SynthFieldNames kFm{dsp::kFmFieldCount, dsp::FmFieldKey, dsp::FmValueName, dsp::FmValueFromName};
  if (kind == graph::BlockKind::kPolySynth) return &kPoly;
  return kind == graph::BlockKind::kFmSynth ? &kFm : nullptr;
}

Value SerializeSynthConfig(graph::BlockKind kind, const std::vector<int32_t>& fields) {
  Value config = Value::Object();
  if (const SynthFieldNames* names = FieldNamesOf(kind)) {
    for (int f = 0; f < static_cast<int>(fields.size()); ++f) {
      const int32_t v = fields[static_cast<size_t>(f)];
      const char* name = names->value(f, v);
      config.Set(names->key(f), name ? Value::String(name) : Value::Number(v));
    }
    return config;
  }
  Value hex = Value::Array();
  for (int f = 0; f < static_cast<int>(fields.size()); ++f) {
    const int32_t v = fields[static_cast<size_t>(f)];
    if (f >= kSynthHexFirst) {
      hex.items().push_back(Value::Number(v));
    } else if (f == static_cast<int>(dsp::SynthConfigField::kOsc3KeyTrack)) {
      config.Set(dsp::SynthConfigFieldKey(f), Value::Bool(v != 0));
    } else if (const char* name = dsp::SynthConfigValueName(f, v)) {
      config.Set(dsp::SynthConfigFieldKey(f), Value::String(name));
    } else {
      config.Set(dsp::SynthConfigFieldKey(f), Value::Number(v));
    }
  }
  config.Set("hexChannels", std::move(hex));
  return config;
}

// Lenient: unknown keys and unparseable values are skipped (the field keeps
// its default); names, bools and numbers are all accepted for any field.
void ApplySynthConfig(engine::AudioEngine& engine, graph::BlockKind kind, BlockId id, const Value& config) {
  const SynthFieldNames* names = FieldNamesOf(kind);
  for (int f = 0; f < (names ? names->count : kSynthHexFirst); ++f) {
    const Value* v = config.Find(names ? names->key(f) : dsp::SynthConfigFieldKey(f));
    if (v == nullptr) continue;
    int32_t value = 0;
    if (v->IsString()) {
      const auto from_name = names ? names->parse : dsp::SynthConfigValueFromName;
      if (!from_name(f, v->AsString()->c_str(), &value)) continue;
    } else if (v->IsBool()) {
      value = v->AsBool(false) ? 1 : 0;
    } else if (v->IsNumber() && std::isfinite(v->AsNumber())) {
      value = static_cast<int32_t>(std::lround(v->AsNumber()));
    } else {
      continue;
    }
    engine.SetSynthConfigField(id, f, value);
  }
  if (const Value* hex = names ? nullptr : config.Find("hexChannels"); hex && hex->IsArray()) {
    const auto& items = hex->items();
    for (size_t i = 0; i < items.size() && kSynthHexFirst + static_cast<int>(i) < dsp::kSynthConfigFieldCount; ++i) {
      if (items[i].IsNumber() && std::isfinite(items[i].AsNumber())) {
        engine.SetSynthConfigField(id, kSynthHexFirst + static_cast<int>(i),
                                   static_cast<int32_t>(std::lround(items[i].AsNumber())));
      }
    }
  }
}

bool ResolveDelayModelChoice(const Value& block, const Value* params, dsp::Delay::Model& out) {
  const Value* field = block.Find("delayModel");
  if (field != nullptr && field->IsString() && StringToDelayModel(*field->AsString(), out)) {
    return true;
  }
  if (params != nullptr) {
    const Value* legacy = params->Find("model");
    if (legacy != nullptr && legacy->IsString() && StringToDelayModel(*legacy->AsString(), out)) {
      return true;
    }
    if (legacy != nullptr && legacy->IsNumber()) {
      const double v = legacy->AsNumber();
      const double rounded = std::round(v);
      if (rounded == v && rounded >= 0.0 && rounded <= 2.0) {
        out = static_cast<dsp::Delay::Model>(static_cast<int>(rounded));
        return true;
      }
    }
  }
  return false;
}

// Same for a reverb block's algorithm: canonical block field first, then the
// legacy params.reverbAlgorithm select value.
bool ResolveReverbAlgorithmChoice(const Value& block, const Value* params,
                                  engine::ReverbAlgorithm& out) {
  const Value* field = block.Find("reverbAlgorithm");
  if (field != nullptr && field->IsString() && StringToReverbAlgorithm(*field->AsString(), out)) {
    return true;
  }
  if (params != nullptr) {
    const Value* legacy = params->Find("reverbAlgorithm");
    if (legacy != nullptr && legacy->IsString() &&
        StringToReverbAlgorithm(*legacy->AsString(), out)) {
      return true;
    }
  }
  return false;
}

// One document jack -> this layer's int id, through the doc-id map built
// while blocks were added ("IN"/"OUT"/"-1"/"-2" hit the rail sentinels).
bool MapJack(const Value& jack, const std::unordered_map<std::string, BlockId>& block_ids,
             BlockId& out_block, int& out_port) {
  if (!jack.IsObject()) return false;
  const Value* id_field = jack.Find("blockId");
  const Value* port_field = jack.Find("port");
  if (id_field == nullptr || !id_field->IsString() || port_field == nullptr ||
      !port_field->IsNumber()) {
    return false;
  }
  const std::string& name = *id_field->AsString();
  if (name == graph::kInRail || name == "-1") {
    out_block = engine::kInRailId;
  } else if (name == graph::kOutRail || name == "-2") {
    out_block = engine::kOutRailId;
  } else {
    const auto it = block_ids.find(name);
    if (it == block_ids.end()) return false;  // dangling endpoint - skip edge
    out_block = it->second;
  }
  out_port = static_cast<int>(port_field->AsNumber());
  return true;
}

// ── Asset restoration (#120) ─────────────────────────────────────────────

// Reject network share (Windows UNC) and Win32 device paths so an untrusted
// preset's relink field cannot trigger outbound SMB traffic or open special
// devices.
bool IsUnsafeAssetPath(const std::string& path) {
  // Windows reads any two leading separators as a share, mixed ones included.
  const auto is_separator = [](char c) { return c == '/' || c == '\\'; };
  return path.size() >= 2 && is_separator(path[0]) && is_separator(path[1]);
}

// Read a file's bytes for a cab IR's path-relink fallback, refusing anything
// non-regular or over `limit` up front so a huge or special local file
// (/dev/zero, FIFO, UNC share) can't be pulled into memory.
std::vector<uint8_t> ReadFileBytesCapped(const std::string& path, size_t limit) {
  if (IsUnsafeAssetPath(path)) return {};
  std::error_code ec;
  if (!std::filesystem::is_regular_file(path, ec) || ec) return {};
  const auto size = std::filesystem::file_size(path, ec);
  if (ec || size == 0 || size > limit) return {};
  std::ifstream ifs(path, std::ios::binary);
  if (!ifs.good()) return {};
  std::vector<uint8_t> bytes(static_cast<size_t>(size));
  ifs.read(reinterpret_cast<char*>(bytes.data()), static_cast<std::streamsize>(size));
  const auto bytes_read = ifs.gcount();
  if (bytes_read <= 0) return {};
  bytes.resize(static_cast<size_t>(bytes_read));
  char extra = 0;
  if (bytes.size() == limit && ifs.read(&extra, 1)) return {};
  return bytes;
}

// The base64 of a "model" or "ir" object: its own, or from the document's table by
// hash (#729). Null when neither has it.
const std::string* PayloadOf(const Value& asset, const Value* assets) {
  const Value* payload = asset.Find("payload");
  if (payload == nullptr && assets != nullptr) {
    if (const Value* hash = asset.Find("hash"); hash != nullptr && hash->IsString()) {
      payload = assets->Find(*hash->AsString());
    }
  }
  return payload != nullptr && payload->IsString() && !payload->AsString()->empty() ? payload->AsString() : nullptr;
}

// Restore one amp-family block's model from a document's "model" object.
// Order: embedded payload first (the point of #120 - the payload is
// self-contained), then the recorded source path (relinking when the same
// machine still has the file), then nothing: the block stays empty and the
// asset joins the outcome's missing list. A payload that fails to load - bad
// base64, oversized, not a valid .nam - falls through to the path attempt
// rather than giving up. Never a hard failure: partial-failure tolerance
// applies to assets like everything else.
void RestoreAmpAsset(AudioEngine& engine, BlockId id, const Value& entry, const Value* assets,
                     LoadOutcome& outcome) {
  const Value* model_obj = entry.Find("model");
  if (model_obj == nullptr || !model_obj->IsObject()) return;

  std::string name;
  std::string path;
  if (const Value* n = model_obj->Find("name"); n != nullptr && n->IsString()) {
    name = *n->AsString();
  }
  if (const Value* p = model_obj->Find("path"); p != nullptr && p->IsString()) {
    path = *p->AsString();
  }

  bool restored = false;
  if (const std::string* payload = PayloadOf(*model_obj, assets)) {
    std::vector<uint8_t> bytes;
    // The decode cap runs before allocation - the payload is untrusted input
    // arriving from a project file (issue #69's limits apply on load too).
    if (Base64Decode(payload->data(), payload->size(),
                     engine::kMaxModelBytes, bytes)) {
      restored = !engine.LoadNamModelJson(id, std::string(bytes.begin(), bytes.end())).has_value();
    }
  }
  if (!restored && !path.empty() && !IsUnsafeAssetPath(path)) {
    restored = !engine.LoadNamModel(id, path).has_value();
  }

  if (restored) {
    // Keep the document's own name/path rather than deriving them anew, so
    // re-serializing the restored rig reproduces it byte for byte.
    engine.SetModelSourceInfo(id, name, path);
    ++outcome.stats.assets_restored;
  } else {
    ++outcome.stats.assets_missing;
    outcome.missing_assets.push_back(name.empty() ? "(unnamed model)" : name);
  }
}

// Same for a cab block's "ir" object: WAV bytes embedded as base64, else the
// source file read back from disk, else missing.
void RestoreIrAsset(AudioEngine& engine, BlockId id, const Value& entry, const Value* assets,
                    LoadOutcome& outcome) {
  const Value* ir_obj = entry.Find("ir");
  if (ir_obj == nullptr || !ir_obj->IsObject()) return;

  std::string name;
  std::string path;
  if (const Value* n = ir_obj->Find("name"); n != nullptr && n->IsString()) {
    name = *n->AsString();
  }
  if (const Value* p = ir_obj->Find("path"); p != nullptr && p->IsString()) {
    path = *p->AsString();
  }

  bool restored = false;
  if (const std::string* payload = PayloadOf(*ir_obj, assets)) {
    std::vector<uint8_t> bytes;
    if (Base64Decode(payload->data(), payload->size(),
                     engine::kMaxIrBytes, bytes)) {
      restored =
          !bytes.empty() && engine.LoadIrWav(id, bytes.data(), bytes.size()) != 0;
    }
  }
  if (!restored && !path.empty()) {
    const auto bytes = ReadFileBytesCapped(path, engine::kMaxIrBytes);
    restored = !bytes.empty() && engine.LoadIrWav(id, bytes.data(), bytes.size()) != 0;
  }

  if (restored) {
    engine.SetIrSourceInfo(id, name, path);
    ++outcome.stats.assets_restored;
  } else {
    ++outcome.stats.assets_missing;
    outcome.missing_assets.push_back(name.empty() ? "(unnamed IR)" : name);
  }
}

// The reverb algorithm, delay model or Synth config of a block, or of one scene. No-op
// for other kinds and when the entry names none.
void ApplyTypeChoice(AudioEngine& engine, BlockId id, graph::BlockKind kind, const Value& entry) {
  const Value* params = entry.Find("params");
  if (kind == graph::BlockKind::kReverb) {
    engine::ReverbAlgorithm algorithm;
    if (ResolveReverbAlgorithmChoice(entry, params, algorithm)) engine.SetReverbAlgorithm(id, algorithm);
  } else if (kind == graph::BlockKind::kDelay) {
    dsp::Delay::Model model;
    if (ResolveDelayModelChoice(entry, params, model)) engine.SetDelayModel(id, model);
  } else if (graph::IsSynthKind(kind)) {
    // Absent (or partial) synthConfig: the block keeps its defaults.
    if (const Value* config = entry.Find("synthConfig"); config && config->IsObject()) {
      ApplySynthConfig(engine, kind, id, *config);
    }
  }
}

void ApplyBypass(AudioEngine& engine, BlockId id, const Value& entry) {
  if (const Value* bypass = entry.Find("bypass"); bypass != nullptr && bypass->IsBool()) {
    engine.SetBypass(id, bypass->AsBool(false));
  }
}

// Params (by symbol), bypass and trims of a block, or of one of its scenes.
// Anything that doesn't resolve - unknown symbol, non-numeric value - is skipped
// and counted, never a reason to abort the restore.
void ApplySettings(AudioEngine& engine, BlockId id, graph::BlockKind kind, const Value& entry, bool legacy,
                   LoadOutcome& outcome) {
  ApplyBypass(engine, id, entry);
  if (const Value* trims_in = entry.Find("inputTrim"); trims_in != nullptr &&
                                                               trims_in->IsNumber()) {
    engine.SetInputTrim(id,
                        static_cast<float>(trims_in->AsNumber()));
  }
  if (const Value* trims_out = entry.Find("outputTrim");
      trims_out != nullptr && trims_out->IsNumber()) {
    engine.SetOutputTrim(id,
                         static_cast<float>(trims_out->AsNumber()));
  }

  const Value* params = entry.Find("params");
  if (params == nullptr || !params->IsObject()) return;

  for (const auto& [key, value] : params->members()) {
    // Legacy web meaning first: in documents WITHOUT a schemaVersion (the
    // web app's existing preset files), these two keys are the I/O trims on
    // every kind - RigBlock.setParams routes them to setTrim. In canonical
    // core documents they are what they say: the amp family's dBu
    // calibration symbols, and they fall through to the by-symbol path
    // below.
    if (legacy && (key == "input_level" || key == "output_level") && value.IsNumber()) {
      const float gain = static_cast<float>(value.AsNumber());
      if (key == "input_level") {
        engine.SetInputTrim(id, gain);
      } else {
        engine.SetOutputTrim(id, gain);
      }
      continue;
    }
    // Legacy reverb abstractions -> the core's ReverbControl mapping, same
    // special case the rig worklet makes for kind == reverb.
    if (kind == graph::BlockKind::kReverb) {
      if (const ReverbControlKey* control = FindReverbControlKey(key);
          control != nullptr && value.IsNumber()) {
        engine.SetReverbControl(id, control->control,
                                static_cast<float>(value.AsNumber()));
        continue;
      }
      if (key == "reverbAlgorithm") continue;  // handled in pass 2
    }
    if (kind == graph::BlockKind::kDelay && key == "model") {
      continue;  // handled in pass 2 (string select or numeric param)
    }
    // The web app stores the EQ's choices by name; core's slots are numbers (#644).
    if (kind == graph::BlockKind::kEq && value.IsString()) {
      if (const std::optional<float> choice = EqChoice(key, *value.AsString())) {
        SetParamBySymbol(engine, id, key, *choice);
      } else {
        ++outcome.stats.params_skipped;
      }
      continue;
    }
    if (kind == graph::BlockKind::kFlanger && key == "polarity" && value.IsString()) {
      const std::string& name = *value.AsString();
      if (name == "positive" || name == "negative") {
        SetParamBySymbol(engine, id, key, name == "negative" ? 1.0f : 0.0f);
      } else {
        ++outcome.stats.params_skipped;
      }
      continue;
    }
    if (kind == graph::BlockKind::kFlanger && key == "through_zero" && value.IsString()) {
      const std::string& name = *value.AsString();
      if (name == "off" || name == "add" || name == "cancel") {
        SetParamBySymbol(engine, id, key, name == "off" ? 0.0f : name == "add" ? 1.0f : 2.0f);
      } else {
        ++outcome.stats.params_skipped;
      }
      continue;
    }
    if (kind == graph::BlockKind::kDelay && key == "tape_type" && value.IsString()) {
      const std::string& name = *value.AsString();
      if (name == "classic" || name == "machine") {
        SetParamBySymbol(engine, id, key, name == "machine" ? 1.0f : 0.0f);
      } else {
        ++outcome.stats.params_skipped;
      }
      continue;
    }
    if (!value.IsNumber()) {
      ++outcome.stats.params_skipped;  // booleans/strings have no core slot
      continue;
    }
    if (!SetParamBySymbol(engine, id, key,
                          static_cast<float>(value.AsNumber()))) {
      ++outcome.stats.params_skipped;  // unknown symbol: warning, not failure
    }
  }
}

// The channel a scene, or a block without scenes, says it uses. One the document
// does not hold leaves it on the first.
void ApplyChannelChoice(AudioEngine& engine, BlockId id, const Value& entry) {
  const Value* letter = entry.Find("channel");
  if (letter == nullptr || !letter->IsString() || letter->AsString()->size() != 1) return;
  const int channel = letter->AsString()->front() - 'A';
  if (engine.ChannelUsed(id, channel)) engine.SelectChannel(id, channel);
}

// A block's "channels" (#729). Assets first, as for a whole block; a model that
// several channels use is loaded once and shared.
void RestoreChannels(AudioEngine& engine, BlockId id, graph::BlockKind kind, const Value& list, const Value* assets,
                     LoadOutcome& outcome) {
  const char* const asset_key = kind == graph::BlockKind::kCab ? "ir" : "model";
  const auto entry_of = [&](int c) -> const Value* {
    const auto index = static_cast<size_t>(c);
    return index < list.items().size() && list.items()[index].IsObject() ? &list.items()[index] : nullptr;
  };
  const auto hash_of = [&](int c) {
    const Value* entry = entry_of(c);
    const Value* asset = entry != nullptr ? entry->Find(asset_key) : nullptr;
    const Value* hash = asset != nullptr ? asset->Find("hash") : nullptr;
    return hash != nullptr && hash->IsString() ? *hash->AsString() : std::string();
  };
  const auto edit = [&](int c, auto&& fn) {
    if (!engine.BeginChannelEdit(id, c)) return;
    fn(*entry_of(c));
    engine.EndChannelEdit();
  };
  // Start all while the block is still untouched, so that whatever an entry leaves
  // out is the default and not another channel's.
  for (int c = 0; c < engine::kChannelCount; ++c) {
    if (entry_of(c) != nullptr) edit(c, [](const Value&) {});
  }
  std::vector<std::string> missing;
  std::array<bool, engine::kChannelCount> loaded{};
  for (int c = 0; c < engine::kChannelCount; ++c) {
    if (entry_of(c) == nullptr) continue;
    int same = 0;
    while (same < c && !(loaded[static_cast<size_t>(same)] && hash_of(same) == hash_of(c))) ++same;
    LoadOutcome result;
    if (same < c && !hash_of(c).empty() && engine.CopyChannel(id, same, c)) {
      ++result.stats.assets_restored;
      edit(c, [&](const Value& entry) {
        const auto text = [&](const char* key) {
          const Value* value = entry.Find(asset_key)->Find(key);
          return value != nullptr && value->IsString() ? *value->AsString() : std::string();
        };
        if (kind == graph::BlockKind::kCab) {
          engine.SetIrSourceInfo(id, text("name"), text("path"));
        } else {
          engine.SetModelSourceInfo(id, text("name"), text("path"));
        }
      });
    } else {
      edit(c, [&](const Value& entry) {
        if (kind == graph::BlockKind::kCab) {
          RestoreIrAsset(engine, id, entry, assets, result);
        } else {
          RestoreAmpAsset(engine, id, entry, assets, result);
        }
      });
    }
    loaded[static_cast<size_t>(c)] = result.stats.assets_restored > 0;
    outcome.stats.assets_restored += result.stats.assets_restored;
    outcome.stats.assets_missing += result.stats.assets_missing;
    for (const std::string& name : result.missing_assets) {  // once per block
      if (std::find(missing.begin(), missing.end(), name) == missing.end()) missing.push_back(name);
    }
  }
  outcome.missing_assets.insert(outcome.missing_assets.end(), missing.begin(), missing.end());
  for (int c = 0; c < engine::kChannelCount; ++c) {
    if (entry_of(c) != nullptr) {
      edit(c, [&](const Value& entry) { ApplySettings(engine, id, kind, entry, false, outcome); });
    }
  }
}

}  // namespace

LoadOutcome LoadState(AudioEngine& engine, const char* json_text) {
  LoadOutcome outcome;

  // ── Document-level validation: hard failures leave the graph untouched ──
  if (json_text == nullptr) {
    outcome.error = LoadError::kBadDocument;
    outcome.detail = "null input";
    return outcome;
  }

  Value root;
  std::string parse_error;
  if (!json::Parse(json_text, root, &parse_error)) {
    outcome.error = LoadError::kParseError;
    outcome.detail = parse_error;
    return outcome;
  }
  if (!root.IsObject()) {
    outcome.error = LoadError::kBadDocument;
    outcome.detail = "document root must be an object";
    return outcome;
  }

  // schemaVersion policy: missing means 1 (the web app's existing preset
  // files predate the field); anything newer than what this loader knows is
  // rejected rather than guessed at. A missing field also flips the loader's
  // legacy-compat behaviour on (see pass 3): those files carry UI-level keys,
  // not core symbols, in a couple of places.
  int version = 1;
  bool legacy = true;
  if (const Value* v = root.Find("schemaVersion"); v != nullptr) {
    legacy = false;
    if (!v->IsNumber()) {
      outcome.error = LoadError::kBadDocument;
      outcome.detail = "schemaVersion must be a number";
      return outcome;
    }
    const double raw = v->AsNumber();
    if (raw != std::floor(raw) || raw < 1.0) {
      outcome.error = LoadError::kBadDocument;
      outcome.detail = "schemaVersion must be a positive integer";
      return outcome;
    }
    version = static_cast<int>(raw);
  }
  if (version > kCurrentSchemaVersion) {
    outcome.error = LoadError::kUnsupportedVersion;
    outcome.detail = "document schemaVersion " + std::to_string(version) +
                     " is newer than this build's " + std::to_string(kCurrentSchemaVersion);
    return outcome;
  }

  const Value* blocks_doc = root.Find("blocks");
  const Value* edges_doc = root.Find("edges");
  if (blocks_doc == nullptr || !blocks_doc->IsArray() || edges_doc == nullptr ||
      !edges_doc->IsArray()) {
    outcome.error = LoadError::kBadDocument;
    outcome.detail = "document requires 'blocks' and 'edges' arrays";
    return outcome;
  }

  // A document from before channels (#732): with scenes, their settings become channels.
  // Without, a block's one setting is channel A, which it loads into anyway.
  if (version == 2) {
    if (const Value* scenes = root.Find("scenes"); scenes != nullptr && scenes->IsArray()) {
      outcome.changed_scenes = ConvertToChannels(root);
      blocks_doc = root.Find("blocks");
      edges_doc = root.Find("edges");
    }
  }

  // ── Rebuild: clear first, exactly like applyPreset (#64) ────────────────
  engine.ClearTopology();
  engine.ClearMidiMappings();
  engine.DisableScenes();
  engine.DisableChannels();
  engine.EnableChannels();
  const Value* const assets = root.Find("assets");

  // Pass 1 - place every well-formed block, recording doc-id -> new id so
  // edges can reference blocks regardless of how ids renumber.
  struct DocBlock {
    const Value* entry;
    BlockId new_id;
    graph::BlockKind kind;
    int relay_link;  // relay kinds only: the document's link, -1 if absent
  };
  std::vector<DocBlock> placed;
  placed.reserve(blocks_doc->items().size());
  std::unordered_map<std::string, BlockId> block_ids;

  for (const Value& entry : blocks_doc->items()) {
    const Value* id_field = entry.Find("id");
    const Value* kind_field = entry.Find("kind");
    const Value* row_field = entry.Find("row");
    const Value* col_field = entry.Find("col");
    if (id_field == nullptr || !id_field->IsString() || kind_field == nullptr ||
        !kind_field->IsString() || row_field == nullptr || !row_field->IsNumber() ||
        col_field == nullptr || !col_field->IsNumber()) {
      ++outcome.stats.blocks_skipped;
      continue;
    }
    graph::BlockKind kind;
    int relay_link = -1;
    const std::string& kind_text = *kind_field->AsString();
    if (!StringToBlockKind(kind_text, kind) && !LegacyRelayKind(kind_text, kind, relay_link)) {
      // A kind this build has no name for - most likely a document written by
      // a newer OpenAxe. Skip it, don't abort, and tell the caller which one.
      ++outcome.stats.blocks_skipped;
      NoteUnsupportedBlock(outcome, kind_text);
      continue;
    }
    if (!blocks::IsCompiled(kind)) {
      // A kind this build knows but was compiled without
      // (effects.config.json). Same outcome as the unknown-string case: the
      // rest of the rig still restores, and the caller can say what was lost.
      ++outcome.stats.blocks_skipped;
      NoteUnsupportedBlock(outcome, kind_text);
      continue;
    }
    const std::string& doc_id = *id_field->AsString();
    if (block_ids.contains(doc_id)) {
      ++outcome.stats.blocks_skipped;  // duplicate id in one document
      continue;
    }
    const BlockId new_id = engine.AddBlock(kind, static_cast<int>(row_field->AsNumber()),
                                           static_cast<int>(col_field->AsNumber()));
    if (new_id == engine::kInvalidBlockId) {
      ++outcome.stats.blocks_skipped;  // a second Looper: the first one stays
      continue;
    }
    if ((graph::IsRelayKind(kind) || graph::HasKeyInput(kind)) && relay_link < 0) {
      if (const Value* link = entry.Find("relayLink"); link != nullptr && link->IsNumber()) {
        relay_link = static_cast<int>(link->AsNumber());
      }
    }
    block_ids.emplace(doc_id, new_id);
    placed.push_back(DocBlock{&entry, new_id, kind, relay_link});
    ++outcome.stats.blocks_restored;
  }

  // Pass 1.5 - relay links (#566). AddBlock numbered the Sends max+1 in
  // document order; give each its saved bus instead (the engine swaps buses
  // on a clash, and the targets are unique, so applying them in order lands
  // every Send on its own). A missing, invalid or duplicate bus gets a fresh
  // number above every saved one. Returns and keys keep their saved link when
  // some Send owns it, else start unlinked.
  {
    std::vector<std::pair<BlockId, int>> sends;
    std::unordered_set<int> taken;
    int highest = 0;
    for (const DocBlock& doc_block : placed) {
      if (!graph::IsSendKind(doc_block.kind)) continue;
      const int wanted = doc_block.relay_link > 0 && !taken.contains(doc_block.relay_link)
                             ? doc_block.relay_link
                             : 0;
      if (wanted > 0) taken.insert(wanted);
      highest = std::max(highest, wanted);
      sends.emplace_back(doc_block.new_id, wanted);
    }
    for (auto& [id, bus] : sends) {
      if (bus == 0) bus = ++highest;
    }
    for (const auto& [id, bus] : sends) engine.SetRelayLink(id, bus);
    for (const DocBlock& doc_block : placed) {
      if (!graph::IsReturnKind(doc_block.kind) && !graph::HasKeyInput(doc_block.kind)) continue;
      const int link = doc_block.relay_link;
      engine.SetRelayLink(doc_block.new_id, link > 0 && taken.contains(link) ? link : 0);
    }
    // Hardware I/O (#566) after the links: on a Return it replaces the bus.
    // An invalid code is ignored (the relay keeps no hardware).
    for (const DocBlock& doc_block : placed) {
      if (!graph::IsRelayKind(doc_block.kind)) continue;
      if (const Value* hw = doc_block.entry->Find("relayHardware"); hw != nullptr && hw->IsNumber()) {
        engine.SetRelayHardware(doc_block.new_id, static_cast<int>(hw->AsNumber()));
      }
      if (const Value* muted = doc_block.entry->Find("relayMuted"); muted != nullptr && muted->IsBool()) {
        engine.SetRelayMuted(doc_block.new_id, muted->AsBool(false));
      }
      if (const Value* comp = doc_block.entry->Find("relayCompensationMs");
          comp != nullptr && comp->IsNumber()) {
        engine.SetRelayCompensation(doc_block.new_id, static_cast<float>(comp->AsNumber()));
      }
    }
  }

  // Pass 2 - reverb algorithm / delay model choices BEFORE params: both calls
  // replace or re-seed the block's whole param table, so applying them after
  // would wipe values restored around them.
  for (const DocBlock& doc_block : placed) {
    ApplyTypeChoice(engine, doc_block.new_id, doc_block.kind, *doc_block.entry);
  }

  // Pass 2.5 - assets (#120), also before params: loading a model seeds its
  // dBu calibration into the amp param table, and the document's own values
  // (including any explicit user override of those symbols) must be applied
  // on top afterwards - exactly why pass 2's choices run first too. Assets
  // that can't be resolved leave their block empty and land in the outcome's
  // missing list; they never abort the restore.
  const auto channels_of = [&](const DocBlock& doc_block) -> const Value* {
    const Value* list = engine.GetChannel(doc_block.new_id) >= 0 ? doc_block.entry->Find("channels") : nullptr;
    return list != nullptr && list->IsArray() ? list : nullptr;
  };
  for (const DocBlock& doc_block : placed) {
    if (channels_of(doc_block)) continue;  // pass 3
    if (IsAmpFamilyKind(doc_block.kind)) {
      RestoreAmpAsset(engine, doc_block.new_id, *doc_block.entry, assets, outcome);
    }
    if (doc_block.kind == graph::BlockKind::kCab) {
      RestoreIrAsset(engine, doc_block.new_id, *doc_block.entry, assets, outcome);
    }
  }

  // Pass 3 - params (by symbol), bypass and trims per block.
  // Those with channels have them per channel (#729).
  for (const DocBlock& doc_block : placed) {
    if (const Value* list = channels_of(doc_block)) {
      RestoreChannels(engine, doc_block.new_id, doc_block.kind, *list, assets, outcome);
      ApplyBypass(engine, doc_block.new_id, *doc_block.entry);
      ApplyChannelChoice(engine, doc_block.new_id, *doc_block.entry);
      continue;
    }
    ApplySettings(engine, doc_block.new_id, doc_block.kind, *doc_block.entry, legacy, outcome);
  }

  // Pass 3.5 - scenes (#711). They start as eight copies of what the blocks have
  // so far; each block's own list then says how they differ. A document without
  // any leaves the rig with its one scene.
  if (const Value* scenes = root.Find("scenes"); version >= 2 && scenes != nullptr && scenes->IsArray()) {
    engine.EnableScenes();
    for (int s = 0; s < engine::kSceneCount; ++s) {
      const size_t index = static_cast<size_t>(s);
      engine.RecallScene(s);
      if (index < scenes->items().size()) {
        if (const Value* level = scenes->items()[index].Find("level"); level != nullptr && level->IsNumber()) {
          engine.SetSceneLevel(s, static_cast<float>(level->AsNumber()));
        }
        const Value* name = scenes->items()[index].Find("name");
        engine.SetSceneLabel(s, name != nullptr && name->IsString() ? *name->AsString() : std::string());
      }
      for (const DocBlock& doc_block : placed) {
        const Value* list = doc_block.entry->Find("scenes");
        if (list == nullptr || !list->IsArray() || index >= list->items().size()) continue;
        const Value& scene = list->items()[index];
        if (engine.GetChannel(doc_block.new_id) >= 0) {
          ApplyBypass(engine, doc_block.new_id, scene);
          ApplyChannelChoice(engine, doc_block.new_id, scene);
          continue;
        }
        ApplyTypeChoice(engine, doc_block.new_id, doc_block.kind, scene);
        ApplySettings(engine, doc_block.new_id, doc_block.kind, scene, false, outcome);
        if (const Value* muted = scene.Find("relayMuted"); muted != nullptr && muted->IsBool()) {
          engine.SetRelayMuted(doc_block.new_id, muted->AsBool(false));
        }
      }
    }
    int active = 0;
    if (const Value* value = root.Find("activeScene"); value != nullptr && value->IsNumber()) {
      const double wanted = value->AsNumber();
      if (wanted >= 0.0 && wanted < engine::kSceneCount) active = static_cast<int>(wanted);
    }
    engine.RecallScene(active);
  }

  // ── Edges ───────────────────────────────────────────────────────────────
  for (const Value& edge : edges_doc->items()) {
    const Value* from = edge.Find("from");
    const Value* to = edge.Find("to");
    if (from == nullptr || to == nullptr) {
      ++outcome.stats.edges_skipped;
      continue;
    }
    BlockId from_block = 0;
    BlockId to_block = 0;
    int from_port = 0;
    int to_port = 0;
    if (!MapJack(*from, block_ids, from_block, from_port) ||
        !MapJack(*to, block_ids, to_block, to_port)) {
      ++outcome.stats.edges_skipped;  // malformed jack or dangling block id
      continue;
    }
    // Connect validates ordering/port range/jack conflicts itself; a rejected
    // connection is one skipped cable, not a failed restore.
    const auto result = engine.Connect(from_block, from_port, to_block, to_port);
    if (result.ok) {
      ++outcome.stats.edges_restored;
    } else {
      ++outcome.stats.edges_skipped;
    }
  }

  // ── Master bus ──────────────────────────────────────────────────────────
  if (const Value* level = root.Find("masterLevel"); level != nullptr && level->IsNumber()) {
    engine.SetMasterLevel(static_cast<float>(level->AsNumber()));
  }
  if (const Value* muted = root.Find("masterMuted"); muted != nullptr && muted->IsBool()) {
    engine.SetMasterMuted(muted->AsBool(false));
  }

  // ── Automation slot bindings (#121) ─────────────────────────────────────
  // Restored last: blocks (and their params) must exist before slots can
  // point at them. Bindings are {"<slot>": {"blockId": "<doc id>"}}; anything
  // malformed - unknown slot, dangling block id, refused rebind - skips and
  // counts, like every other soft failure. Absent key (older documents,
  // rigs with no bindings) restores nothing.
  if (const Value* slots_doc = root.Find("automationSlots");
      slots_doc != nullptr && slots_doc->IsObject()) {
    for (const auto& [key, binding] : slots_doc->members()) {
      // Slot keys are decimal strings from our own serializer; a hostile
      // document may hold anything, so validate shape before converting.
      const bool numeric =
          !key.empty() && key.size() <= 8 &&
          key.find_first_not_of("0123456789") == std::string::npos;
      const int slot = numeric ? std::atoi(key.c_str()) : -1;
      if (!numeric) {
        ++outcome.stats.slots_skipped;  // non-numeric slot key
        continue;
      }
      const Value* block_field = binding.IsObject() ? binding.Find("blockId") : nullptr;
      if (block_field == nullptr || !block_field->IsString()) {
        ++outcome.stats.slots_skipped;
        continue;
      }
      const auto it = block_ids.find(*block_field->AsString());
      // Rails are never automation targets; a dangling doc id is the same
      // skip-with-count as any other broken reference.
      if (it == block_ids.end() ||
          (*block_field->AsString() == graph::kInRail ||
           *block_field->AsString() == graph::kOutRail)) {
        ++outcome.stats.slots_skipped;
        continue;
      }
      if (engine.BindAutomationSlot(slot, it->second)) {
        engine::ReverbAlgorithm algorithm;
        if (const Value* type = binding.Find("reverbAlgorithm");
            type != nullptr && type->IsString() && StringToReverbAlgorithm(*type->AsString(), algorithm)) {
          engine.SetAutomationSlotType(slot, static_cast<int>(algorithm));
        }
        ++outcome.stats.slots_restored;
      } else {
        ++outcome.stats.slots_skipped;
      }
    }
  }

  // ── MIDI mappings (#124) ────────────────────────────────────────────────
  // Array of {match:{type,channel,number}, action:{kind,...}}. Restored
  // after automation slots (order doesn't matter, but consistent). Each entry
  // is validated; malformed ones skip with a count like every other soft
  // failure. Midi state was cleared with the topology above, so restores here.
  if (const Value* midi_doc = root.Find("midiMappings"); midi_doc != nullptr) {
    if (!midi_doc->IsArray()) {
      // Treat non-array like a soft skip of the whole section — not a hard failure.
      outcome.stats.midi_skipped += 1;
    } else {
      for (const Value& entry : midi_doc->items()) {
        if (!entry.IsObject()) {
          ++outcome.stats.midi_skipped;
          continue;
        }
        const Value* match_obj = entry.Find("match");
        const Value* action_obj = entry.Find("action");
        if (!match_obj || !match_obj->IsObject() || !action_obj || !action_obj->IsObject()) {
          ++outcome.stats.midi_skipped;
          continue;
        }
        const Value* type_v = match_obj->Find("type");
        const Value* chan_v = match_obj->Find("channel");
        const Value* num_v = match_obj->Find("number");
        if (!type_v || !type_v->IsString() || !chan_v || !chan_v->IsNumber() ||
            !num_v || !num_v->IsNumber()) {
          ++outcome.stats.midi_skipped;
          continue;
        }
        midi::MidiMatch match;
        const std::string& type_str = *type_v->AsString();
        if (type_str == "noteon") match.type = midi::MessageType::kNoteOn;
        else if (type_str == "cc") match.type = midi::MessageType::kCc;
        else if (type_str == "pc") match.type = midi::MessageType::kPc;
        else {
          ++outcome.stats.midi_skipped;
          continue;
        }
        match.channel = static_cast<int>(chan_v->AsNumber());
        match.number = static_cast<int>(num_v->AsNumber());

        const Value* kind_v = action_obj->Find("kind");
        if (!kind_v || !kind_v->IsString()) {
          ++outcome.stats.midi_skipped;
          continue;
        }
        midi::MidiAction action;
        const std::string& kind_str = *kind_v->AsString();
        if (kind_str == "slot") {
          const Value* slot_v = action_obj->Find("slot");
          if (!slot_v || !slot_v->IsNumber()) {
            ++outcome.stats.midi_skipped;
            continue;
          }
          action.kind = midi::ActionKind::kSlot;
          action.slot = static_cast<int>(slot_v->AsNumber());
        } else if (kind_str == "scene") {
          const Value* scene_v = action_obj->Find("scene");
          if (!scene_v || !scene_v->IsNumber()) {
            ++outcome.stats.midi_skipped;
            continue;
          }
          action.kind = midi::ActionKind::kScene;
          action.scene = static_cast<int>(scene_v->AsNumber());
        } else if (kind_str == "nextScene") {
          action.kind = midi::ActionKind::kNextScene;
        } else if (kind_str == "prevScene") {
          action.kind = midi::ActionKind::kPrevScene;
        } else if (kind_str == "nextSlot") {
          action.kind = midi::ActionKind::kNextSlot;
        } else if (kind_str == "prevSlot") {
          action.kind = midi::ActionKind::kPrevSlot;
        } else if (kind_str == "looper") {
          action.kind = midi::ActionKind::kLooper;
          action.looper = -1;  // refused below unless it is a command we know
          const Value* command_v = action_obj->Find("command");
          for (int i = 0; command_v && command_v->IsString() && i < midi::kLooperActionCount; ++i) {
            if (*command_v->AsString() == midi::kLooperActionNames[i]) action.looper = i;
          }
        } else {
          ++outcome.stats.midi_skipped;
          continue;
        }

        if (!midi::IsValidMatch(match) || !midi::IsValidAction(action)) {
          ++outcome.stats.midi_skipped;
          continue;
        }

        const Value* release_v = entry.Find("hasRelease");
        if (engine.AddMidiMapping(match, action, release_v && release_v->AsBool(false))) {
          ++outcome.stats.midi_restored;
        } else {
          ++outcome.stats.midi_skipped;
        }
      }
    }
  }

  return outcome;
}

}  // namespace openaxe::state
