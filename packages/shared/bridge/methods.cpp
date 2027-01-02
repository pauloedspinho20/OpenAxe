#include "methods.h"

#include <nlohmann/json.hpp>

#include <string_view>
#include <unordered_map>

#include "openaxe/storage_bridge.h"

namespace openaxe_desktop {

// scripts/check-bridge-methods.mjs reads the names from here.
const std::vector<BridgeMethod>& BridgeMethods() {
  static const std::vector<BridgeMethod> methods = {
      {"openAxe.version", &StudioBridge::HandleVersion, nullptr},
      {"openAxe.listDevices", &StudioBridge::HandleListDevices, nullptr},
      {"openAxe.getConfig", &StudioBridge::HandleGetConfig, nullptr},
      {"openAxe.midiInputs", &StudioBridge::HandleMidiInputs, nullptr},
      {"openAxe.midiSelectInput", &StudioBridge::HandleMidiSelectInput, nullptr},
      {"openAxe.midiSetDevices", &StudioBridge::HandleMidiSetDevices, nullptr},
      {"openAxe.midiAllNotesOff", &StudioBridge::HandleMidiAllNotesOff, nullptr},
      {"openAxe.midiPoll", &StudioBridge::HandleMidiPoll, nullptr},
      {"openAxe.open", &StudioBridge::HandleOpen, nullptr},
      {"openAxe.close", &StudioBridge::HandleClose, nullptr},
      {"openAxe.start", &StudioBridge::HandleStart, nullptr},
      {"openAxe.stop", &StudioBridge::HandleStop, nullptr},
      {"openAxe.addBlock", &StudioBridge::HandleAddBlock, nullptr},
      {"openAxe.removeBlock", &StudioBridge::HandleRemoveBlock, nullptr},
      {"openAxe.moveBlock", &StudioBridge::HandleMoveBlock, nullptr},
      {"openAxe.connect", &StudioBridge::HandleConnect, nullptr},
      {"openAxe.disconnect", &StudioBridge::HandleDisconnect, nullptr},
      {"openAxe.setParam", &StudioBridge::HandleSetParam, nullptr},
      {"openAxe.getParam", &StudioBridge::HandleGetParam, nullptr},
      {"openAxe.blockInfo", &StudioBridge::HandleBlockInfo, nullptr},
      {"openAxe.listBlocks", &StudioBridge::HandleListBlocks, nullptr},
      {"openAxe.listEdges", &StudioBridge::HandleListEdges, nullptr},
      {"openAxe.loadModel", &StudioBridge::HandleLoadModel, nullptr},
      {"openAxe.loadModelJson", &StudioBridge::HandleLoadModelJson, nullptr},
      {"openAxe.unloadModel", &StudioBridge::HandleUnloadModel, nullptr},
      {"openAxe.setReverbAlgorithm", &StudioBridge::HandleSetReverbAlgorithm, nullptr},
      {"openAxe.setSynthConfig", &StudioBridge::HandleSetSynthConfig, nullptr},
      {"openAxe.setFmPatch", &StudioBridge::HandleSetFmPatch, nullptr},
      {"openAxe.setFmSolo", &StudioBridge::HandleSetFmSolo, nullptr},
      {"openAxe.fmOperatorLevels", &StudioBridge::HandleFmOperatorLevels, nullptr},
      {"openAxe.synthTracking", &StudioBridge::HandleSynthTracking, nullptr},
      {"openAxe.looperPedal", &StudioBridge::HandleLooperPedal, nullptr},
      {"openAxe.looperStatus", &StudioBridge::HandleLooperStatus, nullptr},
      {"openAxe.looperFile", &StudioBridge::HandleLooperFile, nullptr},
      {"openAxe.setDelayModel", &StudioBridge::HandleSetDelayModel, nullptr},
      {"openAxe.setRelayLink", &StudioBridge::HandleSetRelayLink, nullptr},
      {"openAxe.setRelayHardware", &StudioBridge::HandleSetRelayHardware, nullptr},
      {"openAxe.setRelayMuted", &StudioBridge::HandleSetRelayMuted, nullptr},
      {"openAxe.setRelayCompensation", &StudioBridge::HandleSetRelayCompensation, nullptr},
      {"openAxe.relayPingStart", &StudioBridge::HandleRelayPingStart, nullptr},
      {"openAxe.relayPingPoll", &StudioBridge::HandleRelayPingPoll, nullptr},
      {"openAxe.meters", &StudioBridge::HandleMeters, nullptr},
      {"openAxe.cpuLoad", &StudioBridge::HandleCpuLoad, nullptr},
      {"openAxe.getTap", &StudioBridge::HandleGetTap, nullptr},
      {"openAxe.takeStreamError", &StudioBridge::HandleTakeStreamError, nullptr},
      {"openAxe.setBypass", &StudioBridge::HandleSetBypass, nullptr},
      {"openAxe.setBlockTrim", &StudioBridge::HandleSetBlockTrim, nullptr},
      {"openAxe.loadIrWav", &StudioBridge::HandleLoadIrWav, nullptr},
      {"openAxe.unloadIr", &StudioBridge::HandleUnloadIr, nullptr},
      {"openAxe.loadDIWav", &StudioBridge::HandleLoadDIWav, nullptr},
      {"openAxe.playDI", &StudioBridge::HandlePlayDI, nullptr},
      {"openAxe.stopDI", &StudioBridge::HandleStopDI, nullptr},
      {"openAxe.player", &StudioBridge::HandlePlayer, nullptr},
      {"openAxe.capture", &StudioBridge::HandleCapture, nullptr},
      {"openAxe.stageBegin", &StudioBridge::HandleStageBegin, nullptr},
      {"openAxe.stageCommit", &StudioBridge::HandleStageCommit, nullptr},
      {"openAxe.stageDiscard", &StudioBridge::HandleStageDiscard, nullptr},
      {"openAxe.scenes", &StudioBridge::HandleScenes, nullptr},
      {"openAxe.switchActive", &StudioBridge::HandleSwitchActive, nullptr},
      {"openAxe.setInputGain", &StudioBridge::HandleSetInputGain, nullptr},
      {"openAxe.setInputChannel", &StudioBridge::HandleSetInputChannel, nullptr},
      {"openAxe.setOutputChannel", &StudioBridge::HandleSetOutputChannel, nullptr},
      {"openAxe.setMasterLevel", &StudioBridge::HandleSetMasterLevel, nullptr},
      {"openAxe.setMasterMuted", &StudioBridge::HandleSetMasterMuted, nullptr},
      {"openAxe.setTunerMuted", &StudioBridge::HandleSetTunerMuted, nullptr},
      {"openAxe.setRailInputConfig", &StudioBridge::HandleSetRailInputConfig, nullptr},
      {"openAxe.setRailOutputConfig", &StudioBridge::HandleSetRailOutputConfig, nullptr},
      {"openAxe.setModelOversampling", &StudioBridge::HandleSetModelOversampling, nullptr},
      {"openAxe.setRailLiveState", &StudioBridge::HandleSetRailLiveState, nullptr},
      {"openAxe.metronome", &StudioBridge::HandleMetronome, nullptr},
      {"openAxe.globalMixer", &StudioBridge::HandleGlobalMixer, nullptr},
      {"openAxe.secureStore", &StudioBridge::HandleSecureStore, nullptr},
      {"openAxe.secureLoad", &StudioBridge::HandleSecureLoad, nullptr},
      {"openAxe.secureDelete", &StudioBridge::HandleSecureDelete, nullptr},

      // Presets, scenes, the preset bank, MIDI maps, Tone3000 metadata and the
      // factory pack's blobs, in the on-disk library the plugin reads too.
      {"openAxe.storageGet", nullptr, &openaxe::storage_bridge::HandleGet},
      {"openAxe.storagePut", nullptr, &openaxe::storage_bridge::HandlePut},
      {"openAxe.storageDelete", nullptr, &openaxe::storage_bridge::HandleDelete},
      {"openAxe.storageKeys", nullptr, &openaxe::storage_bridge::HandleKeys},
      {"openAxe.storageValues", nullptr, &openaxe::storage_bridge::HandleValues},
      {"openAxe.storageClear", nullptr, &openaxe::storage_bridge::HandleClear},
      {"openAxe.assetPut", nullptr, &openaxe::storage_bridge::HandleAssetPut},
      {"openAxe.assetGet", nullptr, &openaxe::storage_bridge::HandleAssetGet},
      {"openAxe.assetDelete", nullptr, &openaxe::storage_bridge::HandleAssetDelete},
      {"openAxe.assetHas", nullptr, &openaxe::storage_bridge::HandleAssetHas},
      {"openAxe.assetKeys", nullptr, &openaxe::storage_bridge::HandleAssetKeys},
      {"openAxe.assetStats", nullptr, &openaxe::storage_bridge::HandleAssetStats},
      {"openAxe.assetClear", nullptr, &openaxe::storage_bridge::HandleAssetClear},
  };
  return methods;
}

std::string CallMethod(StudioBridge& bridge, const BridgeMethod& method, const std::string& req) {
  return method.handler ? (bridge.*method.handler)(req) : method.library_handler(req);
}

std::string Dispatch(StudioBridge& bridge, const std::string& name, const std::string& req) {
  static const auto by_name = [] {
    std::unordered_map<std::string_view, const BridgeMethod*> map;
    for (const BridgeMethod& method : BridgeMethods()) map.emplace(method.name, &method);
    return map;
  }();
  const auto it = by_name.find(name);
  if (it == by_name.end()) {
    return (nlohmann::json{{"ok", false}, {"error", "unknown bridge method: " + name}}).dump();
  }
  return CallMethod(bridge, *it->second, req);
}

}  // namespace openaxe_desktop
